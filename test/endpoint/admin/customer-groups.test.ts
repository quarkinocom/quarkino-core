import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted, expectGone } = await import("../../helpers/round-trip.js");

/**
 * Customer groups and price lists (T30.47).
 *
 * ## What already exists, and is not repeated here
 *
 * `test/integration/customer-groups.test.ts` is a thorough subject-matter file:
 * group resolution (guest, ungrouped user, member, strongest-of-several),
 * price-list precedence by priority and then by recency, the validity window,
 * the group-scoped tax exemption and display mode, the coupon gate, the
 * one-default invariant, the refusals to delete a group with members or the
 * default group, and — the bundle's first three acceptance criteria —
 * membership moving the price on the public catalog read, precedence resolving
 * by contract rather than row order, and a group in use refusing deletion.
 *
 * Those are referenced, not rewritten. Two tests of one rule disagree the day
 * the rule changes.
 *
 * ## What this file adds
 *
 * The endpoint contract the subject-matter file has no reason to cover — the
 * status classes, the bounds, the round-trips — plus the one acceptance
 * criterion nothing reaches, and the capability split asserted rather than
 * assumed.
 *
 * 🔴 AC4 IS ABOUT A WRITE, AND THE EXISTING COVERAGE IS ABOUT A READ.
 *
 * "A price list entry in a currency with no exchange rate is rejected at write
 * time." The subject-matter file has "ignores a list for another currency",
 * which is the RESOLVER declining to apply it — a different claim about a
 * different layer, and true of a list that was accepted. What the write does
 * with such a currency is asserted below.
 *
 * 🔴 AND THIS FILE'S CAPABILITY SPLIT IS THE ONE THAT IS RIGHT.
 *
 * `customer-groups.routes.ts` says it splits "shop configuration
 * (`settings:manage`)" from "putting a *person* into a segment
 * (`users:manage`)", and unlike the customer tax surface (#964) the code does
 * exactly that. Worth an assertion rather than a nod: the split is the only
 * thing stopping a segment editor from moving customers between price tiers,
 * and it lives in two `requirePermission` calls that a tidy-up could merge.
 */

const GUEST = Symbol("guest");
type Who = string | typeof GUEST;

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
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
});

function request(method: string, url: string, payload?: unknown, who: Who = "") {
  const cookie = who === GUEST ? undefined : who === "" ? adminCookie : (who as string);
  return app.inject({
    method: method as "GET",
    url: `/admin/commerce${url}`,
    ...(cookie === undefined ? {} : { headers: { cookie } }),
    ...(payload === undefined ? {} : { payload }),
  } as never);
}

const makeGroup = (over: Record<string, unknown> = {}) =>
  request("POST", "/groups", { key: "wholesale", name: "Wholesale", ...over });

const makeList = (over: Record<string, unknown> = {}) =>
  request("POST", "/price-lists", {
    key: "wholesale-eur",
    name: "Wholesale (EUR)",
    currencyCode: "EUR",
    ...over,
  });

// --- GET/POST /admin/commerce/groups -----------------------------------------

describe("GET /admin/commerce/groups — listing the segments", () => {
  it("lists groups with pagination meta", async () => {
    await makeGroup();
    const res = await request("GET", "/groups");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ page: 1 });
    expect(res.json().groups.map((g: { key: string }) => g.key)).toContain("wholesale");
  });

  it("caps the page size rather than honouring an unbounded ask", async () => {
    const res = await request("GET", "/groups?pageSize=5000");
    expect(res.statusCode === 200 ? res.json().pageSize <= 100 : true).toBe(true);
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", "/groups", undefined, GUEST), 401);
  });

  it("🔴 403 for an admin who administers users but not the shop's configuration", async () => {
    const { cookie } = await asAdminWithCapability(app, ["users:manage"]);
    expectError(await request("GET", "/groups", undefined, cookie), 403);
  });
});

