import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * 🔴 `GET /reference/countries/{code}/provinces` answers the same thing,
 * whatever is behind it (M54 T54.8 AC 1).
 *
 * ## Why this file exists before the change it protects
 *
 * T54.8 retires the `Province` table and serves this endpoint from the division
 * tree instead. A test written afterwards can only say "it works now"; written
 * first, run green against `provinces` and run again against the tree, it says
 * **it works the same** — which is the only claim that matters to a client that
 * has been calling this since M2.
 *
 * The fixture wrote BOTH stores while both existed — deliberately, so the file
 * was a statement about the RESPONSE rather than about the storage, and could
 * run green on either side of the repoint. It ran 7/7 against `provinces`,
 * then 7/7 against the tree with the reader repointed and the table still
 * there. The `provinces` half was removed only in the commit that dropped the
 * table.
 *
 * The assertions are the shape and the contract — the key, the fields, the
 * ordering, the 404, the empty array. The rows are the fixture's own, never the
 * seed's, so this is not a test of a dataset.
 */
const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await prisma.country.createMany({
    data: [
      { code: "IT", name: "Italy", isEu: true },
      { code: "VA", name: "Holy See", isEu: false },
    ],
  });
  await seedSubdivisions();
});

/**
 * Two subdivisions of Italy, written into both stores, deliberately out of
 * alphabetical order — the endpoint's ordering is part of its contract.
 */
async function seedSubdivisions() {
  const country = await prisma.division.create({
    data: { name: "Italy", level: "COUNTRY", countryCode: "IT", path: "/", depth: 0 },
  });
  await prisma.division.createMany({
    data: [
      {
        name: "Roma",
        level: "PROVINCE",
        parentId: country.id,
        path: `/${country.id}/`,
        depth: 1,
        isoCode: "IT-RM",
      },
      {
        name: "Aosta",
        level: "PROVINCE",
        parentId: country.id,
        path: `/${country.id}/`,
        depth: 1,
        isoCode: "IT-AO",
      },
    ],
  });
  // A city under a province. The endpoint must answer with PROVINCES, not with
  // everything inside the country — a distinction the old single-level table
  // could not have got wrong, and the new reader can.
  const roma = await prisma.division.findFirstOrThrow({ where: { name: "Roma" } });
  await prisma.division.create({
    data: {
      name: "Fiumicino",
      level: "CITY",
      parentId: roma.id,
      path: `${roma.path}${roma.id}/`,
      depth: 2,
    },
  });
}

const get = (code: string) =>
  app.inject({ method: "GET", url: `/reference/countries/${code}/provinces` });

describe("GET /reference/countries/{code}/provinces — the same answer, whatever is behind it (M54 T54.8)", () => {
  it("AC1 — the key, the fields and nothing else", async () => {
    const res = await get("IT");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body)).toEqual(["provinces"]);
    expect(body.provinces.length).toBeGreaterThan(0);
    for (const province of body.provinces) {
      // Exactly three fields. A tree row carries a path, a depth, coordinates and
      // a parent, and none of them may leak into a contract that never had them.
      // `id` was added for the division packs: the `divisionId` an address
      // stores, and the parent `/reference/divisions` lists a province's cities by.
      expect(Object.keys(province).sort()).toEqual(["code", "id", "name"]);
      expect(typeof province.id).toBe("string");
      expect(typeof province.code).toBe("string");
      expect(typeof province.name).toBe("string");
    }
  });

  it("AC1 — ordered by name, which is part of the contract", async () => {
    const names = (await get("IT")).json().provinces.map((p: { name: string }) => p.name);
    expect(names).toEqual(["Aosta", "Roma"]);
  });

  it("AC1 — the ISO 3166-2 codes survive", async () => {
    const codes = (await get("IT")).json().provinces.map((p: { code: string }) => p.code);
    expect([...codes].sort()).toEqual(["IT-AO", "IT-RM"]);
  });

  it("AC1 — the country code is case-insensitive, as it always was", async () => {
    expect((await get("it")).json()).toEqual((await get("IT")).json());
  });

  it("AC1 — a country with no subdivisions is an empty array, not a 404", async () => {
    const res = await get("VA");
    expect(res.statusCode).toBe(200);
    expect(res.json().provinces).toEqual([]);
  });

  it("AC1 — an unknown country is still a 404", async () => {
    expect((await get("ZZ")).statusCode).toBe(404);
  });

  it("AC1 — only PROVINCES, never everything inside the country", async () => {
    const names = (await get("IT")).json().provinces.map((p: { name: string }) => p.name);
    expect(names).not.toContain("Fiumicino");
    expect(names).not.toContain("Italy");
  });
});
