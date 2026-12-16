import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { countries, divisions } = await import("../../src/services/reference/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");

/**
 * T3.10 — ISO 3166 reference data + its public endpoints.
 *
 * M54 T54.8 retired the `provinces` table into the division tree and T54.9
 * re-seeded it, so this file runs both seeders and checks they meet: countries
 * with the EU flag (which drives VAT treatment and EU-free shipping), and the
 * subdivisions the endpoint now reads from the tree. The member set itself is
 * asserted country-by-country in `test/integration/installed-divisions.test.ts`, and
 * the endpoint's own contract — shape, ordering, 404, empty list — is
 * `test/endpoint/reference/provinces-shape.test.ts`, which was written before
 * the retirement and run on both sides of it.
 */
describe("reference data (countries)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    await resetDatabase();
    await syncReference(countries, divisions);
  });

  afterAll(async () => {
    await app.close();
  });

  it("AC1/AC3 seeds ~250 countries with exactly 27 EU members", async () => {
    const total = await prisma.country.count();
    expect(total).toBeGreaterThanOrEqual(240);
    expect(await prisma.country.count({ where: { isEu: true } })).toBe(27);
  });

  it("AC1 re-seeding is idempotent (counts stay stable)", async () => {
    const before = await prisma.country.count();
    await syncReference(countries);
    expect(await prisma.country.count()).toBe(before);
  });

  it("AC2 GET /reference/countries returns the list with the EU flag", async () => {
    const res = await app.inject({ method: "GET", url: "/reference/countries" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("max-age");
    const { countries } = res.json();
    expect(countries.length).toBeGreaterThanOrEqual(240);
    const italy = countries.find((c: { code: string }) => c.code === "IT");
    expect(italy).toMatchObject({ code: "IT", name: "Italy", isEu: true });
  });

  it("AC2 GET /reference/countries/:code/provinces returns subdivisions; unknown → 404", async () => {
    // Served from the division tree since M54 T54.8, and written by the
    // `reference.divisions` reference data since M71 T71.4 — so this is the
    // end-to-end proof that the retirement and the install meet: the endpoint
    // that had a table behind it has a tree behind it and answers the same.
    const res = await app.inject({ method: "GET", url: "/reference/countries/IT/provinces" });
    expect(res.statusCode).toBe(200);
    const { provinces } = res.json();
    expect(provinces.length).toBeGreaterThan(0);
    expect(provinces[0].code).toMatch(/^IT-/);

    const missing = await app.inject({ method: "GET", url: "/reference/countries/ZZ/provinces" });
    expect(missing.statusCode).toBe(404);
  });

  it("AC2 a country outside the subdivision footprint is an empty list, not a 404", async () => {
    // D54.6: the province tier covers where the shop ships, and everything else
    // is an operator action. "None" and "no such country" stay distinguishable.
    const res = await app.inject({ method: "GET", url: "/reference/countries/VU/provinces" });
    expect(res.statusCode).toBe(200);
    expect(res.json().provinces).toEqual([]);
  });
});
