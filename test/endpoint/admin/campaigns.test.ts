import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectGone, expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { bustSaleRules } = await import("../../../src/services/commerce/sale-rules/resolve.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { deleteCampaign } = await import("../../../src/repositories/catalog/campaign.repository.js");

/**
 * Admin campaigns, through the API (M30 T30.46, #615).
 *
 * A campaign is a **price**, not a discount on one: it resolves inside `resolvePrice`, so the card,
 * the product page, the cart and the tax base all see the same reduced number. That is why the
 * window scenarios below read the storefront rather than the admin list — the admin list's `active`
 * flag is a convenience, and the price is the thing that is true.
 *
 * Three structural facts shape everything here:
 *
 * - **There is no `GET /admin/campaigns/{id}`.** Four routes, and reading one campaign is not among
 *   them; the list is the only read. So every write below verifies itself against the database or
 *   the list, never against a read-back endpoint that does not exist.
 * - **`Campaign` is `global_`** in `scoped-tables.ts` — a deliberate ruling that a sale is the
 *   SHOP's, like price lists and customer groups. So there is no cross-organisation scenario to
 *   write, and the acting organisation must NOT narrow this list. S7 asserts that directly, because
 *   "no scenario applies" and "the narrowing was forgotten" look identical from outside.
 * - **`key` is immutable.** It is on the create body and absent from the update body, which
 *   `additionalProperties: false` turns into a 400 rather than a silent no-op.
 *
 * 🔴 **#831 is repaired here (W7.26).** `PATCH` read an explicit `"startsAt": null` as *not
 * supplied* while validating, so clearing a start and pulling the end earlier was refused for a
 * constraint the request had already removed — the write path distinguished the two and the
 * validator beside it did not. The three nullable properties `validate` reads are resolved with
 * `patchedValue` now. S8 is the reported case, S9 is the window check that has to survive the
 * repair, S10 asserts absent / null / value for every nullable property on the body, and S11 is
 * the null that is REFUSED rather than honoured: a FIXED campaign with no currency matches no
 * cart, and the old code stored one for the asking.
 */

let app: FastifyInstance;
let seq = 0;
const unique = () => `${(seq += 1)}${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await bustSaleRules();
  await bustCurrencyCache();
});
afterEach(async () => {
  // The caches outlive `resetDatabase`, so a campaign or a currency from one
  // test would otherwise decide the next one's prices.
  await bustSaleRules();
  await bustCurrencyCache();
});

const get = (path: string, cookie?: string) =>
  app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });
const post = (path: string, cookie: string, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: path, headers: { cookie }, payload });
const patch = (path: string, cookie: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PATCH", url: path, headers: { cookie }, payload });
const del = (path: string, cookie?: string) =>
  app.inject({ method: "DELETE", url: path, ...(cookie ? { headers: { cookie } } : {}) });

const MISSING_ID = "clzz00000000000000000000";

/** A minimal valid campaign body — 15% off everything, open-ended. */
const body = (over: Record<string, unknown> = {}) => ({
  key: `sale-${unique()}`,
  name: "Summer sale",
  discountKind: "PERCENT",
  value: 1500,
  ...over,
});

async function makeCampaign(cookie: string, over: Record<string, unknown> = {}) {
  const payload = body(over);
  const res = await post("/admin/campaigns", cookie, payload);
  expect(res.statusCode, `fixture create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().campaign as { id: string; key: string };
}

// ---------------------------------------------------------------------------
// GET /admin/campaigns/
// ---------------------------------------------------------------------------

