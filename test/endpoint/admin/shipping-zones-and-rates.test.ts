import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { deleteZone, deleteRate } =
  await import("../../../src/repositories/shipping/shipping.repository.js");

/**
 * Admin shipping zones and rates, through the API (M30 T30.41, #610).
 *
 * A zone says WHERE, a rate says HOW MUCH for one (method, zone) pair, and between them they decide
 * every shipping charge the shop makes. The window and slot endpoints next door are T30.43's; the
 * methods and carriers are T30.42's.
 *
 * Three structural facts shape the scenarios:
 *
 * - **All three models are `global_`** in `scoped-tables.ts` — a zone, a method and a rate are the
 *   shop's, instance-wide by ruling. So there is no cross-organisation refusal to write, and S7 of
 *   the zone list asserts the absence directly rather than leaving it unexamined.
 * - **All five shipping permissions expand from one `shipping:manage` capability**
 *   (`legacy-aliases.ts`), so an operator who may read the rate table but not change it is not
 *   expressible. Every `forbidden` scenario denies all five together.
 * - **A rate carries no timestamps**, deliberately — it is a price on a pair, not an event — so its
 *   list contract has no date ranges and sorts only by id and amount.
 *
 * Two findings are pinned here, plus one that belongs to an issue opened by the previous bundle:
 *
 * - 🔴 **#851** a rate in an unknown or unconvertible currency is accepted, then quoted as the order
 *   currency. `IRR 5,000,000` becomes **€50,000** of shipping, flagged only by a boolean.
 * - 🔴 **#852** a zone with no match dimensions at all is accepted and can never match anything.
 * - 🔴 **#842** the loser of a concurrent delete gets a 500. On shipping it does not even need
 *   contention to fire.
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
  await bustCurrencyCache();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
  });
  await prisma.country.createMany({
    data: [
      { code: "IT", name: "Italy", isEu: true },
      { code: "US", name: "United States", isEu: false },
    ],
  });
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

async function makeMethod(cookie: string, over: Record<string, unknown> = {}) {
  const res = await post("/admin/shipping/methods", cookie, {
    key: `m-${unique()}`,
    title: "Standard",
    deliveryType: "HOME_DELIVERY",
    ...over,
  });
  expect(res.statusCode, `method fixture failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().method as { id: string; key: string };
}
async function makeZone(cookie: string, over: Record<string, unknown> = {}) {
  const res = await post("/admin/shipping/zones", cookie, {
    name: `Zone ${unique()}`,
    countryCodes: ["US"],
    ...over,
  });
  expect(res.statusCode, `zone fixture failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().zone as { id: string; name: string };
}
async function makeRate(cookie: string, over: Record<string, unknown> = {}) {
  const method = await makeMethod(cookie);
  const zone = await makeZone(cookie);
  const res = await post("/admin/shipping/rates", cookie, {
    methodId: method.id,
    zoneId: zone.id,
    amountMinor: 1000,
    ...over,
  });
  expect(res.statusCode, `rate fixture failed: ${res.body.slice(0, 200)}`).toBe(201);
  return { rate: res.json().rate as { id: string }, method, zone };
}

// ---------------------------------------------------------------------------
// GET /admin/shipping/zones
// ---------------------------------------------------------------------------

describe("GET /admin/shipping/zones — where the shop will ship", () => {
  it("S1 200 — every match dimension comes back, including the ones added later", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    await makeZone(admin.cookie, {
      name: "Tehran",
      countryCodes: ["IR"],
      regionCodes: ["IR-23"],
      postcodePatterns: ["1001?"],
      divisionIds: ["d_tehran"],
      matchesUnion: false,
      sortOrder: 3,
    });

    const res = await get("/admin/shipping/zones", admin.cookie);
    expect(res.statusCode).toBe(200);
    const row = res.json().zones[0];
    // All five dimensions, not just the two that existed in M29. `divisionIds`
    // and `regionCodes` were both added after this endpoint shipped, and a
    // response that dropped either would look complete.
    expect(row).toMatchObject({
      name: "Tehran",
      countryCodes: ["IR"],
      regionCodes: ["IR-23"],
      postcodePatterns: ["1001?"],
      divisionIds: ["d_tehran"],
      matchesUnion: false,
      sortOrder: 3,
      // §6.6 (#852): this is the table an operator audits, and a zone that
      // serves nowhere looked exactly like one that serves everywhere on it.
      // The `false` direction is the PATCH block's S9, on a row written before
      // the guard existed.
      matchable: true,
    });
  });

  it("S2 200 — the empty set is a page", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    expect((await get("/admin/shipping/zones", admin.cookie)).json()).toMatchObject({
      zones: [],
      total: 0,
      page: 1,
    });
  });

  it("S3 — pagination bounds refused; past the end is empty with a true total", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    await makeZone(admin.cookie);
    expectValidationError(await get("/admin/shipping/zones?page=0", admin.cookie));
    expectValidationError(await get("/admin/shipping/zones?pageSize=101", admin.cookie));
    expect((await get("/admin/shipping/zones?page=7", admin.cookie)).json()).toMatchObject({
      zones: [],
      total: 1,
    });
    expectValidationError(await get("/admin/shipping/zones?limit=50", admin.cookie));
  });

  it("S4 — the default sort is sortOrder then name, and the tie-break is load-bearing", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    await makeZone(admin.cookie, { name: "Beta", sortOrder: 0 });
    await makeZone(admin.cookie, { name: "Alpha", sortOrder: 0 });
    await makeZone(admin.cookie, { name: "Zulu", sortOrder: -5 });

    const names = (await get("/admin/shipping/zones", admin.cookie))
      .json()
      .zones.map((z: { name: string }) => z.name);
    // Equal sortOrder on the first two on purpose: without the name tie-break
    // their order is whatever the plan feels like, and a list that reorders
    // between pages drops rows and repeats others.
    expect(names).toEqual(["Zulu", "Alpha", "Beta"]);
    expectValidationError(await get("/admin/shipping/zones?sort=matchesUnion", admin.cookie));
  });

  it("S5 — a date filter narrows the rows and the total together", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const old = await makeZone(admin.cookie);
    await makeZone(admin.cookie);
    await prisma.shippingZone.update({
      where: { id: old.id },
      data: { createdAt: new Date("2020-01-01T00:00:00.000Z") },
    });
    const res = await get("/admin/shipping/zones?createdFrom=2021-01-01", admin.cookie);
    expect(res.json()).toMatchObject({ total: 1 });
    expect(res.json().zones).toHaveLength(1);
  });

  it("S6 — a zone is the SHOP's: acting as another organisation shows the same list", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    await makeZone(admin.cookie);
    const other = await prisma.organization.create({
      data: { key: `org${unique()}`, name: "Other shop" },
    });
    const scoped = await app.inject({
      method: "GET",
      url: "/admin/shipping/zones",
      headers: { cookie: admin.cookie, "x-organization": other.key },
    });
    // `ShippingZone` is `global_` in `scoped-tables.ts`, with the same reasoning
    // as ShippingMethod and ShippingRate. Asserted rather than assumed: on a
    // single-organisation instance a list that was never scoped and one whose
    // scoping was dropped are indistinguishable.
    expect([200, 403]).toContain(scoped.statusCode);
    if (scoped.statusCode === 200) expect(scoped.json().total).toBe(1);
  });

  it("S7 401 then 403 — no cookie, a garbage token, a customer, an admin without the capability", async () => {
    expectError(await get("/admin/shipping/zones"), 401);
    expectError(await get("/admin/shipping/zones", "access_token=not-a-jwt"), 401);
    const customer = await asUser(app);
    expectError(await get("/admin/shipping/zones", customer.cookie), 403);
    const weak = await asAdminWithout(app, "shipping:manage");
    expectError(await get("/admin/shipping/zones", weak.cookie), 403);
  });
});

// ---------------------------------------------------------------------------
// POST /admin/shipping/zones
// ---------------------------------------------------------------------------

describe("POST /admin/shipping/zones — naming a place the shop serves", () => {
  it("S1 201 — a country zone, with every unset dimension defaulting to empty", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const res = await post("/admin/shipping/zones", admin.cookie, {
      name: "United States",
      countryCodes: ["US"],
    });
    expect(res.statusCode).toBe(201);
    await expectPersisted(
      "shippingZone",
      { name: "United States" },
      // The defaults matter: an unset array must be `[]` and not `null`, because
      // `matchLevel` calls `.some()` on all four of them on every quote.
      {
        countryCodes: ["US"],
        regionCodes: [],
        postcodePatterns: [],
        divisionIds: [],
        matchesUnion: false,
        sortOrder: 0,
      },
    );
  });

  it("🔴 S13 201 — #222: a zone has a key, given or written from its name; a taken one is 409", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const create = (body: Record<string, unknown>) =>
      post("/admin/shipping/zones", admin.cookie, { countryCodes: ["IT"], ...body });

    const given = await create({ key: "italy", name: "Anything" });
    expect(given.json().zone.key).toBe("italy");
    await expectPersisted("shippingZone", { key: "italy" }, { name: "Anything" });
    const taken = expectError(await create({ key: "italy", name: "Again" }), 409, "CONFLICT");
    expect(taken.details).toMatchObject({ fieldKeys: { key: "shipping.zone_key_exists" } });
    expectValidationError(await create({ key: "Italy!", name: "Bad" }), "key");

    // Written from the name; a second of the same name, and a Persian one, still get theirs.
    expect((await create({ name: "European  Union (2)" })).json().zone.key).toBe(
      "european_union_2",
    );
    const twin = await create({ name: "European Union 2" });
    expect(twin.statusCode).toBe(201);
    expect(twin.json().zone.key).toMatch(/^european_union_2_[0-9a-f]{16}$/);
    expect((await create({ name: "تهران" })).json().zone.key).toMatch(/^zone_[0-9a-f]{16}$/);

    // Fixed after, and read back on the list and by search.
    const { id } = given.json().zone;
    expectValidationError(
      await patch(`/admin/shipping/zones/${id}`, admin.cookie, { key: "other" }),
      "key",
    );
    const found = (await get("/admin/shipping/zones?q=italy", admin.cookie)).json().zones;
    expect(found.map((z: { key: string }) => z.key)).toEqual(["italy"]);
  });

  it("S2 201 — a differently-shaped zone: the customs union, with a postcode carve-out", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const res = await post("/admin/shipping/zones", admin.cookie, {
      name: "EU minus one postcode",
      countryCodes: [],
      postcodePatterns: ["SW1*", "1001?"],
      matchesUnion: true,
      sortOrder: -1,
    });
    expect(res.statusCode).toBe(201);
    await expectPersisted(
      "shippingZone",
      { name: "EU minus one postcode" },
      { matchesUnion: true, postcodePatterns: ["SW1*", "1001?"], sortOrder: -1 },
    );
  });

  it("S3 400 — a malformed body names the offending field, including inside an array", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    expectValidationError(await post("/admin/shipping/zones", admin.cookie, {}), "name");
    expectValidationError(await post("/admin/shipping/zones", admin.cookie, { name: "" }), "name");
    // The array-element path is the interesting one: an operator pasting a list
    // of country names instead of codes needs to be told WHICH entry is wrong.
    expectValidationError(
      await post("/admin/shipping/zones", admin.cookie, { name: "x", countryCodes: ["USA"] }),
      "countryCodes.0",
    );
    expectValidationError(
      await post("/admin/shipping/zones", admin.cookie, { name: "x", surprise: 1 }),
    );
    await expectRowCount("shippingZone", {}, 0);
  });

  it("S4 — the field bounds: 200 divisions accepted, 201 refused; a 120-character name accepted", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const divisionIds = Array.from({ length: 200 }, (_, i) => `d_${i}`);
    expect(
      (await post("/admin/shipping/zones", admin.cookie, { name: "wide", divisionIds })).statusCode,
    ).toBe(201);
    await expectPersisted("shippingZone", { name: "wide" }, { divisionIds });
    expectValidationError(
      await post("/admin/shipping/zones", admin.cookie, {
        name: "wider",
        divisionIds: [...divisionIds, "d_200"],
      }),
      "divisionIds",
    );
    // The name bound is what this row measures, so the zone carries a dimension:
    // since #852 a zone with none is a 422 whatever its name is, and a fixture
    // that omitted one would fail here for a reason this scenario is not about.
    expect(
      (
        await post("/admin/shipping/zones", admin.cookie, {
          name: "n".repeat(120),
          countryCodes: ["US"],
        })
      ).statusCode,
    ).toBe(201);
    expectValidationError(
      await post("/admin/shipping/zones", admin.cookie, {
        name: "n".repeat(121),
        countryCodes: ["US"],
      }),
      "name",
    );
  });

  it("S5 — unicode and RTL in the name survive the round trip", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const name = "استان تهران — شهر تهران";
    expect(
      (await post("/admin/shipping/zones", admin.cookie, { name, countryCodes: ["IR"] }))
        .statusCode,
    ).toBe(201);
    await expectPersisted("shippingZone", { name }, { countryCodes: ["IR"] });
  });

  it("S6 — two zones may share a name, and the list then shows two identical rows", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const payload = { name: "Same name", countryCodes: ["US"] };
    const [a, b] = await Promise.all([
      post("/admin/shipping/zones", admin.cookie, payload),
      post("/admin/shipping/zones", admin.cookie, payload),
    ]);
    // Pinned as the behaviour rather than asserted as correct. `name` carries no
    // unique constraint — arguably right, since a zone is keyed by its match
    // dimensions and not by its label — but it means a double-submitted create
    // is indistinguishable from a deliberate one. Noted on #852.
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    await expectRowCount("shippingZone", { name: "Same name" }, 2);
  });

  it("S7 — the create is audited", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie);
    // 🔴 One `targetType` for the WHOLE shipping surface — zones, methods,
    // rates, slots and windows all record `"shipping"`, and which of them it
    // was lives in `metadata.resource`. So "who changed the rate table" cannot
    // be answered by a target-type filter; it needs a metadata search. Pinned
    // rather than filed: it is a real limitation of the audit read, not a
    // defect in this endpoint.
    const rows = await prisma.auditLog.findMany({ where: { targetType: "shipping" } });
    const mine = rows.filter((r) => r.targetId === zone.id && r.actorId === admin.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.action).toBe("shipping.create");
    expect(JSON.stringify(mine[0]?.metadata)).toContain("zone");
  });

  it("S8 401 then 403 — and no row written by either", async () => {
    expectError(
      await app.inject({
        method: "POST",
        url: "/admin/shipping/zones",
        payload: { name: "nope" },
      }),
      401,
    );
    const weak = await asAdminWithout(app, "shipping:manage");
    expectError(await post("/admin/shipping/zones", weak.cookie, { name: "nope" }), 403);
    await expectRowCount("shippingZone", {}, 0);
  });

  it("S9 422 — a zone with no match dimension at all is refused (#852)", async () => {
    // `matchLevel` tests exactly five dimensions, so a zone with all five empty
    // could never match any destination — and nothing said so: the zone listed
    // normally, every rate attached to it listed normally, and the offer simply
    // never appeared.
    //
    // The sibling `POST /admin/campaigns` has refused the analogous
    // configuration since T29.11 — `campaign.targets_required`, on the
    // reasoning that "a targeted campaign with no targets would silently apply
    // to nothing". The two endpoints disagreed about one sentence.
    const admin = await asAdmin(app, ["shipping:manage"]);
    for (const body of [
      { name: "matches nothing" },
      // Explicitly empty is the same zone as omitted, and it is the shape a
      // panel sends when somebody clears every chip in the form.
      {
        name: "cleared",
        countryCodes: [],
        regionCodes: [],
        postcodePatterns: [],
        divisionIds: [],
        matchesUnion: false,
      },
      // A sort order is not a place. It ranks a match that has already
      // happened, and a zone carrying only one still matches nothing.
      { name: "sorted", sortOrder: 5 },
    ]) {
      const envelope = expectError(
        await post("/admin/shipping/zones", admin.cookie, body),
        422,
        "VALIDATION_FAILED",
      );
      // AC4: every dimension that could fix it is named, so the panel can mark
      // the group rather than making the operator guess which field is missing.
      expect(Object.keys(envelope.details?.fields ?? {}).sort()).toEqual([
        "countryCodes",
        "divisionIds",
        "matchesUnion",
        "postcodePatterns",
        "regionCodes",
      ]);
    }
    await expectRowCount("shippingZone", {}, 0);
  });

  it("S10 201 — each of the five dimensions ALONE is a zone, including the union flag (AC3)", async () => {
    /*
     * The control that makes S9 a measurement. A guard that refused everything
     * would satisfy S9 and take the complimentary EU zone with it —
     * `matchesUnion: true` with nothing else is exactly how that zone is built,
     * and it is the row most likely to be caught by a careless "at least one
     * non-empty array" check.
     */
    const admin = await asAdmin(app, ["shipping:manage"]);
    const only: Record<string, unknown>[] = [
      { countryCodes: ["US"] },
      { regionCodes: ["IR-23"] },
      { postcodePatterns: ["SW1*"] },
      { divisionIds: ["div_tehran"] },
      { matchesUnion: true },
    ];
    for (const dimension of only) {
      const res = await post("/admin/shipping/zones", admin.cookie, {
        name: `Zone ${unique()}`,
        ...dimension,
      });
      expect(
        res.statusCode,
        `${JSON.stringify(dimension)} was refused: ${res.body.slice(0, 200)}`,
      ).toBe(201);
      expect(res.json().zone.matchable, "a validated write says so").toBe(true);
    }
    await expectRowCount("shippingZone", {}, 5);
  });

  it("S11 💰 — the Matera case: a French postcode zone does not price an Italian address (#879)", async () => {
    /*
     * The money path, end to end, through the public quote.
     *
     * `postcode` is the TOP of the shipping ladder, and the matcher had no
     * country test in front of it — so `{countryCodes: ["FR"],
     * postcodePatterns: ["75***"]}` matched an Italian destination whose zip is
     * `75100` (Matera) and BEAT the correct Italy zone. The customer was quoted
     * French shipping while their VAT came from the Italian zone, because the
     * tax resolver scoped its own answer correctly and this one did not. One
     * address, two countries, in one order.
     *
     * A customer reaches it from ordinary input: `POST /me/addresses` validates
     * the country and nothing about the postcode.
     */
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const paris = await makeZone(admin.cookie, {
      name: "Paris",
      countryCodes: ["FR"],
      postcodePatterns: ["75***"],
    });
    const italy = await makeZone(admin.cookie, { name: "Italy", countryCodes: ["IT"] });
    await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: paris.id,
      amountMinor: 9900,
    });
    await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: italy.id,
      amountMinor: 500,
    });

    const offers = (await get("/shipping/offers?country=IT&postcode=75100")).json().offers as {
      amountMinor: number;
    }[];
    // The Italy rate, not the Paris one — and the assertion is the FIGURE
    // rather than the zone id, because what the defect cost was the figure.
    expect(offers.map((o) => o.amountMinor)).toEqual([500]);

    // The control: the same zone, inside its own country, still prices it.
    const french = (await get("/shipping/offers?country=FR&postcode=75001")).json().offers as {
      amountMinor: number;
    }[];
    expect(french.map((o) => o.amountMinor)).toEqual([9900]);
  });

  it("S12 — a zone naming NO country still matches a postcode across countries (AC3, #879)", async () => {
    // The deliberate case the repair must not take with it: an unscoped zone is
    // how a cross-country postcode or division zone is spelled, and
    // `test/integration/shipping-zone-division.test.ts` already relies on it.
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    // 🔴 `countryCodes: []` EXPLICITLY. The fixture defaults to `["US"]`, so
    // omitting it builds a US-scoped zone — which passes the US half of the
    // loop for the wrong reason and fails the Italian half for the right one.
    // The scenario would then be measuring the fixture, not the matcher.
    const anywhere = await makeZone(admin.cookie, {
      name: "Anywhere 75",
      countryCodes: [],
      postcodePatterns: ["75***"],
    });
    await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: anywhere.id,
      amountMinor: 700,
    });

    for (const country of ["IT", "US"]) {
      const offers = (await get(`/shipping/offers?country=${country}&postcode=75100`)).json()
        .offers as { amountMinor: number }[];
      expect(
        offers.map((o) => o.amountMinor),
        `${country} lost its unscoped zone`,
      ).toEqual([700]);
    }
  });
});

