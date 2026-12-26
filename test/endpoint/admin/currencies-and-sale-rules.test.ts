import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asBareAdmin } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { findLatestExchangeRate } =
  await import("../../../src/repositories/currency/currency.repository.js");

/**
 * Currencies, exchange rates and the sale-rule panels (T30.48).
 *
 * ## What already exists, and is deliberately not rewritten
 *
 * `test/integration/admin-currencies.test.ts` covers the currency registry
 * proper: adding one with rows alone, zero-decimal currencies, the malformed
 * code, the duplicate, moving the default without ever leaving two, refusing to
 * leave none, refusing to deactivate one the money depends on or the default,
 * locking the minor unit once money exists, the absence of a delete route, the
 * audit, and the public surface omitting a deactivated currency.
 *
 * `test/integration/admin-sale-rules.test.ts` covers the panels: the descriptor
 * and provenance, the locale, dependency gating, capability filtering per
 * PANEL, the range refusal, the unknown-key refusal, the stale-read refusal,
 * the single audit row, the cache bust — and both halves of this bundle's first
 * two criteria, "writes nothing at all" for the preview and the typed-field
 * refusals for the descriptor.
 *
 * So AC1 and AC2 are met by tests that already exist and are referenced from
 * the scenario documents. What this file adds is the endpoint contract around
 * them, AC3's uncovered half, and AC4 — which nothing reaches.
 *
 * ✅ THERE IS ONE CONVERSION CONTRACT (#980, wave 5).
 *
 * There used to be two. `convertForDisplay` (currency.service) answered "no
 * rate?" with `null` while the live path — `price.service` building `ctx.rate`
 * for `price-resolver` — answers with the real amount in the BASE currency
 * marked `source: "base"`. Both honest, not the same contract, and the one a
 * reader found first was the dead one: it had no production caller and its
 * docblock was the only place the intent was written down.
 *
 * #980 deleted it and kept the live answer, which is the better one: `null`
 * obliges every caller to invent a fallback and there is exactly one sensible
 * fallback. Its scenarios moved onto the live path in `currency-registry.test.ts`
 * rather than going with it.
 *
 * 🔴 AND NO THRESHOLD BLOCKS A CONVERSION — deliberately.
 *
 * `findLatestExchangeRate(from, to, at)` takes the newest row with
 * `effectiveAt <= at` and applies no maximum age, so a two-year-old rate is
 * used exactly as this morning's would be. That is a decision, not an
 * oversight: refusing to show a price is worse than showing an old conversion
 * of one. What #980 added is the only mitigation compatible with it — every
 * converted price now publishes `rateUsedAt`, so the age is reportable
 * (`test/endpoint/public/catalog.test.ts`).
 *
 * The issue's "no staleness threshold anywhere" is not quite right, and the
 * census is why: `ops-alerts.service.ts` raises `commerce.exchange_rate.stale`
 * with an age in days, and `rates/refresh.service.ts` has its own cutoff. The
 * bound exists — it alerts rather than gates. All eight sites that read a
 * stored rate are pinned in `test/endpoint/_meta/exchange-rate-readers.test.ts`.
 *
 * So AC4's "falls back to the documented behaviour when the newest rate is
 * stale" still has no mechanism to test, and the scenarios below assert what
 * effective-dating DOES guarantee.
 */

const GUEST = Symbol("guest");
type Who = string | typeof GUEST;

let app: FastifyInstance;
let adminCookie: string;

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
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  // 🔴 The currency registry is cached in Redis, which `resetDatabase()` does
  // not clear. Without this a run reads the previous run's registry — the same
  // family as the report cache and the rate-limit counter: state that outlives
  // the thing you think resets it.
  await bustCurrencyCache();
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

const addUsd = () =>
  request("POST", "/admin/currencies/", { code: "USD", name: "US dollar", symbol: "$" });

const rate = (value: string, effectiveAt?: string) =>
  request("POST", "/admin/currencies/EUR/rates", {
    toCode: "USD",
    rate: value,
    ...(effectiveAt === undefined ? {} : { effectiveAt }),
  });