describe("GET /admin/campaigns/ — every sale the shop has scheduled", () => {
  it("S1 200 — rows carry both the stored value and the two derived fields", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    await makeCampaign(admin.cookie, { key: "live-one", value: 1500, badgeLabel: "-15%" });

    const res = await get("/admin/campaigns", admin.cookie);
    expect(res.statusCode).toBe(200);
    const row = res.json().campaigns[0];
    // `value` is basis points and `percent` is the human number derived from
    // it. Both are on the row because the panel shows one and stores the other,
    // and a mapper that dropped `percent` would leave the form blank while the
    // list looked right.
    expect(row).toMatchObject({ key: "live-one", value: 1500, percent: 15, active: true });
  });

  it("S2 200 — `active` is the window, not the flag: three campaigns, three answers", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();
    await makeCampaign(admin.cookie, { key: "now-on" });
    await makeCampaign(admin.cookie, { key: "not-yet", startsAt: future });
    await makeCampaign(admin.cookie, { key: "over", endsAt: past });
    await makeCampaign(admin.cookie, { key: "switched-off", isActive: false });

    const rows = (await get("/admin/campaigns", admin.cookie)).json().campaigns as {
      key: string;
      active: boolean;
      isActive: boolean;
    }[];
    const byKey = new Map(rows.map((r) => [r.key, r]));
    expect(byKey.get("now-on")?.active).toBe(true);
    expect(byKey.get("not-yet")?.active).toBe(false);
    expect(byKey.get("over")?.active).toBe(false);
    // The distinction the panel needs: `isActive` is what the operator set,
    // `active` is whether it is in force. A campaign can be switched on and
    // still not applying.
    expect(byKey.get("not-yet")).toMatchObject({ isActive: true, active: false });
    expect(byKey.get("switched-off")).toMatchObject({ isActive: false, active: false });
  });

  it("S3 200 — the empty set is a page", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    expect((await get("/admin/campaigns", admin.cookie)).json()).toMatchObject({
      campaigns: [],
      total: 0,
      page: 1,
    });
  });

  it("S4 — pagination bounds are refused, and past the end is an empty page with a true total", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    await makeCampaign(admin.cookie);
    expectValidationError(await get("/admin/campaigns?page=0", admin.cookie));
    expectValidationError(await get("/admin/campaigns?pageSize=101", admin.cookie));
    expect((await get("/admin/campaigns?page=5", admin.cookie)).json()).toMatchObject({
      campaigns: [],
      total: 1,
    });
  });

  it("S5 — the default sort is priority then key, and it is a COMPOSITE the allow-list preserves", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    await makeCampaign(admin.cookie, { key: "aaa", priority: 1 });
    await makeCampaign(admin.cookie, { key: "bbb", priority: 9 });
    await makeCampaign(admin.cookie, { key: "ccc", priority: 1 });

    const keys = (await get("/admin/campaigns", admin.cookie))
      .json()
      .campaigns.map((c: { key: string }) => c.key);
    // Highest priority first, then key ascending as the tie-break. Without the
    // second term the order between `aaa` and `ccc` is whatever the plan feels
    // like, and a list that reorders between pages drops rows and repeats others.
    expect(keys).toEqual(["bbb", "aaa", "ccc"]);
    expectValidationError(await get("/admin/campaigns?sort=value", admin.cookie));
  });

  it("S6 — a date filter narrows the rows and the total together", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const old = await makeCampaign(admin.cookie);
    await makeCampaign(admin.cookie);
    await prisma.campaign.update({
      where: { id: old.id },
      data: { createdAt: new Date("2020-01-01T00:00:00.000Z") },
    });
    const res = await get("/admin/campaigns?createdFrom=2021-01-01", admin.cookie);
    expect(res.json()).toMatchObject({ total: 1 });
    expect(res.json().campaigns).toHaveLength(1);
  });

  it("S7 — a campaign is the SHOP's: acting as another organisation shows the same list", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    await makeCampaign(admin.cookie);
    const other = await prisma.organization.create({
      data: { key: `org${unique()}`, name: "Other shop" },
    });

    const scoped = await app.inject({
      method: "GET",
      url: "/admin/campaigns",
      headers: { cookie: admin.cookie, "x-organization": other.key },
    });
    // `Campaign` is declared `global_` in `scoped-tables.ts` — instance-wide by
    // ruling, like price lists and customer groups. Asserted rather than
    // assumed: a list that HAD been narrowed and a list that was never scoped
    // are indistinguishable on a single-organisation instance, and this is the
    // scenario that tells them apart.
    expect([200, 403]).toContain(scoped.statusCode);
    if (scoped.statusCode === 200) expect(scoped.json().total).toBe(1);
  });

  it("S8 401 then 403 — no cookie, garbage token, a customer, an admin without the capability", async () => {
    expectError(await get("/admin/campaigns"), 401);
    expectError(await get("/admin/campaigns", "access_token=not-a-jwt"), 401);
    const customer = await asUser(app);
    expectError(await get("/admin/campaigns", customer.cookie), 403);
    const weak = await asAdminWithout(app, "coupons:manage");
    expectError(await get("/admin/campaigns", weak.cookie), 403);
  });
});

// ---------------------------------------------------------------------------
// POST /admin/campaigns/
// ---------------------------------------------------------------------------

