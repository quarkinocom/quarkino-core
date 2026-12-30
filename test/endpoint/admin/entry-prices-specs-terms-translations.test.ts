import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Everything hung off an entry that another subsystem owns (M30 T30.33, issue
 * #602): authored prices, the spec sheet, taxonomy assignment, and the
 * translation sisterhood.
 *
 * Two rules this file is built on.
 *
 * **The claim is made where the reader is.** A price is not proved by a 200 and
 * a row; it is proved by `GET /catalog/products?currency=USD` quoting it. A
 * removed term is not proved by an empty `entry_terms`; it is proved by the
 * public term page no longer listing the piece — which is how #871 was found,
 * because the row went and the page did not.
 *
 * **`notify` is NOT mocked here.** This bundle's AC5 says the missing-default-
 * locale alert fires *exactly once* per translation group, and the producer
 * fires every time — what makes it once is the unique `dedupeKey` on
 * `NotificationDelivery`, one layer below. A test that asserted the argument
 * would stay green if that layer were removed, so this one counts rows.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted, expectGone, expectRowCount } = await import("../../helpers/round-trip.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../../src/services/commerce/sale-rules/resolve.js");
const { syncNotificationEvents } =
  await import("../../../src/services/notifications/events/sync.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await bustCurrencyCache();
  await bustSaleRules();
});

const unique = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const GARBAGE = { cookie: "access_token=not-a-real-token" };
const DAY = 24 * 60 * 60 * 1000;

type Headers = Record<string, string | undefined>;

const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const put = (headers: Headers, url: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PUT", url, headers, payload });
const post = (headers: Headers, url: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method: "POST", url, headers, payload });
const del = (headers: Headers, url: string) => app.inject({ method: "DELETE", url, headers });

/** An admin whose capability set cannot reach content at all. */
async function otherAdmin(): Promise<Headers> {
  const admin = await asAdminWithCapability(app, ["media:manage"]);
  return { cookie: admin.cookie };
}

/**
 * An operator holding `content:manage` through a role that is NOT in a pinned
 * entry's `visibleToRoleIds` — the actor #867 is about.
 */
async function outsiderFor(pinnedRoleId: string): Promise<Headers> {
  void pinnedRoleId;
  const user = await prisma.user.create({
    data: { email: `out-${unique()}@x.test`, role: "ADMIN" },
  });
  const role = await prisma.role.create({
    data: { key: `k_${unique()}`, name: "Custom", level: 30 },
  });
  await prisma.roleCapability.create({ data: { roleId: role.id, capability: "content:manage" } });
  await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
  await invalidateUser(user.id);
  return { cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

// --- fixtures ---------------------------------------------------------------

/** EUR (default) + USD active, GBP present but deactivated. */
async function seedCurrencies(): Promise<void> {
  await prisma.currency.createMany({
    data: [
      { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
      { code: "USD", name: "US Dollar", symbol: "$" },
      { code: "GBP", name: "Pound", symbol: "£", isActive: false },
    ],
  });
  await bustCurrencyCache();
}

/**
 * The catalog is keyed to the content type `product` by name, so the price
 * round-trips have to use that key — a differently-named type is invisible to
 * `/catalog/products` and the assertion would prove nothing.
 */
async function productType(): Promise<{ typeId: string }> {
  const type = await prisma.contentType.create({
    data: {
      key: "product",
      name: "Products",
      kind: "COLLECTION",
      isRoutable: true,
      config: { sale: { enabled: true, values: {} } },
    },
  });
  const fields: [string, "NUMBER" | "TEXT"][] = [
    ["price_cents", "NUMBER"],
    ["compare_at_cents", "NUMBER"],
    ["availability", "TEXT"],
  ];
  for (const [index, [key, fieldType]] of fields.entries()) {
    const def = await prisma.contentFieldDefinition.create({
      data: { key, label: key, type: fieldType },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: def.id, sortOrder: index },
    });
  }
  return { typeId: type.id };
}

async function makeProduct(typeId: string, priceCents: number | null = 120000) {
  const slug = `bag-${unique()}`;
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: "Bag",
      slug,
      urlEncode: slug,
      locale: "en",
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {
        ...(priceCents === null ? {} : { price_cents: priceCents }),
        availability: "in_stock",
      },
    },
  });
}

/** A plain routable COLLECTION type with no TAXONOMY field and no spec form. */
async function plainType(H: Headers): Promise<string> {
  const res = await post(H, "/admin/content-types", {
    key: `art-${unique()}`,
    name: "Article",
    kind: "COLLECTION",
    isRoutable: true,
  });
  expect(res.statusCode, `type create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return res.json().contentType.id as string;
}

async function makeEntry(H: Headers, typeId: string, payload: Record<string, unknown> = {}) {
  const res = await post(H, "/admin/entries", {
    contentTypeId: typeId,
    title: "Hello",
    slug: `p-${unique()}`,
    data: {},
    ...payload,
  });
  expect(res.statusCode, `entry create failed: ${res.body.slice(0, 240)}`).toBe(201);
  return res.json().entry as { id: string; slug: string; translationGroupId: string };
}

/** A spec form with one group: `ram` (NUMBER 1–64) and `colour` (SELECT). */
async function makeSpecForm(H: Headers, key: string) {
  const form = (await post(H, "/admin/spec-forms", { key, name: key })).json().form;
  const group = (await post(H, `/admin/spec-forms/${form.id}/groups`, { name: "Main" })).json()
    .group;
  const keyUrl = `/admin/spec-forms/${form.id}/groups/${group.id}/keys`;
  const ram = (
    await post(H, keyUrl, {
      key: "ram",
      label: "RAM",
      type: "NUMBER",
      unit: "GB",
      config: { min: 1, max: 64 },
    })
  ).json().key;
  const colour = (
    await post(H, keyUrl, {
      key: "colour",
      label: "Colour",
      type: "SELECT",
      options: ["red", "blue"],
    })
  ).json().key;
  return { form, group, ram, colour };
}

/** A content type resolving `specFormKey`, plus one entry of it. */
async function specScaffold(H: Headers, opts: { requiredKey?: boolean } = {}) {
  const key = `f-${unique()}`;
  const { form, group, ram, colour } = await makeSpecForm(H, key);
  let weight: { id: string } | null = null;
  if (opts.requiredKey) {
    weight = (
      await post(H, `/admin/spec-forms/${form.id}/groups/${group.id}/keys`, {
        key: "weight",
        label: "Weight",
        type: "NUMBER",
        config: { required: true },
      })
    ).json().key;
  }
  const type = (
    await post(H, "/admin/content-types", {
      key: `ph-${unique()}`,
      name: "Phone",
      kind: "COLLECTION",
    })
  ).json().contentType;
  await app.inject({
    method: "PATCH",
    url: `/admin/content-types/${type.id}`,
    headers: H,
    payload: { config: { specFormKey: key } },
  });
  const entry = await makeEntry(H, type.id);
  return { form, group, ram, colour, weight, typeId: type.id as string, entry };
}

const catalog = (query = "") => app.inject({ method: "GET", url: `/catalog/products${query}` });

// ---------------------------------------------------------------------------

describe("GET /admin/entries/{id}/prices — the rows, and the base price beside them", () => {
  it("S1 lists both authored currencies for an entry", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);

    await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: "EUR", amountMinor: 110000 });
    await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: "USD", amountMinor: 99900 });

    const res = await get(H, `/admin/entries/${entry.id}/prices`);
    expect(res.statusCode).toBe(200);
    expect(res.json().prices.map((p: { currencyCode: string }) => p.currencyCode)).toEqual([
      "EUR",
      "USD",
    ]);
    expect(res.json().total).toBe(2);
  });

  it("S2 answers an empty set with the base price still populated", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId, 120000);

    const res = await get(H, `/admin/entries/${entry.id}/prices`);
    expect(res.statusCode).toBe(200);
    expect(res.json().prices).toEqual([]);
    expect(res.json().total).toBe(0);
    expect(res.json().base.amountMinor).toBe(120000);
  });

  it("S3 keeps the base price on page 2 — it is a scalar, not a row in the set", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    await prisma.currency.create({ data: { code: "JPY", name: "Yen", symbol: "¥", minorUnit: 0 } });
    await bustCurrencyCache();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId, 120000);
    for (const code of ["EUR", "USD", "JPY"]) {
      await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: code, amountMinor: 1000 });
    }

    const res = await get(H, `/admin/entries/${entry.id}/prices?page=2&pageSize=2`);
    expect(res.statusCode).toBe(200);
    expect(res.json().prices).toHaveLength(1);
    expect(res.json().total).toBe(3);
    // The whole point: the fallback price does not fall off the second page.
    expect(res.json().base.amountMinor).toBe(120000);
  });

  it("S4 sorts by the contract's keys and refuses one it does not declare", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);
    for (const code of ["EUR", "USD"]) {
      await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: code, amountMinor: 1000 });
    }

    const desc = await get(H, `/admin/entries/${entry.id}/prices?sort=-currencyCode`);
    expect(desc.statusCode).toBe(200);
    expect(desc.json().prices.map((p: { currencyCode: string }) => p.currencyCode)).toEqual([
      "USD",
      "EUR",
    ]);

    // `amountMinor` is not sortable, and there is no `order` parameter at all —
    // direction is the `-` prefix (#544). Both are easy to guess wrong.
    expectValidationError(
      await get(H, `/admin/entries/${entry.id}/prices?sort=amountMinor`),
      "sort",
    );
    expectValidationError(await get(H, `/admin/entries/${entry.id}/prices?order=asc`), "order");
  });

  it("S5 answers a filter that matches nothing with an empty set, not an error", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);
    await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: "EUR", amountMinor: 1000 });

    const tomorrow = new Date(Date.now() + DAY).toISOString().slice(0, 10);
    const res = await get(H, `/admin/entries/${entry.id}/prices?createdFrom=${tomorrow}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().prices).toEqual([]);
    expect(res.json().total).toBe(0);
  });

  it("S6/S7/S8 is closed to anonymous, garbage and wrong-capability callers, and 404s a ghost", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);

    expectError(await get({}, `/admin/entries/${entry.id}/prices`), 401);
    expectError(await get(GARBAGE, `/admin/entries/${entry.id}/prices`), 401);
    expectError(await get(await otherAdmin(), `/admin/entries/${entry.id}/prices`), 403);
    expectError(await get(H, `/admin/entries/${MISSING}/prices`), 404, "NOT_FOUND");

    await del(H, `/admin/entries/${entry.id}`);
    expectError(await get(H, `/admin/entries/${entry.id}/prices`), 404, "NOT_FOUND");
  });

  it("S9 hides a restricted entry's prices from an operator who may not see it (#867)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const pinned = await prisma.role.create({
      data: { key: `vis_${unique()}`, name: "Editor", level: 40 },
    });
    const entry = await makeProduct(typeId);
    await prisma.entry.update({
      where: { id: entry.id },
      data: { visibleToRoleIds: [pinned.id] },
    });
    await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: "EUR", amountMinor: 1000 });

    const outsider = await outsiderFor(pinned.id);
    // The entry detail read is a 404 for this actor. Its prices are not.
    expectError(await get(outsider, `/admin/entries/${entry.id}`), 404);
    expectError(await get(outsider, `/admin/entries/${entry.id}/prices`), 404);
  });
});

