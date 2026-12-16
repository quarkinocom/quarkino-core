import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A browser on another origin asks before it writes, and the answer is a list
 * of methods (#1473). `inject` never sends a preflight, so a method missing from
 * that list passes every endpoint test and fails in every browser.
 */
const ORIGIN = "https://panel.example.com";
const originalCorsOrigin = process.env.CORS_ORIGIN;
process.env.CORS_ORIGIN = ORIGIN;
const { buildApp } = await import("../../src/app.js");

const HTTP_METHODS = ["get", "head", "post", "put", "patch", "delete", "options", "trace"];

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  process.env.CORS_ORIGIN = originalCorsOrigin;
});

function preflight(method: string, url: string, origin = ORIGIN) {
  return app.inject({
    method: "OPTIONS",
    url,
    headers: { origin, "access-control-request-method": method },
  });
}

describe("CORS preflight", () => {
  it("allows every method a registered route answers", async () => {
    const paths = app.swagger().paths ?? {};
    const used = new Set(
      Object.values(paths).flatMap((item) =>
        Object.keys(item ?? {}).filter((key) => HTTP_METHODS.includes(key)),
      ),
    );
    // The document is not empty, and it has the method the list once lacked.
    expect(used.has("put")).toBe(true);
    expect(used.size).toBeGreaterThanOrEqual(5);

    const response = await preflight("PUT", "/admin/dashboard/layout");
    expect(response.statusCode).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBe(ORIGIN);
    const allowed = String(response.headers["access-control-allow-methods"])
      .split(",")
      .map((method) => method.trim().toLowerCase());
    expect([...used].filter((method) => !allowed.includes(method))).toEqual([]);
  });

  it("gives no permission to an origin outside the allowlist", async () => {
    const response = await preflight("PUT", "/admin/dashboard/layout", "https://evil.example");
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("lets a script read the headers a panel needs", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: ORIGIN },
    });
    const exposed = String(response.headers["access-control-expose-headers"]).toLowerCase();
    for (const header of ["content-disposition", "etag", "retry-after", "idempotent-replayed"]) {
      expect(exposed).toContain(header);
    }
  });
});
