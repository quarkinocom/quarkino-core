import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — GET /reference/countries (M30 T30.8).
 * Scenarios: docs/endpoints/scenarios/reference/GET_reference_countries.md
 *
 * The HTTP contract only. `test/integration/reference.test.ts` owns the SEED
 * invariants — that the data loads, that re-seeding is idempotent — and those
 * are properly integration concerns; duplicating them here would give two places
 * that disagree the day the seed changes.
 *
 * 🔴 `isEu` is the field worth caring about. It drives the EU-free-shipping rule,
 * so a wrong flag is a shipping charge that should not have been made. It is also
 * why `country-state-city` (GPL-3.0) was dropped for a permissive source in #711:
 * the data behind this list had a licensing problem the list gave no hint of.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { countries } = await import("../../../src/services/reference/reference-data.js");
const { syncReference } = await import("../../helpers/reference.js");

interface Country {
  code: string;
  name: string;
  region: string | null;
  isEu: boolean;
}

describe("GET /reference/countries — the list a dropdown renders (T30.8)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    // The endpoint serves seeded reference data, so the seed IS the fixture.
    // Without this the list is empty and every per-row assertion below passes
    // vacuously — which is exactly what the first run did, caught by S1's
    // length check rather than by anything about the rows.
    await resetDatabase();
    await syncReference(countries);
  });
  afterAll(async () => app.close());

  async function list(): Promise<{ res: Awaited<ReturnType<typeof app.inject>>; rows: Country[] }> {
    const res = await app.inject({ method: "GET", url: "/reference/countries" });
    return { res, rows: (res.json() as { countries: Country[] }).countries };
  }

  it("S1 200 — a guest gets the whole list, each row closed to four fields", async () => {
    const { res, rows } = await list();
    expect(res.statusCode).toBe(200);
    // Non-vacuity: an empty list would satisfy every per-row assertion below.
    expect(rows.length).toBeGreaterThan(200);
    for (const row of rows.slice(0, 25)) {
      expect(Object.keys(row).sort()).toEqual(["code", "isEu", "name", "region"]);
      expect(typeof row.isEu).toBe("boolean");
    }
  });

  it("🔴 S2 — exactly 27 EU members, because the flag is a shipping charge", async () => {
    const { rows } = await list();
    // Pinned, not "greater than zero". A rule that charges or does not charge for
    // shipping is only as right as this count; a bad import that flags every
    // European country, or none, passes any looser assertion.
    expect(rows.filter((c) => c.isEu).length).toBe(27);
    // And the flag is on the right rows — a count can be reached by the wrong 27.
    const eu = new Set(rows.filter((c) => c.isEu).map((c) => c.code));
    for (const member of ["IT", "DE", "FR", "ES", "NL"]) expect(eu.has(member)).toBe(true);
    // The UK left in 2020, and Switzerland and Norway were never in.
    for (const outside of ["GB", "CH", "NO", "US"]) expect(eu.has(outside)).toBe(false);
  });

  it("S3 200 — ordered by name, which is what a dropdown renders", async () => {
    const { rows } = await list();
    const names = rows.map((c) => c.name);

    // 🔴 Asserted over the ASCII-only names, NOT with `localeCompare`.
    //
    // The order comes from Postgres (`orderBy: { name: "asc" }`) in the
    // database's collation; `localeCompare` is ICU's. The two legitimately
    // disagree about accents and punctuation — "Åland", "Côte d'Ivoire" — so a
    // JS re-sort fails on a list that is correctly ordered, which is what the
    // first version of this did. Pinning the collation would be testing
    // Postgres's configuration rather than this endpoint's contract.
    //
    // The contract is that the list arrives sorted rather than in insertion or
    // physical order, and the ASCII subset shows that unambiguously.
    const plain = names.filter((n) => /^[A-Za-z ]+$/.test(n));
    expect(plain.length, "no plain-ASCII names — this assertion would be vacuous").toBeGreaterThan(
      100,
    );
    for (let i = 1; i < plain.length; i += 1) {
      expect(
        plain[i]!.toLowerCase() >= plain[i - 1]!.toLowerCase(),
        `${plain[i - 1]} came before ${plain[i]}`,
      ).toBe(true);
    }
  });

  it("S4 — long-cached, because reference data changes about once a decade", async () => {
    const { res } = await list();
    expect(res.headers["cache-control"]).toContain("max-age=86400");
  });
});
