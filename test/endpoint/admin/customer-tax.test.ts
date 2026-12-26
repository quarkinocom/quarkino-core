import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

// Every queue, not just the ones this file expects to fire: an unmocked queue
// is a real BullMQ connection, and the hook that opens it hangs rather than
// failing.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { snapshotDatabase, snapshotDiff } = await import("../../helpers/db-snapshot.js");
const { expectError, expectValidationError, expectNoInternalAnnotations } =
  await import("../../helpers/contract.js");
const { shippingFixture } = await import("../../fixtures/shipping.js");
const { saveCustomerTaxProfile } =
  await import("../../../src/services/commerce/tax/customer-tax.service.js");
const { bustSaleRules } = await import("../../../src/services/commerce/sale-rules/resolve.js");

/**
 * Customer tax profiles and VAT id confirmation (T30.45).
 *
 * ## What the four endpoints really are
 *
 * Three of them read and write a row. The fourth — `vat-id/confirm` — decides
 * whether a cross-border B2B sale is taxed, because with no registry provider
 * configured (this instance's default, and the suite's) every VAT id is
 * `source: "format"`, and `isConfirmedVatId` refuses every one of those. So the
 * manual confirmation is the ONLY route by which any sale becomes a reverse
 * charge at all.
 *
 * 🔴 THE GUARD IS NOT THE ONE THE CODE SAYS IT IS.
 *
 * `customer-tax.routes.ts` opens with "A buyer's tax status (M29 T29.8), behind
 * `orders:manage`", and the controller repeats it. Every guard in the file is a
 * `users.*` permission, which expands from `users:manage`
 * (`{ resources: ["users", "roles"], actions: MANAGE }`). `orders:manage` is
 * `{ resources: ["orders"], readOnlyResources: ["order_workflow", "inventory"] }`
 * and never reaches `users`.
 *
 * So both directions are wrong relative to the stated design: the order desk is
 * refused, and a user administrator with no tax or order grant reads every
 * customer's VAT id in full and can zero-rate their sales. Unlike the
 * route-permission coarseness catalogued in #956, this pair IS visible to an
 * actor-driven test, because the two capabilities are genuinely separable —
 * which is why the assertions below use `asAdminWithCapability` rather than a
 * system role.
 *
 * The existing test in `tax-place-of-supply.test.ts` named "is closed to an
 * admin without orders:manage" uses an EDITOR, who lacks `users:manage` too, so
 * it passes without establishing the boundary its name claims.
 *
 * 🔴 AND THE GUEST SENTINEL, WHICH IS NOT DECORATION.
 *
 * A probe helper whose actor parameter defaulted to the admin cookie once made
 * nine endpoints appear to answer a guest with 200. `GUEST` is a symbol so that
 * "no credentials" cannot be spelled the same way as "unspecified".
 */

const GUEST = Symbol("guest");
type Who = string | typeof GUEST;

const IT_VAT = "IT00000010215";
const DE_VAT = "DE111111176";
const AT = new Date("2026-06-01T00:00:00.000Z");

let app: FastifyInstance;
let adminCookie: string;
let customerId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  adminCookie = (await asAdmin(app)).cookie;
  customerId = (await asUser(app, { email: "buyer@example.test" })).user.id;
});

function request(method: string, url: string, payload?: unknown, who: Who = "") {
  const cookie = who === GUEST ? undefined : who === "" ? adminCookie : (who as string);
  return app.inject({
    method: method as "GET",
    url,
    ...(cookie === undefined ? {} : { headers: { cookie } }),
    ...(payload === undefined ? {} : { payload }),
  } as never);
}

const profileUrl = (id = customerId) => `/admin/tax/customers/${id}/tax-profile`;
const confirmUrl = (id = customerId) => `/admin/tax/customers/${id}/vat-id/confirm`;

// --- POST /admin/tax/vat-id/validate ----------------------------------------