describe("POST /admin/campaigns/ — scheduling a sale", () => {
  it("S1 201 — a percentage sale: key normalised, basis points stored, defaults applied", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const res = await post("/admin/campaigns", admin.cookie, {
      key: "  Summer-Sale  ",
      name: "Summer sale",
      discountKind: "PERCENT",
      value: 1500,
      badgeLabel: "-15%",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().campaign).toMatchObject({ key: "summer-sale", value: 1500, percent: 15 });
    await expectPersisted(
      "campaign",
      { key: "summer-sale" },
      {
        value: 1500,
        discountKind: "PERCENT",
        // The defaults are contract: a campaign with no scope applies to
        // everything, and a campaign that did not say it stacks does not.
        scope: "ALL",
        priority: 0,
        stackable: false,
        isActive: true,
        currencyCode: null,
        badgeLabel: "-15%",
      },
    );
  });

  it("S2 201 — a fixed-amount sale in a real currency, scoped to named entries", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    await bustCurrencyCache();

    const res = await post("/admin/campaigns", admin.cookie, {
      key: "bag-clearance",
      name: "Bag clearance",
      discountKind: "FIXED",
      value: 2500,
      currencyCode: "eur",
      scope: "ENTRY",
      targets: ["entry-a", "entry-b"],
      priority: 5,
      stackable: true,
    });
    expect(res.statusCode).toBe(201);
    // `percent` is null for a non-PERCENT kind — the derived field has to say
    // "not applicable" rather than compute nonsense out of minor units.
    expect(res.json().campaign).toMatchObject({ percent: null, currencyCode: "EUR" });
    await expectPersisted(
      "campaign",
      { key: "bag-clearance" },
      {
        currencyCode: "EUR",
        scope: "ENTRY",
        targets: ["entry-a", "entry-b"],
        priority: 5,
        stackable: true,
      },
    );
  });

  it("S3 400 — a malformed body names the offending field", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    expectValidationError(
      await post("/admin/campaigns", admin.cookie, {
        name: "x",
        discountKind: "PERCENT",
        value: 1,
      }),
      "key",
    );
    expectValidationError(
      await post("/admin/campaigns", admin.cookie, body({ discountKind: "FREEBIE" })),
      "discountKind",
    );
    expectValidationError(
      await post("/admin/campaigns", admin.cookie, body({ value: -1 })),
      "value",
    );
    expectValidationError(
      await post("/admin/campaigns", admin.cookie, body({ scope: "GALAXY" })),
      "scope",
    );
    expectValidationError(await post("/admin/campaigns", admin.cookie, body({ surprise: 1 })));
    await expectRowCount("campaign", {}, 0);
  });

  it("S4 422 — a key the schema accepts and the service does not", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    // The schema only bounds the length; the shape is the service's rule, so
    // this is the 422 half of the contract rather than the 400 half.
    for (const key of ["-leading-dash", "has spaces", "UPPER_ONLY!", "_underscore"]) {
      const res = await post("/admin/campaigns", admin.cookie, body({ key }));
      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(envelope.details?.fields).toHaveProperty("key");
    }
    await expectRowCount("campaign", {}, 0);
  });

  it("S5 🔴 422 — the discount ceiling is enforced at write time, in basis points", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    // The shop's `campaigns_max_discount_percent` defaults to 90, so 9000 basis
    // points is the last accepted value. This is the guard that stops a
    // mistyped `9500` being discovered by a customer paying €60 for a €1,200 bag.
    const ok = await post(
      "/admin/campaigns",
      admin.cookie,
      body({ key: "at-the-line", value: 9000 }),
    );
    expect(ok.statusCode).toBe(201);

    const over = await post(
      "/admin/campaigns",
      admin.cookie,
      body({ key: "over-the-line", value: 9001 }),
    );
    const envelope = expectError(over, 422, "VALIDATION_FAILED");
    expect(envelope.details?.fields).toHaveProperty("value");
    // And the refusal says WHAT the ceiling is, as a percentage — a refusal
    // that only says "too high" leaves the operator guessing.
    expect(String(envelope.message)).toContain("90");
    await expectRowCount("campaign", { key: "over-the-line" }, 0);
  });

  it("S6 422 — a scope that needs targets and has none", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    for (const scope of ["CONTENT_TYPE", "TERM", "ENTRY", "PRICE_LIST"]) {
      const res = await post("/admin/campaigns", admin.cookie, body({ scope, targets: [] }));
      // A targeted campaign with no targets applies to nothing — accepted, it
      // would look scheduled and do nothing at all.
      expect(expectError(res, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty("targets");
    }
    // …and ALL needs none, which is what makes the rule a rule rather than a
    // blanket requirement.
    expect((await post("/admin/campaigns", admin.cookie, body({ scope: "ALL" }))).statusCode).toBe(
      201,
    );
  });

  it("S7 422 — a FIXED or PRICE_OVERRIDE campaign must name a currency", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    for (const discountKind of ["FIXED", "PRICE_OVERRIDE"]) {
      const res = await post("/admin/campaigns", admin.cookie, body({ discountKind, value: 1000 }));
      expect(expectError(res, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty(
        "currencyCode",
      );
    }
  });

  it("S8 🔴 422 — a currency that does not exist is a field error, like every other bad field (#859)", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const res = await post(
      "/admin/campaigns",
      admin.cookie,
      body({ discountKind: "FIXED", value: 1000, currencyCode: "XYZ" }),
    );
    // 🔴 This assertion is the flipped one. It pinned a **404** until #859, and
    // the reason is the one worth keeping: `validate` called `getCurrency`,
    // which throws `NotFoundError` — so a bad BODY FIELD produced a status that
    // reads as "the campaign was not found" and that no panel would render
    // against the currency input, one line below a `ValidationError` naming
    // `currencyCode`. The helper decided the status, not the validator.
    // In words, with its key beside it: the key had no message and was shown as one (#349).
    expect(expectError(res, 422, "VALIDATION_FAILED").details).toMatchObject({
      fields: { currencyCode: "That currency does not exist." },
      fieldKeys: { currencyCode: "campaign.currency_unknown" },
    });
    await expectRowCount("campaign", {}, 0);

    // The same on the update path, which shares `validate` and was never
    // separately asserted — the pair is how the next repair stays honest about
    // covering both.
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    await bustCurrencyCache();
    const created = await post(
      "/admin/campaigns",
      admin.cookie,
      body({ discountKind: "FIXED", value: 1000, currencyCode: "EUR" }),
    );
    expect(created.statusCode).toBe(201);
    const patched = await patch(`/admin/campaigns/${created.json().campaign.id}`, admin.cookie, {
      currencyCode: "XYZ",
    });
    expect(expectError(patched, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty(
      "currencyCode",
    );
  });

  it("🔴 F-483 422 — a per-cent campaign that names an unknown currency is refused too", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const res = await post(
      "/admin/campaigns",
      admin.cookie,
      body({ discountKind: "PERCENT", value: 1000, currencyCode: "XXX" }),
    );
    expect(expectError(res, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty(
      "currencyCode",
    );
    await expectRowCount("campaign", {}, 0);
  });

  it("S9 422 — a window whose end does not follow its start", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const inverted = await post(
      "/admin/campaigns",
      admin.cookie,
      body({ startsAt: "2030-06-01T00:00:00.000Z", endsAt: "2030-01-01T00:00:00.000Z" }),
    );
    expect(expectError(inverted, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty(
      "endsAt",
    );

    // `endsAt` is EXCLUSIVE, so equal instants are an empty window and are
    // refused too — the boundary, not just the obvious inversion.
    const equal = await post(
      "/admin/campaigns",
      admin.cookie,
      body({ startsAt: "2030-01-01T00:00:00.000Z", endsAt: "2030-01-01T00:00:00.000Z" }),
    );
    expectError(equal, 422, "VALIDATION_FAILED");

    const unparseable = await post(
      "/admin/campaigns",
      admin.cookie,
      body({ startsAt: "not-a-date" }),
    );
    expect(expectError(unparseable, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty(
      "startsAt",
    );
    await expectRowCount("campaign", {}, 0);
  });

  it("S10 409 — a duplicate key, including one that only matches after normalising", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    expect(
      (await post("/admin/campaigns", admin.cookie, body({ key: "black-friday" }))).statusCode,
    ).toBe(201);
    expectError(await post("/admin/campaigns", admin.cookie, body({ key: "black-friday" })), 409);
    // Keys are trimmed and lower-cased before the uniqueness check, so this is
    // the same key.
    expectError(
      await post("/admin/campaigns", admin.cookie, body({ key: "  Black-Friday  " })),
      409,
    );
    await expectRowCount("campaign", { key: "black-friday" }, 1);
  });

  it("S11 🔴 — EIGHT concurrent submits leave one campaign AND answer 409, not 500 (#842)", async () => {
    // Was `it.skip`, asserting `[201, 500]`. The pre-check is gone and the
    // unique index answers, so the loser gets the same 409 as a caller who was
    // simply second.
    //
    // 🔴 Eight, not two. Two concurrent requests is not a reproduction of a
    // race — it needed whole-file contention to show up at all, which is why
    // the original was skipped rather than flaky. Eight makes the interleaving
    // the normal case, and the property asserted is the invariant: one row,
    // seven refusals, whoever wins.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const payload = body({ key: "double-submit" });
    const results = await Promise.all(
      Array.from({ length: 8 }, () => post("/admin/campaigns", admin.cookie, payload)),
    );
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(7);
    for (const refused of results.filter((r) => r.statusCode === 409)) {
      expectError(refused, 409, "CONFLICT");
    }
    await expectRowCount("campaign", { key: "double-submit" }, 1);
  });

  it("S12 — unicode and RTL in the name and badge survive the round trip", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const name = "حراج تابستانه — ۱۵٪";
    const badgeLabel = "٪۱۵-";
    const res = await post(
      "/admin/campaigns",
      admin.cookie,
      body({ key: "rtl", name, badgeLabel }),
    );
    expect(res.statusCode).toBe(201);
    await expectPersisted("campaign", { key: "rtl" }, { name, badgeLabel });
  });

  it("S13 — the field bounds: a 500-target list is accepted, 501 is not", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const targets = Array.from({ length: 500 }, (_, i) => `entry-${i}`);
    expect(
      (await post("/admin/campaigns", admin.cookie, body({ key: "wide", scope: "ENTRY", targets })))
        .statusCode,
    ).toBe(201);
    await expectPersisted("campaign", { key: "wide" }, { targets });
    expectValidationError(
      await post(
        "/admin/campaigns",
        admin.cookie,
        body({ key: "wider", scope: "ENTRY", targets: [...targets, "one-more"] }),
      ),
      "targets",
    );
    expectValidationError(
      await post(
        "/admin/campaigns",
        admin.cookie,
        body({ key: "long-badge", badgeLabel: "x".repeat(61) }),
      ),
      "badgeLabel",
    );
  });

  it("S14 — the create is audited with the actor and the whole new row", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, { key: "audited", value: 4000 });
    const rows = await prisma.auditLog.findMany({ where: { action: "campaign.write" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: admin.id,
      targetId: created.id,
      targetType: "campaign",
    });
    // "Who put the bags on sale at 40%, and when" is the question this row
    // exists to answer, so the terms have to be in it and not only the id.
    expect(JSON.stringify(rows[0]?.metadata)).toContain("4000");
  });

  it("S16 — the window decides the PRICE: before, during and after are three different numbers", async () => {
    // The bundle's second acceptance criterion. Read on the storefront rather
    // than on the admin list, because a campaign is a price and not a flag: it
    // resolves inside `resolvePrice`, so the card, the page, the cart and the
    // tax base all see the same number. The admin list's `active` (S2 above) is
    // a convenience derived from the same window; this is the thing that is
    // actually true.
    //
    // The campaign is authored through the endpoint under test rather than
    // inserted, which is what makes this a scenario for POST rather than a
    // second copy of the storefront's own campaign tests.
    const admin = await asAdmin(app, ["coupons:manage"]);
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    const type = await prisma.contentType.create({
      data: {
        key: "product",
        name: "Products",
        kind: "COLLECTION",
        isRoutable: true,
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Bag One",
        slug: "bag-one",
        urlEncode: "bag-one",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: { price_cents: 120000, availability: "in_stock" },
      },
    });
    await bustSaleRules();
    await bustCurrencyCache();

    const priceNow = async () => {
      await bustSaleRules();
      const card = (await get("/catalog/products")).json().products[0];
      return {
        amount: card.price.amountMinor,
        campaign: card.price.campaign?.key,
        onSale: card.onSale,
      };
    };

    const day = 86_400_000;
    const created = await makeCampaign(admin.cookie, {
      key: "window-sale",
      value: 1000,
      badgeLabel: "-10%",
      startsAt: new Date(Date.now() + day).toISOString(),
      endsAt: new Date(Date.now() + 2 * day).toISOString(),
    });

    // BEFORE — scheduled, switched on, and changing nothing.
    expect(await priceNow()).toMatchObject({ amount: 120000, campaign: undefined, onSale: false });

    // DURING — the same row, moved into force by nothing but its window.
    expect(
      (
        await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
          startsAt: new Date(Date.now() - day).toISOString(),
          endsAt: new Date(Date.now() + day).toISOString(),
        })
      ).statusCode,
    ).toBe(200);
    expect(await priceNow()).toMatchObject({
      amount: 108000,
      campaign: "window-sale",
      onSale: true,
    });

    // AFTER — the original price returns by itself, with no second act by the
    // operator. `endsAt` is exclusive, so a sale ends cleanly on the hour.
    expect(
      (
        await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
          startsAt: new Date(Date.now() - 2 * day).toISOString(),
          endsAt: new Date(Date.now() - day).toISOString(),
        })
      ).statusCode,
    ).toBe(200);
    expect(await priceNow()).toMatchObject({ amount: 120000, campaign: undefined, onSale: false });
  });

  it("S15 401 then 403 — and nothing is written by either", async () => {
    expectError(
      await app.inject({ method: "POST", url: "/admin/campaigns", payload: body() }),
      401,
    );
    const weak = await asAdminWithout(app, "coupons:manage");
    expectError(await post("/admin/campaigns", weak.cookie, body()), 403);
    await expectRowCount("campaign", {}, 0);
  });
});

