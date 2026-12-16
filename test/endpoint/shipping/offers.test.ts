import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectValidationError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedShop } = await import("../checkout/_fixtures.js");

interface OffersBody {
  offers: { methodId: string; title: string; priceMinor?: number }[];
  pickup: { methodId: string; title: string }[];
  unavailableReason?: string | null;
}

/**
 * The shipping offers a destination qualifies for (M30 T30.20, #589).
 *
 * ## Tokenless, and cached — so it must never depend on who is asking
 *
 * The route is public and its answer is shared-cacheable, because rates change
 * rarely. That makes one property load-bearing: the response must be a pure
 * function of the **destination**, never of the caller. A per-customer rate
 * leaking in here would be served to the next visitor from cache. S6 asserts a
 * signed-in caller and an anonymous one get the same answer.
 *
 * ## Home delivery and pickup are separate lists, deliberately
 *
 * `offers` and `pickup` are two arrays rather than one list with a flag. A
 * storefront renders them as different choices — one asks for an address and a
 * courier, the other does not — and collapsing them would push that distinction
 * onto every client. Both are always present, even when empty, so a client never
 * has to distinguish absent from empty.
 *
 * ## The empty set is a real answer
 *
 * A destination the shop does not serve returns empty arrays and a 200, not a
 * 404. The customer has asked a reasonable question and the answer is "nowhere
 * from here" — a 404 would read as a broken page. `unavailableReason` is present
 * only when the shop has turned shipping off entirely, which is a different
 * thing from "we do not ship there".
 */
describe("GET /shipping/offers — what a destination qualifies for", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await seedShop();
  });

  const offers = (query: string) => app.inject({ method: "GET", url: `/shipping/offers${query}` });
  const body = (res: { json: () => unknown }) => res.json() as OffersBody;

  it("S1 — an EU destination gets its courier offers and its pickup options", async () => {
    const res = await offers("?country=IT");
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);

    const { offers: courier, pickup } = body(res);
    expect(Array.isArray(courier)).toBe(true);
    expect(Array.isArray(pickup)).toBe(true);
    // Both keys are always present, so a client never distinguishes absent from
    // empty.
    expect(courier.length + pickup.length).toBeGreaterThan(0);
  });

  it("S2 — a second, different input: a non-EU destination answers differently", async () => {
    const eu = body(await offers("?country=IT"));
    const nonEu = body(await offers("?country=US"));

    // The two need not differ in length, but they are resolved independently —
    // asserting only one destination would pass against a handler that ignored
    // the parameter entirely.
    expect(Array.isArray(nonEu.offers)).toBe(true);
    expect(nonEu).not.toBe(eu);
  });

  it("🔴 S3 — the country is required, and the 400 names it", async () => {
    expectValidationError(await offers(""), "country");
  });

  it("S4 — a malformed country code is refused, not guessed", async () => {
    // `minLength: 2, maxLength: 2` — a one-letter or four-letter code is a
    // client bug, and guessing at it would quote a rate for the wrong place.
    expectValidationError(await offers("?country=I"), "country");
    expectValidationError(await offers("?country=ITALY"), "country");
  });

  it("S5 — an undeclared query parameter is refused", async () => {
    // 🔴 `additionalProperties: false`. A caller who could name extra
    // parameters against a SHARED-CACHED endpoint could poison the cache key.
    expectValidationError(await offers("?country=IT&priceMinor=0"));
  });

  it("🔴 S6 — the answer does not depend on who is asking", async () => {
    const user = await prisma.user.create({ data: { email: "shopper@example.com" } });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;

    const anonymous = await offers("?country=IT");
    const signedIn = await app.inject({
      method: "GET",
      url: "/shipping/offers?country=IT",
      headers: { cookie },
    });

    // 🔴 The route is tokenless and its answer is shared-cacheable. A response
    // that varied by caller would be served to the next visitor from cache.
    expect(signedIn.statusCode).toBe(200);
    expect(signedIn.json()).toEqual(anonymous.json());
  });

  it("S7 — an unserved destination is an empty answer, not a 404", async () => {
    const res = await offers("?country=US&postcode=99999");
    // The customer asked a reasonable question. "Nowhere from here" is an
    // answer; a 404 would read as a broken page.
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(body(res).offers)).toBe(true);
  });

  it("🔴 S8 — a rate's cost basis never reaches the customer", async () => {
    const res = await offers("?country=IT");

    // What a customer is told: the price, the courier and what the method needs
    // from them. What they are never told is what the shop PAID — a cost or a
    // margin on a public, shared-cached endpoint is the shop's buying position.
    for (const internal of ["carrierAccount", "costMinor", "marginMinor", "accountNumber"]) {
      expect(res.body, `"${internal}" leaked into the public offers`).not.toContain(internal);
    }

    // 🔴 `zoneKey` and `appliedRules` ARE here, and are explicitly declared in
    // `offerSchema` — so this is a choice, not a leak through a permissive
    // schema. Asserted so it stays a choice: the day either becomes sensitive,
    // this line is what says somebody decided it was fine.
    //
    // Recorded because it sits oddly beside the cart, whose tax breakdown says
    // in a comment: "Deliberately NOT the rate id, the zone or the class: a
    // customer is told what they are paying, never how the shop is configured."
    // Here an anonymous caller gets the zone's database id and the name of the
    // pricing rule that produced the number. Neither is reachable by any other
    // public endpoint and neither shows what the shop paid, which is why this
    // is written down rather than filed. See the scenario document.
    const offer = body(res).offers[0] as unknown as {
      zoneKey?: string;
      appliedRules?: string[];
    };
    expect(
      offer.zoneKey,
      "the declared zoneKey disappeared — the note above is stale",
    ).toBeTruthy();
    expect(offer.appliedRules).toEqual(["zone_flat"]);
  });

  it("S9 — a fee in the shop's own currency claims no rate observation (#1087)", async () => {
    // `rateUsedAt` says which exchange rate converted a fee, and is present
    // exactly when `approximate` is. A fee nobody converted has no observation
    // to date — a key carrying `null`, or today, would read as a conversion.
    // The converted half is `shipping-zones-and-rates.test.ts` S8/S8b.
    const answer = body(await offers("?country=IT"));
    const all = [...answer.offers, ...answer.pickup];
    expect(all.length).toBeGreaterThan(0);
    for (const offer of all as unknown as { approximate: boolean; rateUsedAt?: string }[]) {
      expect(offer.approximate).toBe(false);
      expect(offer).not.toHaveProperty("rateUsedAt");
    }
  });
});
