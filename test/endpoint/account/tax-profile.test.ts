import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectNoPii, expectValidationError } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");

interface ProfileBody {
  profile: {
    isBusiness: boolean;
    businessName: string | null;
    vatId: string | null;
    vatIdCountry: string | null;
    vatIdValid: boolean | null;
    vatIdValidatedAt: string | null;
    vatIdValidationSource: string | null;
    vatIdRegisteredName: string | null;
    vatIdConfirmed: boolean;
    taxExempt: boolean;
    exemptionReference: string | null;
    exemptionValidUntil: string | null;
    exemptionNote: string | null;
  };
}

/**
 * The customer's own tax details (M30 T30.19, #588).
 *
 * ## 🔴 A customer may DECLARE, and may not DECIDE
 *
 * This is the whole security shape of the endpoint. A business buyer supplies a
 * VAT number so a cross-border order can be reverse-charged — but supplying one
 * must not, by itself, stop the shop charging tax. Two separate mechanisms hold
 * that line and both are asserted:
 *
 * 1. `updateMyTaxProfileBodySchema` declares only `isBusiness`, `businessName`
 *    and `vatId`, with `additionalProperties: false`. `taxExempt` and the
 *    exemption certificate fields exist on the ADMIN schema one file over, so a
 *    customer naming `taxExempt` is a 400 for an unknown field (S7) rather than
 *    a silently dropped key.
 * 2. `vatIdConfirmed` is DERIVED — `record.valid && !record.unverified` — never
 *    written by this endpoint. With no registry configured a well-formed number
 *    is stored `unverified`, so it reads back `false` (S3). Confirmation is an
 *    admin action (T30.45).
 *
 * S7 is the more important of the two, and it is the one that would rot: a
 * schema that gained `additionalProperties: true` would turn a 400 into a
 * silently ignored field, and nothing else in the suite would notice.
 *
 * ## The owner sees their own number in full, and that is deliberate
 *
 * `describeCustomerTaxProfile` masks the VAT id unless `reveal` is set, and BOTH
 * of these routes pass `reveal: true` — they typed it, so hiding it from them
 * would only stop them checking it for a typo. The masking exists for the views
 * where somebody else is looking. Recorded because a reader meeting `maskVatId`
 * will otherwise assume this route should be using it.
 *
 * ## Not feature-gated, and there is no flag it could be gated on
 *
 * `/me/tax-profile` is registered without `featureGated`. That is consistent
 * rather than an omission: the feature registry has no `tax` key at all, and the
 * admin tax routes are ungated for the same reason. Checked because the sibling
 * wallet surface IS gated, and because the cart lane found a route gated on the
 * wrong flag name (#839) — so "is the gate right" was worth asking rather than
 * assuming.
 */
