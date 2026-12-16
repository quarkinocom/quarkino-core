import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { expectError } = await import("../helpers/contract.js");
const { bustClientVersions } = await import("../../src/services/clients/client-versions.js");
const { CLIENT_VERSION_EXEMPT_ROUTES } = await import("../../src/plugins/client-version.plugin.js");

/**
 * A client too old to be served (M80 T80.12).
 *
 * An installed app is not redeployed with the server. When the API moves in a
 * way an old build cannot follow, the server refuses that build with a status
 * and a body it was written to understand, on every route but the three it
 * needs in order to find that out. The gate refuses on a fact and never on a
 * doubt: no headers, an id the instance does not name, or a version that is
 * not one, is served.
 *
 * What `GET /config/` tells the client that asked is held with that endpoint,
 * `test/endpoint/config/public-config.test.ts` (S6 to S9).
 */

const ANDROID = "android 1.4.0 1.6.0 https://example.test/app";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

async function setVersions(text: string, maintenance = "") {
  for (const [key, type, value] of [
    ["client_versions", "TEXTAREA", text],
    ["maintenance_message", "TEXT", maintenance],
  ] as const) {
    await prisma.setting.upsert({
      where: { key },
      update: { value },
      create: { key, label: key, group: "clients", type, value, isPublic: false },
    });
  }
  // Written behind the service's back, so the process is told to read again.
  bustClientVersions();
}

beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  bustClientVersions();
  await setVersions(ANDROID);
});

const as = (version: string | null, id: string | null = "android") => ({
  ...(id === null ? {} : { "x-client-id": id }),
  ...(version === null ? {} : { "x-client-version": version }),
});
const get = (url: string, headers: Record<string, string> = {}): Promise<LightMyRequestResponse> =>
  app.inject({ method: "GET", url, headers });

/** A route that is plainly not exempt, and answers a guest with a 200. */
const PROBE = "/auth/config";

