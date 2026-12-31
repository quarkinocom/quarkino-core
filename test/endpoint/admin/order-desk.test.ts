import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";
import { requestCanBeRefused } from "../_conformance/rules.js";
import type { SweptOperation } from "../_conformance/rules.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { makePersonOf } = await import("../../helpers/people.js");
const { asAdminWithCapability, asOperatorIn, giveSystemRole } =
  await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { makeCoupon } = await import("../../helpers/coupons.js");
const { seedSellerIdentity } = await import("../../helpers/fiscal.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../../src/services/commerce/sale-rules/resolve.js");
const { DRAFT_ORDER_NUMBER_PREFIX } =
  await import("../../../src/repositories/order/order.repository.js");

/**
 * The order desk (T30.85) — nine endpoints, per endpoint.
 *
 * ## What already exists, and why this file is not a second copy of it
 *
 * M39 left SIXTEEN integration files on this surface, and between them they
 * assert every one of this bundle's six acceptance criteria by name:
 *
 * | AC | asserted in |
 * | -- | ----------- |
 * | 1 invisible on customer surfaces | `order-desk-drafts.test.ts` — sweeps six routes |
 * | 2 all-or-nothing open           | `order-desk-drafts.test.ts` — AC6 there |
 * | 3 `DRAFT-` number               | `order-desk-drafts.test.ts` — AC7 there |
 * | 4 abandon releases every hold   | `order-desk-drafts.test.ts` — AC3 there |
 * | 5 the sweep is idempotent       | `order-desk-drafts.test.ts` — AC4 there |
 * | 6 the desk is its own resource  | `order-desk-drafts.test.ts` — last test |
 *
 * Writing those again would produce two tests of one rule, which disagree the
 * day the rule changes. So this file is the M30 pass those files do not make:
 * the enumeration by STATUS CLASS, the conformance floor, and auth asserted per
 * endpoint rather than inherited from a neighbour. Where an acceptance
 * criterion is already proved, the scenario document references it.
 *
 * Two things are asserted here anyway, and both are because the existing
 * assertion cannot fail or cannot see what it is about — each is marked at its
 * scenario.
 */

const GUEST = Symbol("guest");
type Who = string | typeof GUEST;

let app: FastifyInstance;
let adminCookie: string;
let ordersOnlyCookie: string;
let customerId: string;
let methodId: string;
let nextSlug = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  await bustCurrencyCache();
  await bustSaleRules();

  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await prisma.contentType.create({
    data: {
      key: "product",
      name: "Product",
      kind: "COLLECTION",
      config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
    },
  });
  await prisma.country.createMany({
    data: [
      { code: "IT", name: "Italy", isEu: true },
      { code: "US", name: "United States", isEu: false },
    ],
  });
  const standard = await prisma.taxClass.create({
    data: { key: "standard", name: "Standard", isDefault: true },
  });
  const zone = await prisma.taxZone.create({
    data: { key: "world", name: "Everywhere", isDefault: true },
  });
  await prisma.taxRate.create({
    data: {
      taxClassId: standard.id,
      taxZoneId: zone.id,
      name: "VAT 22%",
      components: [{ key: "vat", label: "VAT", percent: 22 }],
      validFrom: new Date("2020-01-01T00:00:00.000Z"),
    },
  });
  const shipZone = await prisma.shippingZone.create({
    data: { name: "Everywhere", countryCodes: ["IT", "US"] },
  });
  const method = await prisma.shippingMethod.create({
    data: {
      key: "courier",
      title: "Courier",
      deliveryType: "HOME_DELIVERY",
      enabled: true,
      requiresAddress: true,
    },
  });
  await prisma.shippingRate.create({
    data: { zoneId: shipZone.id, methodId: method.id, amountMinor: 1500, currencyCode: "EUR" },
  });
  methodId = method.id;
  await bustCurrencyCache();
  await bustSaleRules();

  const desk = await prisma.user.create({ data: { email: "desk@example.test", role: "ADMIN" } });
  await giveSystemRole(desk.id, "super_admin");
  adminCookie = `access_token=${app.jwt.sign({ userId: desk.id })}`;

  // The desk's neighbour: every ordinary order right, and no desk right at all.
  ordersOnlyCookie = (await asAdminWithCapability(app, ["orders:manage"])).cookie;

  const customer = await prisma.user.create({ data: { email: "buyer@example.test" } });
  customerId = customer.id;
});

const ADDRESS = { address1: "Via Roma 1", city: "Rome", zip: "00100", countryCode: "IT" };
const CONSENT = { consent: { channel: "phone", docVersion: "terms-2026-01" } };

function request(method: string, url: string, payload?: unknown, headers?: Record<string, string>) {
  return app.inject({
    method: method as "GET",
    url,
    ...(headers === undefined ? {} : { headers }),
    ...(payload === undefined ? {} : { payload }),
  } as never);
}

const H = () => ({ cookie: adminCookie });

/**
 * The headers a MUTATING desk call needs: the cookie plus the version the
 * caller has read, as `If-Match`. Read from the row rather than threaded
 * through the test, so nothing asserts against a version it invented.
 */
const M = async (orderId: string, who: Who = ""): Promise<Record<string, string>> => {
  const cookie = who === GUEST ? undefined : who === "" ? adminCookie : (who as string);
  const version = String(
    (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version,
  );
  const headers: Record<string, string> = { "if-match": version };
  if (cookie !== undefined) headers.cookie = cookie;
  return headers;
};

async function makePiece(priceCents = 120000): Promise<string> {
  const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
  const slug = `piece-${(nextSlug += 1)}`;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      status: "PUBLISHED",
      data: { price_cents: priceCents, availability: "in_stock", reference: `REF-${slug}` },
    },
  });
  return entry.id;
}

async function openDraft(pieces = 1): Promise<Record<string, never> & { id: string }> {
  const lines = [];
  for (let i = 0; i < pieces; i += 1) lines.push({ productEntryId: await makePiece() });
  const res = await request("POST", "/admin/orders/drafts", { userId: customerId, lines }, H());
  expect([res.statusCode, res.body]).toEqual([201, res.body]);
  return res.json().order;
}

const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });

// --- POST /admin/orders/drafts ----------------------------------------------