// ---------------------------------------------------------------------------
// PATCH /admin/shipping/zones/{id}
// ---------------------------------------------------------------------------

describe("PATCH /admin/shipping/zones/{id} — moving a boundary", () => {
  it("S1 200 — a partial update changes only what it names", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie, { name: "Original", countryCodes: ["US"] });
    const res = await patch(`/admin/shipping/zones/${zone.id}`, admin.cookie, { sortOrder: 5 });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "shippingZone",
      { id: zone.id },
      { sortOrder: 5, name: "Original", countryCodes: ["US"] },
    );
  });

  it("S2 200 — an array is REPLACED, not merged, which is the destructive reading", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie, { countryCodes: ["US", "CA", "MX"] });
    const res = await patch(`/admin/shipping/zones/${zone.id}`, admin.cookie, {
      countryCodes: ["US"],
    });
    expect(res.statusCode).toBe(200);
    // Worth pinning explicitly: an operator removing one country sends the list
    // they want to keep, not the one to drop. A merge would silently make every
    // narrowing a no-op, and the endpoint would look like it worked.
    await expectPersisted("shippingZone", { id: zone.id }, { countryCodes: ["US"] });
  });

  it("S3 400 — a malformed patch is refused and the zone is untouched", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie, { countryCodes: ["US"] });
    expectValidationError(
      await patch(`/admin/shipping/zones/${zone.id}`, admin.cookie, { countryCodes: ["USA"] }),
      "countryCodes.0",
    );
    expectValidationError(
      await patch(`/admin/shipping/zones/${zone.id}`, admin.cookie, { name: "" }),
      "name",
    );
    await expectPersisted("shippingZone", { id: zone.id }, { countryCodes: ["US"] });
  });

  it("S4 404 — an id that matches nothing; and which check runs first", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    expectError(
      await patch(`/admin/shipping/zones/${MISSING_ID}`, admin.cookie, { sortOrder: 1 }),
      404,
    );
    // 🔴 The order is worth pinning, because it is the opposite of the coupon
    // and campaign endpoints' apparent behaviour and the difference is not a
    // decision anybody made. Fastify validates the SCHEMA before the handler
    // runs, so a schema-invalid body on a missing id is a 400 — the caller is
    // told about their body for a zone they may not be able to see. The
    // coupon endpoints look like they resolve the id first only because their
    // equivalent refusal is a SERVICE check, which does run after the lookup.
    expectValidationError(
      await patch(`/admin/shipping/zones/${MISSING_ID}`, admin.cookie, { countryCodes: ["USA"] }),
      "countryCodes.0",
    );
  });

  it("S5 400 — an empty patch body is refused, and changes nothing (#1058)", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie, { name: "Untouched", countryCodes: ["US"] });
    const res = await patch(`/admin/shipping/zones/${zone.id}`, admin.cookie, {});
    // Every PATCH body declares `minProperties: 1` now; `{}` used to be a 200.
    expectValidationError(res);
    await expectPersisted(
      "shippingZone",
      { id: zone.id },
      { name: "Untouched", countryCodes: ["US"] },
    );
  });

  it("S6 401 then 403 — and the zone is unchanged after both", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie, { sortOrder: 0 });
    expectError(
      await app.inject({
        method: "PATCH",
        url: `/admin/shipping/zones/${zone.id}`,
        payload: { sortOrder: 99 },
      }),
      401,
    );
    const weak = await asAdminWithout(app, "shipping:manage");
    expectError(
      await patch(`/admin/shipping/zones/${zone.id}`, weak.cookie, { sortOrder: 99 }),
      403,
    );
    await expectPersisted("shippingZone", { id: zone.id }, { sortOrder: 0 });
  });

  it("S7 422 — clearing the LAST match dimension is refused, and the zone does not move (#852)", async () => {
    // The update half, and the harder half: this PATCH is partial, so the guard
    // has to judge the zone the request would LEAVE rather than the body it
    // carries. A guard reading only the body sees four absent dimensions and a
    // fifth being cleared — indistinguishable from a harmless rename.
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie, { countryCodes: ["US"] });
    const res = await patch(`/admin/shipping/zones/${zone.id}`, admin.cookie, { countryCodes: [] });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("countryCodes");
    await expectPersisted("shippingZone", { id: zone.id }, { countryCodes: ["US"] });
  });

  it("S8 200 — clearing one dimension while another survives is a normal edit (#852)", async () => {
    // The control. A zone narrowed from "the US, and these postcodes" to "these
    // postcodes" is ordinary work, and a guard that refused it would be worse
    // than the defect: an operator cannot then undo a mistake without deleting
    // the zone and its rates.
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie, {
      countryCodes: ["US"],
      postcodePatterns: ["SW1*"],
    });
    const res = await patch(`/admin/shipping/zones/${zone.id}`, admin.cookie, {
      countryCodes: [],
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json().zone.matchable).toBe(true);
    await expectPersisted(
      "shippingZone",
      { id: zone.id },
      { countryCodes: [], postcodePatterns: ["SW1*"] },
    );
  });

  it("S9 — a zone STORED matching nothing still edits, and says it matches nothing (§6.6)", async () => {
    /*
     * §6.6, on a zone written before the guard existed. Two things have to hold
     * at once: the operator can still fix it — refusing an unrelated edit would
     * trap them, since the only way out would be deleting the zone and every
     * rate on it — and the list they are looking at has to say which zone is
     * the broken one.
     */
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie, { countryCodes: ["US"] });
    await prisma.shippingZone.update({ where: { id: zone.id }, data: { countryCodes: [] } });

    const listed = (await get("/admin/shipping/zones", admin.cookie)).json().zones as {
      id: string;
      matchable: boolean;
    }[];
    expect(listed.find((z) => z.id === zone.id)?.matchable).toBe(false);

    // A rename is allowed — it does not make the zone any less matchable than
    // it already is, and the operator has to be able to work on the row.
    const renamed = await patch(`/admin/shipping/zones/${zone.id}`, admin.cookie, {
      name: "Renamed",
    });
    expect(renamed.statusCode, renamed.body.slice(0, 200)).toBe(200);
    expect(
      renamed.json().zone.matchable,
      "the row still matches nothing and the answer says so",
    ).toBe(false);

    // And the fix is a normal edit, after which the flag flips.
    const fixed = await patch(`/admin/shipping/zones/${zone.id}`, admin.cookie, {
      countryCodes: ["IT"],
    });
    expect(fixed.statusCode).toBe(200);
    expect(fixed.json().zone.matchable).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// DELETE /admin/shipping/zones/{id}
// ---------------------------------------------------------------------------

describe("DELETE /admin/shipping/zones/{id} — withdrawing from a place", () => {
  it("S1 204 — the zone is gone and the list loses it", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie);
    const res = await del(`/admin/shipping/zones/${zone.id}`, admin.cookie);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    await expectGone("shippingZone", { id: zone.id });
    expect((await get("/admin/shipping/zones", admin.cookie)).json().total).toBe(0);
  });

  it("S2 🔴 204 — its rates CASCADE away with it, and offers stays 200 (issue AC 3)", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { zone, rate } = await makeRate(admin.cookie, { amountMinor: 999 });

    expect((await del(`/admin/shipping/zones/${zone.id}`, admin.cookie)).statusCode).toBe(204);
    // `ShippingRate.zone` is `onDelete: Cascade`, so the rate goes with the
    // zone rather than dangling. The AC's other branch — "or refused" — is not
    // the one this codebase took.
    await expectGone("shippingRate", { id: rate.id });
    await expectRowCount("shippingRate", { zoneId: zone.id }, 0);

    // The half that matters to a customer mid-checkout: the public resolver
    // must answer, not 500, when the zone it would have matched has gone.
    const offers = await get("/shipping/offers?country=US");
    expect(offers.statusCode).toBe(200);
    expect(offers.json()).toMatchObject({ offers: [], pickup: [] });
  });

  it("S3 404 — a second delete, and an id that never existed, are the same refusal", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie);
    expect((await del(`/admin/shipping/zones/${zone.id}`, admin.cookie)).statusCode).toBe(204);
    const second = await del(`/admin/shipping/zones/${zone.id}`, admin.cookie);
    const never = await del(`/admin/shipping/zones/${MISSING_ID}`, admin.cookie);
    expectError(second, 404);
    expectError(never, 404);
    expect(second.json()).toEqual(never.json());
  });

  it("S4 — the delete's own repository ANSWERS on a vanished row (#842)", async () => {
    // Inverted: it asserted the raw `P2025` that escaped as a 500. A
    // conditional delete has nothing to throw — "already gone" is a `false`.
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie);
    expect(await deleteZone(zone.id)).toBe(true);
    expect(await deleteZone(zone.id)).toBe(false);
  });

  it("S5 🔴 — EIGHT concurrent deletes answer 404, not 500 (#842)", async () => {
    // Was `it.skip`, observed as `[204, 500]`. On shipping the race did not
    // even need whole-file contention — two plain concurrent requests were
    // enough — and eight makes it certain rather than likely.
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => del(`/admin/shipping/zones/${zone.id}`, admin.cookie)),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 204)).toHaveLength(1);
    expect(codes.filter((c) => c === 404)).toHaveLength(7);
    await expectGone("shippingZone", { id: zone.id });
  });

  it("S6 401 then 403 — and the zone is still there after both", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const zone = await makeZone(admin.cookie);
    expectError(await del(`/admin/shipping/zones/${zone.id}`), 401);
    const weak = await asAdminWithout(app, "shipping:manage");
    expectError(await del(`/admin/shipping/zones/${zone.id}`, weak.cookie), 403);
    await expectPersisted("shippingZone", { id: zone.id });
  });
});