describe("PUT /admin/entries/{id}/prices — an authored price is a decision, and the catalog quotes it", () => {
  it("S1 writes a USD price and the storefront quotes it verbatim", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId, 120000);

    const res = await put(H, `/admin/entries/${entry.id}/prices`, {
      currencyCode: "USD",
      amountMinor: 99900,
      compareAtMinor: 129900,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().price.onSale).toBe(true);
    await expectPersisted(
      "entryPrice",
      { entryId: entry.id, currencyCode: "USD" },
      {
        amountMinor: 99900,
        compareAtMinor: 129900,
        priceListId: null,
      },
    );

    // The claim is what a visitor is quoted, not what a column says.
    const card = (await catalog("?currency=USD")).json().products[0];
    expect(card.price).toMatchObject({
      amountMinor: 99900,
      compareAtMinor: 129900,
      source: "authored",
    });
    expect(card.price.currency.code).toBe("USD");
  });

  it("S2 accepts a second currency without disturbing the first", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);

    expect(
      (
        await put(H, `/admin/entries/${entry.id}/prices`, {
          currencyCode: "USD",
          amountMinor: 99900,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await put(H, `/admin/entries/${entry.id}/prices`, {
          currencyCode: "EUR",
          amountMinor: 110000,
        })
      ).statusCode,
    ).toBe(200);
    await expectRowCount("entryPrice", { entryId: entry.id }, 2);
    await expectPersisted(
      "entryPrice",
      { entryId: entry.id, currencyCode: "USD" },
      { amountMinor: 99900 },
    );
  });

  it("S3 replaces rather than duplicates when one currency is saved twice, and audits each write", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);

    await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: "USD", amountMinor: 99900 });
    await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: "USD", amountMinor: 88800 });

    await expectRowCount("entryPrice", { entryId: entry.id, currencyCode: "USD" }, 1);
    await expectPersisted(
      "entryPrice",
      { entryId: entry.id, currencyCode: "USD" },
      { amountMinor: 88800 },
    );
    await expectRowCount("auditLog", { targetId: entry.id, action: "entry_price.write" }, 2);
  });

  it("S4/S5/S6/S7 refuses every malformed price and persists nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);
    const url = `/admin/entries/${entry.id}/prices`;

    const below = await put(H, url, {
      currencyCode: "USD",
      amountMinor: 100000,
      compareAtMinor: 90000,
    });
    expect(expectError(below, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty(
      "compareAtMinor",
    );

    expectError(
      await put(H, url, { currencyCode: "USD", amountMinor: -1 }),
      422,
      "VALIDATION_FAILED",
    );
    expectError(
      await put(H, url, { currencyCode: "USD", amountMinor: 19.99 }),
      400,
      "REQUEST_VALIDATION",
    );

    const window = await put(H, url, {
      currencyCode: "USD",
      amountMinor: 1000,
      validFrom: new Date(Date.now() + DAY).toISOString(),
      validTo: new Date().toISOString(),
    });
    expect(expectError(window, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty("validTo");

    expectValidationError(await put(H, url, { amountMinor: 1000 }), "currencyCode");
    await expectRowCount("entryPrice", { entryId: entry.id }, 0);
  });

  it("S8 answers an unknown currency and a DEACTIVATED one identically", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);
    const url = `/admin/entries/${entry.id}/prices`;

    // "we do not trade in that" is one fact, so it gets one answer — and since #859 that answer
    // is the field error the caller can act on, because they typed the code.
    const unknown = await put(H, url, { currencyCode: "ZZZ", amountMinor: 1000 });
    expectError(unknown, 422, "VALIDATION_FAILED");
    expect(unknown.json().error.details.fields).toHaveProperty("currencyCode");
    const deactivated = await put(H, url, { currencyCode: "GBP", amountMinor: 1000 });
    expectError(deactivated, 422, "VALIDATION_FAILED");
    expect(deactivated.json().error.details.fields).toHaveProperty("currencyCode");
    await expectRowCount("entryPrice", { entryId: entry.id }, 0);
  });

  it("S9 stages a future price: stored, not quoted, and not recorded as today's close", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId, 120000);

    const res = await put(H, `/admin/entries/${entry.id}/prices`, {
      currencyCode: "USD",
      amountMinor: 50000,
      validFrom: new Date(Date.now() + DAY).toISOString(),
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "entryPrice",
      { entryId: entry.id, currencyCode: "USD" },
      { amountMinor: 50000 },
    );

    const card = (await catalog("?currency=USD")).json().products[0];
    expect(card.price.source).toBe("base");
    // Next week's number must not land on this week's chart.
    await expectRowCount("entryPriceHistory", { entryId: entry.id }, 0);
  });

  it("S10/S11/S12 is closed to anonymous, garbage and wrong-capability callers, and 404s a ghost", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);
    const body = { currencyCode: "USD", amountMinor: 1000 };

    expectError(await put({}, `/admin/entries/${entry.id}/prices`, body), 401);
    expectError(await put(GARBAGE, `/admin/entries/${entry.id}/prices`, body), 401);
    expectError(await put(await otherAdmin(), `/admin/entries/${entry.id}/prices`, body), 403);
    await expectRowCount("entryPrice", { entryId: entry.id }, 0);

    expectError(await put(H, `/admin/entries/${MISSING}/prices`, body), 404, "NOT_FOUND");
    await del(H, `/admin/entries/${entry.id}`);
    expectError(await put(H, `/admin/entries/${entry.id}/prices`, body), 404, "NOT_FOUND");
  });

  it("S13 resolves priceListId like the currency beside it, and writes nothing when it cannot", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);
    const list = await prisma.priceList.create({
      data: { key: `k-${unique()}`, name: "Trade", currencyCode: "EUR" },
    });
    const url = `/admin/entries/${entry.id}/prices`;

    // Was a 500: the id reached the foreign key and P2003 escaped the
    // transaction that also owed a history bar.
    expectError(
      await put(H, url, { currencyCode: "EUR", amountMinor: 100, priceListId: MISSING }),
      404,
      "NOT_FOUND",
    );
    // Was a 200, and an EUR list held a USD row no resolver would ever select.
    const mismatch = await put(H, url, {
      currencyCode: "USD",
      amountMinor: 100,
      priceListId: list.id,
    });
    expect(expectError(mismatch, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty(
      "priceListId",
    );
    // Both refusals happen BEFORE the transaction, so neither leaves a row nor
    // the history bar that write is bound to.
    await expectRowCount("entryPrice", { entryId: entry.id }, 0);
    await expectRowCount("entryPriceHistory", { entryId: entry.id }, 0);

    // The control: the same list, named by a row in its own currency. Without
    // it a guard that refused every list at all would pass everything above.
    const ok = await put(H, url, { currencyCode: "EUR", amountMinor: 100, priceListId: list.id });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().price.priceListId).toBe(list.id);
    await expectPersisted(
      "entryPrice",
      { entryId: entry.id, currencyCode: "EUR" },
      { priceListId: list.id },
    );
  });

  it("S13b accepts a list that is switched off or not yet open — that is what staging is", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);
    const url = `/admin/entries/${entry.id}/prices`;

    const off = await prisma.priceList.create({
      data: { key: `off-${unique()}`, name: "Winter", currencyCode: "EUR", isActive: false },
    });
    const later = await prisma.priceList.create({
      data: {
        key: `soon-${unique()}`,
        name: "Spring",
        currencyCode: "EUR",
        validFrom: new Date(Date.now() + DAY),
      },
    });

    /*
     * `isActive`, `validFrom` and `validTo` exist so a list can be prepared
     * before it applies, and pricing it is what an operator does while it is
     * off. A currency mismatch is refused because no toggle rescues it; these
     * two are unreachable FOR NOW, by design, and refusing them would make
     * staging a sale impossible.
     */
    for (const list of [off, later]) {
      const res = await put(H, url, {
        currencyCode: "EUR",
        amountMinor: 100,
        priceListId: list.id,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().price.priceListId).toBe(list.id);
    }
    await expectRowCount("entryPrice", { entryId: entry.id, priceListId: off.id }, 1);
    await expectRowCount("entryPrice", { entryId: entry.id, priceListId: later.id }, 1);
    // A list row is not the public price, so it never feeds the series (D-1).
    await expectRowCount("entryPriceHistory", { entryId: entry.id }, 0);
  });

  it("S14 hides a restricted entry from an operator who may not see it (#867)", async () => {
    const { cookie } = await asAdmin(app);
    const _H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const pinned = await prisma.role.create({
      data: { key: `vis_${unique()}`, name: "Editor", level: 40 },
    });
    const entry = await makeProduct(typeId);
    await prisma.entry.update({ where: { id: entry.id }, data: { visibleToRoleIds: [pinned.id] } });

    const outsider = await outsiderFor(pinned.id);
    expectError(
      await put(outsider, `/admin/entries/${entry.id}/prices`, {
        currencyCode: "USD",
        amountMinor: 1,
      }),
      404,
    );
    await expectRowCount("entryPrice", { entryId: entry.id }, 0);
  });
});