describe("POST /admin/tax/vat-id/validate — format-checking a VAT number", () => {
  const validate = (payload: unknown, who: Who = "") =>
    request("POST", "/admin/tax/vat-id/validate", payload, who);

  it("normalises an id written with spaces and punctuation", async () => {
    const res = await validate({ vatId: " it 000-000.102 15" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ vatId: IT_VAT, countryCode: "IT", valid: true });
  });

  it("🔴 a well-formed id is NOT a confirmed one", async () => {
    // The whole fail-closed design lives in this gap. `valid` is the checksum,
    // `confirmed` is `valid && !unverified && source !== "format"`, and only
    // `confirmed` grants a reverse charge. An implementation that collapsed the
    // two would zero-rate sales on ids nobody checked, and the SELLER carries
    // that tax.
    const body = (await validate({ vatId: IT_VAT })).json();
    expect(body.valid, "a well-formed id is valid").toBe(true);
    expect(
      body.confirmed,
      "no registry answered, so nothing was confirmed — this must not grant a reverse charge",
    ).toBe(false);
    expect(body.unverified).toBe(true);
  });

  it("names the reason a malformed id was refused", async () => {
    const body = (await validate({ vatId: "IT00000010216" })).json();
    expect(body).toMatchObject({ valid: false, reason: "bad_checksum" });
  });

  it("refuses an id whose prefix is not a VAT country", async () => {
    expect((await validate({ vatId: "ZZ123456789" })).json().valid).toBe(false);
  });

  it("refuses Persian digits rather than accepting or crashing on them", async () => {
    const res = await validate({ vatId: "IT۰۰۰۰۰۰۰۱۰۲۱۵" });
    expect(res.statusCode).toBe(200);
    expect(res.json().valid).toBe(false);
  });

  it("400s when vatId is absent — the schema refuses it before the service", async () => {
    expectValidationError(await validate({}));
  });

  it("🔴 writes nothing, with or without `force` — the POST is a question (#1067)", async () => {
    // Not effect-free the way a preview is: `validateVatId` memoises a
    // confirmation in a process-local Map and may call a registry, and `force`
    // skips the memo. The claim worth pinning is therefore "no ROW", on every
    // table — an audit entry or a cached confirmation written here would make
    // "check this number" a write nobody asked for. A whole-database snapshot
    // rather than a count of the tax-profile table, because the table a stray
    // write lands in is the one nobody thought to count.
    const before = await snapshotDatabase();
    expect((await validate({ vatId: IT_VAT })).statusCode).toBe(200);
    expect((await validate({ vatId: IT_VAT, force: true })).statusCode).toBe(200);
    expect((await validate({ vatId: "IT00000010216" })).statusCode).toBe(200);
    expect(snapshotDiff(before, await snapshotDatabase())).toEqual([]);
  });

  it("400s on an id past the schema's bound", async () => {
    expectValidationError(await validate({ vatId: "IT".padEnd(200, "0") }));
  });

  it("🔴 403 for an admin holding orders:manage — the capability the file names", async () => {
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    expectError(await validate({ vatId: IT_VAT }, cookie), 403);
  });

  it("401 without a cookie", async () => {
    expectError(await validate({ vatId: IT_VAT }, GUEST), 401);
  });
});

// --- GET /admin/tax/customers/{userId}/tax-profile ---------------------------

