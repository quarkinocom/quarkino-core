import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

/**
 * CORS stops a foreign site READING an answer. It does not stop a write: a
 * form posts `multipart/form-data` without a preflight, and with
 * `COOKIE_SAMESITE=none` the cookie goes with it (the 1.0 security review,
 * M75 T75.3). A write that carries a cookie and names an origin names ours.
 */
describe("a cross-site write with a cookie is refused before the route runs", () => {
  const post = (headers: Record<string, string>, url = "/auth/logout") =>
    app.inject({ method: "POST", url, headers });
  const cookie = "access_token=anything";

  it("403 in the standard envelope, for JSON and for the multipart a form can send", async () => {
    const refused = await post({ origin: "https://evil.example.com", cookie });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe("FORBIDDEN");
    expect(refused.json().error.message).toMatch(/may not act on your behalf/);

    const form = await post(
      {
        origin: "https://evil.example.com",
        cookie,
        "content-type": "multipart/form-data; boundary=x",
      },
      "/admin/media/",
    );
    expect(form.statusCode).toBe(403);
    expect(form.json().error.message).toMatch(/may not act on your behalf/);
  });

  it("lets through the allowlist, the API's own address, and what is not a browser's cross-site write", async () => {
    const own = new URL(app.config.PUBLIC_APP_URL).origin;
    const passes = async (headers: Record<string, string>, method: "POST" | "GET" = "POST") => {
      const res = await app.inject({ method, url: "/auth/logout", headers });
      return !res.body.includes("may not act on your behalf");
    };
    expect(await passes({ origin: "http://localhost:3000", cookie })).toBe(true);
    expect(await passes({ origin: own, cookie })).toBe(true);
    // No Origin: a server, a webhook, curl. No cookie: no credential to borrow.
    expect(await passes({ cookie })).toBe(true);
    expect(await passes({ origin: "https://evil.example.com" })).toBe(true);
    // A read is CORS's to guard, and it does.
    expect(await passes({ origin: "https://evil.example.com", cookie }, "GET")).toBe(true);
  });
});

describe("CORS", () => {
  it("echoes an allowed origin and allows credentials", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "http://localhost:3000" }, // matches test CORS_ORIGIN
    });
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("does not grant CORS to a disallowed origin", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example.com" },
    });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("answers preflight with the restricted method set and a maxAge", async () => {
    const res = await app.inject({
      method: "OPTIONS",
      url: "/auth/otp/request",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "POST",
      },
    });
    expect(res.headers["access-control-allow-methods"]).toContain("POST");
    expect(res.headers["access-control-max-age"]).toBe("86400");
  });
});

describe("security headers (Helmet)", () => {
  it("sets a strict CSP and hardening headers on API responses", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(res.headers["content-security-policy"]).toContain("object-src 'none'");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});

describe("rate limiting", () => {
  it("applies the global default limit", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.headers["x-ratelimit-limit"]).toBe("100");
  });

  it("applies a tighter per-route limit on token refresh", async () => {
    // No cookie → 401, but the rate-limit headers are still attached.
    const res = await app.inject({ method: "POST", url: "/auth/refresh" });
    expect(res.headers["x-ratelimit-limit"]).toBe("60");
  });
});

describe("docs toggle", () => {
  it("serves /docs/json when DOCS_ENABLED is true", async () => {
    const res = await app.inject({ method: "GET", url: "/docs/json" });
    expect(res.statusCode).toBe(200);
  });

  it("hides /docs when DOCS_ENABLED is false", async () => {
    process.env.DOCS_ENABLED = "false";
    const disabled = await buildApp();
    await disabled.ready();
    try {
      const res = await disabled.inject({ method: "GET", url: "/docs/json" });
      expect(res.statusCode).toBe(404);
    } finally {
      await disabled.close();
      process.env.DOCS_ENABLED = "true";
    }
    // It builds a whole app: 9.5 s of the 15 s default beside a full local run,
    // and past it on a loaded runner (pipeline 8065). It gets 60 s.
  }, 60_000);
});