describe("the client version gate", () => {
  it("refuses a version below the minimum with 426, the minimum and where to get it (AC1)", async () => {
    const res = await get(PROBE, as("1.3.9"));
    const error = expectError(res, 426, "CLIENT_UPGRADE_REQUIRED");
    expect(res.json().error).toMatchObject({
      key: "client.upgrade_required",
      details: { minimumVersion: "1.4.0", storeUrl: "https://example.test/app" },
    });
    expect(error.message).toContain("1.4.0");
  });

  it("refuses it on a write, an authenticated read and a route that does not exist alike (AC1)", async () => {
    const old = as("1.0.0");
    expectError(
      await app.inject({ method: "POST", url: "/auth/otp/request", headers: old, payload: {} }),
      426,
    );
    expectError(await get("/me", old), 426);
    expectError(await get("/admin/users", old), 426);
    expectError(await get("/no/such/route", old), 426);
  });

  it("serves the three routes a client needs in order to learn it must update (AC1)", async () => {
    const old = as("1.0.0");
    for (const url of ["/config/", "/config", "/health", "/health/ready", "/config/?locale=en"]) {
      const res = await get(url, old);
      // Whatever the route itself answers (a probe may report a dependency
      // down), it is the route that answers and not the gate.
      expect(res.statusCode, `${url}: ${res.body.slice(0, 120)}`).not.toBe(426);
      expect(res.body, url).not.toContain("upgrade_required");
    }
    expect((await get("/config/", old)).statusCode).toBe(200);
    expect((await get("/health", old)).statusCode).toBe(200);
  });

  it("names exactly those routes as exempt, each of which the app registers", async () => {
    expect([...CLIENT_VERSION_EXEMPT_ROUTES].sort()).toEqual([
      "/config/",
      "/health",
      "/health/ready",
    ]);
    for (const url of CLIENT_VERSION_EXEMPT_ROUTES) {
      expect(app.hasRoute({ method: "GET", url }), url).toBe(true);
    }
  });

  it("serves the minimum itself, and anything newer (AC2)", async () => {
    for (const version of ["1.4.0", "1.4.1", "1.10.0", "2.0.0"]) {
      expect((await get(PROBE, as(version))).statusCode, version).toBe(200);
    }
  });

  it("ignores build metadata, and puts a pre-release before its release (AC5)", async () => {
    expect((await get(PROBE, as("1.4.0+12"))).statusCode).toBe(200);
    expect((await get(PROBE, as("1.3.9+999"))).statusCode).toBe(426);
    // 1.4.0-beta.1 is not yet 1.4.0.
    expect((await get(PROBE, as("1.4.0-beta.1"))).statusCode).toBe(426);
    expect((await get(PROBE, as("1.5.0-beta.1"))).statusCode).toBe(200);
  });

  it("serves a request that names no client, or half of one (AC3)", async () => {
    expect((await get(PROBE)).statusCode).toBe(200);
    expect((await get(PROBE, as("1.0.0", null))).statusCode).toBe(200);
    expect((await get(PROBE, as(null, "android"))).statusCode).toBe(200);
  });

  it("serves a client id the instance has no line for, and one with no minimum (AC3)", async () => {
    expect((await get(PROBE, as("0.0.1", "ios"))).statusCode).toBe(200);
    await setVersions("android - 1.6.0 https://example.test/app");
    expect((await get(PROBE, as("0.0.1"))).statusCode).toBe(200);
    await setVersions("");
    expect((await get(PROBE, as("0.0.1"))).statusCode).toBe(200);
  });

  it("treats a version that is not one as absent, and serves it (AC4)", async () => {
    for (const version of ["1.3", "v1.0.0", "latest", "1.0.0.0", "", "01.0.0", "9".repeat(80)]) {
      expect((await get(PROBE, as(version))).statusCode, JSON.stringify(version)).toBe(200);
    }
  });

  it("reads the client id without regard to case, and not at all when it is not one", async () => {
    expect((await get(PROBE, as("1.0.0", "Android"))).statusCode).toBe(426);
    expect((await get(PROBE, as("1.0.0", "and roid"))).statusCode).toBe(200);
  });

  it("does not refuse a preflight, which carries no version of its own to be old", async () => {
    const res = await app.inject({
      method: "OPTIONS",
      url: PROBE,
      headers: {
        ...as("1.0.0"),
        origin: "https://example.test",
        "access-control-request-method": "GET",
      },
    });
    expect(res.statusCode).not.toBe(426);
  });

  it("answers in the reader's language, with the same key and the same details", async () => {
    const english = await get(PROBE, as("1.0.0"));
    const persian = await get(PROBE, { ...as("1.0.0"), "accept-language": "fa" });
    expectError(persian, 426);
    expect(persian.json().error.key).toBe("client.upgrade_required");
    expect(persian.json().error.details).toEqual(english.json().error.details);
    expect(persian.json().error.message).toContain("1.4.0");
    expect(persian.json().error.message).not.toBe(english.json().error.message);
  });
});

describe("the setting behind it", () => {
  const patch = (cookie: string, value: string) =>
    app.inject({
      method: "PATCH",
      url: "/admin/settings/client_versions",
      headers: { cookie },
      payload: { value },
    });

  it("is enforced by the process that changed it at once, and refuses text it could not read", async () => {
    const { cookie } = await asAdmin(app);
    expect((await get(PROBE, as("1.5.0"))).statusCode).toBe(200);

    const raised = await patch(cookie, "android 2.0.0 2.0.0 https://example.test/app");
    expect(raised.statusCode, raised.body.slice(0, 200)).toBe(200);
    expect((await get(PROBE, as("1.5.0"))).statusCode).toBe(426);

    // A line the gate would ignore is refused where it is written, naming it.
    const unreadable = await patch(cookie, "android 2.0.0 2.0.0 https://example.test/app\nios 1.2");
    expectError(unreadable, 422);
    expect(unreadable.json().error.key).toBe("clients.invalid_versions");
    expect(unreadable.json().error.message).toContain("2");
    // And what was stored still stands.
    expect((await get(PROBE, as("1.5.0"))).statusCode).toBe(426);
    expect((await get(PROBE, as("2.0.0"))).statusCode).toBe(200);
  });

  it("is not public: the versions of every client are not in the boot payload's settings", async () => {
    const body = (await get("/config/")).body;
    expect(body).not.toContain("https://example.test/app");
    expect(body).not.toContain("client_versions");
  });
});