describe("GET /me/tax-profile/ — read my tax details", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const body = (res: { json: () => unknown }) => res.json() as ProfileBody;

  async function customer(email: string) {
    const user = await prisma.user.create({ data: { email } });
    return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  const read = (cookie: string) =>
    app.inject({ method: "GET", url: "/me/tax-profile", headers: { cookie } });

  it("S1 — a customer who has never set anything gets a complete, empty profile", async () => {
    const me = await customer("fresh@example.com");
    const res = await read(me.cookie);

    expect(res.statusCode).toBe(200);
    const { profile } = body(res);
    // Every key is present with a null or a false — never absent. A missing key
    // and a null mean different things to a form, and a form is what renders
    // this: absent would leave a checkbox in an indeterminate state.
    expect(profile).toMatchObject({
      isBusiness: false,
      businessName: null,
      vatId: null,
      vatIdConfirmed: false,
      taxExempt: false,
    });
    // Reading does not create a row — nothing to clean up for a customer who
    // never had tax details.
    expect(await prisma.customerTaxProfile.count()).toBe(0);
  });

  it("S2 — a second, different input: a customer with a saved profile reads it back", async () => {
    const me = await customer("saved@example.com");
    await app.inject({
      method: "PUT",
      url: "/me/tax-profile",
      headers: { cookie: me.cookie },
      payload: { isBusiness: true, businessName: "Acme GmbH" },
    });

    const { profile } = body(await read(me.cookie));
    expect(profile).toMatchObject({ isBusiness: true, businessName: "Acme GmbH" });
  });

  it("🔴 S3 — one customer's profile is never another's", async () => {
    const me = await customer("mine-tax@example.com");
    const them = await customer("theirs-tax@example.com");
    await app.inject({
      method: "PUT",
      url: "/me/tax-profile",
      headers: { cookie: them.cookie },
      payload: { isBusiness: true, businessName: "Their Company" },
    });

    // 🔴 The route takes no id — it reads `request.user.userId`. This asserts
    // that the session, not a parameter, is what selects the row.
    const { profile } = body(await read(me.cookie));
    expect(profile.businessName).toBeNull();
    expect(profile.isBusiness).toBe(false);
  });

  it("S4 — no credentials and a garbage token are both 401", async () => {
    expectError(await app.inject({ method: "GET", url: "/me/tax-profile" }), 401);
    expectError(await read("access_token=rubbish"), 401);
  });

  it("🔴 S5 — no credential material reaches the body", async () => {
    const me = await customer("pii-tax@example.com");
    const res = await read(me.cookie);
    expectNoPii(res.json());
    // The profile is about a business, not about an account — the user id is a
    // handle and has no reason to travel.
    expect(res.body).not.toContain(me.id);
  });
});

