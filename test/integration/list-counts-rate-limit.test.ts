// Three requests a minute, so that one page's counts alone would spend them.
process.env.RATE_LIMIT_MAX = "3";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * `?counts=` reads the list once for each name (#222). The operator made one
 * request, so the limiter counts one: a panel with tabs on every page would
 * otherwise spend its limit nine times as fast, and since a count that is
 * refused answers null, its tabs would go blank with nobody told why.
 */

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");

let app: FastifyInstance;
beforeAll(async () => {
  await resetDatabase();
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app?.close());

describe("the rate limit and a list's own counts", () => {
  it("🔴 a page and its counts are one request, and the limit still holds for the page", async () => {
    const { cookie } = await asAdmin(app);
    const page = (headers: Record<string, string> = {}) =>
      app.inject({
        method: "GET",
        url: "/admin/campaigns?counts=running,scheduled,ended,off",
        headers: { cookie: cookie!, ...headers },
      });
    for (let i = 0; i < 3; i++) {
      const res = await page();
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().counts).toEqual({ running: 0, scheduled: 0, ended: 0, off: 0 });
    }
    expect((await page()).statusCode).toBe(429);
  });
});