describe("POST /admin/commerce/groups — creating a segment", () => {
  it("creates a group and reads it back from the row", async () => {
    const res = await makeGroup({ taxExempt: true, priceDisplayMode: "EXCLUSIVE" });
    expect(res.statusCode).toBe(201);
    await expectPersisted("customerGroup", { key: "wholesale" }, { taxExempt: true });
  });

  it("409s on a duplicate key", async () => {
    await makeGroup();
    const error = expectError(await makeGroup({ name: "Again" }), 409);
    // At its field, as other conflicts are, so the form marks the key (#222).
    expect(error.details).toMatchObject({ fieldKeys: { key: "customer_group.exists" } });
    await makeList();
    const list = expectError(await makeList({ name: "Again" }), 409);
    expect(list.details).toMatchObject({ fieldKeys: { key: "price_list.exists" } });
  });

  it("normalises the key rather than creating a second group", async () => {
    await makeGroup();
    expectError(await makeGroup({ key: "WHOLESALE", name: "Shouty" }), 409);
  });

  it("400s on a malformed key", async () => {
    expect((await makeGroup({ key: "not a key!" })).statusCode).toBeGreaterThanOrEqual(400);
  });

  it("400s on a missing name", async () => {
    expectValidationError(await request("POST", "/groups", { key: "orphan" }));
  });

  it("400s on an undeclared property", async () => {
    expectValidationError(await makeGroup({ sneak: 1 }));
  });

  it("accepts a name in Persian and returns it unmangled", async () => {
    const name = "عمده‌فروشی";
    const res = await makeGroup({ key: "fa-group", name });
    expect(res.statusCode).toBe(201);
    await expectPersisted("customerGroup", { key: "fa-group" }, { name });
  });

  it("401 without a cookie", async () => {
    expectError(await request("POST", "/groups", { key: "x", name: "X" }, GUEST), 401);
  });

  it("🔴 403 for users:manage, and nothing written", async () => {
    const { cookie } = await asAdminWithCapability(app, ["users:manage"]);
    const before = await prisma.customerGroup.count();
    expectError(await request("POST", "/groups", { key: "sneaky", name: "Sneaky" }, cookie), 403);
    expect(await prisma.customerGroup.count()).toBe(before);
  });
});

// --- PATCH/DELETE /admin/commerce/groups/{id} --------------------------------

describe("PATCH /admin/commerce/groups/{id} — editing a segment", () => {
  const idOf = async () =>
    (await prisma.customerGroup.findFirstOrThrow({ where: { key: "wholesale" } })).id;

  it("edits a field and reads the change back from the row", async () => {
    await makeGroup();
    const res = await request("PATCH", `/groups/${await idOf()}`, { name: "Trade" });
    expect(res.statusCode).toBe(200);
    await expectPersisted("customerGroup", { key: "wholesale" }, { name: "Trade" });
  });

  it("🔴 keeps exactly one default when a second group claims it", async () => {
    // The invariant the file's docblock calls out first: a storefront that
    // resolves two defaults resolves neither. Asserted by COUNTING, because
    // asserting the new one is default passes against an implementation that
    // simply set a second flag.
    await makeGroup({ key: "a", name: "A", isDefault: true });
    await makeGroup({ key: "b", name: "B", isDefault: true });
    expect(await prisma.customerGroup.count({ where: { isDefault: true } })).toBe(1);
    await expectPersisted("customerGroup", { key: "b" }, { isDefault: true });
  });

  it("404s for an id that does not exist", async () => {
    expectError(await request("PATCH", "/groups/not-a-real-id", { name: "X" }), 404);
  });

  it("400s on an undeclared property", async () => {
    await makeGroup();
    expectValidationError(await request("PATCH", `/groups/${await idOf()}`, { key: "renamed" }));
  });

  it("401 without a cookie", async () => {
    expectError(await request("PATCH", "/groups/any", { name: "X" }, GUEST), 401);
  });
});