// ---------------------------------------------------------------------------
// GET /admin/shipping/rates
// ---------------------------------------------------------------------------

describe("GET /admin/shipping/rates — the price table", () => {
  it("S1 200 — a rate row carries its pair, its amount, its currency and whether that currency is quotable", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { method, zone } = await makeRate(admin.cookie, { amountMinor: 1250 });
    const res = await get("/admin/shipping/rates", admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(1);
    expect(res.json().rates[0]).toMatchObject({
      methodId: method.id,
      zoneId: zone.id,
      amountMinor: 1250,
      currencyCode: "EUR",
      // §6.6 (#851): this list is the screen an operator audits the price table
      // from, and `5000000 IRR` looked exactly as well-formed here as `1500 EUR`
      // until it carried this. The unquotable direction is S8b's, on the create.
      currencyQuotable: true,
    });
  });

  it("S2 200 — the empty set is a page", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    expect((await get("/admin/shipping/rates", admin.cookie)).json()).toMatchObject({
      rates: [],
      total: 0,
    });
  });

  it("S3 — this list has NO date range, because a rate has no timestamps", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    await makeRate(admin.cookie);
    // The zones list accepts `createdFrom`; this one must refuse it. A contract
    // that quietly ignored an unknown filter would hand back an unfiltered page
    // that looks filtered — the whole reason `additionalProperties: false` is on
    // these querystrings.
    expectValidationError(await get("/admin/shipping/rates?createdFrom=2020-01-01", admin.cookie));
    expectValidationError(await get("/admin/shipping/rates?sort=createdAt", admin.cookie));
  });

  it("S4 — it sorts by amount, both ways", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const cheap = await makeZone(admin.cookie);
    const dear = await makeZone(admin.cookie);
    await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: cheap.id,
      amountMinor: 100,
    });
    await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: dear.id,
      amountMinor: 9900,
    });
    const asc = (await get("/admin/shipping/rates?sort=amount", admin.cookie))
      .json()
      .rates.map((r: { amountMinor: number }) => r.amountMinor);
    const desc = (await get("/admin/shipping/rates?sort=-amount", admin.cookie))
      .json()
      .rates.map((r: { amountMinor: number }) => r.amountMinor);
    expect(asc).toEqual([100, 9900]);
    expect(desc).toEqual([9900, 100]);
  });

  it("S5 — pagination bounds refused; past the end is empty with a true total", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    await makeRate(admin.cookie);
    expectValidationError(await get("/admin/shipping/rates?page=0", admin.cookie));
    expectValidationError(await get("/admin/shipping/rates?pageSize=101", admin.cookie));
    expect((await get("/admin/shipping/rates?page=4", admin.cookie)).json()).toMatchObject({
      rates: [],
      total: 1,
    });
  });

  it("S6 401 then 403", async () => {
    expectError(await get("/admin/shipping/rates"), 401);
    const customer = await asUser(app);
    expectError(await get("/admin/shipping/rates", customer.cookie), 403);
    const weak = await asAdminWithout(app, "shipping:manage");
    expectError(await get("/admin/shipping/rates", weak.cookie), 403);
  });
});