describe("DELETE /admin/entries/{id}/prices/{priceId} — the base price takes over again", () => {
  it("S1 removes the row and the storefront falls back to the base price", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId, 120000);
    await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: "USD", amountMinor: 99900 });
    const row = await prisma.entryPrice.findFirstOrThrow({ where: { entryId: entry.id } });

    const res = await del(H, `/admin/entries/${entry.id}/prices/${row.id}`);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    await expectGone("entryPrice", { id: row.id });

    const card = (await catalog("?currency=USD")).json().products[0];
    expect(card.price.source).toBe("base");
  });

  it("S2 answers a second delete of the same id with a 404", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);
    await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: "USD", amountMinor: 1000 });
    const row = await prisma.entryPrice.findFirstOrThrow({ where: { entryId: entry.id } });

    expect((await del(H, `/admin/entries/${entry.id}/prices/${row.id}`)).statusCode).toBe(204);
    expectError(await del(H, `/admin/entries/${entry.id}/prices/${row.id}`), 404, "NOT_FOUND");
  });

  it("S3 refuses entry A's path with entry B's price id, and B's row survives", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const a = await makeProduct(typeId);
    const b = await makeProduct(typeId);
    await put(H, `/admin/entries/${b.id}/prices`, { currencyCode: "USD", amountMinor: 1000 });
    const bRow = await prisma.entryPrice.findFirstOrThrow({ where: { entryId: b.id } });

    expectError(await del(H, `/admin/entries/${a.id}/prices/${bRow.id}`), 404, "NOT_FOUND");
    // The 404 alone would also be produced by a handler that deleted it first.
    await expectPersisted("entryPrice", { id: bRow.id }, { entryId: b.id });
  });

  it("S4/S5/S6/S7 404s a ghost price, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);
    await put(H, `/admin/entries/${entry.id}/prices`, { currencyCode: "USD", amountMinor: 1000 });
    const row = await prisma.entryPrice.findFirstOrThrow({ where: { entryId: entry.id } });

    expectError(await del(H, `/admin/entries/${entry.id}/prices/${MISSING}`), 404, "NOT_FOUND");
    expectError(await del(H, `/admin/entries/${MISSING}/prices/${row.id}`), 404, "NOT_FOUND");
    expectError(await del({}, `/admin/entries/${entry.id}/prices/${row.id}`), 401);
    expectError(await del(GARBAGE, `/admin/entries/${entry.id}/prices/${row.id}`), 401);
    expectError(await del(await otherAdmin(), `/admin/entries/${entry.id}/prices/${row.id}`), 403);
    await expectPersisted("entryPrice", { id: row.id }, {});
  });
});

describe("GET /admin/entries/{id}/specs — the resolved form, not a stored one", () => {
  it("S1 returns the type's form assembled, with no values yet", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);

    const res = await get(H, `/admin/entries/${s.entry.id}/specs`);
    expect(res.statusCode).toBe(200);
    expect(res.json().formKey).toBe(s.form.key);
    expect(res.json().form.groups[0].keys.map((k: { key: string }) => k.key)).toEqual([
      "ram",
      "colour",
    ]);
    expect(res.json().values).toEqual({});
  });

  it("S2 lets a term's form win over the content type's default", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);
    const termForm = await makeSpecForm(H, `t-${unique()}`);

    const tax = (await post(H, "/admin/taxonomies", { key: `cat-${unique()}`, name: "Cat" })).json()
      .taxonomy;
    const term = (
      await post(H, `/admin/taxonomies/${tax.id}/terms`, {
        name: "Phones",
        slug: `phones-${unique()}`,
        specFormId: termForm.form.id,
      })
    ).json().term;
    expect(
      (await put(H, `/admin/entries/${s.entry.id}/terms`, { termIds: [term.id] })).statusCode,
    ).toBe(200);

    // An entry does not HAVE a form, it resolves one — and the term outranks the type.
    expect((await get(H, `/admin/entries/${s.entry.id}/specs`)).json().formKey).toBe(
      termForm.form.key,
    );
  });

  it("S3 answers a type with no spec form with nulls, not an error", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));

    const res = await get(H, `/admin/entries/${entry.id}/specs`);
    expect(res.statusCode).toBe(200);
    // This screen has to render for every entry, so absence is a value.
    expect(res.json()).toMatchObject({ formKey: null, form: null, values: {} });
  });

  it("S4 reads values and both disable lists back after a write", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);
    await put(H, `/admin/entries/${s.entry.id}/specs`, {
      values: { [s.ram.id]: 16 },
      disabledKeyIds: [s.colour.id],
      disabledGroupIds: [],
    });

    const res = await get(H, `/admin/entries/${s.entry.id}/specs`);
    expect(res.json().values).toEqual({ [s.ram.id]: 16 });
    expect(res.json().disabledKeyIds).toEqual([s.colour.id]);
  });

  it("S5/S6/S7 404s a ghost and a soft-deleted entry, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);
    const url = `/admin/entries/${s.entry.id}/specs`;

    expectError(await get(H, `/admin/entries/${MISSING}/specs`), 404, "NOT_FOUND");
    expectError(await get({}, url), 401);
    expectError(await get(GARBAGE, url), 401);
    expectError(await get(await otherAdmin(), url), 403);

    await del(H, `/admin/entries/${s.entry.id}`);
    expectError(await get(H, url), 404, "NOT_FOUND");
  });

  it("S8 hides a restricted entry's spec values from an operator who may not see it (#867, #866)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);
    const pinned = await prisma.role.create({
      data: { key: `vis_${unique()}`, name: "Editor", level: 40 },
    });
    await prisma.entry.update({
      where: { id: s.entry.id },
      data: { visibleToRoleIds: [pinned.id] },
    });

    const outsider = await outsiderFor(pinned.id);
    expectError(await get(outsider, `/admin/entries/${s.entry.id}`), 404);
    expectError(await get(outsider, `/admin/entries/${s.entry.id}/specs`), 404);
  });
});