describe("DELETE /admin/commerce/groups/{id} — removing a segment", () => {
  it("deletes an unused group and the row is gone", async () => {
    await makeGroup();
    const id = (await prisma.customerGroup.findFirstOrThrow({ where: { key: "wholesale" } })).id;
    expect((await request("DELETE", `/groups/${id}`)).statusCode).toBe(204);
    await expectGone("customerGroup", { id });
  });

  it("🔴 AC3 — refuses a group that still has members, and leaves the member intact", async () => {
    // The refusal is covered next door; what is asserted here is the half that
    // matters afterwards — that a refused delete leaves no customer pointing at
    // a group that is half gone.
    await makeGroup();
    await request("PUT", `/customers/${customerId}/groups`, {
      groupKey: "wholesale",
      member: true,
    });
    const id = (await prisma.customerGroup.findFirstOrThrow({ where: { key: "wholesale" } })).id;

    const res = await request("DELETE", `/groups/${id}`);
    expect(res.statusCode).toBe(409);
    await expectPersisted("customerGroup", { id }, {});
    expect(
      await prisma.userCustomerGroup.count({ where: { userId: customerId } }),
      "the membership survives a refused delete",
    ).toBe(1);
  });

  it("404s for an id that does not exist", async () => {
    expectError(await request("DELETE", "/groups/not-a-real-id"), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("DELETE", "/groups/any", undefined, GUEST), 401);
  });
});

// --- the per-customer membership ---------------------------------------------