// ---------------------------------------------------------------------------
// POST /admin/shipping/rates
// ---------------------------------------------------------------------------

describe("POST /admin/shipping/rates — pricing one (method, zone) pair", () => {
  it("S1 201 — a rate in the shop's own currency, persisted with its pair", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);
    const res = await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: zone.id,
      amountMinor: 1500,
    });
    expect(res.statusCode).toBe(201);
    // `currencyCode` defaults to EUR at the column, so an omitted currency is
    // still a currency and the round trip has to say which.
    await expectPersisted(
      "shippingRate",
      { methodId: method.id, zoneId: zone.id },
      { amountMinor: 1500, currencyCode: "EUR" },
    );
  });

  it("S2 201 — a free rate is a real rate, not an absent one", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie, { countryCodes: ["IT"] });
    expect(
      (
        await post("/admin/shipping/rates", admin.cookie, {
          methodId: method.id,
          zoneId: zone.id,
          amountMinor: 0,
        })
      ).statusCode,
    ).toBe(201);
    await expectPersisted("shippingRate", { zoneId: zone.id }, { amountMinor: 0 });
    // The EU-free promise is a zero rate, and a quote must offer it rather than
    // treat zero as "no rate configured".
    const offers = await get("/shipping/offers?country=IT");
    expect(offers.statusCode).toBe(200);
    expect(offers.json().offers.some((o: { amountMinor: number }) => o.amountMinor === 0)).toBe(
      true,
    );
  });

  it("S3 400 — a malformed body names the offending field", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);
    expectValidationError(
      await post("/admin/shipping/rates", admin.cookie, { zoneId: zone.id, amountMinor: 1 }),
      "methodId",
    );
    expectValidationError(
      await post("/admin/shipping/rates", admin.cookie, {
        methodId: method.id,
        zoneId: zone.id,
        amountMinor: -1,
      }),
      "amountMinor",
    );
    expectValidationError(
      await post("/admin/shipping/rates", admin.cookie, {
        methodId: method.id,
        zoneId: zone.id,
        amountMinor: 1,
        currencyCode: "EU",
      }),
      "currencyCode",
    );
    await expectRowCount("shippingRate", {}, 0);
  });

  it("S4 404 — a method or a zone that does not exist, told apart", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);
    const noMethod = await post("/admin/shipping/rates", admin.cookie, {
      methodId: MISSING_ID,
      zoneId: zone.id,
      amountMinor: 1,
    });
    const noZone = await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: MISSING_ID,
      amountMinor: 1,
    });
    expectError(noMethod, 404);
    expectError(noZone, 404);
    // Different messages, because "you named a method that is gone" and "you
    // named a zone that is gone" send an operator to two different screens.
    expect(noMethod.json()).not.toEqual(noZone.json());
    await expectRowCount("shippingRate", {}, 0);
  });

  it("S5 409 — one rate per (method, zone), and a concurrent double-submit still leaves one", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);
    const payload = { methodId: method.id, zoneId: zone.id, amountMinor: 700 };
    expect((await post("/admin/shipping/rates", admin.cookie, payload)).statusCode).toBe(201);
    expectError(await post("/admin/shipping/rates", admin.cookie, payload), 409);

    await prisma.shippingRate.deleteMany({});
    const [a, b] = await Promise.all([
      post("/admin/shipping/rates", admin.cookie, payload),
      post("/admin/shipping/rates", admin.cookie, payload),
    ]);
    // Green because `createShippingRate` catches the unique violation and maps
    // it — the same guard `deleteShippingRate` next door lacks (#842). Left as
    // the positive control rather than merged into S5's sequential half.
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    await expectRowCount("shippingRate", { methodId: method.id, zoneId: zone.id }, 1);
  });

  it("S6 — the create is audited", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie);
    const rows = await prisma.auditLog.findMany({ where: { targetType: "shipping" } });
    const mine = rows.filter((r) => r.targetId === rate.id && r.actorId === admin.id);
    expect(mine).toHaveLength(1);
    // The rate and the zone that carried it are told apart only here, in the
    // metadata — see the zone create's own audit scenario.
    expect(JSON.stringify(mine[0]?.metadata)).toContain("rate");
  });

  it("S7 401 then 403 — and no row written by either", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);
    const payload = { methodId: method.id, zoneId: zone.id, amountMinor: 1 };
    expectError(await app.inject({ method: "POST", url: "/admin/shipping/rates", payload }), 401);
    const weak = await asAdminWithout(app, "shipping:manage");
    expectError(await post("/admin/shipping/rates", weak.cookie, payload), 403);
    await expectRowCount("shippingRate", {}, 0);
  });

  it("S8 💰 — a rate that CAN be converted is quoted converted, and says when (#851, #1087)", async () => {
    /*
     * The positive control, and AC4. This scenario used to pin the defect: it
     * authored `IRR 5 000 000` with no exchange rate, got a 201, and asserted
     * the customer was quoted **5 000 000 EUR cents** — €50 000 of shipping
     * from a boolean's worth of warning.
     *
     * The write is refused now, so the same measurement is made where it is
     * still reachable: a currency the shop CAN convert is converted. What
     * happens to a rate that became unconvertible after it was authored is
     * S8b's, which removes the rate out from under it.
     */
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie, { countryCodes: ["US"] });
    await prisma.currency.create({
      data: { code: "IRR", name: "Rial", symbol: "﷼", isActive: true },
    });
    // Two observations, so "the date reached the response" cannot be satisfied
    // by any date: the older one is not the one that converted the fee.
    const observedAt = new Date("2026-09-01T08:00:00.000Z");
    await prisma.exchangeRate.createMany({
      data: [
        { fromCode: "IRR", toCode: "EUR", rate: "0.00003", effectiveAt: new Date("2026-06-01") },
        { fromCode: "IRR", toCode: "EUR", rate: "0.00002", effectiveAt: observedAt },
      ],
    });
    await bustCurrencyCache();

    const res = await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: zone.id,
      amountMinor: 5_000_000,
      currencyCode: "IRR",
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    expect(res.json().rate.currencyQuotable, "a validated write says so").toBe(true);

    const offer = (await get("/shipping/offers?country=US")).json().offers[0];
    // 5 000 000 rial at 0.00002 → 100 EUR cents. The number MOVED, which is the
    // half the old scenario could not assert: a converter that did nothing and
    // a converter that worked produced the same figure when no rate existed.
    expect(offer).toMatchObject({ amountMinor: 100, currencyCode: "EUR", approximate: true });
    // 🔴 #1087: and WHEN that rate was observed, as a converted price says
    // (#980). Nothing refuses to quote at an old rate, so the age is the one
    // thing a reader has to judge the figure by — and it used to be dropped.
    expect(offer.rateUsedAt).toBe(observedAt.toISOString());
  });

  it("🔴 S8b 💰 — a rate that stops being convertible is not offered at all (#1087)", async () => {
    /*
     * A rate authored while convertible and unconvertible by the time somebody
     * buys. The write path cannot help here.
     *
     * This scenario used to pin the last resort #851 left alone: keep the
     * figure, flag it `approximate`. That put `5 000 000` on the wire as
     * `currencyCode: "EUR"` — €50 000 of shipping, in a currency the number was
     * never denominated in — and `approximate: true` read exactly as it does on
     * the honest conversion in S8, so no reader could tell the two apart.
     *
     * #1087 decided it: an amount with no rate is `unconvertible`, and the
     * method is unavailable with the reason `shipping.rate_not_convertible`,
     * the way an unpriced method already is. Other methods are unaffected —
     * the quote does not fail, one option leaves it.
     */
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie, { countryCodes: ["US"] });
    await prisma.currency.create({
      data: { code: "IRR", name: "Rial", symbol: "﷼", isActive: true },
    });
    await prisma.exchangeRate.create({
      data: { fromCode: "IRR", toCode: "EUR", rate: "0.00002", effectiveAt: new Date() },
    });
    await bustCurrencyCache();
    const created = await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: zone.id,
      amountMinor: 5_000_000,
      currencyCode: "IRR",
    });
    expect(created.statusCode).toBe(201);

    // Offered while the rate existed — the positive control that makes the
    // absence below about the rate, not about the method or the zone.
    const before = (await get("/shipping/offers?country=US")).json().offers as {
      methodId: string;
    }[];
    expect(before.map((o) => o.methodId)).toContain(method.id);

    await prisma.exchangeRate.deleteMany({ where: { fromCode: "IRR" } });
    await bustCurrencyCache();

    const res = await get("/shipping/offers?country=US");
    expect(res.statusCode).toBe(200);
    const after = res.json().offers as { methodId: string }[];
    expect(
      after.map((o) => o.methodId),
      "an unconvertible fee was still offered",
    ).not.toContain(method.id);
    // And nowhere on the response is the unconverted figure.
    expect(res.body).not.toContain("5000000");
    // And §6.6: the admin list is where an operator finds out. The row that was
    // quotable when it was written is not quotable now, and says so.
    const listed = (await get("/admin/shipping/rates", admin.cookie)).json().rates as {
      currencyCode: string;
      currencyQuotable: boolean;
    }[];
    expect(listed.find((r) => r.currencyCode === "IRR")?.currencyQuotable).toBe(false);
  });

  it("S9 💰 422 — a rate in an unknown or unconvertible currency is refused at write time (#851)", async () => {
    // Both of these used to be 201, and both were then quoted as the order
    // currency, unchanged: "XYZ" names no currency at all, and IRR exists and
    // is active with no exchange rate to the shop's default. The two are told
    // apart, because "add the currency" and "add an exchange rate" are two
    // different screens.
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);
    await prisma.currency.create({
      data: { code: "IRR", name: "Rial", symbol: "﷼", isActive: true },
    });
    await bustCurrencyCache();

    const answers = [];
    for (const currencyCode of ["XYZ", "IRR"]) {
      const res = await post("/admin/shipping/rates", admin.cookie, {
        methodId: method.id,
        zoneId: zone.id,
        amountMinor: 5000,
        currencyCode,
      });
      // 422 and not 400: the SHAPE was fine and the value was not, which is the
      // same line `taxClassKey` refuses on next door. The panel renders
      // `details.fields`, so naming the field is the half that makes it usable.
      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(Object.keys(envelope.details?.fields ?? {})).toContain("currencyCode");
      answers.push(JSON.stringify(res.json()));
    }
    expect(answers[0], "unknown and unconvertible read the same").not.toEqual(answers[1]);
    await expectRowCount("shippingRate", {}, 0);
  });

  it("S10 — an INACTIVE currency is refused as firmly as one that never existed (#851)", async () => {
    // `isActiveCurrency` is the predicate, so deactivating a currency makes new
    // rates in it refusable — the state a shop reaches by withdrawing from a
    // market rather than by mistyping.
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);
    await prisma.currency.create({
      data: { code: "USD", name: "Dollar", symbol: "$", isActive: false },
    });
    await prisma.exchangeRate.create({
      data: { fromCode: "USD", toCode: "EUR", rate: "0.9", effectiveAt: new Date() },
    });
    await bustCurrencyCache();

    const envelope = expectError(
      await post("/admin/shipping/rates", admin.cookie, {
        methodId: method.id,
        zoneId: zone.id,
        amountMinor: 5000,
        currencyCode: "USD",
      }),
      422,
      "VALIDATION_FAILED",
    );
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("currencyCode");
    // It is refused for being inactive, not for being unconvertible: the rate
    // to the default exists, so the two halves of the guard are separable here.
    expect(JSON.stringify(envelope.details)).toContain("not one the shop trades in");
    await expectRowCount("shippingRate", {}, 0);
  });

  it("S11 — the shop's own default needs no exchange rate to itself (AC3)", async () => {
    // The row a strict "every currency must have a rate to the default" check
    // would refuse, taking the ordinary case with it.
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);
    expect(await prisma.exchangeRate.count()).toBe(0);
    const res = await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: zone.id,
      amountMinor: 1500,
      currencyCode: "eur",
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    await expectPersisted("shippingRate", { id: res.json().rate.id }, { currencyCode: "EUR" });
  });

  it("S12 🔴 — an OMITTED currency is the shop's default, not a hardcoded EUR (#851)", async () => {
    /*
     * Beyond the issue. `createRate` wrote `data.currencyCode ?? "EUR"` — a
     * hardcoded currency in the one subsystem whose own service says it never
     * falls back to one. On a shop whose default is IRR, omitting the field
     * stored a EUR rate that then needed converting, from an operator who had
     * typed no currency at all.
     */
    const admin = await asAdmin(app, ["shipping:manage"]);
    await prisma.currency.updateMany({ where: { code: "EUR" }, data: { isDefault: false } });
    await prisma.currency.create({
      data: { code: "IRR", name: "Rial", symbol: "﷼", isActive: true, isDefault: true },
    });
    await bustCurrencyCache();
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);

    const res = await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: zone.id,
      amountMinor: 5_000_000,
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    await expectPersisted("shippingRate", { id: res.json().rate.id }, { currencyCode: "IRR" });
  });

  it("S12b — with NO default currency the write is not checked, and never answers 404 (#851, #1119)", async () => {
    /*
     * #1119 read `getDefaultCurrency`'s 404 in this path's call graph and
     * called it a stored-side refusal. At runtime there is none:
     * `shopDefaultCurrencyCode` catches it to null, and #851 decided that a
     * shop with no default has no anchor to validate against. Refusing would
     * turn a shop that has not finished its setup into one that cannot price
     * delivery. Pinned here, so the registry's reason for the row is a fact.
     */
    const admin = await asAdmin(app, ["shipping:manage"]);
    await prisma.currency.updateMany({ data: { isDefault: false } });
    await bustCurrencyCache();
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);

    const res = await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: zone.id,
      amountMinor: 1500,
      currencyCode: "EUR",
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
  });
});