describe("PUT /admin/entries/{id}/specs — a total replace, and two contracts for one rejection", () => {
  it("S1 writes two values and persists them", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);

    const res = await put(H, `/admin/entries/${s.entry.id}/specs`, {
      values: { [s.ram.id]: 16, [s.colour.id]: "red" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().values).toEqual({ [s.ram.id]: 16, [s.colour.id]: "red" });
    await expectRowCount("specValue", { entryId: s.entry.id }, 2);
    await expectPersisted("specValue", { entryId: s.entry.id, specKeyId: s.ram.id }, { value: 16 });
  });

  it("S2 deletes an omitted value — PUT means PUT", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);
    await put(H, `/admin/entries/${s.entry.id}/specs`, {
      values: { [s.ram.id]: 16, [s.colour.id]: "red" },
    });

    const res = await put(H, `/admin/entries/${s.entry.id}/specs`, { values: { [s.ram.id]: 8 } });
    expect(res.statusCode).toBe(200);
    // The most likely client mistake on this endpoint, so it is a scenario.
    expect(res.json().values).toEqual({ [s.ram.id]: 8 });
    await expectRowCount("specValue", { entryId: s.entry.id }, 1);
    await expectGone("specValue", { entryId: s.entry.id, specKeyId: s.colour.id });
  });

  it("S3/S4 refuses a value outside its range and outside its option set, naming the key", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);
    const url = `/admin/entries/${s.entry.id}/specs`;

    const range = await put(H, url, { values: { [s.ram.id]: 999 } });
    const rangeFields = expectError(range, 422, "VALIDATION_FAILED").details?.fields as Record<
      string,
      string
    >;
    expect(Object.keys(rangeFields)).toContain(s.ram.id);
    // The map is keyed by an opaque id, so the label in the message is the only
    // place a human learns which spec failed.
    expect(rangeFields[s.ram.id]).toContain("RAM");

    const enumRes = await put(H, url, { values: { [s.colour.id]: "green" } });
    expect(
      Object.keys(expectError(enumRes, 422, "VALIDATION_FAILED").details?.fields ?? {}),
    ).toContain(s.colour.id);
    await expectRowCount("specValue", { entryId: s.entry.id }, 0);
  });

  it("S5/S6 refuses a value key and a disabled id that are not in the resolved form", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);
    const url = `/admin/entries/${s.entry.id}/specs`;

    // Membership failures are 400 with the id in the MESSAGE and no
    // details.fields; the type failures above are 422 WITH it (#833).
    const value = expectError(await put(H, url, { values: { [MISSING]: 1 } }), 400, "BAD_REQUEST");
    expect(value.message).toContain(MISSING);
    expect(value.details?.fields).toBeUndefined();

    expectError(await put(H, url, { disabledKeyIds: [MISSING] }), 400, "BAD_REQUEST");
    expectError(await put(H, url, { disabledGroupIds: [MISSING] }), 400, "BAD_REQUEST");
    await expectRowCount("specValue", { entryId: s.entry.id }, 0);
  });

  it("S7 persists both disable lists on the entry's own row", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);
    // 🔴 A SECOND group, because the fixture's only group holds `ram`. Disabling
    // it while answering `ram` is the contradiction #869 refuses, and this
    // scenario is about the two lists persisting — not about that.
    const other = (await post(H, `/admin/spec-forms/${s.form.id}/groups`, { name: "Other" })).json()
      .group;
    await post(H, `/admin/spec-forms/${s.form.id}/groups/${other.id}/keys`, {
      key: "gpu",
      label: "GPU",
      type: "TEXT",
    });

    const res = await put(H, `/admin/entries/${s.entry.id}/specs`, {
      values: { [s.ram.id]: 4 },
      disabledGroupIds: [other.id],
      disabledKeyIds: [s.colour.id],
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    await expectPersisted(
      "entrySpec",
      { entryId: s.entry.id },
      {
        disabledGroupIds: [other.id],
        disabledKeyIds: [s.colour.id],
      },
    );
  });

  it("S8 refuses to fill an entry whose type resolves no spec form", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));

    expectError(
      await put(H, `/admin/entries/${entry.id}/specs`, { values: {} }),
      400,
      "BAD_REQUEST",
    );
  });

  it("S9/S10/S11 404s a ghost and a soft-deleted entry, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);
    const body = { values: { [s.ram.id]: 4 } };
    const url = `/admin/entries/${s.entry.id}/specs`;

    expectError(await put(H, `/admin/entries/${MISSING}/specs`, body), 404, "NOT_FOUND");
    expectError(await put({}, url, body), 401);
    expectError(await put(GARBAGE, url, body), 401);
    expectError(await put(await otherAdmin(), url, body), 403);
    await expectRowCount("specValue", { entryId: s.entry.id }, 0);

    await del(H, `/admin/entries/${s.entry.id}`);
    expectError(await put(H, url, body), 404, "NOT_FOUND");
  });

  it("S12 lets a per-entry disable exempt a required key (#869)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H, { requiredKey: true });

    // This used to be a 422 demanding the very key the same request disables,
    // and no order of requests got out of it: `validateSpecValues` iterates the
    // KEYS rather than the submitted values, so a required key absent from the
    // body is an error — and storing the disable changed nothing about the next
    // attempt. The entry was permanently unsavable.
    const res = await put(H, `/admin/entries/${s.entry.id}/specs`, {
      values: { [s.ram.id]: 4 },
      disabledKeyIds: [s.weight!.id],
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    await expectPersisted("specValue", { entryId: s.entry.id, specKeyId: s.ram.id }, { value: 4 });
    // The disable is stored, and the required key holds no value — the exemption
    // is a real one, not a validation that happened to pass.
    await expectRowCount("specValue", { entryId: s.entry.id, specKeyId: s.weight!.id }, 0);
  });

  it("S12b still refuses the required key when nothing disables it (#869)", async () => {
    // The control. Without it S12 passes for a guard that stopped validating
    // required keys at all, which is the repair somebody reaches for first.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H, { requiredKey: true });

    const res = await put(H, `/admin/entries/${s.entry.id}/specs`, { values: { [s.ram.id]: 4 } });
    expect(res.statusCode).toBe(422);
  });

  it("S12c a DISABLED GROUP exempts the required keys inside it (#869)", async () => {
    // A key is disabled by its own id OR by its group's, and a filter that only
    // read `disabledKeyIds` would answer "enabled" for every key of a group
    // somebody turned off. The two lists are not interchangeable and only this
    // separates them.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H, { requiredKey: true });

    const res = await put(H, `/admin/entries/${s.entry.id}/specs`, {
      values: {},
      disabledGroupIds: [s.group.id],
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    await expectRowCount("specValue", { entryId: s.entry.id }, 0);
  });

  it("S12d refuses a request that both answers and disables the same key (#869)", async () => {
    // The stored state can only hold one of the two, and picking one by
    // precedence is a guess about which half the operator meant. A write that
    // silently drops part of what it was sent is the shape this wave is about.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H, { requiredKey: true });

    const res = await put(H, `/admin/entries/${s.entry.id}/specs`, {
      values: { [s.ram.id]: 4 },
      disabledKeyIds: [s.ram.id],
    });
    expectError(res, 400, "BAD_REQUEST");
    expect(res.json().error.message).toContain(s.ram.id);
    await expectRowCount("specValue", { entryId: s.entry.id }, 0);
  });

  it("S13 refuses to write a restricted entry's specs for an operator who may not see it (#867, #866)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const s = await specScaffold(H);
    const pinned = await prisma.role.create({
      data: { key: `vis_${unique()}`, name: "Editor", level: 40 },
    });
    await prisma.entry.update({
      where: { id: s.entry.id },
      data: { visibleToRoleIds: [pinned.id] },
    });

    const outsider = await outsiderFor(pinned.id);
    expectError(
      await put(outsider, `/admin/entries/${s.entry.id}/specs`, { values: { [s.ram.id]: 1 } }),
      404,
    );
    await expectRowCount("specValue", { entryId: s.entry.id }, 0);
  });
});

describe("GET /admin/entries/{id}/terms — what the PUT replaces (#368)", () => {
  /** A vocabulary with terms of these names, by name. */
  async function vocabulary(names: string[]) {
    const tax = await prisma.taxonomy.create({
      data: { key: `voc-${unique()}`, name: "Voc", hierarchical: false, contentTypeKeys: [] },
    });
    const terms = new Map<string, string>();
    for (const name of names) {
      const { id } = await prisma.term.create({
        data: { taxonomyId: tax.id, slug: `${name}-${unique()}`, name, path: "/", depth: 0 },
      });
      terms.set(name, id);
    }
    return { tax, id: (name: string) => terms.get(name)! };
  }

  it("🔴 S1 S2 reads back what was set, by name, in the reader's language", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));
    const url = `/admin/entries/${entry.id}/terms`;
    expect((await get(H, url)).json()).toEqual({ termIds: [], terms: [], hasWithheld: false });

    const v = await vocabulary(["beta", "alpha"]);
    await prisma.translation.create({
      data: {
        entityType: "term",
        entityId: v.id("alpha"),
        field: "name",
        locale: "fa",
        value: "آلفا",
      },
    });
    const wanted = [v.id("beta"), v.id("alpha")];
    expect((await put(H, url, { termIds: wanted })).statusCode).toBe(200);

    const res = await get({ ...H, "accept-language": "fa" }, url);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toMatchObject({
      termIds: [v.id("alpha"), v.id("beta")],
      terms: [
        { name: "alpha", displayName: "آلفا", isActive: true, taxonomy: { key: v.tax.key } },
        { name: "beta", displayName: "beta" },
      ],
      hasWithheld: false,
    });
  });

  it("🔒 S3 leaves out the terms of a field the reader may not see, and says there are some", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const typeId = await plainType(H);
    const open = await vocabulary(["open"]);
    const closed = await vocabulary(["closed"]);
    const field = await prisma.contentFieldDefinition.create({
      data: {
        key: `f_${unique().replace(/-/g, "_")}`,
        label: "Closed",
        type: "TAXONOMY",
        config: { taxonomyKey: closed.tax.key },
      },
    });
    await prisma.contentTypeField.create({
      data: {
        contentTypeId: typeId,
        fieldId: field.id,
        sortOrder: 0,
        readPermission: "orders.view",
      },
    });
    const entry = await makeEntry(H, typeId);
    await prisma.entryTerm.createMany({
      data: [open.id("open"), closed.id("closed")].map((termId) => ({ entryId: entry.id, termId })),
    });
    const url = `/admin/entries/${entry.id}/terms`;

    const narrow = await get(await outsiderFor("content only"), url);
    expect(narrow.json()).toMatchObject({ termIds: [open.id("open")], hasWithheld: true });
    expect(narrow.body).not.toContain(closed.tax.key);

    const whole = (await get(H, url)).json() as { termIds: string[]; hasWithheld: boolean };
    expect(whole.termIds.sort()).toEqual([open.id("open"), closed.id("closed")].sort());
    expect(whole.hasWithheld).toBe(false);
  });

  it("🔒 S4 S5 S6 is a 404 for an entry nobody has, or pinned to another role; 401; 403", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));
    const url = `/admin/entries/${entry.id}/terms`;
    expectError(await get(H, `/admin/entries/${MISSING}/terms`), 404, "NOT_FOUND");
    expectError(await get({}, url), 401);
    expectError(await get(await otherAdmin(), url), 403);
    const pinned = await prisma.role.create({
      data: { key: `pin_${unique()}`, name: "Pinned", level: 30 },
    });
    await prisma.entry.update({
      where: { id: entry.id },
      data: { visibleToRoleIds: [pinned.id] },
    });
    expectError(await get(await outsiderFor(pinned.id), url), 404, "NOT_FOUND");
  });
});

