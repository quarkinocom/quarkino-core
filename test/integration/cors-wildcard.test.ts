import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

// Build a dedicated app instance with CORS_ORIGIN="*" set BEFORE the app (and
// its @fastify/env plugin) is imported/loaded. Saved/restored so this can't
// leak the wildcard into the rest of the hermetic suite.
const originalCorsOrigin = process.env.CORS_ORIGIN;
process.env.CORS_ORIGIN = "*";
const { buildApp } = await import("../../src/app.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  process.env.CORS_ORIGIN = originalCorsOrigin;
});

describe("CORS wildcard (CORS_ORIGIN=*)", () => {
  it("reflects an arbitrary origin and allows credentials", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://anything.example.com" },
    });
    // Reflected (not literal "*"), so credentialed/cookie requests still work.
    expect(res.headers["access-control-allow-origin"]).toBe("https://anything.example.com");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("reflects a different origin too", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "http://localhost:9999" },
    });
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:9999");
  });

  it("does not check a write's origin either: the wildcard is a developer's machine", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { origin: "https://anything.example.com", cookie: "access_token=anything" },
    });
    expect(res.body).not.toMatch(/may not act on your behalf/);
  });
});