describe("GET /admin/tax/customers/{userId}/tax-profile — reading a buyer's tax status", () => {
  it("returns an empty profile rather than 404 for a customer who has none", async () => {
    const res = await request("GET", profileUrl());
    expect(res.statusCode).toBe(200);
    expect(res.json().profile).toMatchObject({ isBusiness: false, vatId: null });
  });

  it("returns a stored profile", async () => {
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
    const { profile } = (await request("GET", profileUrl())).json();
    expect(profile).toMatchObject({ isBusiness: true, vatIdCountry: "DE" });
  });

  it("MASKS the VAT id for an admin who may not vouch for it (#964)", async () => {
    // `describeCustomerTaxProfile(profile, { reveal })` masks when `reveal` is
    // false, and until this wave all five call sites in src/ passed `true` — so
    // the masked projection was unreachable and `maskVatId` reached only the
    // audit metadata. The service described a control that did not exist.
    //
    // It has a caller now, and it is the honest split: whoever may VOUCH for a
    // number may read it, because vouching is a statement about the digits.
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
    const clerk = await asAdminWithCapability(app, ["users:manage"]);

    const { profile } = (await request("GET", profileUrl(), undefined, clerk.cookie)).json();
    expect(profile.vatId).not.toBe(DE_VAT);
    expect(profile.vatId, "the masked branch is reachable at last").toContain("•");
    // Masked, not withheld: the clerk still sees THAT there is a number, which
    // is what lets them administer the account without reading it.
    expect(profile.vatIdCountry).toBe("DE");
  });

  it("reveals it in full to an admin who may vouch for it (#964)", async () => {
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
    const voucher = await asAdminWithCapability(app, ["users:manage", "tax_confirm:manage"]);

    const { profile } = (await request("GET", profileUrl(), undefined, voucher.cookie)).json();
    expect(profile.vatId).toBe(DE_VAT);
  });

  it("403 for orders:manage, 200 for users:manage — the boundary, both ways (#964)", async () => {
    // The READ stays with `users.*`, and three docblocks that said otherwise
    // are corrected rather than the code. Reading a customer's tax status is
    // customer administration; what was carved out of it is the confirmation,
    // which is the only act on this surface that decides money.
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
    const desk = await asAdminWithCapability(app, ["orders:manage"]);
    const registry = await asAdminWithCapability(app, ["users:manage"]);

    expectError(await request("GET", profileUrl(), undefined, desk.cookie), 403);

    const allowed = await request("GET", profileUrl(), undefined, registry.cookie);
    expect(
      allowed.statusCode,
      "administering user accounts is what opens a customer's tax details",
    ).toBe(200);
  });

  it("404s for a user id that does not exist", async () => {
    expectError(await request("GET", profileUrl("does-not-exist")), 404);
  });

  it("404s for a soft-deleted user", async () => {
    await prisma.user.update({ where: { id: customerId }, data: { deletedAt: new Date() } });
    expectError(await request("GET", profileUrl()), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", profileUrl(), undefined, GUEST), 401);
  });

  it("carries no internal annotations", async () => {
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
    expectNoInternalAnnotations((await request("GET", profileUrl())).json());
  });
});

// --- PUT /admin/tax/customers/{userId}/tax-profile ---------------------------

describe("PUT /admin/tax/customers/{userId}/tax-profile — writing a buyer's tax status", () => {
  it("🔴 F-490 403 — setting an exemption needs the tax capability, not users:manage alone", async () => {
    const clerk = await asAdminWithCapability(app, ["users:manage"]);
    const refused = await request(
      "PUT",
      profileUrl(),
      { taxExempt: true, exemptionReference: "EX-9" },
      clerk.cookie,
    );
    expectError(refused, 403);
    const { profile } = (await request("GET", profileUrl())).json();
    expect(profile.taxExempt, "nothing was written").toBe(false);

    // The same clerk can still write what is theirs to write: the business details.
    const fine = await request("PUT", profileUrl(), { isBusiness: true }, clerk.cookie);
    expect(fine.statusCode).toBe(200);

    const voucher = await asAdminWithCapability(app, ["users:manage", "tax_confirm:manage"]);
    const allowed = await request(
      "PUT",
      profileUrl(),
      { taxExempt: true, exemptionReference: "EX-9" },
      voucher.cookie,
    );
    expect(allowed.statusCode).toBe(200);
  });

  it("🔴 a whole form with the exemption unchanged is the clerk's to save; one change of it is not", async () => {
    const exemption = {
      taxExempt: true,
      exemptionReference: "EX-9",
      exemptionValidUntil: "2027-01-01T00:00:00.000Z",
      exemptionNote: null,
    };
    expect((await request("PUT", profileUrl(), exemption)).statusCode).toBe(200);
    const clerk = await asAdminWithCapability(app, ["users:manage"]);
    const form = { ...exemption, isBusiness: true, businessName: "Example GmbH" };
    const saved = await request("PUT", profileUrl(), form, clerk.cookie);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().profile).toMatchObject({ businessName: "Example GmbH", taxExempt: true });

    for (const change of [
      { taxExempt: false },
      { exemptionReference: "EX-10" },
      { exemptionValidUntil: "2028-01-01T00:00:00.000Z" },
      { exemptionValidUntil: null },
      { exemptionNote: "seen" },
    ]) {
      const res = await request("PUT", profileUrl(), { ...form, ...change }, clerk.cookie);
      expect(expectError(res, 403).key).toBe("tax.exemption_needs_confirm_capability");
    }
  });

  it("writes business details and reads them back", async () => {
    const res = await request("PUT", profileUrl(), {
      isBusiness: true,
      businessName: "Müller GmbH",
      vatId: DE_VAT,
    });
    expect(res.statusCode).toBe(200);
    const { profile } = (await request("GET", profileUrl())).json();
    expect(profile).toMatchObject({ isBusiness: true, businessName: "Müller GmbH" });
    expect(profile.vatId).toBe(DE_VAT);
  });

  it("writes an exemption certificate, which the customer's own route cannot", async () => {
    const res = await request("PUT", profileUrl(), {
      taxExempt: true,
      exemptionReference: "EX-9",
      exemptionValidUntil: "2027-01-01T00:00:00.000Z",
    });
    expect(res.statusCode).toBe(200);
    const { profile } = (await request("GET", profileUrl())).json();
    expect(profile).toMatchObject({ taxExempt: true, exemptionReference: "EX-9" });
  });

  // 🔴 Two refusals that are not the same refusal. The body schema is strict, so
  // a missing or undeclared key is a 400 `REQUEST_VALIDATION` from ajv before
  // the handler runs; an exemption with no reference, and an expiry that will
  // not parse, are 422 from the service and the controller. Both mean "the
  // request was wrong" and only one is a statement about tax — a test that
  // accepted either status for both would not notice the day a service rule
  // became a schema rule and stopped carrying its own message key.
  it("422s on an exemption with no certificate reference", async () => {
    expectError(await request("PUT", profileUrl(), { taxExempt: true }), 422);
  });

  it("🔴 422s on an exemption whose reference the SAME request clears (#831)", async () => {
    // The stored reference used to satisfy this guard for a request that was
    // about to remove it: `??` fell back on the stored value, so the write went
    // through and left a tax-exempt profile with no certificate — the state the
    // guard exists to forbid, reached with a 200.
    const written = await request("PUT", profileUrl(), {
      taxExempt: true,
      exemptionReference: "EX-9",
    });
    expect(written.statusCode).toBe(200);

    expectError(
      await request("PUT", profileUrl(), { taxExempt: true, exemptionReference: null }),
      422,
    );
    const { profile } = (await request("GET", profileUrl())).json();
    expect(profile, "the refused request must leave the certificate alone").toMatchObject({
      taxExempt: true,
      exemptionReference: "EX-9",
    });
  });

  it("🔴 422s on clearing the reference alone, while the row is still exempt (#831)", async () => {
    // The same hole from the other side: the old guard read `input.taxExempt`,
    // so a request that named only the reference never reached it and the flag
    // stayed true with nothing behind it. The question is what the request
    // LEAVES BEHIND, not which half of it was typed.
    await request("PUT", profileUrl(), { taxExempt: true, exemptionReference: "EX-9" });
    expectError(await request("PUT", profileUrl(), { exemptionReference: null }), 422);
    const { profile } = (await request("GET", profileUrl())).json();
    expect(profile).toMatchObject({ taxExempt: true, exemptionReference: "EX-9" });
  });

  it("200 — the reference can be cleared together with the exemption itself (#831)", async () => {
    // …and the same null is honoured when the resulting profile no longer
    // claims an exemption. A guard that refused this too would have replaced
    // one unexpressible request with another.
    await request("PUT", profileUrl(), { taxExempt: true, exemptionReference: "EX-9" });
    const res = await request("PUT", profileUrl(), {
      taxExempt: false,
      exemptionReference: null,
    });
    expect(res.statusCode).toBe(200);
    const { profile } = (await request("GET", profileUrl())).json();
    expect(profile).toMatchObject({ taxExempt: false, exemptionReference: null });
  });

  it("422s on an unparseable expiry", async () => {
    expectError(
      await request("PUT", profileUrl(), {
        taxExempt: true,
        exemptionReference: "EX-9",
        exemptionValidUntil: "the first of never",
      }),
      422,
    );
  });

  it("400s on an undeclared property — the body schema is strict", async () => {
    expectValidationError(await request("PUT", profileUrl(), { taxExempt: true, sneak: 1 }));
  });

  it("🔴 audits the write with the id MASKED, and never in full", async () => {
    await request("PUT", profileUrl(), { isBusiness: true, vatId: DE_VAT });
    const entry = await prisma.auditLog.findFirstOrThrow({
      where: { action: "customer_tax_profile.write" },
    });
    const recorded = JSON.stringify(entry.metadata);
    // Match the SHAPE, not a literal: a hardcoded mask goes inert the day the
    // masking format changes, and an inert assertion reads as a passing one.
    expect(recorded).not.toContain(DE_VAT);
    expect(recorded).toContain("DE");
  });

  it("404s for a user who does not exist, and writes nothing", async () => {
    const before = await prisma.customerTaxProfile.count();
    expectError(await request("PUT", profileUrl("nope"), { isBusiness: true }), 404);
    expect(await prisma.customerTaxProfile.count()).toBe(before);
  });

  it("🔴 403 for an admin holding orders:manage", async () => {
    const { cookie } = await asAdminWithCapability(app, ["orders:manage"]);
    expectError(await request("PUT", profileUrl(), { isBusiness: true }, cookie), 403);
  });

  it("401 without a cookie", async () => {
    expectError(await request("PUT", profileUrl(), { isBusiness: true }, GUEST), 401);
  });
});