describe("PUT /admin/entries/{id}/terms — replace, not append", () => {
  /** A taxonomy with two terms, optionally restricted to named content types. */
  async function taxonomy(H: Headers, contentTypeKeys: string[] = []) {
    const key = `cat-${unique()}`;
    const tax = (await post(H, "/admin/taxonomies", { key, name: "Cat", contentTypeKeys })).json()
      .taxonomy;
    const term = async (name: string) =>
      (
        await post(H, `/admin/taxonomies/${tax.id}/terms`, { name, slug: `${name}-${unique()}` })
      ).json().term as { id: string; slug: string };
    return { key, tax, one: await term("one"), two: await term("two") };
  }

  it("S1 assigns two terms and writes both join rows", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));
    const t = await taxonomy(H);

    const res = await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [t.one.id, t.two.id] });
    expect(res.statusCode).toBe(200);
    expect(res.json().termIds).toEqual([t.one.id, t.two.id]);
    await expectRowCount("entryTerm", { entryId: entry.id }, 2);
  });

  it("S2 replaces the set rather than appending to it", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));
    const t = await taxonomy(H);
    await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [t.one.id, t.two.id] });

    const res = await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [t.two.id] });
    expect(res.statusCode).toBe(200);
    expect(res.json().termIds).toEqual([t.two.id]);
    await expectRowCount("entryTerm", { entryId: entry.id }, 1);
    await expectGone("entryTerm", { entryId: entry.id, termId: t.one.id });
  });

  it("S3 de-duplicates a repeated id into one row", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));
    const t = await taxonomy(H);

    const res = await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [t.one.id, t.one.id] });
    expect(res.statusCode).toBe(200);
    expect(res.json().termIds).toEqual([t.one.id]);
    await expectRowCount("entryTerm", { entryId: entry.id }, 1);
  });

  it("S4 clears every assignment for an empty array", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));
    const t = await taxonomy(H);
    await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [t.one.id] });

    const res = await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [] });
    expect(res.statusCode).toBe(200);
    expect(res.json().termIds).toEqual([]);
    await expectRowCount("entryTerm", { entryId: entry.id }, 0);
  });

  it("S5/S6/S7 refuses an unknown term, a taxonomy the type may not use, and a non-string id", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const typeId = await plainType(H);
    const entry = await makeEntry(H, typeId);
    const mine = await taxonomy(H);
    await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [mine.one.id] });

    // A taxonomy pinned to a DIFFERENT content type.
    const otherTypeKey = `oo-${unique()}`;
    await post(H, "/admin/content-types", { key: otherTypeKey, name: "Other", kind: "COLLECTION" });
    const foreign = await taxonomy(H, [otherTypeKey]);

    const unknown = expectError(
      await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [MISSING] }),
      400,
      "BAD_REQUEST",
    );
    expect(unknown.message).toContain(MISSING);
    expectError(
      await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [foreign.one.id] }),
      400,
      "BAD_REQUEST",
    );
    expectValidationError(
      await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [1 as unknown as string] }),
      "termIds.0",
    );

    // A rejected request changes nothing — the previous set is intact.
    await expectPersisted("entryTerm", { entryId: entry.id, termId: mine.one.id }, {});
    await expectRowCount("entryTerm", { entryId: entry.id }, 1);
  });

  it("S8/S9/S10 404s a ghost and a soft-deleted entry, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));
    const t = await taxonomy(H);
    const url = `/admin/entries/${entry.id}/terms`;
    const body = { termIds: [t.one.id] };

    expectError(await put(H, `/admin/entries/${MISSING}/terms`, body), 404, "NOT_FOUND");
    expectError(await put({}, url, body), 401);
    expectError(await put(GARBAGE, url, body), 401);
    expectError(await put(await otherAdmin(), url, body), 403);
    await expectRowCount("entryTerm", { entryId: entry.id }, 0);

    await del(H, `/admin/entries/${entry.id}`);
    expectError(await put(H, url, body), 404, "NOT_FOUND");
  });

  it("assigning a term busts the taxonomy cache, which is the half that works", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const typeId = await plainType(H);
    const entry = await makeEntry(H, typeId);
    await post(H, `/admin/entries/${entry.id}/publish`);
    const t = await taxonomy(H);

    const page = () =>
      app.inject({ method: "GET", url: `/taxonomies/${t.key}/terms/${t.one.slug}` });
    // Warm the cache with the entry absent, then assign it.
    expect((await page()).json().entries).toEqual([]);
    await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [t.one.id] });

    const after = await page();
    expect(after.json().entries.map((e: { slug: string }) => e.slug)).toEqual([entry.slug]);
  });

  it("S11 busts the taxonomy cache for a REMOVED term too (#871)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const typeId = await plainType(H);
    const entry = await makeEntry(H, typeId);
    await post(H, `/admin/entries/${entry.id}/publish`);
    const t = await taxonomy(H);
    await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [t.one.id] });

    const page = () =>
      app.inject({ method: "GET", url: `/taxonomies/${t.key}/terms/${t.one.slug}` });
    expect((await page()).json().entries).toHaveLength(1);

    // The row went and the cached term page did not, for up to an hour: the
    // busted set was derived from the NEW ids, so a total removal — the case a
    // stale listing hurts most — busted nothing at all.
    await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [] });
    await expectRowCount("entryTerm", { entryId: entry.id }, 0);
    expect((await page()).json().entries).toEqual([]);
  });

  it("S11b rejects an empty-string term id rather than obeying it (#871)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));
    const t = await taxonomy(H);
    await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [t.one.id] });

    // Was 200, and every assignment cleared — while "cmzzz…" was a 400. The
    // service filtered the empty string out, so "assign this one term" and
    // "assign nothing" were the same request.
    expectValidationError(await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [""] }));
    await expectRowCount("entryTerm", { entryId: entry.id }, 1);
  });

  it("S11c busts BOTH taxonomies when an entry moves from one to the other (#871)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const typeId = await plainType(H);
    const entry = await makeEntry(H, typeId);
    await post(H, `/admin/entries/${entry.id}/publish`);
    const from = await taxonomy(H);
    const to = await taxonomy(H);

    const page = (t: { key: string }, slug: string) =>
      app.inject({ method: "GET", url: `/taxonomies/${t.key}/terms/${slug}` });

    await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [from.one.id] });
    // Warm BOTH pages, so each has something cached to be wrong about.
    expect((await page(from, from.one.slug)).json().entries).toHaveLength(1);
    expect((await page(to, to.one.slug)).json().entries).toEqual([]);

    await put(H, `/admin/entries/${entry.id}/terms`, { termIds: [to.one.id] });

    // The arriving half was busted before the fix too — it is the leaving half
    // that was derived from nothing. Both are asserted, because a bust that
    // only ever runs forwards looks identical to a correct one on a create.
    expect((await page(to, to.one.slug)).json().entries).toHaveLength(1);
    expect((await page(from, from.one.slug)).json().entries).toEqual([]);
  });

  it("S11d a DETACHED field's terms stay, so the term page is unchanged (F-180 reversed #871's second half)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const t = await taxonomy(H);

    /*
     * AC4: the field-driven reconciler and the direct setter must agree on the
     * busted set for the same transition — and this is the transition where
     * they disagreed in BOTH directions.
     *
     * `syncEntryTerms` derives its set from the entry's TAXONOMY fields, which
     * is right while a field is declared: an emptied field is still declared,
     * so a removal busts. A DETACHED field is not — and detaching is precisely
     * the moment the next save unassigns every term it held.
     *
     * Asserted here rather than in `taxonomy-field.test.ts` for a reason worth
     * keeping: that file stubs the Redis connection, so `bustTaxonomy` is a
     * no-op there and a cache assertion in it would pass whatever the code did.
     */
    const fieldId = (
      await post(H, "/admin/content-fields", {
        key: `cats_${unique()}`,
        label: "Categories",
        type: "TAXONOMY",
        config: { taxonomyKey: t.key, multiple: true },
      })
    ).json().field.id as string;
    const fieldKey = (await get(H, `/admin/content-fields/${fieldId}`)).json().field.key as string;
    const typeId = await plainType(H);
    expect((await post(H, `/admin/content-types/${typeId}/fields`, { fieldId })).statusCode).toBe(
      200,
    );

    const entry = await makeEntry(H, typeId, { data: { [fieldKey]: [t.one.id] } });
    await post(H, `/admin/entries/${entry.id}/publish`);

    const page = () =>
      app.inject({ method: "GET", url: `/taxonomies/${t.key}/terms/${t.one.slug}` });
    expect((await page()).json().entries).toHaveLength(1);

    expect((await del(H, `/admin/content-types/${typeId}/fields/${fieldId}`)).statusCode).toBe(200);
    const saved = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}`,
      headers: H,
      payload: { data: {} },
    });
    expect(saved.statusCode, saved.body.slice(0, 240)).toBe(200);

    // A save no longer unassigns terms no field names (F-180): nothing moved,
    // so there is nothing to bust, and the page still lists the entry. The
    // direct setter removes it, and that bust is S11 above.
    await expectRowCount("entryTerm", { entryId: entry.id }, 1);
    expect((await page()).json().entries).toHaveLength(1);
  });

  it("S12 refuses to write a restricted entry's terms for an operator who may not see it (#867, #866)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const entry = await makeEntry(H, await plainType(H));
    const t = await taxonomy(H);
    const pinned = await prisma.role.create({
      data: { key: `vis_${unique()}`, name: "Editor", level: 40 },
    });
    await prisma.entry.update({ where: { id: entry.id }, data: { visibleToRoleIds: [pinned.id] } });

    const outsider = await outsiderFor(pinned.id);
    expectError(
      await put(outsider, `/admin/entries/${entry.id}/terms`, { termIds: [t.one.id] }),
      404,
    );
    await expectRowCount("entryTerm", { entryId: entry.id }, 0);
  });
});

// --- the sisterhood ---------------------------------------------------------

/**
 * A routable type with a SHARED field (`sku`) and a language-bearing one
 * (`body_text`), plus a BLOCK type — the three things the two translation modes
 * are told apart by.
 */
/**
 * An entry written in a language the instance does not offer: made in an enabled one, then
 * re-labelled, because the write itself refuses it (F-383) and these cases are about a group
 * that already holds such an entry.
 */
async function makeEntryIn(H: Headers, typeId: string, locale: string) {
  const made = await makeEntry(H, typeId, { data: {}, locale: "fa" });
  await prisma.entry.update({ where: { id: made.id }, data: { locale } });
  return made;
}

async function i18nWorld(H: Headers) {
  const typeKey = `art-${unique()}`;
  const typeId = (
    await post(H, "/admin/content-types", {
      key: typeKey,
      name: "Article",
      kind: "COLLECTION",
      isRoutable: true,
    })
  ).json().contentType.id as string;

  const attach = async (payload: Record<string, unknown>) => {
    const field = await post(H, "/admin/content-fields", payload);
    expect([201, 409]).toContain(field.statusCode);
    const id =
      field.statusCode === 201
        ? (field.json().field.id as string)
        : (
            await prisma.contentFieldDefinition.findUniqueOrThrow({
              where: { key: payload.key as string },
            })
          ).id;
    expect(
      (await post(H, `/admin/content-types/${typeId}/fields`, { fieldId: id })).statusCode,
    ).toBe(200);
    return id;
  };
  // 🔴 `config.shared` cannot be set through the admin field API — it is
  // accepted, answered 201, and dropped (#877). The row is written directly, as
  // `test/integration/shared-fields.test.ts` has had to do since #533.
  // The field pool is instance-wide, so a second world in one test reuses the
  // definition rather than minting a rival — which is also how an operator
  // would give two types the same part-number field.
  const sku =
    (await prisma.contentFieldDefinition.findUnique({ where: { key: "sku" } })) ??
    (await prisma.contentFieldDefinition.create({
      data: { key: "sku", label: "SKU", type: "TEXT", config: { shared: true } },
    }));
  expect(
    (await post(H, `/admin/content-types/${typeId}/fields`, { fieldId: sku.id })).statusCode,
  ).toBe(200);
  await attach({ key: "body_text", label: "Body", type: "TEXT" });

  const blockTypeId = (
    await post(H, "/admin/content-types", { key: `note-${unique()}`, name: "Note", kind: "BLOCK" })
  ).json().contentType.id as string;

  return { typeKey, typeId, blockTypeId };
}

async function source(H: Headers, typeId: string) {
  return makeEntry(H, typeId, { data: { sku: `SKU-${unique()}`, body_text: "hello" } });
}

describe("GET /admin/entries/{id}/translations — the locales that exist and the ones that do not", () => {
  it("🔴 F-046 — a sister restricted to other roles is not listed, and its locale is not offered as missing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = (await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa" })).json()
      .entry;
    const pinned = await prisma.role.create({
      data: { key: `vis_${unique()}`, name: "Editor", level: 40 },
    });
    await prisma.entry.update({ where: { id: fa.id }, data: { visibleToRoleIds: [pinned.id] } });

    const outsider = await outsiderFor(pinned.id);
    const group = await get(outsider, `/admin/entries/${en.id}/translations`);
    expect(group.statusCode).toBe(200);
    expect(group.json().entries.map((e: { id: string }) => e.id)).toEqual([en.id]);
    // Offering "fa" would end in a conflict on a sister they cannot see.
    expect(group.json().missingLocales).toEqual([]);

    const coverage = await get(outsider, `/admin/entries/${en.id}/translation-coverage`);
    expect(coverage.statusCode).toBe(200);
    expect(JSON.stringify(coverage.json())).not.toContain(fa.id);
    expect(coverage.json().locales.map((l: { locale: string }) => l.locale)).not.toContain("fa");

    // Whoever holds the role still sees the whole group.
    const insiderUser = await prisma.user.create({
      data: { email: `in-${unique()}@x.test`, role: "ADMIN" },
    });
    const editorRole = await prisma.role.create({
      data: { key: `k_${unique()}`, name: "Custom", level: 30 },
    });
    await prisma.roleCapability.create({
      data: { roleId: editorRole.id, capability: "content:manage" },
    });
    for (const roleId of [editorRole.id, pinned.id]) {
      await prisma.roleAssignment.create({ data: { userId: insiderUser.id, roleId } });
    }
    await invalidateUser(insiderUser.id);
    const insider = { cookie: `access_token=${app.jwt.sign({ userId: insiderUser.id })}` };
    const all = await get(insider, `/admin/entries/${en.id}/translations`);
    expect(
      all
        .json()
        .entries.map((e: { id: string }) => e.id)
        .sort(),
    ).toEqual([en.id, fa.id].sort());
  });

  it("S1 answers a lone entry with itself and the missing locale", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const entry = await source(H, w.typeId);

    const res = await get(H, `/admin/entries/${entry.id}/translations`);
    expect(res.statusCode).toBe(200);
    expect(res.json().entries.map((e: { locale: string }) => e.locale)).toEqual(["en"]);
    // The half the panel actually routes on.
    expect(res.json().missingLocales).toEqual(["fa"]);
  });

  it("S2/S3 answers both sisters identically once the group is complete", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = (await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa" })).json()
      .entry;

    const fromEn = await get(H, `/admin/entries/${en.id}/translations`);
    const fromFa = await get(H, `/admin/entries/${fa.id}/translations`);
    expect(fromEn.json().entries.map((e: { locale: string }) => e.locale)).toEqual(["en", "fa"]);
    expect(fromEn.json().missingLocales).toEqual([]);
    // The resource is the GROUP, so either sister is the same question.
    expect(fromFa.json()).toEqual(fromEn.json());
  });

  it("S4 frees the locale again when a sister is soft-deleted", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = (await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa" })).json()
      .entry;

    expect((await del(H, `/admin/entries/${fa.id}`)).statusCode).toBe(204);
    const res = await get(H, `/admin/entries/${en.id}/translations`);
    // #858 holds the slug forever; it does not hold the locale SLOT.
    expect(res.json().entries).toHaveLength(1);
    expect(res.json().missingLocales).toEqual(["fa"]);
  });

  it("S5/S6/S7 404s a ghost and a soft-deleted entry, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const entry = await source(H, w.typeId);
    const url = `/admin/entries/${entry.id}/translations`;

    expectError(await get(H, `/admin/entries/${MISSING}/translations`), 404, "NOT_FOUND");
    expectError(await get({}, url), 401);
    expectError(await get(GARBAGE, url), 401);
    expectError(await get(await otherAdmin(), url), 403);

    await del(H, `/admin/entries/${entry.id}`);
    expectError(await get(H, url), 404, "NOT_FOUND");
  });

  it("S8/S9 leaks no credential material and never 500s on a locale it does not negotiate", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const entry = await source(H, w.typeId);
    await post(H, `/admin/entries/${entry.id}/translations`, { locale: "fa" });

    const fa = await get(H, `/admin/entries/${entry.id}/translations?locale=fa`);
    const nonsense = await get(H, `/admin/entries/${entry.id}/translations?locale=zz-ZZ`);
    expect(fa.statusCode).toBe(200);
    expect(nonsense.statusCode).toBe(200);
    expectNoPii(fa.json());
  });
});

describe("POST /admin/entries/{id}/translations — a sister, and the alert its publish owes", () => {
  it("S1 creates a DRAFT in the target locale inside the source's group", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);

    const res = await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa" });
    expect(res.statusCode).toBe(201);
    await expectPersisted(
      "entry",
      { id: res.json().entry.id },
      {
        locale: "fa",
        status: "DRAFT",
        translationGroupId: en.translationGroupId,
      },
    );
  });

  it("S2 clones the source's data and its blocks", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    for (const _ of [0, 1]) {
      const block = await post(H, `/admin/entries/${en.id}/blocks`, {
        blockTypeId: w.blockTypeId,
        data: {},
      });
      expect(block.statusCode, `block add failed: ${block.body.slice(0, 200)}`).toBe(200);
    }

    const res = await post(H, `/admin/entries/${en.id}/translations`, {
      locale: "fa",
      mode: "clone",
    });
    expect(res.statusCode).toBe(201);
    const fa = res.json().entry.id as string;
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: fa } });
    expect((row.data as Record<string, unknown>).body_text).toBe("hello");
    await expectRowCount("entryBlock", { parentEntryId: fa }, 2);
  });

  it("S3 starts a blank sister empty except for the SHARED fields", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const sku = (await prisma.entry.findUniqueOrThrow({ where: { id: en.id } })).data as Record<
      string,
      unknown
    >;

    const res = await post(H, `/admin/entries/${en.id}/translations`, {
      locale: "fa",
      mode: "blank",
    });
    expect(res.statusCode).toBe(201);
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: res.json().entry.id } });
    const data = row.data as Record<string, unknown>;
    // A part number is not translated; a paragraph is.
    expect(data.sku).toBe(sku.sku);
    expect(data.body_text).toBeUndefined();
  });

  it("S4 refuses a second sister in the same locale", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    expect(
      (await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa" })).statusCode,
    ).toBe(201);

    const again = await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa" });
    expect(expectError(again, 409, "CONFLICT").message).toContain("fa");
    await expectRowCount(
      "entry",
      { translationGroupId: en.translationGroupId, deletedAt: null },
      2,
    );
  });

  it("S5 frees the locale once the sister is soft-deleted", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = (await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa" })).json()
      .entry;
    await del(H, `/admin/entries/${fa.id}`);

    // A new slug is needed because #858 holds the old one; the LOCALE is free.
    const again = await post(H, `/admin/entries/${en.id}/translations`, {
      locale: "fa",
      slug: `again-${unique()}`,
    });
    expect(again.statusCode).toBe(201);
  });

  it("S6/S7 refuses a locale the instance does not offer, and a body with none", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);

    const de = await post(H, `/admin/entries/${en.id}/translations`, { locale: "de" });
    expect(expectError(de, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty("locale");
    expectValidationError(await post(H, `/admin/entries/${en.id}/translations`, {}), "locale");
    await expectRowCount("entry", { translationGroupId: en.translationGroupId }, 1);
  });

  it("S8/S9/S10 404s a ghost and a soft-deleted source, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const body = { locale: "fa" };
    const url = `/admin/entries/${en.id}/translations`;

    expectError(await post(H, `/admin/entries/${MISSING}/translations`, body), 404, "NOT_FOUND");
    expectError(await post({}, url, body), 401);
    expectError(await post(GARBAGE, url, body), 401);
    expectError(await post(await otherAdmin(), url, body), 403);
    await expectRowCount("entry", { translationGroupId: en.translationGroupId }, 1);

    await del(H, `/admin/entries/${en.id}`);
    expectError(await post(H, url, body), 404, "NOT_FOUND");
  });

  it("S13 records one audit event per created sister, naming the source, locale and mode", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);

    const fa = (
      await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa", mode: "blank" })
    ).json().entry;
    const row = await expectPersisted<{ metadata: Record<string, unknown> }>(
      "auditLog",
      { action: "content.translation_created", targetId: fa.id },
      {},
    );
    expect(row.metadata).toMatchObject({ sourceId: en.id, locale: "fa", mode: "blank" });
  });

  /**
   * The ops inbox this alert is addressed to. Without a recipient and a
   * channel, `notify` writes nothing at all — so a test that skipped this
   * setup would count zero rows and pass for the wrong reason.
   */
  async function opsInbox(): Promise<void> {
    await syncNotificationEvents(prisma);
    await prisma.notificationChannel.create({
      data: {
        name: "smtp",
        type: "EMAIL_SMTP",
        isActive: true,
        isDefault: true,
        config: {
          host: "smtp.test",
          port: 587,
          user: "u",
          password: encryptSecret("p"),
          fromEmail: "ops@example.test",
        },
      },
    });
    await prisma.setting.create({
      data: {
        key: "ops_notification_emails",
        group: "notifications",
        label: "Ops",
        type: "TEXT",
        value: "ops@example.test",
      },
    });
  }

  const enableGuard = () =>
    prisma.setting.create({
      data: {
        key: "i18n_missing_default_locale_alert",
        group: "notifications",
        label: "Alert",
        type: "BOOLEAN",
        value: true,
      },
    });

  const alertRows = () =>
    prisma.notificationDelivery.count({
      where: { eventKey: "content.published.missing_default_locale" },
    });

  it("S11 alerts ONCE per translation group across two publishes of the sister", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await opsInbox();
    await enableGuard();
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = (await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa" })).json()
      .entry;

    expect((await post(H, `/admin/entries/${fa.id}/publish`)).statusCode).toBe(200);
    expect(await alertRows()).toBe(1);

    // The PRODUCER fires again here — what makes it once is the unique
    // dedupeKey on the delivery row, which is why this counts rows rather than
    // asserting the argument `notify` was handed.
    await post(H, `/admin/entries/${fa.id}/unpublish`);
    expect((await post(H, `/admin/entries/${fa.id}/publish`)).statusCode).toBe(200);
    expect(await alertRows()).toBe(1);

    const row = await expectPersisted<{ dedupeKey: string }>(
      "notificationDelivery",
      { eventKey: "content.published.missing_default_locale" },
      {},
    );
    expect(row.dedupeKey).toContain(`missing-default-locale:${en.translationGroupId}`);
  });

  it("S12 stays silent while the guard setting is off — the alert is opt-in", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await opsInbox();
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = (await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa" })).json()
      .entry;

    expect((await post(H, `/admin/entries/${fa.id}/publish`)).statusCode).toBe(200);
    expect(await alertRows()).toBe(0);
  });

  it("S11b stays silent when the default-locale sister is published", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await opsInbox();
    await enableGuard();
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = (await post(H, `/admin/entries/${en.id}/translations`, { locale: "fa" })).json()
      .entry;

    expect((await post(H, `/admin/entries/${en.id}/publish`)).statusCode).toBe(200);
    expect((await post(H, `/admin/entries/${fa.id}/publish`)).statusCode).toBe(200);
    // The canonical is present, so there is nothing to warn about.
    expect(await alertRows()).toBe(0);
  });
});

describe("POST /admin/entries/{id}/translations/link — it merges GROUPS, and the body names one entry", () => {
  it("S1 puts two lone entries into one group", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = await makeEntry(H, w.typeId, { data: {}, locale: "fa" });

    const res = await post(H, `/admin/entries/${en.id}/translations/link`, {
      targetEntryId: fa.id,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().entries).toHaveLength(2);
    await expectPersisted("entry", { id: fa.id }, { translationGroupId: en.translationGroupId });
  });

  it("S2 brings the target's OWN sisters along — a group of three from a link of two", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    // The target already has a sister, so a half-merge is visible here and is
    // invisible in the two-entry case.
    const fa = await makeEntry(H, w.typeId, { data: {}, locale: "fa" });
    const de = await makeEntryIn(H, w.typeId, "de");
    expect(
      (await post(H, `/admin/entries/${fa.id}/translations/link`, { targetEntryId: de.id }))
        .statusCode,
    ).toBe(200);

    const en = await source(H, w.typeId);
    const res = await post(H, `/admin/entries/${en.id}/translations/link`, {
      targetEntryId: fa.id,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().entries.map((e: { locale: string }) => e.locale)).toEqual(["de", "en", "fa"]);
    await expectRowCount("entry", { translationGroupId: en.translationGroupId }, 3);
  });

  it("S3 is symmetric — either side answers with the same group", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = await makeEntry(H, w.typeId, { data: {}, locale: "fa" });
    await post(H, `/admin/entries/${en.id}/translations/link`, { targetEntryId: fa.id });

    const fromEn = await get(H, `/admin/entries/${en.id}/translations`);
    const fromFa = await get(H, `/admin/entries/${fa.id}/translations`);
    // Neither entry holds a pointer at the other; they share a group id.
    expect(fromFa.json()).toEqual(fromEn.json());
  });

  it("S4/S5 answers a repeat link and a self-link as a 200 no-op", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = await makeEntry(H, w.typeId, { data: {}, locale: "fa" });

    await post(H, `/admin/entries/${en.id}/translations/link`, { targetEntryId: fa.id });
    const again = await post(H, `/admin/entries/${en.id}/translations/link`, {
      targetEntryId: fa.id,
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().entries).toHaveLength(2);

    // Nonsense, answered harmlessly: rejecting it would add a branch to
    // protect nobody. Recorded rather than "fixed".
    const self = await post(H, `/admin/entries/${en.id}/translations/link`, {
      targetEntryId: en.id,
    });
    expect(self.statusCode).toBe(200);
    await expectRowCount("entry", { translationGroupId: en.translationGroupId }, 2);
  });

  it("S6 refuses a merge whose groups both hold the same locale, and moves nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const a = await source(H, w.typeId);
    const b = await source(H, w.typeId);

    // Both are `en`, so the merged group would hold two of one locale.
    const res = await post(H, `/admin/entries/${a.id}/translations/link`, { targetEntryId: b.id });
    expect(expectError(res, 409, "CONFLICT").message).toContain("en");
    await expectPersisted("entry", { id: b.id }, { translationGroupId: b.translationGroupId });
  });

  it("S7/S8 refuses a target of another content type, and a body with no target", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const other = await i18nWorld(H);
    const a = await source(H, w.typeId);
    const b = await source(H, other.typeId);

    // A product is not a translation of an article: malformed, not conflicting.
    const mismatch = await post(H, `/admin/entries/${a.id}/translations/link`, {
      targetEntryId: b.id,
    });
    expect(expectError(mismatch, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty(
      "targetEntryId",
    );
    expectValidationError(
      await post(H, `/admin/entries/${a.id}/translations/link`, {}),
      "targetEntryId",
    );
    await expectPersisted("entry", { id: b.id }, { translationGroupId: b.translationGroupId });
  });

  it("S9/S10/S11/S12 404s ghosts and soft-deleted targets, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const a = await source(H, w.typeId);
    const b = await makeEntry(H, w.typeId, { data: {}, locale: "fa" });
    const url = `/admin/entries/${a.id}/translations/link`;

    expectError(await post(H, url, { targetEntryId: MISSING }), 404, "NOT_FOUND");
    expectError(
      await post(H, `/admin/entries/${MISSING}/translations/link`, { targetEntryId: b.id }),
      404,
      "NOT_FOUND",
    );
    expectError(await post({}, url, { targetEntryId: b.id }), 401);
    expectError(await post(GARBAGE, url, { targetEntryId: b.id }), 401);
    expectError(await post(await otherAdmin(), url, { targetEntryId: b.id }), 403);
    await expectPersisted("entry", { id: b.id }, { translationGroupId: b.translationGroupId });

    await del(H, `/admin/entries/${b.id}`);
    expectError(await post(H, url, { targetEntryId: b.id }), 404, "NOT_FOUND");
  });

  it("S13 records one audit event naming both group ids", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const a = await source(H, w.typeId);
    const b = await makeEntry(H, w.typeId, { data: {}, locale: "fa" });
    const bGroup = b.translationGroupId;

    await post(H, `/admin/entries/${a.id}/translations/link`, { targetEntryId: b.id });
    const row = await expectPersisted<{ metadata: Record<string, unknown> }>(
      "auditLog",
      { action: "content.translation_linked", targetId: a.id },
      {},
    );
    expect(row.metadata).toMatchObject({
      linkedEntryId: b.id,
      fromGroupId: bGroup,
      intoGroupId: a.translationGroupId,
    });
  });
});

describe("DELETE /admin/entries/{id}/translations/link — detach one, not dissolve the group", () => {
  /** Three sisters — `en`, `fa`, `de` — in one group. */
  async function trio(H: Headers, typeId: string) {
    const en = await source(H, typeId);
    const made = [];
    for (const locale of ["fa", "de"]) {
      const sister =
        locale === "de"
          ? await makeEntryIn(H, typeId, locale)
          : await makeEntry(H, typeId, { data: {}, locale });
      await prisma.entry.update({
        where: { id: sister.id },
        data: { translationGroupId: en.translationGroupId },
      });
      made.push(sister);
    }
    return { en, fa: made[0]!, de: made[1]! };
  }

  it("S1/S2 detaches a sister, and the other no longer lists it", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);
    const fa = await makeEntry(H, w.typeId, { data: {}, locale: "fa" });
    await prisma.entry.update({
      where: { id: fa.id },
      data: { translationGroupId: en.translationGroupId },
    });

    const res = await del(H, `/admin/entries/${fa.id}/translations/link`);
    expect(res.statusCode).toBe(200);
    expect(res.json().entry.translationGroupId).not.toBe(en.translationGroupId);
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: fa.id } });
    expect(row.translationGroupId).not.toBe(en.translationGroupId);

    // Both directions, because there was never a direction — only a shared id.
    const group = await get(H, `/admin/entries/${en.id}/translations`);
    expect(group.json().entries.map((e: { id: string }) => e.id)).toEqual([en.id]);
  });

  it("S3 leaves the remaining two a group of two", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const { en, fa, de } = await trio(H, w.typeId);

    expect((await del(H, `/admin/entries/${de.id}/translations/link`)).statusCode).toBe(200);
    // A group of two cannot tell "detach the one you named" from "break it up".
    await expectRowCount("entry", { translationGroupId: en.translationGroupId }, 2);
    await expectPersisted("entry", { id: fa.id }, { translationGroupId: en.translationGroupId });
  });

  it("S4/S5 unlinks an already-lone entry harmlessly and returns the whole entry", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const en = await source(H, w.typeId);

    const res = await del(H, `/admin/entries/${en.id}/translations/link`);
    expect(res.statusCode).toBe(200);
    expect(res.json().entry.id).toBe(en.id);
    // The id changes; the observable claim is that a lone entry stays lone.
    const group = await get(H, `/admin/entries/${en.id}/translations`);
    expect(group.json().entries).toHaveLength(1);
    await expectRowCount("entry", { translationGroupId: en.translationGroupId }, 0);
  });

  it("S6/S7/S8 404s a ghost and a soft-deleted entry, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const { en, fa } = await trio(H, w.typeId);
    const url = `/admin/entries/${fa.id}/translations/link`;

    expectError(await del(H, `/admin/entries/${MISSING}/translations/link`), 404, "NOT_FOUND");
    expectError(await del({}, url), 401);
    expectError(await del(GARBAGE, url), 401);
    expectError(await del(await otherAdmin(), url), 403);
    await expectPersisted("entry", { id: fa.id }, { translationGroupId: en.translationGroupId });

    await del(H, `/admin/entries/${fa.id}`);
    expectError(await del(H, url), 404, "NOT_FOUND");
  });

  it("S9/S10 records one audit event with both group ids, and leaks no credential material", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await i18nWorld(H);
    const { en, fa } = await trio(H, w.typeId);

    const res = await del(H, `/admin/entries/${fa.id}/translations/link`);
    expectNoPii(res.json());
    const row = await expectPersisted<{ metadata: Record<string, unknown> }>(
      "auditLog",
      { action: "content.translation_unlinked", targetId: fa.id },
      {},
    );
    expect(row.metadata).toMatchObject({ fromGroupId: en.translationGroupId });
    expect(row.metadata.newGroupId).toBe(res.json().entry.translationGroupId);
  });
});

describe("PUT /admin/entries/{id}/prices — an amount the 32-bit column cannot hold (B2)", () => {
  const CEILING = 2_147_483_647;

  it("422 `money.amount_too_large` for a price and for a compare-at price, nothing stored", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    await seedCurrencies();
    const { typeId } = await productType();
    const entry = await makeProduct(typeId);

    const price = await put(H, `/admin/entries/${entry.id}/prices`, {
      currencyCode: "EUR",
      amountMinor: CEILING + 1,
    });
    expect(price.statusCode, price.body.slice(0, 200)).toBe(422);
    expect(price.json().error.details.fieldKeys.amountMinor).toBe("money.amount_too_large");

    const compare = await put(H, `/admin/entries/${entry.id}/prices`, {
      currencyCode: "EUR",
      amountMinor: 1000,
      compareAtMinor: CEILING + 1,
    });
    expect(compare.statusCode, compare.body.slice(0, 200)).toBe(422);
    expect(compare.json().error.details.fieldKeys.compareAtMinor).toBe("money.amount_too_large");
    expect(await prisma.entryPrice.count({ where: { entryId: entry.id } })).toBe(0);

    const edge = await put(H, `/admin/entries/${entry.id}/prices`, {
      currencyCode: "EUR",
      amountMinor: CEILING,
    });
    expect(edge.statusCode, edge.body.slice(0, 200)).toBeLessThan(300);
  });
});