// ---------------------------------------------------------------------------
// PATCH /admin/campaigns/{id}
// ---------------------------------------------------------------------------

describe("PATCH /admin/campaigns/{id} — changing a sale that may already be running", () => {
  it("S1 200 — a partial update moves only what it names", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, {
      key: "movable",
      value: 1500,
      name: "Summer",
    });
    const res = await patch(`/admin/campaigns/${created.id}`, admin.cookie, { value: 2000 });
    expect(res.statusCode).toBe(200);
    expect(res.json().campaign).toMatchObject({ value: 2000, percent: 20, name: "Summer" });
    await expectPersisted(
      "campaign",
      { id: created.id },
      { value: 2000, name: "Summer", key: "movable" },
    );
  });

  it("S1b 404 — a campaign that is already gone (the READ answers this one)", async () => {
    // 🔴 AND IT IS THE READ, NOT THE REPAIR. Written first as a deterministic
    // guard for #842's vanished-row arm, and it is not one: the pre-check above
    // the write answers every SEQUENTIAL case, so deleting the arm leaves this
    // scenario green. It is kept because the read is worth a regression guard —
    // but the thing it guards is named honestly, and S1c below is the only
    // scenario in this file that reaches the arm at all.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, { key: "edited-then-gone" });
    await prisma.campaign.delete({ where: { id: created.id } });

    expectError(await patch(`/admin/campaigns/${created.id}`, admin.cookie, { value: 2000 }), 404);
  });

  it("S1c 🔴 — EIGHT concurrent edits of a campaign one of them deletes never 500 (#842)", async () => {
    // 🔴 THE ONLY SCENARIO THAT REACHES #842's ARM HERE, and it exists because
    // the sabotage pass over W3.14 broke that arm and NOTHING went red.
    //
    // This update is not the same repair as the delete beside it. `before` is
    // returned for the audit entry, so the read cannot be folded into the write
    // the way `deleteCampaignForAdmin`'s pre-check was — which means the arm is
    // reachable ONLY by an interleaving, because the read answers everything
    // else. A deterministic version of this test is therefore impossible here,
    // and S1b, which looks like one, is testing the read.
    //
    // Every answer must be one the route documents — 200 for the edits that
    // landed before the delete, 404 for the ones after — and never a 500,
    // whatever the interleaving turns out to be.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, { key: "edited-under-load" });

    const work = [
      del(`/admin/campaigns/${created.id}`, admin.cookie),
      ...Array.from({ length: 8 }, (_, i) =>
        patch(`/admin/campaigns/${created.id}`, admin.cookie, { value: 1000 + i }),
      ),
    ];
    const codes = (await Promise.all(work)).map((r) => r.statusCode);
    expect(
      codes.filter((c) => ![200, 204, 404].includes(c)),
      `an undocumented answer: ${codes.join(", ")}`,
    ).toEqual([]);
  });

  it("S2 400 — `key` is immutable, and sending it is refused rather than ignored", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, { key: "fixed-key" });
    // `key` is absent from `updateCampaignBodySchema` and the schema is
    // `additionalProperties: false`. A silent ignore would be the alternative,
    // and it is the worse one: the operator would believe the rename happened.
    expectValidationError(
      await patch(`/admin/campaigns/${created.id}`, admin.cookie, { key: "new-key" }),
    );
    await expectPersisted("campaign", { id: created.id }, { key: "fixed-key" });
  });

  it("S3 200 — the window can be opened at both ends", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, {
      key: "windowed",
      startsAt: "2030-01-01T00:00:00.000Z",
      endsAt: "2030-06-01T00:00:00.000Z",
    });
    const res = await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
      startsAt: null,
      endsAt: null,
    });
    expect(res.statusCode).toBe(200);
    // Both cleared in one request — an open-ended sale. This is the case that
    // works; #831 below is the one that does not.
    await expectPersisted("campaign", { id: created.id }, { startsAt: null, endsAt: null });
  });

  it("S4 422 — the ceiling and the window are re-checked against the MERGED campaign", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, {
      key: "recheck",
      value: 1000,
      startsAt: "2030-01-01T00:00:00.000Z",
    });
    // The body names no `discountKind`, so the ceiling has to be applied using
    // the EXISTING kind. A validator that only looked at the body would let
    // this through.
    expectError(await patch(`/admin/campaigns/${created.id}`, admin.cookie, { value: 9500 }), 422);
    // Likewise the window: `endsAt` alone must be judged against the stored start.
    expectError(
      await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
        endsAt: "2029-01-01T00:00:00.000Z",
      }),
      422,
    );
    await expectPersisted("campaign", { id: created.id }, { value: 1000 });
  });

  it("🔴 F-210: a type's own ceiling and stacking default decide for what reaches it", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const type = await prisma.contentType.create({
      data: {
        key: "bags",
        name: "Bags",
        kind: "COLLECTION",
        config: {
          sale: {
            enabled: true,
            values: { campaigns_max_discount_percent: 30, campaigns_stackable_default: true },
          },
        },
      },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A bag",
        slug: "a-bag",
        status: "PUBLISHED",
        data: {},
      },
    });
    // By its type, by the thing itself, and by a sale on everything.
    for (const over of [
      { scope: "CONTENT_TYPE", targets: ["bags"] },
      { scope: "ENTRY", targets: [entry.id] },
      {},
    ]) {
      const res = await post("/admin/campaigns", admin.cookie, body({ value: 4000, ...over }));
      expect(expectError(res, 422).message, JSON.stringify(over)).toContain("30");
    }
    const made = await makeCampaign(admin.cookie, {
      value: 3000,
      scope: "CONTENT_TYPE",
      targets: ["bags"],
    });
    await expectPersisted("campaign", { id: made.id }, { stackable: true });
    const alone = await makeCampaign(admin.cookie, { value: 1000, stackable: false });
    await expectPersisted("campaign", { id: alone.id }, { stackable: false });

    // A ceiling lowered since does not lock a campaign in: it can be ended.
    await prisma.campaign.update({ where: { id: made.id }, data: { value: 5000 } });
    expect(
      (await patch(`/admin/campaigns/${made.id}`, admin.cookie, { isActive: false })).statusCode,
    ).toBe(200);
  });

  it("S5 404 — an id that matches nothing, before the body is judged", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    expectError(await patch(`/admin/campaigns/${MISSING_ID}`, admin.cookie, { value: 100 }), 404);
    expectError(await patch(`/admin/campaigns/${MISSING_ID}`, admin.cookie, { value: 99999 }), 404);
  });

  it("S6 — the update is audited with BOTH sides", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, { key: "before-after", value: 1000 });
    await patch(`/admin/campaigns/${created.id}`, admin.cookie, { value: 3000 });
    const rows = await prisma.auditLog.findMany({ where: { action: "campaign.write" } });
    const update = rows.find((r) => JSON.stringify(r.metadata).includes('"before"'));
    // A sale's terms are exactly what gets questioned months later, and "it was
    // changed" without the old value answers none of it.
    expect(update, "the update audit row must carry a `before`").toBeTruthy();
    const metadata = JSON.stringify(update?.metadata);
    expect(metadata).toContain("1000");
    expect(metadata).toContain("3000");
  });

  it("S7 401 then 403 — and the campaign is unchanged after both", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, { value: 1500 });
    expectError(
      await app.inject({
        method: "PATCH",
        url: `/admin/campaigns/${created.id}`,
        payload: { value: 9000 },
      }),
      401,
    );
    const weak = await asAdminWithout(app, "coupons:manage");
    expectError(await patch(`/admin/campaigns/${created.id}`, weak.cookie, { value: 9000 }), 403);
    await expectPersisted("campaign", { id: created.id }, { value: 1500 });
  });

  it("S8 🔴 200 — clearing `startsAt` while pulling `endsAt` earlier, in one request (#831)", async () => {
    // Today: 422 naming `endsAt`, for a constraint the same request removed.
    // `validate` reads `parseDate(body.startsAt) ?? existing.startsAt`, and `??`
    // collapses an explicit null onto the stored value — so the check runs
    // against a start date the write path was about to clear. The write path
    // itself gets this right, which is why the two disagree.
    // See issue #831
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, {
      key: "clear-and-shorten",
      startsAt: "2030-01-01T00:00:00.000Z",
      endsAt: "2030-06-01T00:00:00.000Z",
    });
    const res = await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
      startsAt: null,
      endsAt: "2025-01-01T00:00:00.000Z",
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "campaign",
      { id: created.id },
      { startsAt: null, endsAt: new Date("2025-01-01T00:00:00.000Z") },
    );
  });

  it("S9 422 — a window the REQUEST inverts is still refused, naming `endsAt` (#831 AC2)", async () => {
    // The other direction of the same repair, and the one that decides whether
    // it is a fix or a hole: honouring an explicit null must not turn the
    // window check off. Three shapes, each inverted by a different half of the
    // request.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, {
      key: `window-${unique()}`,
      startsAt: "2030-01-01T00:00:00.000Z",
      endsAt: "2030-06-01T00:00:00.000Z",
    });

    // Both ends in one request, inverted by the request alone.
    const both = expectError(
      await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
        startsAt: "2030-06-01T00:00:00.000Z",
        endsAt: "2030-01-01T00:00:00.000Z",
      }),
      422,
    );
    expect(
      both.details?.fields?.endsAt,
      "the refusal must name the field the operator can move",
    ).toBeTruthy();

    // One end in the request, the other from the row — the merge that S4 pins
    // and that the null repair must leave alone.
    expectError(
      await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
        endsAt: "2029-01-01T00:00:00.000Z",
      }),
      422,
    );

    // A start moved PAST the stored end, which is the mirror of the line above.
    expectError(
      await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
        startsAt: "2030-12-01T00:00:00.000Z",
      }),
      422,
    );

    await expectPersisted(
      "campaign",
      { id: created.id },
      {
        startsAt: new Date("2030-01-01T00:00:00.000Z"),
        endsAt: new Date("2030-06-01T00:00:00.000Z"),
      },
    );
  });

  it("S10 — absent, null and a value are three different requests, for every nullable field (#831 AC4)", async () => {
    // 🔴 AC4, and the reason it is not "assert `startsAt` twice": `startsAt` is
    // where the bug was REPORTED, and the four nullable properties on this body
    // each reach a different line. `badgeLabel` is never read by `validate` at
    // all, so it proves the write path's half on its own; `currencyCode` is the
    // one whose null is refused rather than stored, and the scenario below it
    // is what makes that a decision instead of an omission.
    //
    // 🔴 What this does NOT discriminate, measured by sabotage: restoring the
    // `??` on the two dates leaves this test green, because a null START on its
    // own never inverts a window — the write path was always right, and it was
    // the VALIDATOR that read null as absent. S8 is the discriminating case for
    // the dates and S11 for the currency. This one holds the shape those two
    // repair, across all four properties, so a fifth nullable one added to the
    // body arrives with the question already asked.
    const admin = await asAdmin(app, ["coupons:manage"]);
    await prisma.currency.createMany({
      data: [
        { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
        { code: "USD", name: "US dollar", symbol: "$" },
      ],
    });
    await bustCurrencyCache();
    const stored = {
      currencyCode: "EUR",
      startsAt: "2030-01-01T00:00:00.000Z",
      endsAt: "2030-06-01T00:00:00.000Z",
      badgeLabel: "-15%",
    };
    // The replacement window stays INSIDE the stored one on both sides: step 3
    // runs against a row whose other end is still the stored one, and a value
    // chosen past it would be refused for being inverted — correctly, and it
    // would read here as the null having failed.
    const sent = {
      currencyCode: "USD",
      startsAt: "2030-02-01T00:00:00.000Z",
      endsAt: "2030-12-01T00:00:00.000Z",
      badgeLabel: "-20%",
    };
    const asStored = (field: keyof typeof stored) =>
      field === "currencyCode" || field === "badgeLabel" ? stored[field] : new Date(stored[field]);
    const asSent = (field: keyof typeof sent) =>
      field === "currencyCode" || field === "badgeLabel" ? sent[field] : new Date(sent[field]);

    for (const field of Object.keys(stored) as (keyof typeof stored)[]) {
      // A PERCENT campaign throughout: a FIXED one cannot have its currency
      // cleared at all, which is S11's subject and would hide this one.
      const created = await makeCampaign(admin.cookie, { key: `three-way-${unique()}`, ...stored });

      // 1. absent — every other field named, this one not.
      const absent = await patch(`/admin/campaigns/${created.id}`, admin.cookie, { name: "Kept" });
      expect(absent.statusCode, `absent ${field}`).toBe(200);
      await expectPersisted("campaign", { id: created.id }, { [field]: asStored(field) });

      // 2. an explicit null — the request the `??` could not express.
      const cleared = await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
        [field]: null,
      });
      expect(cleared.statusCode, `null ${field}`).toBe(200);
      await expectPersisted("campaign", { id: created.id }, { [field]: null });

      // 3. a value — put back, so "null cleared it" is not just "nothing ever
      // wrote it".
      const set = await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
        [field]: sent[field],
      });
      expect(set.statusCode, `value ${field}`).toBe(200);
      await expectPersisted("campaign", { id: created.id }, { [field]: asSent(field) });
    }
  });

  it("S11 422 — a FIXED campaign cannot have its currency cleared, and the old code stored it (#831)", async () => {
    // The null that must NOT be honoured, and the reason the repair is
    // `patchedValue` rather than "read the body first": the guard has to see
    // the state the request leaves behind. Before it, this answered 200 and
    // stored a FIXED campaign with no currency — which `campaignMatches`
    // compares against the cart's currency, so the sale applied to nothing
    // while the admin list still read `active: true`.
    const admin = await asAdmin(app, ["coupons:manage"]);
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    await bustCurrencyCache();
    const created = await makeCampaign(admin.cookie, {
      key: `fixed-${unique()}`,
      discountKind: "FIXED",
      value: 500,
      currencyCode: "EUR",
    });
    const res = expectError(
      await patch(`/admin/campaigns/${created.id}`, admin.cookie, { currencyCode: null }),
      422,
    );
    expect(res.details?.fields?.currencyCode).toBeTruthy();
    await expectPersisted("campaign", { id: created.id }, { currencyCode: "EUR" });

    // …and clearing it together with a move to PERCENT is accepted, because
    // then the resulting campaign does not need one. The pair is what shows the
    // check reads the REQUESTED state rather than the stored kind.
    const toPercent = await patch(`/admin/campaigns/${created.id}`, admin.cookie, {
      discountKind: "PERCENT",
      value: 1500,
      currencyCode: null,
    });
    expect(toPercent.statusCode).toBe(200);
    await expectPersisted("campaign", { id: created.id }, { currencyCode: null });
  });
});