describe("POST /admin/orders/drafts — opening an order at the desk", () => {
  it("creates a draft whose money, lines and holds all agree", async () => {
    const entryId = await makePiece();
    const res = await request(
      "POST",
      "/admin/orders/drafts",
      { userId: customerId, lines: [{ productEntryId: entryId }] },
      H(),
    );
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    const order = res.json().order;
    const row = await orderRow(order.id);
    expect(row.userId).toBe(customerId);
    expect(row.orderNumber.startsWith(DRAFT_ORDER_NUMBER_PREFIX)).toBe(true);

    // `net + tax == gross` per line and the lines sum to the order — the M29
    // T29.14 identity, asserted on the row because the response does not carry
    // a line's own net and tax.
    const lines = await prisma.orderLine.findMany({ where: { orderId: order.id } });
    expect(lines).toHaveLength(1);
    const gross = lines.reduce((sum, line) => sum + (line.netCents ?? 0) + (line.taxCents ?? 0), 0);
    expect(gross).toBe(row.totalCents);

    const holds = await prisma.reservation.findMany({ where: { orderId: order.id } });
    expect(holds.filter((hold) => hold.status === "ACTIVE")).toHaveLength(1);
  });

  it("🔴 drafts never draw on the shop's own sequence, so an abandoned one leaves no gap", async () => {
    // AC3's second half, and the half nothing asserts. The neighbouring
    // integration test proves the DRAFT- prefix; the prefix is the mechanism,
    // and this is the consequence an accountant would actually see.
    //
    // In the `sequence` format `nextOrderNumber` numbers by COUNTING the rows already carrying the
    // shop's prefix, so a draft holding a real number would take one — and the
    // very first real order would then be numbered 3 with 1 and 2 belonging to
    // orders that were never placed.
    await prisma.setting.upsert({
      where: { key: "order_number_format" },
      create: {
        ...{ key: "order_number_format", value: "sequence", group: "commerce" },
        ...{ label: "Format", type: "SELECT" },
      },
      update: { value: "sequence" },
    });
    const abandoned = await openDraft();
    await request(
      "POST",
      `/admin/orders/drafts/${abandoned.id}/abandon`,
      {},
      await M(abandoned.id),
    );
    const second = await openDraft();
    await request("POST", `/admin/orders/drafts/${second.id}/abandon`, {}, await M(second.id));

    const keeper = await openDraft();
    await request(
      "PUT",
      `/admin/orders/drafts/${keeper.id}/address`,
      { address: ADDRESS },
      await M(keeper.id),
    );
    await request(
      "PUT",
      `/admin/orders/drafts/${keeper.id}/shipping`,
      { shippingMethodId: methodId },
      await M(keeper.id),
    );
    const res = await request(
      "POST",
      `/admin/orders/drafts/${keeper.id}/finalise`,
      CONSENT,
      await M(keeper.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const number = (await orderRow(keeper.id)).orderNumber;
    // The ORDINAL, not the tail: since #875 the number ends in five random
    // characters, and `endsWith("000001")` would be false for the right reason
    // and for the wrong one alike.
    expect(number.split("-").at(-2), `the first real order was numbered ${number}`).toBe("000001");
  });

  it("400s a body with no lines at all, and names the field", async () => {
    const res = await request("POST", "/admin/orders/drafts", { userId: customerId }, H());
    expectValidationError(res, "lines");
  });

  it("400s an empty line array — an order of nothing is not a draft", async () => {
    const res = await request(
      "POST",
      "/admin/orders/drafts",
      { userId: customerId, lines: [] },
      H(),
    );
    expectError(res, 400, "REQUEST_VALIDATION");
  });

  it("400s a quantity below one", async () => {
    const entryId = await makePiece();
    const res = await request(
      "POST",
      "/admin/orders/drafts",
      { userId: customerId, lines: [{ productEntryId: entryId, quantity: 0 }] },
      H(),
    );
    expectError(res, 400, "REQUEST_VALIDATION");
  });

  it("400s an unknown property rather than ignoring it", async () => {
    const entryId = await makePiece();
    const res = await request(
      "POST",
      "/admin/orders/drafts",
      { userId: customerId, lines: [{ productEntryId: entryId }], discountCents: -100000 },
      H(),
    );
    expectError(res, 400, "REQUEST_VALIDATION");
  });

  it("🔴 a customer with a confirmed phone and no email needs nothing typed (#68)", async () => {
    const customer = await prisma.user.create({
      data: { email: null, phone: "+15550100001", phoneVerifiedAt: new Date() },
    });
    const res = await request(
      "POST",
      "/admin/orders/drafts",
      { userId: customer.id, lines: [{ productEntryId: await makePiece() }] },
      H(),
    );
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    expect(await orderRow(res.json().order.id)).toMatchObject({
      email: null,
      phone: "+15550100001",
    });
  });

  it("🔒 an unconfirmed phone is not taken from the account; one typed for the draft is, in E.164 (#68)", async () => {
    const customer = await prisma.user.create({ data: { email: null, phone: "+15550100002" } });
    const open = async (over: Record<string, unknown>) =>
      request(
        "POST",
        "/admin/orders/drafts",
        { userId: customer.id, lines: [{ productEntryId: await makePiece() }], ...over },
        H(),
      );
    expect((await open({})).json().error.key).toBe("order_desk.email_required");
    const malformed = await open({ phone: "not a number" });
    expect(malformed.statusCode).toBe(422);
    expect(malformed.json().error.details.fieldKeys).toEqual({ phone: "contact.phone_malformed" });
    expect(await prisma.order.count()).toBe(0);
    const res = await open({ phone: "+1 555 010 0003" });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    expect(await orderRow(res.json().order.id)).toMatchObject({
      email: null,
      phone: "+15550100003",
    });
  });

  it("400s a malformed email", async () => {
    const entryId = await makePiece();
    const res = await request(
      "POST",
      "/admin/orders/drafts",
      { email: "not-an-email", lines: [{ productEntryId: entryId }] },
      H(),
    );
    expectError(res, 400, "REQUEST_VALIDATION");
  });

  it("refuses a piece that does not exist, and leaves no order behind", async () => {
    const before = await prisma.order.count();
    const res = await request(
      "POST",
      "/admin/orders/drafts",
      { userId: customerId, lines: [{ productEntryId: "no-such-entry" }] },
      H(),
    );
    expect([404, 409, 422]).toContain(res.statusCode);
    expect(await prisma.order.count()).toBe(before);
  });

  it("401s with no cookie", async () => {
    const entryId = await makePiece();
    const res = await request("POST", "/admin/orders/drafts", {
      userId: customerId,
      lines: [{ productEntryId: entryId }],
    });
    expectError(res, 401);
  });

  it("403s an admin holding every ORDER right and no desk right", async () => {
    const entryId = await makePiece();
    const res = await request(
      "POST",
      "/admin/orders/drafts",
      { userId: customerId, lines: [{ productEntryId: entryId }] },
      { cookie: ordersOnlyCookie },
    );
    expectError(res, 403);
  });
});

// --- GET /admin/orders/drafts/{id} ------------------------------------------

describe("GET /admin/orders/drafts/{id} — reading a draft, re-priced", () => {
  it("returns the draft with its lines summing to its total", async () => {
    const draft = await openDraft(2);
    const res = await request("GET", `/admin/orders/drafts/${draft.id}`, undefined, H());
    expect(res.statusCode).toBe(200);
    // What the endpoint promises: an operator can never be looking at a draft
    // whose lines do not sum to its total. Asserted as the whole arithmetic
    // identity of the BODY, which is what the operator's screen reads —
    // a response whose lines and totals disagree is the failure being excluded.
    const order = res.json().order;
    const priced = order.lines.reduce(
      (acc: number, line: { unitPriceCents: number; quantity?: number }) =>
        acc + line.unitPriceCents * (line.quantity ?? 1),
      0,
    );
    expect(priced).toBe(order.subtotalCents);
    expect(order.subtotalCents - order.discountCents + order.shippingCents).toBe(order.totalCents);
  });

  it("404s an id that is not an order", async () => {
    expectError(await request("GET", "/admin/orders/drafts/no-such-order", undefined, H()), 404);
  });

  it("a malformed id is a 404, never a 400 — the params schema constrains nothing", async () => {
    // The route declares no 400 and this is why: `orderIdParamsSchema` is
    // `{ id: string }` with no pattern, there is no body and no header schema,
    // so no input on this endpoint can fail validation. Pinned so that adding a
    // format to the param — which would make 400 reachable and the declaration
    // wrong — shows up here rather than in a client's untested branch.
    const res = await request("GET", "/admin/orders/drafts/../../etc/passwd", undefined, H());
    expect([404, 400]).toContain(res.statusCode);
    expect(res.statusCode).toBe(404);
  });

  it("401s with no cookie, and 403s the orders-only admin", async () => {
    const draft = await openDraft();
    expectError(await request("GET", `/admin/orders/drafts/${draft.id}`), 401);
    expectError(
      await request("GET", `/admin/orders/drafts/${draft.id}`, undefined, {
        cookie: ordersOnlyCookie,
      }),
      403,
    );
  });
});

// --- POST /admin/orders/drafts/{id}/lines -----------------------------------

describe("POST /admin/orders/drafts/{id}/lines — putting one more piece on a draft", () => {
  it("adds the line, holds the piece and moves the version by exactly one", async () => {
    const draft = await openDraft();
    const before = await orderRow(draft.id);
    const entryId = await makePiece();

    const res = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/lines`,
      { productEntryId: entryId },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    const after = await orderRow(draft.id);
    expect(after.version).toBe(before.version + 1);
    expect(await prisma.orderLine.count({ where: { orderId: draft.id } })).toBe(2);
    const holds = await prisma.reservation.findMany({
      where: { orderId: draft.id, status: "ACTIVE" },
    });
    expect(holds).toHaveLength(2);
  });

  it("400s a request with no If-Match, and the draft is untouched", async () => {
    const draft = await openDraft();
    const before = await orderRow(draft.id);
    const res = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/lines`,
      { productEntryId: await makePiece() },
      H(),
    );
    expectError(res, 400, "REQUEST_VALIDATION");
    expect((await orderRow(draft.id)).version).toBe(before.version);
  });

  it("409s a stale If-Match", async () => {
    const draft = await openDraft();
    const res = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/lines`,
      { productEntryId: await makePiece() },
      { ...H(), "if-match": "1" },
    );
    expect([409, 412]).toContain(res.statusCode);
    expect(res.statusCode).toBe(409);
  });

  it("400s a body with no piece on it", async () => {
    const draft = await openDraft();
    expectValidationError(
      await request("POST", `/admin/orders/drafts/${draft.id}/lines`, {}, await M(draft.id)),
      "productEntryId",
    );
  });

  it("404s an unknown draft", async () => {
    const draft = await openDraft();
    const headers = await M(draft.id);
    expectError(
      await request(
        "POST",
        "/admin/orders/drafts/no-such-order/lines",
        { productEntryId: await makePiece() },
        headers,
      ),
      404,
    );
  });

  it("401s with no cookie, and 403s the orders-only admin", async () => {
    const draft = await openDraft();
    const entryId = await makePiece();
    expectError(
      await request(
        "POST",
        `/admin/orders/drafts/${draft.id}/lines`,
        { productEntryId: entryId },
        await M(draft.id, GUEST),
      ),
      401,
    );
    expectError(
      await request(
        "POST",
        `/admin/orders/drafts/${draft.id}/lines`,
        { productEntryId: entryId },
        await M(draft.id, ordersOnlyCookie),
      ),
      403,
    );
  });
});

// --- DELETE /admin/orders/drafts/{id}/lines/{lineId} ------------------------

describe("DELETE /admin/orders/drafts/{id}/lines/{lineId} — taking a line off", () => {
  it("removes the line and releases what it held", async () => {
    const draft = await openDraft(2);
    const lines = await prisma.orderLine.findMany({ where: { orderId: draft.id } });
    const victim = lines[0]!;

    const res = await request(
      "DELETE",
      `/admin/orders/drafts/${draft.id}/lines/${victim.id}`,
      undefined,
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    expect(await prisma.orderLine.count({ where: { orderId: draft.id } })).toBe(1);
    const active = await prisma.reservation.findMany({
      where: { orderId: draft.id, status: "ACTIVE" },
    });
    expect(active).toHaveLength(1);
  });

  it("🔴 400s a request with no If-Match — a status this route does not declare", async () => {
    // The header is `required` on `draftMutationHeadersSchema`, so a missing
    // one is refused by the schema with 400 REQUEST_VALIDATION. The route
    // declares 401, 403, 404 and 409 only. See the skipped scenario below and
    // the issue it links: the behaviour is right, the declaration is short.
    const draft = await openDraft(2);
    const lines = await prisma.orderLine.findMany({ where: { orderId: draft.id } });
    const res = await request(
      "DELETE",
      `/admin/orders/drafts/${draft.id}/lines/${lines[0]!.id}`,
      undefined,
      H(),
    );
    expectError(res, 400, "REQUEST_VALIDATION");
  });

  it("409s removing the last line, which would leave an order of nothing", async () => {
    const draft = await openDraft(1);
    const lines = await prisma.orderLine.findMany({ where: { orderId: draft.id } });
    const res = await request(
      "DELETE",
      `/admin/orders/drafts/${draft.id}/lines/${lines[0]!.id}`,
      undefined,
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([409, res.body]);
    expect(await prisma.orderLine.count({ where: { orderId: draft.id } })).toBe(1);
  });

  it("404s a line that belongs to another draft", async () => {
    const mine = await openDraft(2);
    const theirs = await openDraft(2);
    const theirLine = (
      await prisma.orderLine.findFirstOrThrow({
        where: { orderId: theirs.id },
      })
    ).id;
    expectError(
      await request(
        "DELETE",
        `/admin/orders/drafts/${mine.id}/lines/${theirLine}`,
        undefined,
        await M(mine.id),
      ),
      404,
    );
    expect(await prisma.orderLine.count({ where: { orderId: theirs.id } })).toBe(2);
  });

  it("401s with no cookie, and 403s the orders-only admin", async () => {
    const draft = await openDraft(2);
    const lineId = (await prisma.orderLine.findFirstOrThrow({ where: { orderId: draft.id } })).id;
    const url = `/admin/orders/drafts/${draft.id}/lines/${lineId}`;
    expectError(await request("DELETE", url, undefined, await M(draft.id, GUEST)), 401);
    expectError(await request("DELETE", url, undefined, await M(draft.id, ordersOnlyCookie)), 403);
  });
});

// --- PUT /admin/orders/drafts/{id}/address ----------------------------------

describe("PUT /admin/orders/drafts/{id}/address — where the draft is going", () => {
  it("stores the destination and recomputes the order with it", async () => {
    const draft = await openDraft();
    const res = await request(
      "PUT",
      `/admin/orders/drafts/${draft.id}/address`,
      { address: ADDRESS },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const row = await orderRow(draft.id);
    const snapshot = row.taxSnapshot as { place?: { countryCode?: string } } | null;
    expect(snapshot?.place?.countryCode).toBe("IT");
  });

  it("clears the destination when the address is null", async () => {
    const draft = await openDraft();
    await request(
      "PUT",
      `/admin/orders/drafts/${draft.id}/address`,
      { address: ADDRESS },
      await M(draft.id),
    );
    const res = await request(
      "PUT",
      `/admin/orders/drafts/${draft.id}/address`,
      { address: null },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
  });

  it("400s an address missing the fields an address needs", async () => {
    const draft = await openDraft();
    expectError(
      await request(
        "PUT",
        `/admin/orders/drafts/${draft.id}/address`,
        { address: { city: "Rome" } },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("400s a country code that is not two letters", async () => {
    const draft = await openDraft();
    expectError(
      await request(
        "PUT",
        `/admin/orders/drafts/${draft.id}/address`,
        { address: { ...ADDRESS, countryCode: "ITA" } },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("400s with no If-Match; 404s an unknown draft; 401 and 403 per actor", async () => {
    const draft = await openDraft();
    expectError(
      await request("PUT", `/admin/orders/drafts/${draft.id}/address`, { address: ADDRESS }, H()),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await request(
        "PUT",
        "/admin/orders/drafts/no-such-order/address",
        { address: ADDRESS },
        await M(draft.id),
      ),
      404,
    );
    expectError(
      await request(
        "PUT",
        `/admin/orders/drafts/${draft.id}/address`,
        { address: ADDRESS },
        await M(draft.id, GUEST),
      ),
      401,
    );
    expectError(
      await request(
        "PUT",
        `/admin/orders/drafts/${draft.id}/address`,
        { address: ADDRESS },
        await M(draft.id, ordersOnlyCookie),
      ),
      403,
    );
  });
});

// --- GET /admin/orders/drafts/{id}/shipping-options --------------------------

describe("GET /admin/orders/drafts/{id}/shipping-options — #222: the methods a draft may take", () => {
  interface Options {
    needsShipping: boolean;
    addressMissing: boolean;
    offers: { methodId: string; methodKey: string; amountMinor: number; title: string }[];
    pickup: { methodId: string; amountMinor: number }[];
    unavailableReason: string | null;
  }
  const url = (id: string) => `/admin/orders/drafts/${id}/shipping-options`;
  const options = async (id: string): Promise<Options> => {
    const res = await request("GET", url(id), undefined, H());
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    return res.json();
  };
  const put = async (id: string, leaf: string, payload: unknown) =>
    request("PUT", `/admin/orders/drafts/${id}/${leaf}`, payload, await M(id));

  /** A courier that serves the United States only, and a counter in the shop. */
  async function moreMethods() {
    const zone = await prisma.shippingZone.create({
      data: { name: "America", countryCodes: ["US"], sortOrder: 1 },
    });
    const american = await prisma.shippingMethod.create({
      data: {
        key: "american",
        title: "American courier",
        deliveryType: "HOME_DELIVERY",
        rules: [
          { type: "destination", config: { countries: ["US"] } },
          { type: "flat", config: { amountMinor: 900 } },
        ],
      },
    });
    const counter = await prisma.shippingMethod.create({
      data: {
        key: "counter",
        title: "Counter",
        deliveryType: "PRIVATE_PICKUP",
        requiresPickupLocation: true,
        requiresAddress: false,
        chargesRate: false,
      },
    });
    return { zone, american, counter };
  }

  it("🔴 S1 — lists what the address gets, and every method it lists is accepted at that fee, the others refused", async () => {
    const { american, counter } = await moreMethods();
    const draft = await openDraft();
    expect((await put(draft.id, "address", { address: ADDRESS })).statusCode).toBe(200);

    const found = await options(draft.id);
    expect(found).toMatchObject({
      needsShipping: true,
      addressMissing: false,
      unavailableReason: null,
    });
    const listed = [...found.offers, ...found.pickup];
    expect(listed.map((o) => [o.methodId, o.amountMinor]).sort()).toEqual(
      [
        [methodId, 1500],
        [counter.id, 0],
      ].sort(),
    );
    // The list and the write are one rule: each listed is accepted at its fee.
    for (const option of listed) {
      const res = await put(draft.id, "shipping", { shippingMethodId: option.methodId });
      expect([res.statusCode, res.body]).toEqual([200, res.body]);
      expect((await orderRow(draft.id)).shippingCents).toBe(option.amountMinor);
    }
    // And the one left out is the one the server refuses.
    const refused = await put(draft.id, "shipping", { shippingMethodId: american.id });
    expect(refused.statusCode).toBe(400);
  });

  it("🔴 S2 — without an address, only what needs none; nothing is written by asking", async () => {
    const { counter } = await moreMethods();
    const draft = await openDraft();
    const before = await orderRow(draft.id);

    const found = await options(draft.id);
    expect(found).toMatchObject({ needsShipping: true, addressMissing: true, offers: [] });
    expect(found.pickup.map((o) => o.methodId)).toEqual([counter.id]);

    expect(await orderRow(draft.id)).toEqual(before);
  });

  it("🔴 S5 — a free-delivery code makes each listed fee what the order is charged: nothing", async () => {
    await makeCoupon({
      data: { code: "SHIPFREE", isActive: true, rules: [{ type: "FREE_SHIPPING", config: {} }] },
    });
    const draft = await openDraft();
    await put(draft.id, "address", { address: ADDRESS });
    expect((await options(draft.id)).offers).toMatchObject([{ methodId, amountMinor: 1500 }]);

    const applied = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/coupons`,
      { code: "SHIPFREE" },
      await M(draft.id),
    );
    expect([applied.statusCode, applied.body]).toEqual([200, applied.body]);
    expect((await options(draft.id)).offers).toMatchObject([{ methodId, amountMinor: 0 }]);
    await put(draft.id, "shipping", { shippingMethodId: methodId });
    expect((await orderRow(draft.id)).shippingCents).toBe(0);
  });

  it("S3 — a draft with nothing to send takes no method; a shop that does not ship says so", async () => {
    const draft = await openDraft();
    await put(draft.id, "address", { address: ADDRESS });
    await prisma.contentType.update({
      where: { key: "product" },
      data: { config: { sale: { enabled: true, values: { shipping_active: false } } } },
    });
    await bustSaleRules();
    expect(await options(draft.id)).toMatchObject({
      offers: [],
      pickup: [],
      unavailableReason: "shipping.inactive",
    });

    await prisma.orderLine.updateMany({ where: { orderId: draft.id }, data: { kind: "SERVICE" } });
    expect(await options(draft.id)).toMatchObject({
      needsShipping: false,
      offers: [],
      pickup: [],
      unavailableReason: null,
    });
  });

  it("S4 — a draft of another organisation and an unknown id are 404; 401 and 403 per actor", async () => {
    const draft = await openDraft();
    const acme = await prisma.organization.create({ data: { key: "acme", name: "Acme" } });
    const outsider = await asOperatorIn(app, acme, ["order_desk:manage"]);
    expectError(await request("GET", url(draft.id), undefined, outsider.headers), 404);
    expectError(await request("GET", url("no-such-order"), undefined, H()), 404);
    expectError(await request("GET", url(draft.id)), 401);
    expectError(await request("GET", url(draft.id), undefined, { cookie: ordersOnlyCookie }), 403);
  });
});