// ---------------------------------------------------------------------------
// PATCH /admin/shipping/rates/{id}
// ---------------------------------------------------------------------------

describe("PATCH /admin/shipping/rates/{id} — repricing", () => {
  it("S1 200 — the amount moves and the pair does not", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate, method, zone } = await makeRate(admin.cookie, { amountMinor: 1000 });
    const res = await patch(`/admin/shipping/rates/${rate.id}`, admin.cookie, {
      amountMinor: 2500,
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "shippingRate",
      { id: rate.id },
      { amountMinor: 2500, methodId: method.id, zoneId: zone.id, currencyCode: "EUR" },
    );
  });

  it("S2 400 — `amountMinor` is required, and a negative one is refused", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie, { amountMinor: 1000 });
    // Not a partial update: the schema requires `amountMinor`, so an operator
    // changing only the currency has to restate the price. Pinned because it is
    // the one endpoint in this bundle whose PATCH is not partial.
    expectValidationError(
      await patch(`/admin/shipping/rates/${rate.id}`, admin.cookie, { currencyCode: "USD" }),
      "amountMinor",
    );
    expectValidationError(
      await patch(`/admin/shipping/rates/${rate.id}`, admin.cookie, { amountMinor: -5 }),
      "amountMinor",
    );
    await expectPersisted("shippingRate", { id: rate.id }, { amountMinor: 1000 });
  });

  it("S3 404 — an id that matches nothing; and which check runs first", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    expectError(
      await patch(`/admin/shipping/rates/${MISSING_ID}`, admin.cookie, { amountMinor: 1 }),
      404,
    );
    // The schema runs before the handler, so a negative amount on a missing id
    // is a 400 rather than a 404. See the zone document for why this is worth
    // stating rather than assuming.
    expectValidationError(
      await patch(`/admin/shipping/rates/${MISSING_ID}`, admin.cookie, { amountMinor: -1 }),
      "amountMinor",
    );
  });

  it("S4 — the new price reaches the next quote, and the old one is gone from it", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie, { countryCodes: ["US"] });
    const created = await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: zone.id,
      amountMinor: 1000,
    });
    expect((await get("/shipping/offers?country=US")).json().offers[0].amountMinor).toBe(1000);

    await patch(`/admin/shipping/rates/${created.json().rate.id}`, admin.cookie, {
      amountMinor: 4200,
    });
    // A repricing that persisted but did not reach the resolver would be the
    // silent half of the same failure #830 is about on coupons.
    expect((await get("/shipping/offers?country=US")).json().offers[0].amountMinor).toBe(4200);
  });

  it("S5 🔴 — repricing does NOT move an already-placed order's shipping total (issue AC 4)", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie, { amountMinor: 1000 });
    const order = await prisma.order.create({
      data: {
        orderNumber: `T3041-${unique()}`,
        email: "buyer@example.test",
        subtotalCents: 10000,
        shippingCents: 1000,
        totalCents: 11000,
        netCents: 11000,
        vatCents: 0,
      },
    });

    expect(
      (await patch(`/admin/shipping/rates/${rate.id}`, admin.cookie, { amountMinor: 9999 }))
        .statusCode,
    ).toBe(200);
    // `Order.shippingCents` is a plain column snapshotted at checkout, and the
    // order carries no relation to the rate — so this holds structurally. It is
    // asserted anyway, because "the order is unaffected" is exactly the kind of
    // property that holds until somebody adds a relation.
    await expectPersisted("order", { id: order.id }, { shippingCents: 1000, totalCents: 11000 });

    // And deleting the rate outright leaves it alone too.
    expect((await del(`/admin/shipping/rates/${rate.id}`, admin.cookie)).statusCode).toBe(204);
    await expectPersisted("order", { id: order.id }, { shippingCents: 1000 });
  });

  it("S6 401 then 403 — and the price is unchanged after both", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie, { amountMinor: 1000 });
    expectError(
      await app.inject({
        method: "PATCH",
        url: `/admin/shipping/rates/${rate.id}`,
        payload: { amountMinor: 1 },
      }),
      401,
    );
    const weak = await asAdminWithout(app, "shipping:manage");
    expectError(
      await patch(`/admin/shipping/rates/${rate.id}`, weak.cookie, { amountMinor: 1 }),
      403,
    );
    await expectPersisted("shippingRate", { id: rate.id }, { amountMinor: 1000 });
  });

  it("S7 💰 422 — repricing INTO an unconvertible currency is refused (#851)", async () => {
    // The update half of #851. A rate authored correctly could be MOVED into an
    // unconvertible currency with the same silence as the create, which is the
    // half a create-only guard leaves open — and the amount travels with it, so
    // the same request that breaks the currency is the one that multiplies the
    // number by five thousand.
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie, { amountMinor: 1000 });
    await prisma.currency.create({
      data: { code: "IRR", name: "Rial", symbol: "﷼", isActive: true },
    });
    await bustCurrencyCache();

    for (const currencyCode of ["XYZ", "IRR"]) {
      const res = await patch(`/admin/shipping/rates/${rate.id}`, admin.cookie, {
        amountMinor: 5_000_000,
        currencyCode,
      });
      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(Object.keys(envelope.details?.fields ?? {})).toContain("currencyCode");
    }
    // Neither the price nor the currency moved: a refusal that had already
    // written the amount would leave a rate five thousand times its price in a
    // currency the operator was told they could not use.
    await expectPersisted(
      "shippingRate",
      { id: rate.id },
      { amountMinor: 1000, currencyCode: "EUR" },
    );
  });

  it("S8 — a reprice that does not MENTION the currency still reports the row's own state (#851, §6.6)", async () => {
    /*
     * The flag is about the ROW, not about this request. A rate stored
     * unquotable before the guard existed stays unquotable through an edit that
     * only changes the price, and the answer has to say so — otherwise the one
     * surface an operator uses to fix the price is the one that tells them
     * everything is fine.
     */
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie, { amountMinor: 1000 });
    // Written straight into the database, the way a row stored before #851 is.
    await prisma.currency.create({
      data: { code: "IRR", name: "Rial", symbol: "﷼", isActive: true },
    });
    await bustCurrencyCache();
    await prisma.shippingRate.update({
      where: { id: rate.id },
      data: { currencyCode: "IRR" },
    });

    const res = await patch(`/admin/shipping/rates/${rate.id}`, admin.cookie, {
      amountMinor: 2000,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().rate.currencyQuotable, "the edit was allowed and the row still says so").toBe(
      false,
    );
    await expectPersisted("shippingRate", { id: rate.id }, { amountMinor: 2000 });
  });
});