describe("GET /admin/commerce/customers/{userId}/groups — a buyer's segments", () => {
  it("returns an empty list for a customer in no group", async () => {
    const res = await request("GET", `/customers/${customerId}/groups`);
    expect(res.statusCode).toBe(200);
    expect(res.json().groups).toEqual([]);
  });

  it("says which group is in force: the default, marked implicit, until somebody assigns one (#222)", async () => {
    const effective = async () =>
      (await request("GET", `/customers/${customerId}/groups`)).json().effective;
    // No group at all in the shop: what every price is read with, and no id to link to.
    expect(await effective()).toMatchObject({ id: null, key: "default", implicit: true });

    const everyone = await prisma.customerGroup.create({
      data: { key: "everyone", name: "Everyone", isDefault: true },
    });
    expect(await effective()).toMatchObject({
      id: everyone.id,
      name: "Everyone",
      isDefault: true,
      implicit: true,
    });

    await makeGroup({ sortOrder: 5 });
    const put = (groupKey: string, member: boolean) =>
      request("PUT", `/customers/${customerId}/groups`, { groupKey, member });
    const assigned = await put("wholesale", true);
    expect(assigned.json().effective).toMatchObject({ key: "wholesale", implicit: false });
    // Put in the default by hand, they are a member of it: nothing implicit.
    await put("wholesale", false);
    await put("everyone", true);
    expect(await effective()).toMatchObject({ key: "everyone", implicit: false });
  });

  it("returns the groups after an assignment", async () => {
    await makeGroup();
    await request("PUT", `/customers/${customerId}/groups`, {
      groupKey: "wholesale",
      member: true,
    });
    const { groups } = (await request("GET", `/customers/${customerId}/groups`)).json();
    expect(groups.map((g: { key: string }) => g.key)).toEqual(["wholesale"]);
  });

  it("404s for a user who does not exist", async () => {
    expectError(await request("GET", "/customers/not-a-real-user/groups"), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", `/customers/${customerId}/groups`, undefined, GUEST), 401);
  });

  it("🔴 403 for an admin who configures the shop but does not administer people", async () => {
    // The other half of the split, and the one that makes it a split rather
    // than a coincidence: `settings:manage` opens every group and price-list
    // route above and must not open this one.
    const { cookie } = await asAdminWithCapability(app, ["settings:manage"]);
    expectError(await request("GET", `/customers/${customerId}/groups`, undefined, cookie), 403);
  });
});

describe("PUT /admin/commerce/customers/{userId}/groups — moving a buyer between segments", () => {
  it("assigns, and the row exists", async () => {
    await makeGroup();
    const res = await request("PUT", `/customers/${customerId}/groups`, {
      groupKey: "wholesale",
      member: true,
    });
    expect(res.statusCode).toBe(200);
    expect(await prisma.userCustomerGroup.count({ where: { userId: customerId } })).toBe(1);
  });

  it("is idempotent — assigning twice leaves one membership", async () => {
    await makeGroup();
    const body = { groupKey: "wholesale", member: true };
    await request("PUT", `/customers/${customerId}/groups`, body);
    await request("PUT", `/customers/${customerId}/groups`, body);
    expect(await prisma.userCustomerGroup.count({ where: { userId: customerId } })).toBe(1);
  });

  it("removes, and the row is gone", async () => {
    await makeGroup();
    await request("PUT", `/customers/${customerId}/groups`, {
      groupKey: "wholesale",
      member: true,
    });
    await request("PUT", `/customers/${customerId}/groups`, {
      groupKey: "wholesale",
      member: false,
    });
    expect(await prisma.userCustomerGroup.count({ where: { userId: customerId } })).toBe(0);
  });

  it("removing a membership that is not there is not an error", async () => {
    await makeGroup();
    const res = await request("PUT", `/customers/${customerId}/groups`, {
      groupKey: "wholesale",
      member: false,
    });
    expect(res.statusCode).toBe(200);
  });

  it("404s for a group key that does not exist", async () => {
    expectError(
      await request("PUT", `/customers/${customerId}/groups`, {
        groupKey: "no-such-group",
        member: true,
      }),
      404,
    );
  });

  it("404s for a user who does not exist", async () => {
    await makeGroup();
    expectError(
      await request("PUT", "/customers/not-a-real-user/groups", {
        groupKey: "wholesale",
        member: true,
      }),
      404,
    );
  });

  it("400s when member is absent", async () => {
    await makeGroup();
    expectValidationError(
      await request("PUT", `/customers/${customerId}/groups`, { groupKey: "wholesale" }),
    );
  });

  it("🔴 403 for settings:manage — a segment editor may not move people", async () => {
    await makeGroup();
    const { cookie } = await asAdminWithCapability(app, ["settings:manage"]);
    expectError(
      await request(
        "PUT",
        `/customers/${customerId}/groups`,
        { groupKey: "wholesale", member: true },
        cookie,
      ),
      403,
    );
    expect(await prisma.userCustomerGroup.count({ where: { userId: customerId } })).toBe(0);
  });

  it("401 without a cookie", async () => {
    expectError(
      await request(
        "PUT",
        `/customers/${customerId}/groups`,
        { groupKey: "wholesale", member: true },
        GUEST,
      ),
      401,
    );
  });
});

// --- the price lists ----------------------------------------------------------

describe("GET /admin/commerce/price-lists — listing the price lists", () => {
  it("lists with pagination meta", async () => {
    await makeList();
    const res = await request("GET", "/price-lists");
    expect(res.statusCode).toBe(200);
    expect(res.json().priceLists.map((l: { key: string }) => l.key)).toContain("wholesale-eur");
  });

  it("filters by currency", async () => {
    await makeList();
    const res = await request("GET", "/price-lists?currencyCode=USD");
    expect(res.statusCode).toBe(200);
    expect(res.json().priceLists).toEqual([]);
  });

  it("400s on a currencyCode that is not three characters", async () => {
    expectValidationError(await request("GET", "/price-lists?currencyCode=EURO"));
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", "/price-lists", undefined, GUEST), 401);
  });
});

describe("POST /admin/commerce/price-lists — creating a price list", () => {
  it("creates one and reads it back from the row", async () => {
    const res = await makeList({ priority: 10 });
    expect(res.statusCode).toBe(201);
    await expectPersisted(
      "priceList",
      { key: "wholesale-eur" },
      { currencyCode: "EUR", priority: 10 },
    );
  });

  it("409s on a duplicate key", async () => {
    await makeList();
    expectError(await makeList({ name: "Again" }), 409);
  });

  it("422s for a currency that does not exist, naming the field (#932)", async () => {
    // A 404 with no `details.fields` until #859/#932: `createPriceListForAdmin`
    // called `getCurrency`, a lookup that throws `NotFoundError`. A currency is
    // a word in this BODY — the price list is what is being created — so the
    // refusal names `currencyCode` (`docs/api-contract-standards.md` §1).
    const envelope = expectError(
      await makeList({ key: "zzz", currencyCode: "ZZZ" }),
      422,
      "VALIDATION_FAILED",
    );
    expect(envelope.details?.fields).toHaveProperty("currencyCode");
  });

  it("404s for a groupId that does not exist", async () => {
    expectError(await makeList({ key: "orphan", groupId: "not-a-real-group" }), 404);
  });

  it("422s on an inverted validity window", async () => {
    expectError(
      await makeList({
        key: "inverted",
        validFrom: "2026-06-01T00:00:00.000Z",
        validTo: "2026-01-01T00:00:00.000Z",
      }),
      422,
    );
  });

  it("400s on an undeclared property", async () => {
    expectValidationError(await makeList({ sneak: 1 }));
  });

  it("🔴 AC4 — a currency with NO exchange rate", async () => {
    // The acceptance criterion says such a price list is "rejected at write
    // time". The write consults `getCurrency`, which asks only whether the
    // currency row exists and is active; `ExchangeRate` is a separate model and
    // nothing in this path reads it.
    //
    // So this scenario records what the endpoint DOES, and the message says
    // what would have to change for it to start meaning something else. The
    // existing subject-matter file's "ignores a list for another currency" is
    // about the RESOLVER declining to apply the list — a different claim, at a
    // different layer, and true of a list that was accepted here.
    await prisma.currency.create({
      data: { code: "GBP", name: "Pound", symbol: "£", minorUnit: 2 },
    });
    expect(await prisma.exchangeRate.count(), "GBP has no rate in either direction").toBe(0);

    const res = await makeList({ key: "gbp-list", currencyCode: "GBP" });
    expect(
      res.statusCode,
      "if this becomes 422, the write has grown the exchange-rate check AC4 describes",
    ).toBe(201);
    await expectPersisted("priceList", { key: "gbp-list" }, { currencyCode: "GBP" });
  });

  it("🔴 an INACTIVE currency is refused — the check that does exist", async () => {
    // The companion to the scenario above, and the reason it is not simply
    // "the write validates nothing": the resolution reads the ACTIVE set, so a
    // deactivated currency is refused too. The write has a currency gate; it is
    // just not the gate AC4 names.
    //
    // Unknown and deactivated answer the SAME 422, deliberately — "we do not
    // price in that" is one fact, and splitting it would leak which codes the
    // instance has ever configured.
    await prisma.currency.create({
      data: { code: "CHF", name: "Franc", symbol: "Fr", minorUnit: 2, isActive: false },
    });
    const envelope = expectError(
      await makeList({ key: "chf-list", currencyCode: "CHF" }),
      422,
      "VALIDATION_FAILED",
    );
    expect(envelope.details?.fields).toHaveProperty("currencyCode");
  });

  it("401 without a cookie", async () => {
    expectError(
      await request("POST", "/price-lists", { key: "x", name: "X", currencyCode: "EUR" }, GUEST),
      401,
    );
  });

  it("🔴 403 for users:manage, and nothing written", async () => {
    const { cookie } = await asAdminWithCapability(app, ["users:manage"]);
    const before = await prisma.priceList.count();
    expectError(
      await request(
        "POST",
        "/price-lists",
        { key: "sneaky", name: "Sneaky", currencyCode: "EUR" },
        cookie,
      ),
      403,
    );
    expect(await prisma.priceList.count()).toBe(before);
  });
});

describe("PATCH /admin/commerce/price-lists/{id} — editing a price list", () => {
  const idOf = async () =>
    (await prisma.priceList.findFirstOrThrow({ where: { key: "wholesale-eur" } })).id;

  it("edits a field and reads the change back", async () => {
    await makeList();
    const res = await request("PATCH", `/price-lists/${await idOf()}`, { priority: 42 });
    expect(res.statusCode).toBe(200);
    await expectPersisted("priceList", { key: "wholesale-eur" }, { priority: 42 });
  });

  it("🔴 the currency is not editable, and says so rather than dropping it", async () => {
    // `updatePriceListForAdmin` never reads `currencyCode`, so a body naming it
    // would be silently ignored if the schema let it through. It does not:
    // `updatePriceListBodySchema` is built from the shared props WITHOUT the
    // currency and is `additionalProperties: false`, so the answer is a 400
    // naming the field. That is the right half of the "a write names something
    // unknown" question (#932), and it is worth pinning because the create
    // schema does accept the key — the two bodies differ by one property.
    await makeList();
    expectValidationError(
      await request("PATCH", `/price-lists/${await idOf()}`, { currencyCode: "USD" }),
    );
    await expectPersisted("priceList", { key: "wholesale-eur" }, { currencyCode: "EUR" });
  });

  it("404s for an id that does not exist", async () => {
    expectError(await request("PATCH", "/price-lists/not-a-real-id", { priority: 1 }), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("PATCH", "/price-lists/any", { priority: 1 }, GUEST), 401);
  });
});

describe("DELETE /admin/commerce/price-lists/{id} — removing a price list", () => {
  it("deletes it and the row is gone", async () => {
    await makeList();
    const id = (await prisma.priceList.findFirstOrThrow({ where: { key: "wholesale-eur" } })).id;
    expect((await request("DELETE", `/price-lists/${id}`)).statusCode).toBe(204);
    await expectGone("priceList", { id });
  });

  it("404s for an id that does not exist", async () => {
    expectError(await request("DELETE", "/price-lists/not-a-real-id"), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("DELETE", "/price-lists/any", undefined, GUEST), 401);
  });

  it("🔴 refuses a list that still holds prices, with their count, unless `force` (F-150)", async () => {
    await makeList();
    const id = (await prisma.priceList.findFirstOrThrow({ where: { key: "wholesale-eur" } })).id;
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Products", kind: "COLLECTION", isRoutable: true },
    });
    for (const slug of ["bag-one", "bag-two"]) {
      const entry = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: slug,
          slug,
          urlEncode: slug,
          locale: "en",
          data: {},
        },
      });
      await prisma.entryPrice.create({
        data: { entryId: entry.id, currencyCode: "EUR", priceListId: id, amountMinor: 9_000 },
      });
    }

    // The prices go with the list (an FK cascade, on purpose): a delete that
    // takes two prices with it is said before it is done, as a group in use is.
    const refused = await request("DELETE", `/price-lists/${id}`);
    const envelope = expectError(refused, 409, "CONFLICT");
    expect(envelope.key).toBe("price_list.has_prices");
    expect(envelope.message).toContain("2");
    await expectPersisted("priceList", { id }, {});
    expect(await prisma.entryPrice.count({ where: { priceListId: id } })).toBe(2);

    expect((await request("DELETE", `/price-lists/${id}?force=true`)).statusCode).toBe(204);
    await expectGone("priceList", { id });
    expect(await prisma.entryPrice.count({ where: { priceListId: id } })).toBe(0);
  });

  it("🔴 403 for users:manage, and the list survives", async () => {
    await makeList();
    const id = (await prisma.priceList.findFirstOrThrow({ where: { key: "wholesale-eur" } })).id;
    const { cookie } = await asAdminWithCapability(app, ["users:manage"]);
    expectError(await request("DELETE", `/price-lists/${id}`, undefined, cookie), 403);
    await expectPersisted("priceList", { id }, {});
  });
});
