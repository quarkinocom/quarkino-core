import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { runDoctor } from "../../src/cli/doctor.js";
import { productionProblems } from "../../src/cli/preflight/run.js";
import { assertBrowserOriginsNamed } from "../../src/config/browser-origins.js";
import envPlugin from "../../src/plugins/env.plugin.js";

/**
 * A production instance names the origins that may call it (M75 T75.3, the
 * 1.0 security review). `CORS_ORIGIN=*` reflects any origin with credentials,
 * and sign-in rides in a cookie; it was a line in the log. It is now refused
 * where a misconfiguration is first seen: at boot, in `quarkino preflight`
 * and in `quarkino doctor`.
 */

const IN_PROCESS = { MEDIA_STORAGE_MODE: "in_process", MEDIA_LOCAL_ROOT: "/var/lib/quarkino" };

describe("assertBrowserOriginsNamed", () => {
  it("refuses the wildcard, alone or in a list, and says what to set", () => {
    for (const value of ["*", " * ", "https://shop.example,*"]) {
      expect(() => assertBrowserOriginsNamed({ CORS_ORIGIN: value }), value).toThrow(
        /CORS_ORIGIN=\* is refused in production.*List the storefront's and the panel's origins/s,
      );
    }
  });

  it("accepts named origins, and an origin that merely contains an asterisk is not the wildcard", () => {
    for (const value of ["https://shop.example", "https://a.example, https://b.example", ""]) {
      expect(() => assertBrowserOriginsNamed({ CORS_ORIGIN: value }), value).not.toThrow();
    }
    expect(() => assertBrowserOriginsNamed({})).not.toThrow();
  });
});

describe("where it is refused", () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });

  const boot = async (over: Record<string, string>) => {
    Object.assign(process.env, IN_PROCESS, over);
    const app = Fastify();
    try {
      await app.register(envPlugin);
      await app.ready();
    } finally {
      await app.close();
    }
  };

  it("the API does not boot in production with the wildcard, and boots with named origins", async () => {
    await expect(boot({ NODE_ENV: "production", CORS_ORIGIN: "*" })).rejects.toThrow(
      /CORS_ORIGIN=\* is refused in production/,
    );
    await expect(
      boot({ NODE_ENV: "production", CORS_ORIGIN: "https://shop.example" }),
    ).resolves.toBeUndefined();
  });

  it("outside production the wildcard still boots: it is a developer's convenience", async () => {
    await expect(boot({ NODE_ENV: "development", CORS_ORIGIN: "*" })).resolves.toBeUndefined();
  });

  it("preflight and doctor name it in production, and only there", async () => {
    const production = { ...process.env, ...IN_PROCESS, NODE_ENV: "production", CORS_ORIGIN: "*" };
    expect(productionProblems(production)).toEqual([
      expect.stringContaining("CORS_ORIGIN=* is refused in production"),
    ]);
    expect(productionProblems({ ...production, CORS_ORIGIN: "https://shop.example" })).toEqual([]);
    expect(productionProblems({ ...production, NODE_ENV: "development" })).toEqual([]);

    const unreachable = () => Promise.reject(new Error("not asked in this test"));
    const report = await runDoctor(
      { env: production },
      {
        migrations: "unused",
        probes: { database: unreachable, redisVersion: unreachable },
        queues: unreachable,
        recordedSchedulers: unreachable,
        messageOverrides: unreachable,
        missingMedia: unreachable,
        stream: () => Promise.resolve({ status: null, firstEventMs: null }),
      },
    );
    const environment = report.checks.find((check) => check.check === "environment")!;
    expect(environment.status).toBe("fail");
    expect(environment.message).toContain("CORS_ORIGIN=* is refused in production");

    // And the secrets: two keys holding one value fail, naming the keys (#1352).
    const pasted = "p".repeat(48);
    const shared = await runDoctor(
      { env: { ...production, JWT_SECRET: pasted, COOKIE_SECRET: pasted } },
      {
        migrations: "unused",
        probes: { database: unreachable, redisVersion: unreachable },
        queues: unreachable,
        recordedSchedulers: unreachable,
        messageOverrides: unreachable,
        missingMedia: unreachable,
        stream: () => Promise.resolve({ status: null, firstEventMs: null }),
      },
    );
    const secrets = shared.checks.find((check) => check.check === "secrets")!;
    expect(secrets.status).toBe("fail");
    expect(secrets.message).toContain("JWT_SECRET and COOKIE_SECRET hold the same value");
    expect(JSON.stringify(shared)).not.toContain(pasted);
  });
});