// ---------------------------------------------------------------------------
// DELETE /admin/shipping/rates/{id}
// ---------------------------------------------------------------------------

describe("DELETE /admin/shipping/rates/{id} — un-pricing a pair", () => {
  it("S1 204 — the rate is gone, and the method stops being offered for that zone", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie, { countryCodes: ["US"] });
    const created = await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: zone.id,
      amountMinor: 1000,
    });
    expect((await get("/shipping/offers?country=US")).json().offers).toHaveLength(1);

    const res = await del(`/admin/shipping/rates/${created.json().rate.id}`, admin.cookie);
    expect(res.statusCode).toBe(204);
    await expectGone("shippingRate", { id: created.json().rate.id });
    // No rate is not a free rate. A method with no rate for a zone drops out of
    // the offers entirely, which is the opposite of the zero-rate case in
    // `POST /admin/shipping/rates` S2 — the two are one line apart in effect and
    // a world apart in meaning.
    expect((await get("/shipping/offers?country=US")).json().offers).toHaveLength(0);
  });

  it("S2 — the method and the zone both survive the rate", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate, method, zone } = await makeRate(admin.cookie);
    await del(`/admin/shipping/rates/${rate.id}`, admin.cookie);
    // The cascade runs the other way — a zone takes its rates with it, a rate
    // takes nothing.
    await expectPersisted("shippingMethod", { id: method.id });
    await expectPersisted("shippingZone", { id: zone.id });
  });

  it("S3 404 — a second delete, and an id that never existed, are the same refusal", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie);
    expect((await del(`/admin/shipping/rates/${rate.id}`, admin.cookie)).statusCode).toBe(204);
    const second = await del(`/admin/shipping/rates/${rate.id}`, admin.cookie);
    const never = await del(`/admin/shipping/rates/${MISSING_ID}`, admin.cookie);
    expectError(second, 404);
    expectError(never, 404);
    expect(second.json()).toEqual(never.json());
  });

  it("S4 — the delete's own repository ANSWERS on a vanished row (#842)", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie);
    expect(await deleteRate(rate.id)).toBe(true);
    expect(await deleteRate(rate.id)).toBe(false);
  });

  it("S5 🔴 — EIGHT concurrent deletes answer 404, not 500 (#842)", async () => {
    // Was `it.skip`, observed as `[204, 500]`. On shipping the race did not
    // even need whole-file contention — two plain concurrent requests were
    // enough — and eight makes it certain rather than likely.
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => del(`/admin/shipping/rates/${rate.id}`, admin.cookie)),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 204)).toHaveLength(1);
    expect(codes.filter((c) => c === 404)).toHaveLength(7);
    await expectGone("shippingRate", { id: rate.id });
  });

  it("S6 401 then 403 — and the rate is still there after both", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie);
    expectError(await del(`/admin/shipping/rates/${rate.id}`), 401);
    const weak = await asAdminWithout(app, "shipping:manage");
    expectError(await del(`/admin/shipping/rates/${rate.id}`, weak.cookie), 403);
    await expectPersisted("shippingRate", { id: rate.id });
  });
});