// --- PUT /admin/orders/drafts/{id}/shipping ---------------------------------

describe("PUT /admin/orders/drafts/{id}/shipping — choosing the courier", () => {
  const withAddress = async () => {
    const draft = await openDraft();
    const res = await request(
      "PUT",
      `/admin/orders/drafts/${draft.id}/address`,
      { address: ADDRESS },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    return draft;
  };

  it("puts the courier's fee on the order", async () => {
    const draft = await withAddress();
    const res = await request(
      "PUT",
      `/admin/orders/drafts/${draft.id}/shipping`,
      { shippingMethodId: methodId },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    expect((await orderRow(draft.id)).shippingCents).toBe(1500);
  });

  it("refuses a method the shop does not offer, and stores nothing", async () => {
    const draft = await withAddress();
    const before = await orderRow(draft.id);
    const res = await request(
      "PUT",
      `/admin/orders/drafts/${draft.id}/shipping`,
      { shippingMethodId: "no-such-method" },
      await M(draft.id),
    );
    expect([400, 404, 409, 422]).toContain(res.statusCode);
    const after = await orderRow(draft.id);
    expect(after.shippingCents).toBe(before.shippingCents);
    expect(after.shippingMethodId).toBe(before.shippingMethodId);
  });

  it("400s a body with no method key at all", async () => {
    const draft = await withAddress();
    expectValidationError(
      await request("PUT", `/admin/orders/drafts/${draft.id}/shipping`, {}, await M(draft.id)),
      "shippingMethodId",
    );
  });

  it("400s with no If-Match; 404s an unknown draft; 401 and 403 per actor", async () => {
    const draft = await withAddress();
    expectError(
      await request(
        "PUT",
        `/admin/orders/drafts/${draft.id}/shipping`,
        { shippingMethodId: methodId },
        H(),
      ),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await request(
        "PUT",
        "/admin/orders/drafts/no-such-order/shipping",
        { shippingMethodId: methodId },
        await M(draft.id),
      ),
      404,
    );
    expectError(
      await request(
        "PUT",
        `/admin/orders/drafts/${draft.id}/shipping`,
        { shippingMethodId: methodId },
        await M(draft.id, GUEST),
      ),
      401,
    );
    expectError(
      await request(
        "PUT",
        `/admin/orders/drafts/${draft.id}/shipping`,
        { shippingMethodId: methodId },
        await M(draft.id, ordersOnlyCookie),
      ),
      403,
    );
  });
});

// --- POST /admin/orders/drafts/{id}/finalise --------------------------------

describe("POST /admin/orders/drafts/{id}/finalise — committing the order", () => {
  const ready = async () => {
    const draft = await openDraft();
    await request(
      "PUT",
      `/admin/orders/drafts/${draft.id}/address`,
      { address: ADDRESS },
      await M(draft.id),
    );
    await request(
      "PUT",
      `/admin/orders/drafts/${draft.id}/shipping`,
      { shippingMethodId: methodId },
      await M(draft.id),
    );
    return draft;
  };

  it("takes a real order number and becomes customer-visible", async () => {
    const draft = await ready();
    const before = await orderRow(draft.id);
    expect(before.orderNumber.startsWith(DRAFT_ORDER_NUMBER_PREFIX)).toBe(true);

    const res = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/finalise`,
      CONSENT,
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const after = await orderRow(draft.id);
    expect(after.orderNumber.startsWith(DRAFT_ORDER_NUMBER_PREFIX)).toBe(false);
    expect(after.stateKey).not.toBe(before.stateKey);
  });

  it("the order's page reads back the consent the operator recorded", async () => {
    const draft = await ready();
    const read = async () =>
      (await request("GET", `/admin/orders/${draft.id}`, undefined, H())).json().order;
    expect(await read()).toMatchObject({
      consentAcceptedAt: null,
      consentDocVersion: null,
      consentChannel: null,
      consentRecordedByUserId: null,
    });

    const res = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/finalise`,
      CONSENT,
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const row = await orderRow(draft.id);
    expect(row.consentRecordedByUserId).toBeTruthy();
    expect(await read()).toMatchObject({
      consentMethod: "operator_recorded",
      consentAcceptedAt: row.consentAcceptedAt!.toISOString(),
      consentDocVersion: CONSENT.consent.docVersion,
      consentChannel: CONSENT.consent.channel,
      consentRecordedByUserId: row.consentRecordedByUserId,
    });
  });

  it("🔴 an order with nothing to pay is paid as it is finalised, its piece sold and its invoice issued", async () => {
    await seedSellerIdentity();
    await makeCoupon({
      data: {
        code: "GIFT",
        isActive: true,
        rules: [
          { type: "FREE_SHIPPING", config: {} },
          { type: "PERCENTAGE", config: { percent: 100 } },
        ],
      },
    });
    const draft = await ready();
    const applied = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/coupons`,
      { code: "GIFT" },
      await M(draft.id),
    );
    expect([applied.statusCode, applied.body]).toEqual([200, applied.body]);
    const res = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/finalise`,
      CONSENT,
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    expect(res.json().order).toMatchObject({ totalCents: 0, paymentStatus: "PAID" });

    const row = await prisma.order.findUniqueOrThrow({
      where: { id: draft.id },
      include: { lines: true, events: true },
    });
    expect(row).toMatchObject({ stateKey: "paid", paymentStatus: "PAID", paidCents: 0 });
    expect(row.events.map((event) => event.messageKey)).toContain("order.event.nothing_to_pay");
    expect(await stateOf(row.lines[0]!.productEntryId!)).toMatchObject({ availability: "sold" });
    expect(
      await prisma.legalDocument.findFirstOrThrow({ where: { orderId: draft.id } }),
    ).toMatchObject({ kind: "INVOICE", grossMinor: 0 });
    // No money moved, so none is written.
    expect(await prisma.paymentTransaction.count({ where: { relatedId: draft.id } })).toBe(0);
  });

  it("400s a finalise with no consent — consent is never inferred", async () => {
    const draft = await ready();
    expectValidationError(
      await request("POST", `/admin/orders/drafts/${draft.id}/finalise`, {}, await M(draft.id)),
      "consent",
    );
    expect((await orderRow(draft.id)).orderNumber.startsWith(DRAFT_ORDER_NUMBER_PREFIX)).toBe(true);
  });

  it("400s a consent object missing the document version", async () => {
    const draft = await ready();
    expectError(
      await request(
        "POST",
        `/admin/orders/drafts/${draft.id}/finalise`,
        { consent: { channel: "phone" } },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("409s a second finalise of the same draft", async () => {
    const draft = await ready();
    const first = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/finalise`,
      CONSENT,
      await M(draft.id),
    );
    expect(first.statusCode).toBe(200);
    const second = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/finalise`,
      CONSENT,
      await M(draft.id),
    );
    expect([second.statusCode, second.body]).toEqual([409, second.body]);
  });

  it("400s with no If-Match; 404s an unknown draft; 401 and 403 per actor", async () => {
    const draft = await ready();
    expectError(
      await request("POST", `/admin/orders/drafts/${draft.id}/finalise`, CONSENT, H()),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(
      await request(
        "POST",
        "/admin/orders/drafts/no-such-order/finalise",
        CONSENT,
        await M(draft.id),
      ),
      404,
    );
    expectError(
      await request(
        "POST",
        `/admin/orders/drafts/${draft.id}/finalise`,
        CONSENT,
        await M(draft.id, GUEST),
      ),
      401,
    );
    expectError(
      await request(
        "POST",
        `/admin/orders/drafts/${draft.id}/finalise`,
        CONSENT,
        await M(draft.id, ordersOnlyCookie),
      ),
      403,
    );
  });
});

// --- POST /admin/orders/drafts/{id}/abandon ---------------------------------

describe("POST /admin/orders/drafts/{id}/abandon — giving up on a draft", () => {
  it("cancels the draft and releases every hold it had", async () => {
    const draft = await openDraft(2);
    const res = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/abandon`,
      { reason: "Client changed their mind." },
      await M(draft.id),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const active = await prisma.reservation.count({
      where: { orderId: draft.id, status: "ACTIVE" },
    });
    expect(active).toBe(0);
  });

  it("🔴 400s a request with no If-Match — a status this route does not declare", async () => {
    const draft = await openDraft();
    const res = await request("POST", `/admin/orders/drafts/${draft.id}/abandon`, {}, H());
    expectError(res, 400, "REQUEST_VALIDATION");
    expect((await orderRow(draft.id)).stateKey).not.toBe("cancelled");
  });

  it("400s an unknown property on the body, which is the second undeclared 400", async () => {
    const draft = await openDraft();
    expectError(
      await request(
        "POST",
        `/admin/orders/drafts/${draft.id}/abandon`,
        { reason: "no", force: true },
        await M(draft.id),
      ),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("409s abandoning a draft that is already abandoned", async () => {
    const draft = await openDraft();
    const first = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/abandon`,
      {},
      await M(draft.id),
    );
    expect(first.statusCode).toBe(200);
    const second = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/abandon`,
      {},
      await M(draft.id),
    );
    expect([second.statusCode, second.body]).toEqual([409, second.body]);
  });

  it("404s an unknown draft; 401 and 403 per actor", async () => {
    const draft = await openDraft();
    expectError(
      await request("POST", "/admin/orders/drafts/no-such-order/abandon", {}, await M(draft.id)),
      404,
    );
    expectError(
      await request(
        "POST",
        `/admin/orders/drafts/${draft.id}/abandon`,
        {},
        await M(draft.id, GUEST),
      ),
      401,
    );
    expectError(
      await request(
        "POST",
        `/admin/orders/drafts/${draft.id}/abandon`,
        {},
        await M(draft.id, ordersOnlyCookie),
      ),
      403,
    );
  });
});

// --- POST /admin/orders/drafts/customers ------------------------------------

describe("POST /admin/orders/drafts/customers — creating a customer at the desk", () => {
  it("creates the account and returns an id, an email and a phone, and nothing else", async () => {
    const res = await request(
      "POST",
      "/admin/orders/drafts/customers",
      { email: "phone-order@example.test", firstName: "Ada" },
      H(),
    );
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const body = res.json();
    expect(Object.keys(body)).toEqual(["customer"]);
    expect(Object.keys(body.customer).sort()).toEqual(["email", "phone", "userId"]);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: body.customer.userId } });
    expect(user.email).toBe("phone-order@example.test");
    expect(user.passwordHash).toBeNull();
  });

  it("returns the existing account for an email already on file, minting no second one", async () => {
    const first = await request(
      "POST",
      "/admin/orders/drafts/customers",
      { email: "repeat@example.test" },
      H(),
    );
    expect(first.statusCode).toBe(201);
    const second = await request(
      "POST",
      "/admin/orders/drafts/customers",
      { email: "repeat@example.test" },
      H(),
    );
    expect([201, 200, 409]).toContain(second.statusCode);
    expect(await prisma.user.count({ where: { email: "repeat@example.test" } })).toBe(1);
  });

  it("400s a malformed email and an unknown property", async () => {
    expectValidationError(
      await request("POST", "/admin/orders/drafts/customers", { email: "nope" }, H()),
      "email",
    );
    expectError(
      await request(
        "POST",
        "/admin/orders/drafts/customers",
        { email: "ok@example.test", role: "ADMIN" },
        H(),
      ),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("401s with no cookie, and 403s the orders-only admin", async () => {
    expectError(
      await request("POST", "/admin/orders/drafts/customers", { email: "a@example.test" }),
      401,
    );
    expectError(
      await request(
        "POST",
        "/admin/orders/drafts/customers",
        { email: "b@example.test" },
        { cookie: ordersOnlyCookie },
      ),
      403,
    );
  });
});

// --- the surface, rather than one route at a time -----------------------------

describe("POST /admin/orders/drafts — a token that is not a token, on all nine", () => {
  it("401s every endpoint in the bundle, rather than one of them standing for the rest", async () => {
    // The `unauth` class asks for two refusals, not one: no credentials AND a
    // garbage token. They are different code paths — the first never reaches
    // the verifier — and the nine are enumerated here rather than sampled,
    // because "the neighbour refuses it" is the assumption this bundle exists
    // to stop making.
    const draft = await openDraft(2);
    const lineId = (await prisma.orderLine.findFirstOrThrow({ where: { orderId: draft.id } })).id;
    const junk = { cookie: "access_token=not.a.jwt", "if-match": "1" };

    const calls: [string, string, unknown?][] = [
      ["POST", "/admin/orders/drafts", { userId: customerId, lines: [{ productEntryId: "x" }] }],
      ["POST", "/admin/orders/drafts/customers", { email: "nobody@example.test" }],
      ["GET", `/admin/orders/drafts/${draft.id}`],
      ["POST", `/admin/orders/drafts/${draft.id}/lines`, { productEntryId: "x" }],
      ["DELETE", `/admin/orders/drafts/${draft.id}/lines/${lineId}`],
      ["PUT", `/admin/orders/drafts/${draft.id}/address`, { address: ADDRESS }],
      ["PUT", `/admin/orders/drafts/${draft.id}/shipping`, { shippingMethodId: methodId }],
      ["POST", `/admin/orders/drafts/${draft.id}/finalise`, CONSENT],
      ["POST", `/admin/orders/drafts/${draft.id}/abandon`, {}],
    ];
    expect(calls).toHaveLength(9);

    for (const [method, url, payload] of calls) {
      const res = await request(method, url, payload, junk);
      expect([`${method} ${url}`, res.statusCode]).toEqual([`${method} ${url}`, 401]);
    }
  });

  it("a draft body carries the customer's email and nothing else about them", async () => {
    const draft = await openDraft();
    const res = await request("GET", `/admin/orders/drafts/${draft.id}`, undefined, H());
    expect(res.statusCode).toBe(200);
    expectNoPii(res.json());
  });
});

describe("GET /admin/orders/drafts/{id} — the desk's declared statuses", () => {
  /**
   * Which desk operations CAN refuse with 400, derived rather than listed.
   *
   * Fastify's schema compiler refuses before the handler runs, so a required
   * header or a required body field is sufficient on its own. Read from
   * `app.swagger()`, which is the document a generated client is built from —
   * asserting against a hand-written list would only restate what the list said.
   */
  const desk = () => {
    const spec = app.swagger() as {
      paths: Record<string, Record<string, unknown>>;
    };
    const rows: { route: string; can400: boolean; declares400: boolean }[] = [];
    for (const [path, methods] of Object.entries(spec.paths)) {
      if (!path.startsWith("/admin/orders/drafts")) continue;
      for (const [method, operation] of Object.entries(methods)) {
        const op = operation as {
          responses?: Record<string, unknown>;
          parameters?: { in: string; required?: boolean }[];
          requestBody?: { content?: Record<string, { schema?: { required?: string[] } }> };
        };
        // 🔴 The local predicate used to be `requiredHeader || requiredBody`,
        // which missed a querystring entirely — `GET /drafts/lookup/customers`
        // and `…/pieces` both take `q` and can refuse, and were classified as
        // routes that cannot. One definition of "can this request be refused",
        // shared with the conformance sweep, so the two cannot disagree (#876).
        rows.push({
          route: `${method.toUpperCase()} ${path}`,
          can400: requestCanBeRefused(op as SweptOperation),
          declares400: Object.keys(op.responses ?? {}).includes("400"),
        });
      }
    }
    return rows;
  };

  it("the derivation reaches the whole desk, so a route cannot escape it by being new", () => {
    // The premise the two scenarios below rest on. A path prefix that stopped
    // matching would leave both of them vacuously true, which is the failure
    // this pins — the same reason the claim fixture asserts its own CLAIMED.
    const rows = desk();
    expect(rows.length).toBeGreaterThanOrEqual(21);
    expect(rows.map((row) => row.route)).toContain("POST /admin/orders/drafts/{id}/abandon");
    expect(rows.filter((row) => row.can400).length).toBeGreaterThanOrEqual(17);
  });

  it("a route that cannot refuse with 400 does not claim it can", () => {
    // The other direction, and the cheaper half to get right. `GET /drafts/{id}`
    // has no body, no header schema and an unconstrained `{ id: string }` param,
    // so nothing on it can fail validation — and it correctly says so.
    for (const row of desk()) {
      if (!row.can400) {
        expect(row.declares400, `${row.route} declares a 400 it cannot return`).toBe(false);
      }
    }
  });

  // 🔴 #994 — ten of the twenty-one desk routes could refuse with 400 and did
  // not declare it, including two of this bundle's nine. The two are proved
  // above, under DELETE …/lines/{lineId} and POST …/abandon: both really do
  // answer 400 REQUEST_VALIDATION. The behaviour was right and the declaration
  // was short; W7.5 (#876) added the ten, and the skip is lifted.
  it("every desk route that can refuse with 400 declares it (#994)", () => {
    const short = desk().filter((row) => row.can400 && !row.declares400);
    expect(short.map((row) => row.route)).toEqual([]);
  });
});

// --- another organisation's product (#1115) ---------------------------------
//
// The draft was narrowed; the product ids an operator typed onto it were not.
// An operator in A opened a draft with B's unique piece, read its title and
// price back, and B's unit went to `reserved` — off sale in B's shop. A piece
// from another organisation is refused exactly as an unknown one is, and B's
// piece must not move: that is asserted on the row, because a refusal thrown
// after the hold was taken would pass the status half.

async function deskInTwoOrganizations() {
  const tag = Math.random().toString(36).slice(2, 8);
  const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
  const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
  for (const organization of [a, b]) {
    await prisma.stockLocation.create({
      data: { organizationId: organization.id, key: "default", name: "Main", isDefault: true },
    });
  }
  const ours = await makePiece();
  const theirs = await makePiece();
  await prisma.entry.update({ where: { id: ours }, data: { organizationId: a.id } });
  await prisma.entry.update({ where: { id: theirs }, data: { organizationId: b.id } });
  await makePersonOf(customerId, a.id);
  const operator = await asOperatorIn(app, a, ["order_desk:manage", "orders:manage"]);
  return { H: operator.headers, ours, theirs };
}

/** B's piece as its own shop sees it: availability, and whether any order line holds it. */
async function stateOf(entryId: string) {
  const entry = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
  return {
    availability: (entry.data as { availability?: string }).availability,
    lines: await prisma.orderLine.count({ where: { productEntryId: entryId } }),
  };
}

describe("POST /admin/orders/drafts — another organisation's product (#1115)", () => {
  it("🔒 an operator of one organisation gets the phone it holds, never the account's own (#68)", async () => {
    const { H: HA, ours } = await deskInTwoOrganizations();
    await prisma.user.update({
      where: { id: customerId },
      data: { email: null, phone: "+15550100001", phoneVerifiedAt: new Date() },
    });
    const open = (over: Record<string, unknown> = {}) =>
      request(
        "POST",
        "/admin/orders/drafts",
        { userId: customerId, lines: [{ productEntryId: ours }], ...over },
        HA,
      );
    // Entered there with a phone and no address: that phone is the contact.
    await prisma.personIntroduction.updateMany({
      where: { userId: customerId },
      data: { email: null, phone: null },
    });
    const refused = await open();
    expect(refused.json().error.key, refused.body).toBe("order_desk.email_required");
    expect(refused.body).not.toContain("+15550100001");

    await prisma.personIntroduction.updateMany({
      where: { userId: customerId },
      data: { phone: "+15550100009" },
    });
    const res = await open();
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    expect(await orderRow(res.json().order.id)).toMatchObject({
      email: null,
      phone: "+15550100009",
    });
  });

  it("🔴 refuses B's piece as it refuses an unknown one, and B's piece stays on sale", async () => {
    const { H: HA, ours, theirs } = await deskInTwoOrganizations();
    const before = await stateOf(theirs);
    const open = (entryId: string) =>
      request(
        "POST",
        "/admin/orders/drafts",
        { userId: customerId, lines: [{ productEntryId: entryId }] },
        HA,
      );

    const refused = await open(theirs);
    expectError(refused, 422, "VALIDATION_FAILED");
    expect(refused.json().error.details.fields).toHaveProperty("productEntryId");
    expect(refused.body, "B's title leaked into the refusal").not.toContain("piece-");
    expect(await stateOf(theirs)).toEqual(before);

    const mine = await open(ours);
    expect([mine.statusCode, mine.body]).toEqual([201, mine.body]);
  });
});

describe("POST /admin/orders/drafts/{id}/lines — another organisation's product (#1115)", () => {
  it("🔴 refuses B's piece on A's draft and leaves both untouched", async () => {
    const { H: HA, ours, theirs } = await deskInTwoOrganizations();
    const opened = await request(
      "POST",
      "/admin/orders/drafts",
      { userId: customerId, lines: [{ productEntryId: ours }] },
      HA,
    );
    expect(opened.statusCode).toBe(201);
    const draftId = opened.json().order.id as string;
    const before = await stateOf(theirs);
    const add = async (entryId: string) =>
      request(
        "POST",
        `/admin/orders/drafts/${draftId}/lines`,
        { productEntryId: entryId },
        {
          ...HA,
          "if-match": String((await orderRow(draftId)).version),
        },
      );

    const refused = await add(theirs);
    expectError(refused, 422, "VALIDATION_FAILED");
    expect(refused.json().error.details.fields).toHaveProperty("productEntryId");
    expect(await stateOf(theirs)).toEqual(before);
    expect(await prisma.orderLine.count({ where: { orderId: draftId } })).toBe(1);

    const another = await makePiece();
    await prisma.entry.update({
      where: { id: another },
      data: { organizationId: (await orderRow(draftId)).organizationId },
    });
    const mine = await add(another);
    expect([mine.statusCode, mine.body]).toEqual([201, mine.body]);
  });
});

// --- F-084: what an operator may put on a draft --------------------------------

/** A product entry that is not on sale: a draft page nobody has published. */
async function makeUnpublishedPiece(status: "DRAFT" | "ARCHIVED" = "DRAFT"): Promise<string> {
  const id = await makePiece();
  await prisma.entry.update({ where: { id }, data: { status } });
  return id;
}

/** The desk and nothing else, and the same plus the right to sell the unpublished. */
const deskOperator = () => asAdminWithCapability(app, ["order_desk:manage"]);
const deskOperatorWithUnpublished = () =>
  asAdminWithCapability(app, ["order_desk:manage", "order_unpublished:manage"]);

describe("POST /admin/orders/drafts — an unpublished product (F-084)", () => {
  it("🔴 F-084 — refuses a product that is not published as it refuses an unknown one, and writes nothing", async () => {
    const operator = await deskOperator();
    const orders = await prisma.order.count();
    for (const status of ["DRAFT", "ARCHIVED"] as const) {
      const entryId = await makeUnpublishedPiece(status);
      const res = await request(
        "POST",
        "/admin/orders/drafts",
        { userId: customerId, lines: [{ productEntryId: entryId }] },
        { cookie: operator.cookie },
      );
      expectError(res, 422, "VALIDATION_FAILED");
      expect(res.json().error.details.fields).toHaveProperty("productEntryId");
      expect(
        await prisma.orderLine.count({ where: { productEntryId: entryId } }),
        `no line for the ${status} piece`,
      ).toBe(0);
      expect(await prisma.reservation.count({ where: { productEntryId: entryId } })).toBe(0);
    }
    expect(await prisma.order.count(), "no order row was written").toBe(orders);

    // The refusal is the very one an unknown id gets.
    const unknown = await request(
      "POST",
      "/admin/orders/drafts",
      { userId: customerId, lines: [{ productEntryId: "no-such-entry" }] },
      { cookie: operator.cookie },
    );
    expectError(unknown, 422, "VALIDATION_FAILED");
    expect(unknown.json().error.details.fields).toHaveProperty("productEntryId");
  });

  it("F-084 — accepts the same product for an operator holding order_desk.unpublished.create", async () => {
    const operator = await deskOperatorWithUnpublished();
    const entryId = await makeUnpublishedPiece();
    const res = await request(
      "POST",
      "/admin/orders/drafts",
      { userId: customerId, lines: [{ productEntryId: entryId }] },
      { cookie: operator.cookie },
    );
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    const orderId = res.json().order.id as string;
    expect(await prisma.orderLine.count({ where: { orderId, productEntryId: entryId } })).toBe(1);
    expect(
      await prisma.reservation.count({
        where: { orderId, productEntryId: entryId, status: "ACTIVE" },
      }),
    ).toBe(1);
  });

  it("🔴 F-084 — a mixed request is refused whole: the published line is not written either", async () => {
    const operator = await deskOperator();
    const published = await makePiece();
    const unpublished = await makeUnpublishedPiece();
    const orders = await prisma.order.count();
    const res = await request(
      "POST",
      "/admin/orders/drafts",
      {
        userId: customerId,
        lines: [{ productEntryId: published }, { productEntryId: unpublished }],
      },
      { cookie: operator.cookie },
    );
    expectError(res, 422, "VALIDATION_FAILED");
    expect(await prisma.order.count()).toBe(orders);
    expect(await prisma.reservation.count({ where: { productEntryId: published } })).toBe(0);
  });
});

describe("POST /admin/orders/drafts/{id}/lines — an unpublished product (F-084)", () => {
  it("🔴 F-084 — refuses an unpublished product on an open draft and leaves the draft as it was", async () => {
    const operator = await deskOperator();
    const draft = await openDraft();
    const entryId = await makeUnpublishedPiece();
    const res = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/lines`,
      { productEntryId: entryId },
      await M(draft.id, operator.cookie),
    );
    expectError(res, 422, "VALIDATION_FAILED");
    expect(res.json().error.details.fields).toHaveProperty("productEntryId");
    // (The version has moved: a desk mutation claims it before its own writes,
    // by design. What must not have happened is the line and the hold.)
    expect(await prisma.orderLine.count({ where: { orderId: draft.id } })).toBe(1);
    expect(await prisma.reservation.count({ where: { productEntryId: entryId } })).toBe(0);
  });

  it("F-084 — adds the same product for an operator holding order_desk.unpublished.create", async () => {
    const operator = await deskOperatorWithUnpublished();
    const draft = await openDraft();
    const entryId = await makeUnpublishedPiece();
    const res = await request(
      "POST",
      `/admin/orders/drafts/${draft.id}/lines`,
      { productEntryId: entryId },
      await M(draft.id, operator.cookie),
    );
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    expect(
      await prisma.orderLine.count({ where: { orderId: draft.id, productEntryId: entryId } }),
    ).toBe(1);
    expect(
      await prisma.reservation.count({
        where: { orderId: draft.id, productEntryId: entryId, status: "ACTIVE" },
      }),
    ).toBe(1);
  });
});