// --- the currency registry ----------------------------------------------------

describe("GET /admin/currencies/ — the registry", () => {
  it("lists the currencies with pagination meta", async () => {
    const res = await request("GET", "/admin/currencies/");
    expect(res.statusCode).toBe(200);
    expect(res.json().currencies.map((c: { code: string }) => c.code)).toContain("EUR");
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", "/admin/currencies/", undefined, GUEST), 401);
  });

  it("403 for an admin who does not configure the shop", async () => {
    const { cookie } = await asAdminWithCapability(app, ["users:manage"]);
    expectError(await request("GET", "/admin/currencies/", undefined, cookie), 403);
  });
});

describe("GET /admin/currencies/{code} — one currency", () => {
  it("🔴 returns the currency UNWRAPPED, unlike its neighbours", async () => {
    // Worth pinning because it is the odd one out. The list wraps in
    // `currencies`, and the rest of this admin wraps a single record in a named
    // key — `{ group }`, `{ priceList }`, `{ profile }`. This route returns the
    // object itself. A client written to the house style reads `.currency` and
    // gets `undefined`, which is how this assertion failed on its first run.
    const body = (await request("GET", "/admin/currencies/EUR")).json();
    expect(body.code).toBe("EUR");
    expect(body.currency, "no wrapper — the shape a house-style client expects").toBeUndefined();
  });

  it("is case-insensitive on the code", async () => {
    expect((await request("GET", "/admin/currencies/eur")).statusCode).toBe(200);
  });

  it("404s for a code that is not registered", async () => {
    expectError(await request("GET", "/admin/currencies/ZZZ"), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", "/admin/currencies/EUR", undefined, GUEST), 401);
  });
});

describe("POST /admin/currencies/ — registering a currency", () => {
  it("adds one and reads it back from the row", async () => {
    expect((await addUsd()).statusCode).toBe(201);
    await expectPersisted("currency", { code: "USD" }, { name: "US dollar", minorUnit: 2 });
  });

  it("409s on a duplicate", async () => {
    await addUsd();
    expectError(await addUsd(), 409);
  });

  it("400s on a malformed code", async () => {
    expectValidationError(
      await request("POST", "/admin/currencies/", { code: "EURO", name: "x", symbol: "x" }),
    );
  });

  it("400s on an undeclared property", async () => {
    expectValidationError(
      await request("POST", "/admin/currencies/", {
        code: "GBP",
        name: "Pound",
        symbol: "£",
        sneak: 1,
      }),
    );
  });

  it("401 without a cookie", async () => {
    expectError(
      await request(
        "POST",
        "/admin/currencies/",
        { code: "USD", name: "US dollar", symbol: "$" },
        GUEST,
      ),
      401,
    );
  });
});

describe("PATCH /admin/currencies/{code} — editing a currency", () => {
  it("edits a field and reads the change back", async () => {
    await addUsd();
    expect((await request("PATCH", "/admin/currencies/USD", { name: "Dollar" })).statusCode).toBe(
      200,
    );
    await expectPersisted("currency", { code: "USD" }, { name: "Dollar" });
  });

  it("400s on a body naming the code — it is not editable", async () => {
    await addUsd();
    expectValidationError(await request("PATCH", "/admin/currencies/USD", { code: "GBP" }));
    await expectPersisted("currency", { code: "USD" }, {});
  });

  it("404s for a code that is not registered", async () => {
    expectError(await request("PATCH", "/admin/currencies/ZZZ", { name: "x" }), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("PATCH", "/admin/currencies/EUR", { name: "x" }, GUEST), 401);
  });
});

// --- the exchange rates -------------------------------------------------------

describe("POST /admin/currencies/{code}/rates — recording an observation", () => {
  beforeEach(async () => {
    await addUsd();
  });

  it("records a rate and reads it back from the row", async () => {
    expect((await rate("1.10")).statusCode).toBe(201);
    expect(await prisma.exchangeRate.count({ where: { fromCode: "EUR", toCode: "USD" } })).toBe(1);
  });

  it("🔴 is append-only — a second observation is a second ROW, not an edit", async () => {
    // The repository's own word: "append-only (a 'new rate' is a new row with a
    // later `effectiveAt`, never an update)". That is what keeps an old order's
    // conversion reproducible, and it is invisible to a test that only reads
    // the latest value back — which would pass against an implementation that
    // overwrote the row.
    await rate("1.10", "2026-01-01T00:00:00.000Z");
    await rate("1.20", "2026-06-01T00:00:00.000Z");
    const rows = await prisma.exchangeRate.findMany({
      where: { fromCode: "EUR", toCode: "USD" },
      orderBy: { effectiveAt: "asc" },
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.rate.toString())).toEqual(["1.1", "1.2"]);
  });

  it("422s on a self-pair", async () => {
    expectError(
      await request("POST", "/admin/currencies/EUR/rates", { toCode: "EUR", rate: "1" }),
      422,
    );
  });

  it("404s for a target currency that is not registered", async () => {
    expectError(
      await request("POST", "/admin/currencies/EUR/rates", { toCode: "ZZZ", rate: "1.1" }),
      404,
    );
  });

  it("422s on a non-positive rate", async () => {
    expectError(
      await request("POST", "/admin/currencies/EUR/rates", { toCode: "USD", rate: "0" }),
      422,
    );
  });

  it("🔴 422s on a rate the column cannot hold, rather than storing nought or failing with 500 (F-149)", async () => {
    // The column is Decimal(24,10): ten places, fourteen integer digits. A rate
    // below the tenth place was stored as 0, which every conversion then
    // multiplied by; one above fourteen digits overflowed the column.
    for (const value of [
      "1e-20",
      "0.00000000001",
      "0.00000000004",
      "1e20",
      "100000000000000",
      "1e3",
      "1,5",
      " 1.1",
      "-0",
    ]) {
      const res = await rate(value);
      const envelope = expectError(res, 422);
      expect(envelope.details?.fields?.rate, `refused ${JSON.stringify(value)}`).toBeTruthy();
    }
    expect(await prisma.exchangeRate.count(), "nothing was stored").toBe(0);

    // The edges that fit, kept exactly.
    for (const value of ["0.0000000001", "99999999999999.9999999999"]) {
      expect((await rate(value)).statusCode, value).toBe(201);
    }
    const kept = await prisma.exchangeRate.findMany({ orderBy: { rate: "asc" } });
    expect(kept.map((row) => row.rate.toFixed(10))).toEqual([
      "0.0000000001",
      "99999999999999.9999999999",
    ]);
  });

  it("422s on an unparseable effectiveAt", async () => {
    expectError(await rate("1.1", "the first of never"), 422);
  });

  it("401 without a cookie", async () => {
    expectError(
      await request("POST", "/admin/currencies/EUR/rates", { toCode: "USD", rate: "1.1" }, GUEST),
      401,
    );
  });
});

describe("GET /admin/currencies/{code}/rates — the history", () => {
  beforeEach(async () => {
    await addUsd();
  });

  it("lists newest first", async () => {
    await rate("1.10", "2026-01-01T00:00:00.000Z");
    await rate("1.20", "2026-06-01T00:00:00.000Z");
    const res = await request("GET", "/admin/currencies/EUR/rates?to=USD");
    expect(res.statusCode).toBe(200);
    const values = res.json().rates.map((r: { rate: string }) => String(r.rate));
    expect(values[0]).toBe("1.2");
  });

  it("returns an empty history for a pair with no observations", async () => {
    const res = await request("GET", "/admin/currencies/EUR/rates?to=USD");
    expect(res.statusCode).toBe(200);
    expect(res.json().rates).toEqual([]);
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", "/admin/currencies/EUR/rates", undefined, GUEST), 401);
  });
});

// --- AC4: what effective-dating actually guarantees ---------------------------

describe("POST /admin/currencies/{code}/rates — AC4, effective dating", () => {
  beforeEach(async () => {
    await addUsd();
  });

  it("🔴 the newest rate ALREADY IN EFFECT wins, not the newest row", async () => {
    // Written out of order on purpose. "Newest wins" read as "the last one
    // written" passes against a fixture inserted in date order and fails the
    // day an operator backfills a correction — which is exactly when the
    // answer matters.
    await rate("1.20", "2026-06-01T00:00:00.000Z");
    await rate("1.10", "2026-01-01T00:00:00.000Z");
    const at = new Date("2026-09-01T00:00:00.000Z");
    const found = await findLatestExchangeRate("EUR", "USD", at);
    expect(found?.rate.toString()).toBe("1.2");
  });

  it("🔴 a FUTURE-dated rate is not used yet", async () => {
    await rate("1.10", "2026-01-01T00:00:00.000Z");
    await rate("9.99", "2027-01-01T00:00:00.000Z");
    const found = await findLatestExchangeRate("EUR", "USD", new Date("2026-09-01T00:00:00.000Z"));
    expect(found?.rate.toString(), "the 2027 observation is scheduled, not in force").toBe("1.1");
  });

  it("🔴 an old rate is still used — a stale rate alerts and never blocks a conversion", async () => {
    // AC4 asks what happens "when the newest rate is stale". A staleness
    // threshold exists (`exchange_rate_max_age_days`) but only alerts:
    // `findLatestExchangeRate` takes the newest row with `effectiveAt <= at` and
    // applies no maximum age. A rate from years ago is used exactly as this
    // morning's would be.
    //
    // Recorded rather than asserted as a wrong. What protects the buyer is not
    // freshness but honesty: the resolved price carries `approximate: true`, a
    // `transactionCurrency` saying what will actually be charged, and — since
    // #980 — a `rateUsedAt` saying how old the arithmetic is.
    await rate("1.10", "2020-01-01T00:00:00.000Z");
    const found = await findLatestExchangeRate("EUR", "USD", new Date("2026-09-01T00:00:00.000Z"));
    expect(
      found?.rate.toString(),
      "if this becomes undefined, a staleness bound has been introduced",
    ).toBe("1.1");
  });

  it("🔴 no rate at all is null — never a zero and never 1:1", async () => {
    const found = await findLatestExchangeRate("EUR", "USD", new Date("2026-09-01T00:00:00.000Z"));
    expect(found).toBeNull();
  });
});

// --- AC3: what deactivation reaches ------------------------------------------

describe("PATCH /admin/currencies/{code} — AC3, deactivation", () => {
  it("🔴 a deactivated currency leaves the registry the pricing path reads", async () => {
    // `admin-currencies.test.ts` already asserts the public `GET /config/`
    // omits it. This is the other surface the criterion names: the registry
    // `price.service` resolves against, which is a CACHED read — so the
    // assertion is only meaningful after the write has busted the cache, and a
    // test that forgot would pass on a stale registry that still listed it.
    await addUsd();
    const { getCurrencyConfig } =
      await import("../../../src/services/currency/currency.service.js");

    // 🔴 POPULATE THE CACHE FIRST, or this scenario is vacuous.
    //
    // The registry is cached, and `editCurrency` busts it. If nothing had read
    // the config before the deactivation there would be no entry to go stale,
    // and the assertion below would pass against an implementation that never
    // busted anything. Reading it here is what makes the second read a test of
    // the bust rather than a test of the query.
    const warm = await getCurrencyConfig();
    expect(
      warm.currencies.map((c) => c.code),
      "cached while still active",
    ).toContain("USD");

    expect((await request("PATCH", "/admin/currencies/USD", { isActive: false })).statusCode).toBe(
      200,
    );

    const config = await getCurrencyConfig();
    expect(
      config.currencies.map((c) => c.code),
      "the pricing path must not still offer it",
    ).not.toContain("USD");
  });

  it("refuses to deactivate the default currency", async () => {
    expectError(await request("PATCH", "/admin/currencies/EUR", { isActive: false }), 409);
  });
});

// --- the sale-rule panels -----------------------------------------------------

describe("GET /admin/content-types/{key}/sale-rules — the form", () => {
  const makeType = () =>
    prisma.contentType.create({ data: { key: "product", name: "Products", kind: "COLLECTION" } });

  it("returns the descriptor and the current values", async () => {
    await makeType();
    const res = await request("GET", "/admin/content-types/product/sale-rules");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("panels");
  });

  it("404s for a content type that does not exist", async () => {
    expectError(await request("GET", "/admin/content-types/nope/sale-rules"), 404);
  });

  it("401 without a cookie", async () => {
    await makeType();
    expectError(
      await request("GET", "/admin/content-types/product/sale-rules", undefined, GUEST),
      401,
    );
  });
});

describe("PUT /admin/content-types/{key}/sale-rules — writing the rules", () => {
  const makeType = () =>
    prisma.contentType.create({ data: { key: "product", name: "Products", kind: "COLLECTION" } });

  it("saves a value and reads it back through the form", async () => {
    await makeType();
    const res = await request("PUT", "/admin/content-types/product/sale-rules", {
      enabled: true,
      values: { tax_origin_country: "IT" },
    });
    expect(res.statusCode).toBe(200);
    const form = await request("GET", "/admin/content-types/product/sale-rules");
    expect(JSON.stringify(form.json())).toContain("IT");
  });

  it("🔴 F-043 — switching the type into and out of being a shop is in the audit diff", async () => {
    await makeType();
    const changesOf = async () => {
      const rows = await prisma.auditLog.findMany({
        where: { action: "sale_rules.update" },
        orderBy: { createdAt: "asc" },
      });
      return rows.map((r) => (r.metadata as { changes: unknown[] }).changes);
    };

    expect(
      (await request("PUT", "/admin/content-types/product/sale-rules", { enabled: true }))
        .statusCode,
    ).toBe(200);
    expect(
      (await request("PUT", "/admin/content-types/product/sale-rules", { enabled: true }))
        .statusCode,
    ).toBe(200);
    expect(
      (await request("PUT", "/admin/content-types/product/sale-rules", { enabled: false }))
        .statusCode,
    ).toBe(200);

    const enabledEntry = { key: "enabled", panel: "enabled" };
    expect(await changesOf()).toEqual([
      [{ ...enabledEntry, from: false, to: true }],
      // Saved again with the same answer: nothing changed, nothing is claimed.
      [],
      [{ ...enabledEntry, from: true, to: false }],
    ]);
    // The row's state agrees with the last diff.
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    expect((type.config as { sale?: { enabled: boolean } }).sale?.enabled).toBe(false);
  });

  it("🔒 #181 O2 — an ADMIN with no role writes nothing, an empty save included", async () => {
    const type = await makeType();
    const bare = await asBareAdmin(app);
    for (const body of [{}, { values: {} }, { enabled: true }]) {
      expectError(
        await request("PUT", "/admin/content-types/product/sale-rules", body, bare.cookie),
        403,
        "FORBIDDEN",
      );
    }
    const after = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    expect(after.updatedAt).toEqual(type.updatedAt);
    expect(await prisma.auditLog.count({ where: { action: "sale_rules.update" } })).toBe(0);
  });

  it("404s for a content type that does not exist", async () => {
    expectError(
      await request("PUT", "/admin/content-types/nope/sale-rules", { enabled: true }),
      404,
    );
  });

  it("401 without a cookie", async () => {
    await makeType();
    expectError(
      await request("PUT", "/admin/content-types/product/sale-rules", { enabled: true }, GUEST),
      401,
    );
  });
});

describe("POST /admin/content-types/{key}/sale-rules/preview — the dry run", () => {
  const makeType = () =>
    prisma.contentType.create({ data: { key: "product", name: "Products", kind: "COLLECTION" } });

  it("🔴 AC1 — a preview writes nothing, compared byte for byte", async () => {
    // The subject-matter file asserts "writes nothing at all" against its own
    // fixture. This asserts the criterion's own words — the stored rules are
    // byte-identical — by serialising the config before and after, which also
    // catches a write that changed a key back to the same value and left a
    // different serialisation behind.
    await makeType();
    await request("PUT", "/admin/content-types/product/sale-rules", {
      enabled: true,
      values: { tax_origin_country: "IT" },
    });
    const before = JSON.stringify(
      (await prisma.contentType.findFirstOrThrow({ where: { key: "product" } })).config,
    );

    const res = await request("POST", "/admin/content-types/product/sale-rules/preview", {
      enabled: true,
      values: { tax_origin_country: "FR" },
    });
    expect(res.statusCode).toBe(200);

    const after = JSON.stringify(
      (await prisma.contentType.findFirstOrThrow({ where: { key: "product" } })).config,
    );
    expect(after, "the preview persisted something").toBe(before);
  });

  it("🔴 #341 — the switch is a change like any other, told before and after, and refused where the save is", async () => {
    await makeType();
    const url = "/admin/content-types/product/sale-rules/preview";
    const preview = (await request("POST", url, { enabled: true })).json();
    expect(preview.changes).toEqual([{ key: "enabled", panel: "enabled", from: false, to: true }]);
    expect([preview.before.enabled, preview.after.enabled]).toEqual([false, true]);
    // Sent as it is: no change.
    const same = (await request("POST", url, { enabled: false })).json();
    expect([same.changes, same.after.enabled]).toEqual([[], false]);

    const { asAdminWithCapability } = await import("../../helpers/actors.js");
    const editor = await asAdminWithCapability(app, ["content:manage"]);
    const refused = await app.inject({
      method: "POST",
      url,
      headers: { cookie: editor.cookie },
      payload: { enabled: true },
    });
    expect(expectError(refused, 403).key).toBe("sale_rules.panel_forbidden");
  });

  it("404s for a content type that does not exist", async () => {
    expectError(
      await request("POST", "/admin/content-types/nope/sale-rules/preview", { enabled: true }),
      404,
    );
  });

  it("401 without a cookie", async () => {
    await makeType();
    expectError(
      await request(
        "POST",
        "/admin/content-types/product/sale-rules/preview",
        { enabled: true },
        GUEST,
      ),
      401,
    );
  });
});

describe("PUT /admin/content-types/{key}/sale-rules — the sale rules are the instance's to change (F-041)", () => {
  // The rules live on the content type, which has no organisation: one row
  // serves every organisation of the instance. Acting in the root organisation,
  // or holding the permission with `:all_orgs`.
  const unique = () => Math.random().toString(36).slice(2, 10);
  async function tenant(scope: "" | "@all_orgs" = "") {
    const { asOperatorIn } = await import("../../helpers/actors.js");
    const organization = await prisma.organization.create({
      data: { key: `org${unique()}`, name: "Tenant" },
    });
    // `settings:manage` is the tax panel's own capability: with it the only
    // thing left to refuse the save is the organisation reach.
    return asOperatorIn(app, organization, [
      `content:manage${scope}` as "content:manage",
      "settings:manage",
    ]);
  }
  const makeType = () =>
    prisma.contentType.create({ data: { key: "product", name: "Products", kind: "COLLECTION" } });
  const save = (cookie: string, extra: Record<string, string> = {}) =>
    app.inject({
      method: "PUT",
      url: "/admin/content-types/product/sale-rules",
      headers: { cookie, ...extra },
      payload: { enabled: true, values: { tax_origin_country: "IT" } },
    });

  it("refuses a tenant's operator with 403, and changes nothing", async () => {
    const type = await makeType();
    const operator = await tenant();
    const res = await save(operator.headers.cookie, {
      "x-organization": operator.headers["x-organization"],
    });
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("sale_rules.rules_are_the_instances");
    const after = await prisma.contentType.findUniqueOrThrow({ where: { id: type.id } });
    expect(after).toEqual(type);
  });

  it("lets the instance's operator save: acting in the root", async () => {
    await makeType();
    const res = await save(adminCookie);
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    expect(JSON.stringify((await prisma.contentType.findFirstOrThrow()).config)).toContain("IT");
  });

  it("lets a tenant's operator holding the permission `:all_orgs` save", async () => {
    await makeType();
    const supervisor = await tenant("@all_orgs");
    const res = await save(supervisor.headers.cookie, {
      "x-organization": supervisor.headers["x-organization"],
    });
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    expect(JSON.stringify((await prisma.contentType.findFirstOrThrow()).config)).toContain("IT");
  });
});
