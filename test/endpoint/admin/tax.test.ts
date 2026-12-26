import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Capability } from "../../../src/services/authz/capabilities.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { resolveTaxContext } =
  await import("../../../src/services/commerce/tax/tax-context.service.js");
const { computeTax } = await import("../../../src/services/commerce/tax/compute.js");
type SupplyKind = "PHYSICAL" | "DIGITAL" | "SERVICE";
const { setVatIdProvider, resetVatIdProvider } =
  await import("../../../src/services/commerce/tax/vat-id-validator.js");
const { saveCustomerTaxProfile } =
  await import("../../../src/services/commerce/tax/customer-tax.service.js");

/**
 * Admin tax configuration, through the API (M30 T30.44, #613).
 *
 * Ten endpoints over the three tables the commerce engine computes from — classes, jurisdiction
 * zones and effective-dated rates — plus the resolver that explains which rate applies.
 *
 * **This surface is already deeply covered and this file does not repeat it.** Two integration
 * files carry the behaviour:
 *
 * - `test/integration/admin-tax.test.ts` — creating classes and zones, the one-default rule,
 *   duplicate and malformed keys, effective percentages including compound rates, **an overlapping
 *   window refused naming the rate it clashes with**, a successor accepted once the previous rate
 *   is closed, an inactive rate allowed to overlap, inverted windows, 404 on an unknown class or
 *   zone, the audit rows, and effective dating — the rate in force at a moment, a staged future
 *   rate ignored until its date, and a destination with no zone treated as untaxed.
 * - `test/integration/tax-place-of-supply.test.ts` — the whole cross-border matrix with its reason
 *   codes: reverse charge, export, exemption certificates, digital supply, disagreeing evidence.
 *
 * Between them AC1 and AC4 are already proved, and they are referenced rather than re-asserted.
 *
 * What this file adds is the route layer. In particular the **guard sweep**: the existing suite
 * checks the capability on `GET` and `POST /classes` only — two of the ten — so eight endpoints
 * had no test asserting that they are guarded at all. All ten are asserted here against all three
 * refusals: a guest, an admin holding a different capability, and a customer.
 *
 * 🔴 **The sweep proves those three refusals and cannot prove more, and it is worth being exact
 * about why.** The routes name three permissions — `tax.list`, `tax.create`, `tax.edit` — but all
 * three resolve to one capability, because `settings:manage` grants MANAGE over the whole `tax`
 * resource. So no actor exists who holds one and not another, and swapping a write endpoint's
 * guard for the read one is invisible to any test written against actors. Verified by sabotage:
 * `PATCH /admin/tax/rates/{id}` re-guarded with `can_list` leaves this file 33-for-33 green, and
 * the existing integration suite green too.
 *
 * That is a limit of what a permission test can establish, not a gap to paper over: a test can only
 * distinguish permissions that some actor distinguishes. Catching that swap needs a different
 * instrument — reading the route table — and it is out of scope here.
 *
 * One finding is pinned:
 *
 * - 🔴 **#953** `GET /admin/tax/resolve` reports a rate the engine will not charge. Both paths
 *   share `resolveTaxRate`, so the RATE cannot disagree; the treatment is structurally absent —
 *   the querystring cannot express a buyer and the response has nowhere to report one.
 */

let app: FastifyInstance;
let cookie: string;
let seq = 0;
const unique = () => `${(seq += 1)}${Math.random().toString(36).slice(2, 8)}`;
const AT = new Date("2026-06-01T00:00:00.000Z");

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  resetVatIdProvider();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  vi.clearAllMocks();
  await prisma.country.createMany({
    data: [
      { code: "IT", name: "Italy", isEu: true },
      { code: "DE", name: "Germany", isEu: true },
      { code: "US", name: "United States", isEu: false },
    ],
  });
  cookie = (await asAdmin(app, ["settings:manage"])).cookie;
});

const GUEST = Symbol("guest");
type Actor = string | typeof GUEST;

function request(method: string, url: string, payload?: unknown, actor: Actor | "" = "") {
  return app.inject({
    method: method as "GET",
    url,
    ...(actor === GUEST ? {} : { headers: { cookie: actor === "" ? cookie : (actor as string) } }),
    ...(payload !== undefined ? { payload } : {}),
  } as never);
}
const get = (url: string, actor: Actor | "" = "") => request("GET", url, undefined, actor);
const post = (url: string, body: unknown, actor: Actor | "" = "") =>
  request("POST", url, body, actor);
const patch = (url: string, body: unknown, actor: Actor | "" = "") =>
  request("PATCH", url, body, actor);