// --- POST /admin/tax/customers/{userId}/vat-id/confirm -----------------------

describe("POST /admin/tax/customers/{userId}/vat-id/confirm — vouching for a VAT number", () => {
  it("records the confirmation and the profile reads back as manual", async () => {
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
    const res = await request("POST", confirmUrl(), { valid: true, note: "Checked by phone" });
    expect(res.statusCode).toBe(200);
    const { profile } = (await request("GET", profileUrl())).json();
    expect(profile).toMatchObject({ vatIdValidationSource: "manual", vatIdConfirmed: true });
  });

  it("🔴 F-146: the note is the operator's own, and never the registered name", async () => {
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
    const res = await request("POST", confirmUrl(), { valid: true, note: "Checked by phone" });
    expect(res.json().profile).toMatchObject({
      vatIdRegisteredName: null,
      vatIdConfirmationNote: "Checked by phone",
    });
    // The customer reads their own profile, and not what was written about them.
    const mine = await app.inject({
      method: "GET",
      url: "/me/tax-profile",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: customerId })}` },
    });
    expect(mine.statusCode).toBe(200);
    expect(mine.body).not.toContain("Checked by phone");

    // Another number was not checked by that phone call.
    await saveCustomerTaxProfile(customerId, { vatId: "IT00743110157" }, { at: AT });
    const { profile } = (await request("GET", profileUrl())).json();
    expect(profile.vatIdConfirmationNote).toBeNull();
  });

  it("records a refusal without confirming anything", async () => {
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
    await request("POST", confirmUrl(), { valid: false });
    expect((await request("GET", profileUrl())).json().profile.vatIdConfirmed).toBe(false);
  });

  it("refuses to vouch for a customer who has no id at all", async () => {
    // Predicted 200-and-no-op; the service is stricter and says so with a 422.
    // Asserting what it does: a confirmation of nothing is a request about a
    // number that does not exist, and answering 200 would let a panel report
    // "confirmed" over an empty field.
    expectError(await request("POST", confirmUrl(), { valid: true }), 422);
    const { profile } = (await request("GET", profileUrl())).json();
    expect(profile.vatId).toBeNull();
    expect(profile.vatIdConfirmed).toBe(false);
  });

  it("🔴 audits under its own action, with the id masked", async () => {
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
    await request("POST", confirmUrl(), { valid: true });
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: "vat_id.confirm" } });
    expect(JSON.stringify(entry.metadata)).not.toContain(DE_VAT);
  });

  it("400s when valid is absent", async () => {
    expectValidationError(await request("POST", confirmUrl(), {}));
  });

  it("404s for a user who does not exist", async () => {
    expectError(await request("POST", confirmUrl("nope"), { valid: true }), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("POST", confirmUrl(), { valid: true }, GUEST), 401);
  });

  it("needs its OWN grant — neither orders:manage nor users:manage reaches it (#964)", async () => {
    // The sharp end of the mismatch, inverted. Confirming a VAT id is the
    // single action that makes a cross-border B2B sale tax-free — with no
    // registry provider configured, which is the default, it is the ONLY route
    // by which any sale becomes a reverse charge — and the permission that
    // opened it was "create users".
    //
    // Both refusals matter. The order desk was never able to reach this and
    // still cannot; the account administrator could and no longer can.
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
    const desk = await asAdminWithCapability(app, ["orders:manage"]);
    const registry = await asAdminWithCapability(app, ["users:manage"]);
    const voucher = await asAdminWithCapability(app, ["tax_confirm:manage"]);

    expectError(await request("POST", confirmUrl(), { valid: true }, desk.cookie), 403);
    expectError(await request("POST", confirmUrl(), { valid: true }, registry.cookie), 403);
    const stored = await prisma.customerTaxProfile.findUniqueOrThrow({
      where: { userId: customerId },
    });
    expect(stored.vatIdValidationSource, "a refusal that vouched anyway").not.toBe("manual");

    const granted = await request("POST", confirmUrl(), { valid: true }, voucher.cookie);
    expect(granted.statusCode, "and the grant that exists for it works").toBe(200);
    expect(granted.json().profile.vatIdConfirmed).toBe(true);
  });
});

// --- AC1: the confirmation is what enables the reverse charge ----------------

/**
 * 🔴 AC1, PROVED BY A CHECKOUT RATHER THAN BY A PRICE.
 *
 * `tax-place-of-supply.test.ts` already asserts the confirmation through
 * `priceOne`, which is the pricing PREVIEW. A preview and an order can
 * disagree — surviving that disagreement is what the frozen-snapshot design is
 * for — so the acceptance criterion says *checkout*, and this block places a
 * real order on either side of the confirmation and reads the tax off the
 * persisted row.
 *
 * The sale is Italy → Germany, business buyer, well-formed German VAT id. That
 * is the exact shape a reverse charge applies to, so the ONLY thing that
 * differs between the two orders is whether an admin vouched for the number.
 */
describe("POST /admin/tax/customers/{userId}/vat-id/confirm — the sale on either side", () => {
  let buyerCookie: string;
  let methodId: string;

  const address = { address1: "Hauptstr. 1", city: "Berlin", zip: "10115", countryCode: "DE" };

  async function seedShop() {
    await prisma.contentType.create({
      data: {
        // 🔴 `product`, singular. The cart resolves sale rules against
        // `PRODUCT_TYPE_KEY`, and `tax-place-of-supply.test.ts` uses `products`
        // because it calls the pricing service directly and passes its own key.
        // With the wrong key the shop simply is not found: no error, and an
        // `originCountry` that silently equals the destination, so every
        // cross-border sale reads as domestic.
        key: "product",
        name: "Products",
        kind: "COLLECTION",
        isRoutable: true,
        config: {
          sale: {
            enabled: true,
            values: {
              tax_behavior: "INCLUSIVE",
              tax_class: "standard",
              tax_origin_country: "IT",
            },
          },
        },
      },
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const world = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    const de = await prisma.taxZone.create({
      data: { key: "de", name: "Germany", countryCodes: ["DE"], priority: 10 },
    });
    await prisma.taxRate.createMany({
      data: [
        {
          taxClassId: standard.id,
          taxZoneId: world.id,
          name: "IT 22%",
          components: [{ key: "vat", percent: 22 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
        {
          taxClassId: standard.id,
          taxZoneId: de.id,
          name: "DE 19%",
          components: [{ key: "vat", percent: 19 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
      ],
    });
    const type = await prisma.contentType.findFirstOrThrow({ where: { key: "product" } });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Tote",
        slug: "tote",
        status: "PUBLISHED",
        data: { price_cents: 11900, availability: "in_stock", reference: "REF-TOTE" },
      },
    });
    // 🔴 `resetDatabase()` truncates tables; it does not clear Redis, and the
    // resolved sale rules are cached PER CONTENT-TYPE KEY. Without this the
    // engine reads a previous test's shop — and the symptom is not an error, it
    // is a snapshot whose `originCountry` quietly equals the destination, which
    // makes every cross-border sale look domestic.
    await bustSaleRules();
    return entry;
  }

  /**
   * A second piece, and an emptied basket, for a scenario that places two orders.
   *
   * 🔴 These scenarios used to order the SAME entry twice from the same cart,
   * and that worked only because of the defect #863 reports: a cart's hold
   * stayed with the cart, so a second checkout re-used it and sold one
   * one-of-one piece twice. Since W3.9 the hold moves to the order it becomes,
   * and the second checkout is correctly refused with
   * `checkout.piece_unavailable`.
   *
   * The assertions below are untouched. What changed is the fixture, because
   * the old fixture depended on a defect — and emptying the basket between
   * orders is what a storefront does when the first one is paid.
   */
  async function anotherPiece(slug: string) {
    await prisma.cartLine.deleteMany({ where: { cart: { userId: customerId } } });
    const type = await prisma.contentType.findFirstOrThrow({ where: { key: "product" } });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Tote",
        slug,
        status: "PUBLISHED",
        data: { price_cents: 11900, availability: "in_stock", reference: "REF-TOTE" },
      },
    });
  }

  /** One order, placed by the signed-in buyer, shipping to Germany. */
  async function placeOrder(productId: string) {
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: buyerCookie },
      payload: { productId },
    });
    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: buyerCookie },
      payload: { shippingMethodId: methodId, address, consentAccepted: true },
    });
    expect(res.statusCode, `checkout refused: ${res.body.slice(0, 300)}`).toBe(201);
    return prisma.order.findFirstOrThrow({
      where: { id: res.json().order.id },
      select: { vatCents: true, totalCents: true, netCents: true, rulesSnapshot: true },
    });
  }

  const treatmentOf = (order: { rulesSnapshot: unknown }) =>
    (order.rulesSnapshot as { tax?: { treatment?: Record<string, unknown> } })?.tax?.treatment ??
    {};

  beforeEach(async () => {
    await seedOrderWorkflowForTest();
    await prisma.country.createMany({
      data: [
        { code: "IT", name: "Italy", isEu: true },
        { code: "DE", name: "Germany", isEu: true },
      ],
    });
    methodId = (await shippingFixture()).methods.express;
    buyerCookie = `access_token=${app.jwt.sign({ userId: customerId })}`;
    await saveCustomerTaxProfile(customerId, { isBusiness: true, vatId: DE_VAT }, { at: AT });
  });

  it("🔴 an unconfirmed id is taxed; an IDENTICAL basket after the confirmation is not", async () => {
    // "Identical", not "the same": see `anotherPiece`. One piece cannot be sold
    // twice, and the scenario is about the tax on two identical purchases.
    const product = await seedShop();

    const before = await placeOrder(product.id);
    expect(before.vatCents, "a merely well-formed id must never zero-rate a sale").toBeGreaterThan(
      0,
    );
    expect(treatmentOf(before)).toMatchObject({ reverseChargeDenied: "vat_id_unverified" });

    const confirmed = await request("POST", confirmUrl(), { valid: true });
    expect(confirmed.statusCode).toBe(200);

    const after = await placeOrder((await anotherPiece("tote-confirmed")).id);
    expect(after.vatCents, "the confirmation is what zero-rates it").toBe(0);
    expect(treatmentOf(after)).toMatchObject({ reverseCharge: true });
  });

  it("🔴 a refused confirmation leaves the sale taxable", async () => {
    // The negative control for the scenario above: the endpoint being CALLED is
    // not what changes the tax — what it recorded is. Without this, a handler
    // that confirmed on every call would pass the test above.
    const product = await seedShop();
    await request("POST", confirmUrl(), { valid: false });
    const order = await placeOrder(product.id);
    expect(order.vatCents).toBeGreaterThan(0);
  });
});