// ---------------------------------------------------------------------------
// Issue AC 1 — the precedence the zones authored above resolve under
// ---------------------------------------------------------------------------

describe("POST /admin/shipping/zones — overlapping zones resolve deterministically", () => {
  it("🔴 a destination matching two zones takes the more specific one, whatever the sort order says", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    // The broad zone is given the WINNING sortOrder on purpose. Specificity has
    // to beat it, or the tie-break would be doing the work and the test would
    // pass for the wrong reason.
    const broad = await makeZone(admin.cookie, {
      name: "United States",
      countryCodes: ["US"],
      sortOrder: -10,
    });
    const narrow = await makeZone(admin.cookie, {
      name: "Manhattan 100xx",
      countryCodes: [],
      postcodePatterns: ["100*"],
      sortOrder: 99,
    });
    await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: broad.id,
      amountMinor: 2000,
    });
    await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: narrow.id,
      amountMinor: 500,
    });

    const country = await get("/shipping/offers?country=US");
    const postcode = await get("/shipping/offers?country=US&postcode=10001");
    expect(country.json().offers[0]).toMatchObject({ amountMinor: 2000, zoneKey: broad.id });
    // postcode (5) beats country (2) in `SPECIFICITY_RANK`, so the carve-out
    // wins even though the country zone sorts first.
    expect(postcode.json().offers[0]).toMatchObject({ amountMinor: 500, zoneKey: narrow.id });

    // And a postcode outside the pattern falls back to the country zone rather
    // than to nothing — the half that proves the narrow zone did not simply
    // swallow every request.
    const elsewhere = await get("/shipping/offers?country=US&postcode=90210");
    expect(elsewhere.json().offers[0]).toMatchObject({ amountMinor: 2000, zoneKey: broad.id });
  });

  it("🔴 two zones at the SAME specificity break by sortOrder, deterministically", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const loser = await makeZone(admin.cookie, {
      name: "US late",
      countryCodes: ["US"],
      sortOrder: 5,
    });
    const winner = await makeZone(admin.cookie, {
      name: "US early",
      countryCodes: ["US"],
      sortOrder: 1,
    });
    await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: loser.id,
      amountMinor: 8000,
    });
    await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: winner.id,
      amountMinor: 3000,
    });

    // Lower `sortOrder` wins, per `matchZone`. Asserted over three requests
    // because "deterministic" is the claim, and one request cannot distinguish a
    // rule from a coincidence of insertion order.
    for (let i = 0; i < 3; i += 1) {
      const offers = await get("/shipping/offers?country=US");
      expect(offers.json().offers[0]).toMatchObject({ amountMinor: 3000, zoneKey: winner.id });
    }
  });
});