describe("PUT /me/tax-profile/ — declare my business and VAT number", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const body = (res: { json: () => unknown }) => res.json() as ProfileBody;

  async function customer(email: string) {
    const user = await prisma.user.create({ data: { email } });
    return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
  }

  const save = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PUT", url: "/me/tax-profile", headers: { cookie }, payload });

  it("S1 — declaring a business persists it and the read agrees", async () => {
    const me = await customer("declare@example.com");
    const res = await save(me.cookie, { isBusiness: true, businessName: "Acme GmbH" });

    expect(res.statusCode).toBe(200);
    expect(body(res).profile).toMatchObject({ isBusiness: true, businessName: "Acme GmbH" });
    await expectPersisted(
      "customerTaxProfile",
      { userId: me.id },
      { isBusiness: true, businessName: "Acme GmbH" },
    );
  });

  it("🔴 S2 — a well-formed VAT id is stored, and does NOT confirm itself", async () => {
    const me = await customer("vat@example.com");
    const res = await save(me.cookie, { isBusiness: true, vatId: "DE136695976" });

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const { profile } = body(res);
    expect(profile.vatId).toBe("DE136695976");
    expect(profile.vatIdCountry).toBe("DE");

    // 🔴 AC 5. Supplying a number must not grant reverse charge. With no
    // registry configured the number is stored UNVERIFIED, and `vatIdConfirmed`
    // is derived from `valid && !unverified` rather than written here.
    expect(profile.vatIdConfirmed, "declaring a VAT id confirmed it").toBe(false);
    expect(profile.taxExempt).toBe(false);

    // Round-trip: the unconfirmed state is what persisted, not just what was
    // reported.
    const row = await expectPersisted<{ vatId: string; taxExempt: boolean }>(
      "customerTaxProfile",
      { userId: me.id },
      { vatId: "DE136695976", taxExempt: false },
    );
    expect(row.vatId).toBe("DE136695976");
    expect(
      body(
        await app.inject({ method: "GET", url: "/me/tax-profile", headers: { cookie: me.cookie } }),
      ).profile.vatIdConfirmed,
    ).toBe(false);
  });

  it("S3 — a second, different input: clearing the VAT id wipes everything derived from it", async () => {
    const me = await customer("clear-vat@example.com");
    await save(me.cookie, { isBusiness: true, vatId: "DE136695976" });

    const res = await save(me.cookie, { vatId: null });
    expect(res.statusCode).toBe(200);
    const { profile } = body(res);
    // Not just the number — the country, the validity and the provenance go
    // with it. A stale `vatIdCountry` beside a null id would be a claim about
    // nothing.
    expect(profile).toMatchObject({
      vatId: null,
      vatIdCountry: null,
      vatIdValid: null,
      vatIdValidationSource: null,
      vatIdConfirmed: false,
    });
    await expectPersisted(
      "customerTaxProfile",
      { userId: me.id },
      { vatId: null, vatIdCountry: null },
    );
  });

  it("S4 — a malformed VAT id is a 422 and nothing is stored", async () => {
    const me = await customer("badvat@example.com");
    const res = await save(me.cookie, { isBusiness: true, vatId: "!!!not-a-vat-number!!!" });

    // 422, not 400: the field is well-typed and its VALUE is wrong, which is
    // the distinction the two codes carry in this API.
    expectError(res, 422);
    expect(await prisma.customerTaxProfile.count({ where: { vatId: { not: null } } })).toBe(0);
  });

  it("S5 — a partial update leaves the fields it does not name alone", async () => {
    const me = await customer("partial@example.com");
    await save(me.cookie, { isBusiness: true, businessName: "Acme GmbH", vatId: "DE136695976" });

    const res = await save(me.cookie, { businessName: "Acme Holdings GmbH" });
    expect(res.statusCode).toBe(200);
    const { profile } = body(res);
    // The VAT id survives a call that only renamed the company. Every field
    // here is written only when the key is present, and a client that PUT a
    // partial body must not lose the rest.
    expect(profile.vatId).toBe("DE136695976");
    expect(profile.isBusiness).toBe(true);
    expect(profile.businessName).toBe("Acme Holdings GmbH");
  });

  it("S6 — a business name that is too long, and a wrongly-typed flag, are 400", async () => {
    const me = await customer("longname@example.com");
    expectValidationError(await save(me.cookie, { businessName: "x".repeat(201) }), "businessName");
    expectValidationError(await save(me.cookie, { isBusiness: "yes" }), "isBusiness");
    expect(await prisma.customerTaxProfile.count()).toBe(0);
  });

  it("🔴 S7 — a customer cannot exempt themselves, and the refusal is loud", async () => {
    const me = await customer("selfexempt@example.com");

    for (const forbidden of [
      { taxExempt: true },
      { exemptionReference: "CERT-1" },
      { exemptionValidUntil: "2030-01-01" },
      { exemptionNote: "trust me" },
    ]) {
      const res = await save(me.cookie, { isBusiness: true, ...forbidden });
      // 🔴 400 for an UNKNOWN FIELD, not a silently dropped key. The customer
      // schema simply does not declare these; they live on the admin schema.
      // If this ever became `additionalProperties: true` the field would be
      // ignored quietly and this is the only thing that would notice.
      expectValidationError(res, Object.keys(forbidden)[0]!);
    }

    // Nothing was written by any of the four refusals.
    expect(await prisma.customerTaxProfile.count({ where: { taxExempt: true } })).toBe(0);
  });

  it("S8 — no credentials and a garbage token are both 401, and write nothing", async () => {
    expectError(
      await app.inject({
        method: "PUT",
        url: "/me/tax-profile",
        payload: { isBusiness: true },
      }),
      401,
    );
    expectError(await save("access_token=rubbish", { isBusiness: true }), 401);
    expect(await prisma.customerTaxProfile.count()).toBe(0);
  });

  it("🔴 S9 — one customer's update cannot reach another customer's profile", async () => {
    const me = await customer("writer@example.com");
    const them = await customer("victim@example.com");
    await save(them.cookie, { isBusiness: true, businessName: "Their Company" });

    await save(me.cookie, { isBusiness: true, businessName: "My Company" });

    // 🔴 Two rows, each with its own owner. The route takes no id, so the only
    // way these could collide is if the session were not what selected the row.
    await expectPersisted("customerTaxProfile", { userId: me.id }, { businessName: "My Company" });
    await expectPersisted(
      "customerTaxProfile",
      { userId: them.id },
      { businessName: "Their Company" },
    );
    expect(await prisma.customerTaxProfile.count()).toBe(2);
  });
});