async function makeClass(over: Record<string, unknown> = {}) {
  const res = await post("/admin/tax/classes", { key: `c${unique()}`, name: "Standard", ...over });
  expect(res.statusCode, `class fixture failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json() as { id: string; key: string };
}
async function makeZone(over: Record<string, unknown> = {}) {
  const res = await post("/admin/tax/zones", { key: `z${unique()}`, name: "Zone", ...over });
  expect(res.statusCode, `zone fixture failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json() as { id: string; key: string };
}
async function makeRate(classKey: string, zoneKey: string, over: Record<string, unknown> = {}) {
  const res = await post("/admin/tax/rates", {
    taxClassKey: classKey,
    taxZoneKey: zoneKey,
    name: "VAT",
    components: [{ key: "vat", percent: 22 }],
    validFrom: "2020-01-01T00:00:00.000Z",
    ...over,
  });
  expect(res.statusCode, `rate fixture failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json() as { id: string };
}

async function expectGuarded(
  method: string,
  url: string,
  payload: unknown,
  weakCapabilities: readonly Capability[] = ["orders:manage"],
) {
  const weak = await asAdminWithCapability(app, weakCapabilities);
  const customer = await asUser(app);
  expectError(await request(method, url, payload, GUEST), 401, "UNAUTHORIZED");
  expectError(await request(method, url, payload, weak.cookie), 403, "FORBIDDEN");
  expectError(await request(method, url, payload, customer.cookie), 403, "FORBIDDEN");
}

// ---------------------------------------------------------------------------
describe("GET /admin/tax/classes — the classes a line can be taxed under", () => {
  it("S1 lists them with pagination meta", async () => {
    await makeClass({ name: "Standard" });
    await makeClass({ name: "Reduced" });

    const res = await get("/admin/tax/classes");
    expect(res.statusCode).toBe(200);
    expect(res.json().classes ?? res.json().items).toHaveLength(2);
  });

  it("S2 returns an empty list rather than an error", async () => {
    const res = await get("/admin/tax/classes");
    expect(res.statusCode).toBe(200);
    expect(res.json().classes ?? res.json().items).toEqual([]);
  });

  it("S3 refuses a guest, an admin without settings:manage and a customer", async () => {
    await expectGuarded("GET", "/admin/tax/classes", undefined);
  });
});

// ---------------------------------------------------------------------------
describe("POST /admin/tax/classes — naming a way to be taxed", () => {
  it("S1 creates one and persists its key and kind", async () => {
    const key = `reduced${unique()}`;
    const res = await post("/admin/tax/classes", {
      key,
      name: "Reduced rate",
      kind: "REDUCED",
      sortOrder: 5,
    });

    expect(res.statusCode).toBe(201);
    await expectPersisted("taxClass", { key }, { name: "Reduced rate", kind: "REDUCED" });
  });

  it("S2 refuses malformed bodies with 400, naming the field", async () => {
    expectValidationError(await post("/admin/tax/classes", { name: "No key" }), "key");
    expectValidationError(await post("/admin/tax/classes", { key: `k${unique()}` }), "name");
    expectValidationError(
      await post("/admin/tax/classes", { key: `k${unique()}`, name: "n", kind: "NOPE" }),
      "kind",
    );
    expectValidationError(
      await post("/admin/tax/classes", { key: `k${unique()}`, name: "n", stray: 1 }),
      "stray",
    );
    await expectRowCount("taxClass", {}, 0);
  });

  it("S3 refuses a guest, an admin without settings:manage and a customer", async () => {
    await expectGuarded("POST", "/admin/tax/classes", { key: `k${unique()}`, name: "n" });
    await expectRowCount("taxClass", {}, 0);
  });
});

// ---------------------------------------------------------------------------
describe("PATCH /admin/tax/classes/{id} — renaming or retargeting a class", () => {
  it("S1 changes only what it is given", async () => {
    const created = await makeClass({ name: "Standard", kind: "STANDARD" });

    const res = await patch(`/admin/tax/classes/${created.id}`, { name: "Renamed" });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "taxClass",
      { id: created.id },
      { name: "Renamed", key: created.key, kind: "STANDARD" },
    );
  });

  it("S2 answers 404 for an unknown id, and 400 for a schema-invalid body", async () => {
    expectError(await patch("/admin/tax/classes/not-a-real-id", { name: "X" }), 404, "NOT_FOUND");
    // Fastify judges the body before the handler looks the id up.
    expectValidationError(
      await patch("/admin/tax/classes/not-a-real-id", { kind: "NOPE" }),
      "kind",
    );
  });

  it("S3 refuses a guest, an admin without settings:manage and a customer", async () => {
    const created = await makeClass();
    await expectGuarded("PATCH", `/admin/tax/classes/${created.id}`, { name: "Hijacked" });
    await expectPersisted("taxClass", { id: created.id }, { name: "Standard" });
  });
});

// ---------------------------------------------------------------------------
describe("GET /admin/tax/zones — the jurisdictions a rate can belong to", () => {
  it("S1 lists them", async () => {
    await makeZone({ name: "Italy", countryCodes: ["IT"] });
    await makeZone({ name: "Everywhere", isDefault: true });

    const res = await get("/admin/tax/zones");
    expect(res.statusCode).toBe(200);
    expect(res.json().zones ?? res.json().items).toHaveLength(2);
  });

  it("S2 refuses a guest, an admin without settings:manage and a customer", async () => {
    await expectGuarded("GET", "/admin/tax/zones", undefined);
  });
});

// ---------------------------------------------------------------------------
describe("POST /admin/tax/zones — narrowing where a rate applies", () => {
  it("S1 creates one narrowed by country and persists the codes", async () => {
    const key = `de${unique()}`;
    const res = await post("/admin/tax/zones", {
      key,
      name: "Germany",
      countryCodes: ["DE"],
      priority: 10,
    });

    expect(res.statusCode).toBe(201);
    await expectPersisted("taxZone", { key }, { name: "Germany", priority: 10 });
    const row = await prisma.taxZone.findUniqueOrThrow({ where: { key } });
    expect(row.countryCodes).toEqual(["DE"]);
  });

  it("S2 refuses malformed bodies with 400, naming the field", async () => {
    expectValidationError(await post("/admin/tax/zones", { name: "No key" }), "key");
    expectValidationError(await post("/admin/tax/zones", { key: `z${unique()}` }), "name");
    expectValidationError(
      await post("/admin/tax/zones", { key: `z${unique()}`, name: "n", stray: 1 }),
      "stray",
    );
    await expectRowCount("taxZone", {}, 0);
  });

  it("S3 refuses a guest, an admin without settings:manage and a customer", async () => {
    await expectGuarded("POST", "/admin/tax/zones", { key: `z${unique()}`, name: "n" });
    await expectRowCount("taxZone", {}, 0);
  });
});

// ---------------------------------------------------------------------------
describe("PATCH /admin/tax/zones/{id} — retargeting a jurisdiction", () => {
  it("S1 changes the match dimensions and persists them", async () => {
    const created = await makeZone({ name: "Germany", countryCodes: ["DE"] });

    const res = await patch(`/admin/tax/zones/${created.id}`, { countryCodes: ["DE", "AT"] });
    expect(res.statusCode).toBe(200);
    const row = await prisma.taxZone.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.countryCodes).toEqual(["DE", "AT"]);
    expect(row.name, "a field not mentioned must survive").toBe("Germany");
  });

  it("S2 answers 404 for an unknown id", async () => {
    expectError(await patch("/admin/tax/zones/not-a-real-id", { name: "X" }), 404, "NOT_FOUND");
  });

  it("S3 refuses a guest, an admin without settings:manage and a customer", async () => {
    const created = await makeZone();
    await expectGuarded("PATCH", `/admin/tax/zones/${created.id}`, { name: "Hijacked" });
    await expectPersisted("taxZone", { id: created.id }, { name: "Zone" });
  });
});

// ---------------------------------------------------------------------------
describe("GET /admin/tax/rates — the effective-dated rates, and what they come to", () => {
  it("S1 lists rates and reports an effective percentage", async () => {
    const cls = await makeClass();
    const zone = await makeZone({ countryCodes: ["IT"] });
    await makeRate(cls.key, zone.key);

    const res = await get("/admin/tax/rates");
    expect(res.statusCode).toBe(200);
    const rows = res.json().rates ?? res.json().items;
    expect(rows).toHaveLength(1);
    // The effective percentage is the reason this list exists rather than a raw table dump:
    // a compound rate's components do not add up by inspection.
    expect(rows[0]).toHaveProperty("effectivePercent");
  });

  it("S2 filters by class and by zone", async () => {
    const one = await makeClass();
    const two = await makeClass();
    const zone = await makeZone({ countryCodes: ["IT"] });
    await makeRate(one.key, zone.key);
    await makeRate(two.key, zone.key);

    const filtered = await get(`/admin/tax/rates?classKey=${one.key}`);
    expect(filtered.statusCode).toBe(200);
    expect(filtered.json().rates ?? filtered.json().items).toHaveLength(1);
  });

  it("S3 refuses a guest, an admin without settings:manage and a customer", async () => {
    await expectGuarded("GET", "/admin/tax/rates", undefined);
  });
});

// ---------------------------------------------------------------------------
describe("POST /admin/tax/rates — an effective-dated percentage", () => {
  it("S1 creates one and persists its components and window", async () => {
    const cls = await makeClass();
    const zone = await makeZone({ countryCodes: ["IT"] });

    const res = await post("/admin/tax/rates", {
      taxClassKey: cls.key,
      taxZoneKey: zone.key,
      name: "IT 22%",
      components: [{ key: "vat", percent: 22 }],
      validFrom: "2020-01-01T00:00:00.000Z",
    });
    expect(res.statusCode).toBe(201);
    const row = await prisma.taxRate.findFirstOrThrow({ where: { name: "IT 22%" } });
    expect(row.components).toEqual([{ key: "vat", percent: 22 }]);
    expect(row.validTo, "an open-ended rate has no end").toBeNull();
  });

  it("S2 refuses malformed bodies with 400, naming the field", async () => {
    const cls = await makeClass();
    const zone = await makeZone();
    const ok = {
      taxClassKey: cls.key,
      taxZoneKey: zone.key,
      name: "R",
      components: [{ key: "vat", percent: 22 }],
    };
    expectValidationError(
      await post("/admin/tax/rates", { ...ok, taxClassKey: undefined }),
      "taxClassKey",
    );
    expectValidationError(await post("/admin/tax/rates", { ...ok, name: undefined }), "name");
    // `minItems: 1` — a rate with no components is a rate that charges nothing while looking set.
    expectValidationError(await post("/admin/tax/rates", { ...ok, components: [] }), "components");
    expectValidationError(await post("/admin/tax/rates", { ...ok, stray: 1 }), "stray");
    await expectRowCount("taxRate", {}, 0);
  });

  it("S3 answers 404 for a class or zone that does not exist", async () => {
    const zone = await makeZone();
    expectError(
      await post("/admin/tax/rates", {
        taxClassKey: "no-such-class",
        taxZoneKey: zone.key,
        name: "R",
        components: [{ key: "vat", percent: 22 }],
      }),
      404,
      "NOT_FOUND",
    );
  });

  it("S4 refuses a guest, an admin without settings:manage and a customer", async () => {
    const cls = await makeClass();
    const zone = await makeZone();
    await expectGuarded("POST", "/admin/tax/rates", {
      taxClassKey: cls.key,
      taxZoneKey: zone.key,
      name: "R",
      components: [{ key: "vat", percent: 22 }],
    });
    await expectRowCount("taxRate", {}, 0);
  });

  // The overlapping-window refusal, the closed-successor acceptance, the inactive-rate exception
  // and the inverted window are proved in `test/integration/admin-tax.test.ts` under `rates` and
  // `effective dating` (AC1). Not repeated: they are one rule each and a second test of a rule
  // disagrees the day the rule changes.
});

// ---------------------------------------------------------------------------
describe("PATCH /admin/tax/rates/{id} — changing a rate that orders were priced with", () => {
  it("S1 🔴 leaves an already-placed order's taxBreakdown untouched (AC3)", async () => {
    const cls = await makeClass();
    const zone = await makeZone({ countryCodes: ["IT"] });
    const rate = await makeRate(cls.key, zone.key, { name: "IT 22%" });

    const order = await prisma.order.create({
      data: {
        orderNumber: `TX-${unique()}`,
        email: "buyer@example.com",
        subtotalCents: 12200,
        totalCents: 12200,
        netCents: 10000,
        vatCents: 2200,
        taxBreakdown: [{ key: "vat", percent: 22, amountMinor: 2200 }],
      },
    });
    const before = JSON.stringify(order.taxBreakdown);

    const res = await patch(`/admin/tax/rates/${rate.id}`, {
      components: [{ key: "vat", percent: 25 }],
    });
    expect(res.statusCode).toBe(200);

    // The snapshot is the invoice. A rate change that reached back into placed orders would
    // silently restate what customers were charged, and nothing downstream would question it.
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(JSON.stringify(after.taxBreakdown)).toBe(before);
    expect(after.vatCents).toBe(2200);
  });

  it("S2 answers 404 for an unknown id", async () => {
    expectError(await patch("/admin/tax/rates/not-a-real-id", { name: "X" }), 404, "NOT_FOUND");
  });

  it("S3 refuses a guest, an admin without settings:manage and a customer", async () => {
    const cls = await makeClass();
    const zone = await makeZone();
    const rate = await makeRate(cls.key, zone.key, { name: "IT 22%" });
    await expectGuarded("PATCH", `/admin/tax/rates/${rate.id}`, { name: "Hijacked" });
    await expectPersisted("taxRate", { id: rate.id }, { name: "IT 22%" });
  });
});

// ---------------------------------------------------------------------------
describe("GET /admin/tax/resolve — which rate applies, and the half it does not tell you", () => {
  /** The shop the engine and the preview are both asked about. */
  async function seedShop() {
    await prisma.contentType.create({
      data: {
        key: "products",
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
    // 🔴 The seller's own zone, deliberately NOT the catch-all. A fixture where
    // the origin falls through to the default zone cannot tell "resolved at the
    // place of supply" from "resolved at the establishment" — the two produce
    // the same number, and the export scenario below would pass either way.
    const it = await prisma.taxZone.create({
      data: { key: "it", name: "Italy", countryCodes: ["IT"], priority: 10 },
    });
    await prisma.taxRate.createMany({
      data: [
        {
          taxClassId: standard.id,
          taxZoneId: world.id,
          name: "Rest of world 10%",
          components: [{ key: "vat", percent: 10 }],
          validFrom: new Date("2020-01-01"),
        },
        {
          taxClassId: standard.id,
          taxZoneId: it.id,
          name: "IT 22%",
          components: [{ key: "vat", percent: 22 }],
          validFrom: new Date("2020-01-01"),
        },
        {
          taxClassId: standard.id,
          taxZoneId: de.id,
          name: "DE 19%",
          components: [{ key: "vat", percent: 19 }],
          validFrom: new Date("2020-01-01"),
        },
      ],
    });
  }

  /** What checkout would actually charge, for the same shop and destination. */
  async function engineFor(input: {
    countryCode: string;
    userId?: string;
    supplyKind?: SupplyKind;
  }) {
    const context = await resolveTaxContext({
      typeKey: "products",
      at: AT,
      // Both, because the preview is handed ONE address and gives it to both —
      // an engine control that fed only `shipping` would be comparing two
      // different questions and calling the difference agreement.
      shipping: { countryCode: input.countryCode },
      billing: { countryCode: input.countryCode },
      // …and ONE item of evidence, because one address is one (#1317).
      evidence: { billingCountry: input.countryCode },
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.supplyKind ? { supplyKind: input.supplyKind } : {}),
    });
    const result = computeTax({
      currency: { code: "EUR", minorUnit: 2 },
      behavior: context.behavior,
      lines: [{ id: "l1", amountMinor: 12200 }],
      rates: context.rates,
      ...(context.defaultClassKey ? { defaultClassKey: context.defaultClassKey } : {}),
      rounding: { strategy: context.rounding },
      zeroRated: context.treatment.zeroRated,
    });
    return { context, result };
  }

  it("S1 resolves the rate and says how specifically the zone matched", async () => {
    await seedShop();

    const res = await get("/admin/tax/resolve?country=DE&classKey=standard");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      classKey: "standard",
      zoneKey: "de",
      zoneLevel: "country",
    });
    expect(res.json().rate.components).toEqual([{ key: "vat", percent: 19 }]);
  });

  it("S2 falls to the default zone for a destination with no zone of its own", async () => {
    await seedShop();

    const res = await get("/admin/tax/resolve?country=US&classKey=standard");
    expect(res.statusCode).toBe(200);
    expect(res.json().zoneKey).toBe("world");
    expect(res.json().rate.components).toEqual([{ key: "vat", percent: 10 }]);
  });

  it("S3 agrees with the engine on the RATE, which is guaranteed by shared code", async () => {
    await seedShop();

    const { context } = await engineFor({ countryCode: "DE" });
    const preview = await get("/admin/tax/resolve?country=DE&classKey=standard");

    // Both call `resolveTaxRate`, so this cannot drift. Asserted anyway, because "they share a
    // function" is a fact about today's wiring and this is the scenario that notices if one of
    // them is ever given its own copy.
    expect(context.rates["standard"]).toEqual(preview.json().rate.components);
  });

  it("S4 reports the treatment that zero-rates a reverse-charge buyer (#953)", async () => {
    await seedShop();
    setVatIdProvider({
      key: "fake",
      check: () => Promise.resolve({ valid: true, name: "Acme GmbH" }),
    });
    const customer = await prisma.user.create({ data: { email: `biz${unique()}@de.example` } });
    await saveCustomerTaxProfile(
      customer.id,
      { isBusiness: true, vatId: "DE136695976" },
      { at: AT },
    );

    const { context, result } = await engineFor({ countryCode: "DE", userId: customer.id });
    const preview = await get(
      `/admin/tax/resolve?country=DE&classKey=standard&typeKey=products&userId=${customer.id}&at=${AT.toISOString()}`,
    );

    // The engine zero-rates this sale and names why.
    expect(context.treatment).toMatchObject({ kind: "reverse_charge", reverseCharge: true });
    expect(result.taxMinor).toBe(0);
    expect(result.zeroRatedReason).toBe("reverse_charge");

    // And so, now, does the preview — which is the whole of #953.
    expect(preview.statusCode).toBe(200);
    expect(preview.json().treatment).toMatchObject({
      kind: "reverse_charge",
      zeroRated: true,
      reverseCharge: true,
      zeroRatedReason: "reverse_charge",
      noteKey: "tax.note.reverse_charge_goods",
    });
    // 🔴 And the rate reported is 22%, the ITALIAN one — not Germany's 19%.
    // That is not a bug and not the rate "but for the treatment": a zero-rated
    // sale out of a tax-inclusive price is unwound at the rate baked INTO the
    // price, which is the seller's own. The engine resolves it at the origin
    // for this case, and the preview reports the engine's own number (S6b).
    expect(preview.json().rate.components).toEqual([{ key: "vat", percent: 22 }]);
    expect(preview.json().rate.components).toEqual(context.rates["standard"]);
  });

  it("S4b names the buyer it was NOT given, rather than answering as if it had one", async () => {
    await seedShop();
    setVatIdProvider({
      key: "fake",
      check: () => Promise.resolve({ valid: true, name: "Acme GmbH" }),
    });
    const customer = await prisma.user.create({ data: { email: `biz${unique()}@de.example` } });
    await saveCustomerTaxProfile(
      customer.id,
      { isBusiness: true, vatId: "DE136695976" },
      { at: AT },
    );

    const anonymous = await get(
      `/admin/tax/resolve?country=DE&classKey=standard&typeKey=products&at=${AT.toISOString()}`,
    );

    // 🔴 The same destination, the same shop, no customer named: a consumer
    // sale, charged. The endpoint answers the question it was asked, and
    // `buyer: null` says which question that was — so an admin cannot read a
    // consumer answer as the business one.
    expect(anonymous.json().treatment).toMatchObject({ kind: "standard", zeroRated: false });
    expect(anonymous.json().rate.components).toEqual([{ key: "vat", percent: 19 }]);
    expect(anonymous.json().buyer).toBeNull();
  });

  it("S5 accepts the buyer, the supply kind and the type that decide the answer (#953)", async () => {
    await seedShop();
    const customer = await prisma.user.create({ data: { email: `biz${unique()}@de.example` } });

    const res = await get(
      `/admin/tax/resolve?country=DE&classKey=standard&typeKey=products&supplyKind=DIGITAL&userId=${customer.id}`,
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ supplyKind: "DIGITAL", typeKey: "products" });

    // Still closed to anything else — `additionalProperties: false` is what made
    // the old contract unable to be told about a buyer, and widening it for the
    // three inputs that decide treatment is not the same as opening it.
    expectValidationError(await get("/admin/tax/resolve?country=DE&isBusiness=true"), "isBusiness");
    expectValidationError(
      await get("/admin/tax/resolve?country=DE&supplyKind=RENTAL"),
      "supplyKind",
    );
  });

  it("S6 returns the same treatment the engine would apply, across four shapes (AC2)", async () => {
    await seedShop();
    setVatIdProvider({
      key: "fake",
      check: () => Promise.resolve({ valid: true, name: "Acme GmbH" }),
    });
    const business = await prisma.user.create({ data: { email: `biz${unique()}@de.example` } });
    await saveCustomerTaxProfile(
      business.id,
      { isBusiness: true, vatId: "DE136695976" },
      { at: AT },
    );
    const consumer = await prisma.user.create({ data: { email: `con${unique()}@de.example` } });

    const cases: {
      label: string;
      countryCode: string;
      userId?: string;
      supplyKind?: SupplyKind;
    }[] = [
      { label: "domestic consumer", countryCode: "IT" },
      { label: "intra-union consumer", countryCode: "DE", userId: consumer.id },
      { label: "intra-union business, confirmed id", countryCode: "DE", userId: business.id },
      { label: "export", countryCode: "US" },
      { label: "digital supply", countryCode: "DE", supplyKind: "DIGITAL" },
    ];

    for (const scenario of cases) {
      const { context } = await engineFor(scenario);
      const query = new URLSearchParams({
        country: scenario.countryCode,
        classKey: "standard",
        typeKey: "products",
        at: AT.toISOString(),
        ...(scenario.userId ? { userId: scenario.userId } : {}),
        ...(scenario.supplyKind ? { supplyKind: scenario.supplyKind } : {}),
      });
      const preview = await get(`/admin/tax/resolve?${query.toString()}`);
      expect(preview.statusCode, scenario.label).toBe(200);
      const body = preview.json();

      // The four things a rate alone could not tell you, compared against the
      // engine's own answer rather than against a second copy of the rules.
      expect(body.treatment.kind, scenario.label).toBe(context.treatment.kind);
      expect(body.treatment.zeroRated, scenario.label).toBe(context.treatment.zeroRated !== null);
      expect(body.treatment.reverseCharge, scenario.label).toBe(context.treatment.reverseCharge);
      expect(body.place, scenario.label).toMatchObject({
        countryCode: context.place.address.countryCode,
        basisUsed: context.place.basisUsed,
        reason: context.place.reason,
      });
      // 🔴 And the number itself: the engine's own components, not a second
      // resolution that happens to agree today.
      expect(body.rate?.components ?? [], scenario.label).toEqual(context.rates["standard"]);
      expect(body.zoneKey, scenario.label).toBe(context.zoneKey);
    }
  });

  it("S6b backs an exported inclusive price out at the SELLER's rate, as the engine does", async () => {
    await seedShop();

    // An Italian shop selling to the US: zero-rated, but a €122 tax-inclusive
    // price still has to have 22% taken back out of it — the ITALIAN 22%, not
    // the American zone's rate. The engine resolves the rate at the origin for
    // exactly this case, and a preview that resolved it at the place of supply
    // would report the destination's and be wrong by the whole amount.
    const { context, result } = await engineFor({ countryCode: "US" });
    expect(context.treatment.kind).toBe("export");
    expect(result.taxMinor).toBe(0);
    expect(result.netMinor).toBe(10000);

    const preview = await get(
      `/admin/tax/resolve?country=US&classKey=standard&typeKey=products&at=${AT.toISOString()}`,
    );
    expect(preview.json().rate.components).toEqual([{ key: "vat", percent: 22 }]);
    // 🔴 And the zone reported is `world` — where the sale is TAXED — not the
    // `it` zone the 22% came from. The two are different rows here on purpose:
    // that is what makes this scenario able to tell the right answer from the
    // plausible one. The engine draws the same distinction; so does this.
    expect(preview.json().zoneKey).toBe("world");
    expect(preview.json().zoneKey).toBe(context.zoneKey);
    expect(preview.json().place.countryCode).toBe("US");
  });

  it("🔒 S6e an operator of one organisation is told of its own people only (#348)", async () => {
    await seedShop();
    const { asOperatorIn } = await import("../../helpers/actors.js");
    const { makePersonOf } = await import("../../helpers/people.js");
    setVatIdProvider({ key: "fake", check: () => Promise.resolve({ valid: true, name: "Acme" }) });
    const customer = await prisma.user.create({ data: { email: `biz${unique()}@de.example` } });
    await saveCustomerTaxProfile(
      customer.id,
      { isBusiness: true, vatId: "DE136695976" },
      { at: AT },
    );
    const org = await prisma.organization.create({
      data: { key: `o${unique()}`, name: "Another" },
    });
    const operator = await asOperatorIn(app, org, ["settings:manage"]);
    const ask = (userId: string) =>
      app.inject({
        method: "GET",
        url: `/admin/tax/resolve?country=DE&classKey=standard&typeKey=products&userId=${userId}`,
        headers: operator.headers,
      });

    // Another's customer is answered as nobody is: no standing, and no "exists".
    const theirs = await ask(customer.id);
    const nobody = await ask("no-such-user");
    expect([theirs.statusCode, theirs.body]).toEqual([404, nobody.body]);
    expect(theirs.json().error.key).toBe("user.not_found");

    await makePersonOf(customer.id, org.id);
    const ours = await ask(customer.id);
    expect(ours.statusCode, ours.body).toBe(200);
    expect(ours.json().buyer).toMatchObject({ isBusiness: true, vatIdCountry: "DE" });
    // Whoever speaks for the instance asks about anybody, as before.
    expect(
      (await get(`/admin/tax/resolve?country=DE&classKey=standard&userId=${customer.id}`))
        .statusCode,
    ).toBe(200);
  });

  it("S6c says the shop's name for a certificate-exempt buyer, and masks the VAT id", async () => {
    await seedShop();
    setVatIdProvider({
      key: "fake",
      check: () => Promise.resolve({ valid: true, name: "Acme GmbH" }),
    });
    const customer = await prisma.user.create({ data: { email: `biz${unique()}@de.example` } });
    await saveCustomerTaxProfile(
      customer.id,
      { isBusiness: true, vatId: "DE136695976" },
      { at: AT },
    );

    const preview = await get(
      `/admin/tax/resolve?country=DE&classKey=standard&typeKey=products&userId=${customer.id}&at=${AT.toISOString()}`,
    );

    // 🔴 The buyer block is the snapshot's own — the shape already written to
    // `Order.taxSnapshot` — so a VAT id cannot reach this response through an
    // oversight here. It reports the COUNTRY and whether it was confirmed.
    expect(preview.json().buyer).toMatchObject({
      isBusiness: true,
      vatIdCountry: "DE",
      vatIdValid: true,
    });
    expect(JSON.stringify(preview.json())).not.toContain("136695976");
  });

  it("S6d says the shop charges no tax, rather than showing a rate it will not apply", async () => {
    await seedShop();
    await prisma.contentType.create({
      data: {
        key: "downloads",
        name: "Downloads",
        kind: "COLLECTION",
        isRoutable: true,
        config: {
          sale: { enabled: true, values: { tax_behavior: "NONE", tax_origin_country: "IT" } },
        },
      },
    });

    const preview = await get(
      `/admin/tax/resolve?country=DE&classKey=standard&typeKey=downloads&at=${AT.toISOString()}`,
    );

    // 🔴 Germany's 19% is configured and would resolve. The engine charges
    // nothing for this type, so the preview reports nothing — and names the
    // switch, because an empty component list otherwise reads identically to
    // "no rate is configured for Germany", which is a different answer with a
    // different fix.
    expect(preview.json().behavior).toBe("NONE");
    expect(preview.json().rate.components).toEqual([]);

    const { context } = await resolveTaxContext({
      typeKey: "downloads",
      at: AT,
      shipping: { countryCode: "DE" },
      billing: { countryCode: "DE" },
      classKeys: ["standard"],
    }).then((c) => ({ context: c }));
    expect(context.rates["standard"] ?? []).toEqual([]);
  });

  it("S7 refuses a guest, an admin without settings:manage and a customer", async () => {
    await expectGuarded("GET", "/admin/tax/resolve?country=IT", undefined);
  });

  it("S8 one address is one item of evidence: the two-matching rule is not met by it (#1317)", async () => {
    await seedShop();
    for (const supplyKind of ["DIGITAL", "SERVICE"]) {
      const one = await get(
        `/admin/tax/resolve?country=DE&classKey=standard&typeKey=products&supplyKind=${supplyKind}`,
      );
      expect(one.statusCode).toBe(200);
      expect(one.json().place, supplyKind).toMatchObject({
        countryCode: "DE",
        reason: "digital_evidence_fallback",
      });
      expect(one.json().evidence, supplyKind).toEqual({
        policy: "require_two_matching",
        items: [{ source: "billingCountry", countryCode: "DE" }],
        countryCode: "DE",
        agreeing: 1,
        conflict: false,
        satisfied: false,
      });
    }
  });

  it("S9 a second item, given as its own parameter, meets the rule or contradicts the first", async () => {
    await seedShop();
    const base =
      "/admin/tax/resolve?country=DE&classKey=standard&typeKey=products&supplyKind=DIGITAL";

    const agreeing = (await get(`${base}&ipCountry=de`)).json();
    expect(agreeing.place.reason).toBe("digital_evidence");
    expect(agreeing.evidence).toMatchObject({ agreeing: 2, satisfied: true, conflict: false });

    const contradicting = (await get(`${base}&ipCountry=FR`)).json();
    expect(contradicting.place).toMatchObject({
      countryCode: "DE",
      reason: "digital_evidence_fallback",
    });
    expect(contradicting.evidence).toMatchObject({ satisfied: false, conflict: true });

    expectValidationError(await get(`${base}&ipCountry=Germany`), "ipCountry");
  });

  it("S10 a service supplied in person is placed by its own rule, not by the customer's address (#1322)", async () => {
    await seedShop();
    const base =
      "/admin/tax/resolve?country=DE&classKey=standard&typeKey=products&supplyKind=SERVICE_IN_PERSON";

    // To a consumer in Germany: the Italian supplier's establishment.
    const consumer = (await get(base)).json();
    expect(consumer.supplyKind).toBe("SERVICE_IN_PERSON");
    expect(consumer.place).toMatchObject({
      countryCode: "IT",
      basisUsed: "origin",
      reason: "service_supplier_establishment",
    });
    expect(consumer.treatment).toMatchObject({ kind: "domestic", zeroRated: false });

    // Tied to a place: where it is performed.
    const performed = (await get(`${base}&performedIn=de`)).json();
    expect(performed.place).toMatchObject({ countryCode: "DE", reason: "service_performed" });
    expect(performed.zoneKey).toBe("de");

    // To a business with a confirmed VAT id: the customer's establishment,
    // and so a reverse charge (Art. 44 and 196).
    const business = await prisma.user.create({ data: { email: `biz${unique()}@de.example` } });
    await saveCustomerTaxProfile(
      business.id,
      { isBusiness: true, vatId: "DE136695976" },
      { at: AT },
    );
    const b2b = (await get(`${base}&userId=${business.id}&at=${AT.toISOString()}`)).json();
    expect(b2b.place).toMatchObject({
      countryCode: "DE",
      basisUsed: "billing",
      reason: "service_customer_establishment",
    });
    expect(b2b.treatment).toMatchObject({ kind: "reverse_charge", reverseCharge: true });

    expectValidationError(await get(`${base}&performedIn=Berlin`), "performedIn");
  });
});