// ---------------------------------------------------------------------------
// B2 — the amount ceiling
// ---------------------------------------------------------------------------

describe("shipping rates — an amount the 32-bit column cannot hold", () => {
  const CEILING = 2_147_483_647;

  it("S1 422 `money.amount_too_large` on create, on the field, and no rate is written", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const method = await makeMethod(admin.cookie);
    const zone = await makeZone(admin.cookie);
    const res = await post("/admin/shipping/rates", admin.cookie, {
      methodId: method.id,
      zoneId: zone.id,
      amountMinor: CEILING + 1,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(422);
    expect(res.json().error.key).toBe("money.amount_too_large");
    expect(res.json().error.details.fieldKeys.amountMinor).toBe("money.amount_too_large");
    expect(await prisma.shippingRate.count()).toBe(0);
  });

  it("S2 accepts the ceiling itself", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie, { amountMinor: CEILING });
    expect(rate.id).toBeTruthy();
  });

  it("S3 422 on update, and the stored amount is untouched", async () => {
    const admin = await asAdmin(app, ["shipping:manage"]);
    const { rate } = await makeRate(admin.cookie, { amountMinor: 1000 });
    const res = await patch(`/admin/shipping/rates/${rate.id}`, admin.cookie, {
      amountMinor: CEILING + 1,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(422);
    expect(res.json().error.key).toBe("money.amount_too_large");
    const row = await prisma.shippingRate.findUniqueOrThrow({ where: { id: rate.id } });
    expect(row.amountMinor).toBe(1000);
  });
});

// ---------------------------------------------------------------------------
// One record, and one row of the grid (#93)
// ---------------------------------------------------------------------------

describe("GET /admin/shipping/zones/{id} — one zone, and what goes with it", () => {
  it("🔴 #93 — answers the list's own row, and how many rates its deletion takes", async () => {
    const admin = await asAdmin(app);
    const { zone } = await makeRate(admin.cookie);
    const res = await get(`/admin/shipping/zones/${zone.id}`, admin.cookie);
    expect(res.statusCode).toBe(200);
    const listed = (await get("/admin/shipping/zones", admin.cookie)).json().zones;
    expect(res.json()).toEqual({ zone: listed[0], uses: { rates: 1 } });
  });

  it("404 for a zone nobody has, 401 and 403 for whoever may not look", async () => {
    const admin = await asAdmin(app);
    const path = `/admin/shipping/zones/${MISSING_ID}`;
    const missing = await get(path, admin.cookie);
    expect([missing.statusCode, missing.json().error.key]).toEqual([
      404,
      "shipping.zone_not_found",
    ]);
    expect((await get(path)).statusCode).toBe(401);
    const without = await asAdminWithout(app, "shipping:manage");
    expect((await get(path, without.cookie)).statusCode).toBe(403);
  });
});

describe("GET /admin/shipping/methods/{id} — one method, and what goes with it", () => {
  it("🔴 #93 — answers the list's own row, with its rates, slots and deliveries to come", async () => {
    const admin = await asAdmin(app);
    const { method } = await makeRate(admin.cookie);
    const slot = await prisma.shippingSlot.create({
      data: { methodId: method.id, startTime: "09:00", endTime: "11:00", capacity: 5 },
    });
    const order = await prisma.order.create({
      data: {
        orderNumber: `T-${unique()}`,
        email: "buyer@example.test",
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
      },
    });
    const earlier = await prisma.order.create({
      data: {
        orderNumber: `T-${unique()}`,
        email: "buyer@example.test",
        subtotalCents: 0,
        totalCents: 0,
        netCents: 0,
        vatCents: 0,
      },
    });
    await prisma.slotBooking.createMany({
      data: [
        { slotId: slot.id, orderId: order.id, slotDate: "2999-01-01" },
        { slotId: slot.id, orderId: earlier.id, slotDate: "2001-01-01" },
      ],
    });

    const res = await get(`/admin/shipping/methods/${method.id}`, admin.cookie);
    expect(res.statusCode).toBe(200);
    const listed = (await get("/admin/shipping/methods", admin.cookie)).json().methods;
    expect(res.json()).toEqual({
      method: listed[0],
      uses: { rates: 1, slots: 1, upcomingBookings: 1 },
      // What each rule does to a sample parcel (F-496) is the read's own addition.
      rulesPreview: expect.objectContaining({ rules: expect.any(Array) }),
    });
    // The figure says what the deletion does: it is refused while one is waiting.
    expect((await del(`/admin/shipping/methods/${method.id}`, admin.cookie)).statusCode).toBe(409);
  });

  it("404 for a method nobody has, 401 and 403 for whoever may not look", async () => {
    const admin = await asAdmin(app);
    const path = `/admin/shipping/methods/${MISSING_ID}`;
    const missing = await get(path, admin.cookie);
    expect([missing.statusCode, missing.json().error.key]).toEqual([
      404,
      "shipping.method_not_found",
    ]);
    expect((await get(path)).statusCode).toBe(401);
    const without = await asAdminWithout(app, "shipping:manage");
    expect((await get(path, without.cookie)).statusCode).toBe(403);
  });
});

describe("GET /admin/shipping/rates/{id} — one fee", () => {
  it("🔴 #93 — answers the list's own row", async () => {
    const admin = await asAdmin(app);
    const { rate } = await makeRate(admin.cookie);
    const res = await get(`/admin/shipping/rates/${rate.id}`, admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      rate: (await get("/admin/shipping/rates", admin.cookie)).json().rates[0],
    });
  });

  it("404 for a rate nobody has, 401 and 403 for whoever may not look", async () => {
    const admin = await asAdmin(app);
    const path = `/admin/shipping/rates/${MISSING_ID}`;
    const missing = await get(path, admin.cookie);
    expect([missing.statusCode, missing.json().error.key]).toEqual([
      404,
      "shipping.rate_not_found",
    ]);
    expect((await get(path)).statusCode).toBe(401);
    const without = await asAdminWithout(app, "shipping:manage");
    expect((await get(path, without.cookie)).statusCode).toBe(403);
  });
});

describe("GET /admin/shipping/rates — one row or one column of the grid", () => {
  it("🔴 #93 — narrows by method, by zone and by both, and the total with it", async () => {
    const admin = await asAdmin(app);
    const first = await makeRate(admin.cookie);
    const second = await makeRate(admin.cookie);
    const ids = async (query: string) => {
      const body = (await get(`/admin/shipping/rates?${query}`, admin.cookie)).json();
      expect(body.total).toBe(body.rates.length);
      return body.rates.map((rate: { id: string }) => rate.id);
    };
    expect(await ids(`methodId=${first.method.id}`)).toEqual([first.rate.id]);
    expect(await ids(`zoneId=${second.zone.id}`)).toEqual([second.rate.id]);
    expect(await ids(`methodId=${first.method.id}&zoneId=${second.zone.id}`)).toEqual([]);
    expect(await ids(`zoneId=${MISSING_ID}`)).toEqual([]);
  });
});