// ---------------------------------------------------------------------------
// DELETE /admin/campaigns/{id}
// ---------------------------------------------------------------------------

describe("DELETE /admin/campaigns/{id} — calling a sale off", () => {
  it("S1 204 — the row is gone and the list loses it", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie);
    const res = await del(`/admin/campaigns/${created.id}`, admin.cookie);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    await expectGone("campaign", { id: created.id });
    expect((await get("/admin/campaigns", admin.cookie)).json().total).toBe(0);
  });

  it("S2 404 — a second delete, and an id that never existed, are the same refusal", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie);
    expect((await del(`/admin/campaigns/${created.id}`, admin.cookie)).statusCode).toBe(204);
    const second = await del(`/admin/campaigns/${created.id}`, admin.cookie);
    const never = await del(`/admin/campaigns/${MISSING_ID}`, admin.cookie);
    expectError(second, 404);
    expectError(never, 404);
    expect(second.json()).toEqual(never.json());
  });

  it("S3 🔴 — EIGHT concurrent deletes remove one row and answer 404, not 500 (#842)", async () => {
    // Was `it.skip`. The read-then-delete is one conditional statement now, so
    // there is no window between asking and answering. Eight rather than two,
    // for the reason S11 gives: this one was observed once in four whole-file
    // runs and never in isolation, so a two-way version would be green for the
    // wrong reason most of the time.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => del(`/admin/campaigns/${created.id}`, admin.cookie)),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 204)).toHaveLength(1);
    expect(codes.filter((c) => c === 404)).toHaveLength(7);
    await expectGone("campaign", { id: created.id });
  });

  it("S3b — the delete's own repository ANSWERS on a vanished row rather than throwing (#842)", async () => {
    // The deterministic half of S3, inverted. It used to assert
    // `rejects.toMatchObject({ code: "P2025" })` — the raw Prisma error that
    // escaped the handler as a 500. `deleteCampaign` is a conditional delete
    // now, so "already gone" is a `false` the caller must handle rather than an
    // exception nobody caught.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie);
    expect(await deleteCampaign(created.id), "the first delete removes it").toBe(true);
    expect(await deleteCampaign(created.id), "the second finds nothing and says so").toBe(false);
  });

  it("S4 — the key is released, so the same sale can be scheduled again", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie, { key: "seasonal" });
    await del(`/admin/campaigns/${created.id}`, admin.cookie);
    // Unlike a coupon code, which keeps its redemption history through the
    // orders that carry it, a campaign leaves nothing behind — so re-using the
    // key is a clean slate rather than an inherited one.
    const again = await post("/admin/campaigns", admin.cookie, body({ key: "seasonal" }));
    expect(again.statusCode).toBe(201);
    expect(again.json().campaign.id).not.toBe(created.id);
  });

  it("S5 401 then 403 — and the campaign is still there after both", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie);
    expectError(await del(`/admin/campaigns/${created.id}`), 401);
    const weak = await asAdminWithout(app, "coupons:manage");
    expectError(await del(`/admin/campaigns/${created.id}`, weak.cookie), 403);
    await expectPersisted("campaign", { id: created.id });
  });

  it("S6 — the delete is audited with the id that is no longer readable", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCampaign(admin.cookie);
    await del(`/admin/campaigns/${created.id}`, admin.cookie);
    const rows = await prisma.auditLog.findMany({ where: { action: "campaign.write" } });
    const deletion = rows.find((r) => JSON.stringify(r.metadata).includes("deleted"));
    expect(deletion).toMatchObject({ actorId: admin.id, targetId: created.id });
  });
});
