import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { bustCurrencyConfigCache } = await import("../../../src/lib/cache/currency-cache.js");
const { asAdminWithCapability, asOperatorIn, giveSystemRole } =
  await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * Editing an order that already exists (T30.89) — four endpoints.
 *
 * ## Read this before adding to the file
 *
 * `test/integration/order-edit.test.ts` is the M39 T39.1j pass, 15 scenarios,
 * and it already carries all seven of this bundle's acceptance criteria —
 * including the structural one, which invents an `awaiting_collection` state
 * and watches the policy follow its flags. Those are referenced from the
 * scenario documents and are NOT re-asserted here.
 *
 * ## What it does not have
 *
 * The same gap this lane found on T30.88, and one more that is sharper:
 *
 * 1. **No 401 and no 403 anywhere.** Four endpoints that edit a settled
 *    financial record, and the only actor in the file is one super-admin.
 * 2. **`PUT /admin/orders/{id}/address` is reached by no endpoint test at
 *    all.** Its single scenario calls `setOrderAddress()` directly. Every
 *    `/address` request in the suite is the DRAFTS endpoint, which is a
 *    different route with a different policy.
 *
 *    That second one matters more than it looks. The direct call takes the
 *    address as `Prisma.InputJsonValue`, so nothing validates it — and the
 *    existing scenario passes `{ line1, city, country }`, cast with `as never`.
 *    Those are not the snapshot's field names (`address1`, `zip`,
 *    `countryCode`), so through the endpoint that body is a 400. The privacy
 *    property it asserts is real, but it has only ever been asserted about a
 *    blob no operator can send, written by a path no operator uses.
 * 3. **No cross-order case** on `DELETE /lines/{lineId}`, and no 404s.
 */

let app: FastifyInstance;
let adminCookie: string;
let deskCookie: string;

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
  // The orders here are in euro, and so is the catalogue.
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyConfigCache();
  vi.clearAllMocks();
  const admin = await prisma.user.create({ data: { email: "desk@example.test", role: "ADMIN" } });
  await giveSystemRole(admin.id, "super_admin");
  adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  // The DESK operator. `order_desk:manage` grants MANAGE over `order_desk` and
  // `readOnlyResources: ["orders", "inventory"]` — so they hold `orders.view`
  // and cannot hold `orders.edit`. A real separation rather than a synthetic
  // actor: the person who composes orders may read any order's policy and may
  // not edit a placed one.
  deskCookie = (await asAdminWithCapability(app, ["order_desk:manage"])).cookie;
});

const H = () => ({ cookie: adminCookie });
const GARBAGE = { cookie: "access_token=not.a.jwt" };

function send(method: string, url: string, payload?: unknown, headers?: Record<string, string>) {
  return app.inject({
    method: method as "PUT",
    url,
    ...(headers ? { headers } : {}),
    ...(payload === undefined ? {} : { payload }),
  } as never);
}

let nextSlug = 0;

async function makeEntry(): Promise<string> {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const slug = `piece-${(nextSlug += 1)}`;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: slug,
      slug,
      status: "PUBLISHED",
      data: { price_cents: 5000, availability: "in_stock" },
    },
  });
  return entry.id;
}

function makeOrder(overrides: Record<string, unknown> = {}) {
  return createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 100000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 100000,
    netCents: 100000,
    vatCents: 0,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [
      { title: "Bag", reference: "REF-1", unitPriceCents: 100000 },
      { title: "Strap", reference: "REF-2", unitPriceCents: 0 },
    ],
    ...overrides,
  });
}

const ADDRESS = {
  address1: "12 Sentinel Street",
  city: "Sentinelville",
  zip: "00100",
  countryCode: "IT",
};

const policyOf = (orderId: string, headers = H()) =>
  send("GET", `/admin/orders/${orderId}/edit-policy`, undefined, headers);

const putAddress = (orderId: string, body: unknown, headers = H()) =>
  send("PUT", `/admin/orders/${orderId}/address`, body, headers);

const addLine = async (orderId: string, body: Record<string, unknown> = {}, headers = H()) =>
  send(
    "POST",
    `/admin/orders/${orderId}/lines`,
    {
      productEntryId: await makeEntry(),
      title: "Restoration",
      unitPriceCents: 25000,
      kind: "SERVICE",
      ...body,
    },
    headers,
  );

const removeLine = (orderId: string, lineId: string, headers = H()) =>
  send("DELETE", `/admin/orders/${orderId}/lines/${lineId}`, undefined, headers);

const lineNamed = async (orderId: string, title: string) =>
  (await prisma.orderLine.findFirstOrThrow({ where: { orderId, title } })).id;

/** The change-record fields written for this order, newest record last. */
async function changeFields(orderId: string) {
  const records = await prisma.changeRecord.findMany({
    where: { targetType: "order", targetId: orderId },
    orderBy: { occurredAt: "asc" },
    include: { fields: true },
  });
  return records[records.length - 1]?.fields ?? [];
}

// --- GET /admin/orders/{id}/edit-policy -------------------------------------

describe("GET /admin/orders/{id}/edit-policy — what this order still allows", () => {
  it("answers an editable order with every permission open", async () => {
    const order = await makeOrder();
    const res = await policyOf(order.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().policy).toMatchObject({
      mayEditLines: true,
      mayEditAddress: true,
    });
    expect(res.json().policy.refusedBecause ?? null).toBeNull();
  });

  it("404s an order that does not exist — a status this route DOES declare", async () => {
    // Worth asserting precisely because the sibling `GET /payment-links` on
    // this same router declares no 404 and answers an empty list instead. The
    // two are different deliberate choices, and neither is the router's
    // default.
    expectError(await policyOf("no-such-order"), 404);
  });

  it("401s with no cookie and with a garbage token; 403s an admin with neither right", async () => {
    const order = await makeOrder();
    expectError(await send("GET", `/admin/orders/${order.id}/edit-policy`), 401);
    expectError(await policyOf(order.id, GARBAGE), 401);
    const nobody = await asAdminWithCapability(app, ["settings:manage"]);
    expectError(await policyOf(order.id, { cookie: nobody.cookie }), 403);
  });

  it("🔴 the desk may be TOLD an order is editable and may not edit it", async () => {
    // The gap is the property, and a test of either half alone cannot see it.
    // `order_desk:manage` is MANAGE over `order_desk` plus read-only `orders`,
    // so the desk operator reads this policy for any order and is refused by
    // all three writes — which is the whole point of the read-only grant, and
    // the thing that silently stops being true if `orders` is ever moved out of
    // `readOnlyResources` into `resources`. That move is a silent privilege
    // escalation today — it leaves the M39 pass, all 146 registry tests and all
    // 1903 unit tests green (#1054). This scenario reddens it for this one
    // alias; #1054 asks for the general guard over all five.
    //
    // Asserted with ONE actor across all four routes, because four separate
    // actors would prove four unrelated facts.
    const order = await makeOrder();
    const lineId = await lineNamed(order.id, "Bag");
    const asDesk = { cookie: deskCookie };

    expect((await policyOf(order.id, asDesk)).statusCode).toBe(200);
    expectError(await putAddress(order.id, { address: ADDRESS }, asDesk), 403);
    expectError(await addLine(order.id, {}, asDesk), 403);
    expectError(await removeLine(order.id, lineId, asDesk), 403);
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(2);
  });
});

// --- PUT /admin/orders/{id}/address -----------------------------------------

describe("PUT /admin/orders/{id}/address — correcting where an order is going", () => {
  it("🔴 stores the address, and records that it changed without recording what to", async () => {
    // The privacy property has been asserted before, but only about a direct
    // `setOrderAddress()` call carrying `{ line1, city, country }` — field
    // names the snapshot schema does not have. This is the same property
    // through the endpoint, with a body the schema accepts, and with the
    // round-trip that proves the address actually landed.
    //
    // Both halves are needed and neither implies the other: "the change record
    // holds no address" is trivially true of a write that stored nothing.
    const order = await makeOrder();
    const res = await putAddress(order.id, { address: ADDRESS });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.shipTo, "the address did not land on the order").toMatchObject(ADDRESS);

    const fields = await changeFields(order.id);
    const shipTo = fields.find((f) => f.field === "shipTo");
    expect(shipTo, "an address correction recorded nothing").toBeDefined();
    expect(
      { from: shipTo!.oldValue, to: shipTo!.newValue },
      "shipTo is tracked as `changed`, never as values — an Order survives an erasure",
    ).toEqual({ from: null, to: null });

    const recorded = JSON.stringify(
      await prisma.changeRecord.findMany({
        where: { targetType: "order", targetId: order.id },
        include: { fields: true },
      }),
    );
    expect(recorded).not.toContain("Sentinel Street");
    expect(recorded).not.toContain("Sentinelville");
  });

  it("🔴 400s a body with no address and one with an unknown field — statuses this route does not declare", async () => {
    // The route declares 200, 401, 403, 404 and 409. The second case is the
    // one the existing direct-call scenario would have caught had it gone
    // through here: `{ line1, city, country }` are not the snapshot's field
    // names, and the endpoint refuses them.
    const order = await makeOrder();
    expectError(await putAddress(order.id, {}), 400, "REQUEST_VALIDATION");
    expectError(
      await putAddress(order.id, { address: { line1: "12 Sentinel Street", country: "IT" } }),
      400,
      "REQUEST_VALIDATION",
    );
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).shipTo).toBeNull();
  });

  it("409s once the courier has it, and leaves the address where it was", async () => {
    const order = await makeOrder();
    await putAddress(order.id, { address: ADDRESS });
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "shipped", paymentStatus: "PAID", paidCents: 100000 },
    });

    const res = await putAddress(order.id, {
      address: { ...ADDRESS, address1: "99 Somewhere Else" },
    });
    expect(res.statusCode).toBe(409);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).shipTo,
    ).toMatchObject({ address1: "12 Sentinel Street" });
  });

  it("404s an unknown order; 401 with no cookie and with a garbage token", async () => {
    expectError(await putAddress("no-such-order", { address: ADDRESS }), 404);
    const order = await makeOrder();
    expectError(await send("PUT", `/admin/orders/${order.id}/address`, { address: ADDRESS }), 401);
    expectError(await putAddress(order.id, { address: ADDRESS }, GARBAGE), 401);
  });
});

// --- POST /admin/orders/{id}/lines ------------------------------------------

describe("POST /admin/orders/{id}/lines — adding a line to a placed order", () => {
  it("🔴 400s a body with no title and one with an undeclared property — statuses this route does not declare", async () => {
    // Declares 201, 401, 403, 404, 409, 422. The 422 is the business refusal;
    // this is the schema one, and they are not the same status for the same
    // caller mistake.
    const order = await makeOrder();
    const entry = await makeEntry();
    expectError(
      await send(
        "POST",
        `/admin/orders/${order.id}/lines`,
        { productEntryId: entry, unitPriceCents: 25000, kind: "SERVICE" },
        H(),
      ),
      400,
      "REQUEST_VALIDATION",
    );
    expectError(await addLine(order.id, { discountCents: 500 }), 400, "REQUEST_VALIDATION");
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(2);
  });

  it("🔴 a price of the operator's own takes the desk's pricing right; the catalogue's does not (#348)", async () => {
    // The catalogue asks 5000 for every piece here.
    const editor = await asAdminWithCapability(app, ["orders:manage"]);
    const order = await makeOrder();
    const lines = () => prisma.orderLine.count({ where: { orderId: order.id } });
    for (const unitPriceCents of [1, 4999, 5001]) {
      const refused = await addLine(order.id, { unitPriceCents }, { cookie: editor.cookie });
      expect(expectError(refused, 403).key).toBe("order_desk.pricing_not_permitted");
    }
    expect(await lines()).toBe(2);

    const asked = await addLine(order.id, { unitPriceCents: 5000 }, { cookie: editor.cookie });
    expect(asked.statusCode, asked.body).toBe(201);

    const pricer = await asAdminWithCapability(app, ["orders:manage", "order_discounts:manage"]);
    const agreed = await addLine(order.id, { unitPriceCents: 1 }, { cookie: pricer.cookie });
    expect(agreed.statusCode, agreed.body).toBe(201);
    expect(await lines()).toBe(4);
    // Both prices are on record, so "what was given away" can be answered.
    const rows = await prisma.auditLog.findMany({
      where: { targetId: order.id, action: "order.edited" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((row) => row.metadata)).toMatchObject([
      { unitPriceCents: 5000, cataloguePriceCents: 5000 },
      { unitPriceCents: 1, cataloguePriceCents: 5000 },
    ]);
  });

  it("404s an unknown order; 401 with no cookie and with a garbage token", async () => {
    expectError(await addLine("no-such-order"), 404);
    const order = await makeOrder();
    const entry = await makeEntry();
    expectError(
      await send("POST", `/admin/orders/${order.id}/lines`, {
        productEntryId: entry,
        title: "Restoration",
        unitPriceCents: 25000,
        kind: "SERVICE",
      }),
      401,
    );
    expectError(await addLine(order.id, {}, GARBAGE), 401);
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(2);
  });
});

// --- DELETE /admin/orders/{id}/lines/{lineId} -------------------------------

describe("DELETE /admin/orders/{id}/lines/{lineId} — removing a line", () => {
  it("🔴 404s a line that belongs to another order, and leaves it on that order", async () => {
    // The 404 is half the claim. A handler that deleted by lineId alone and
    // only afterwards noticed the order did not match would answer exactly this
    // 404 and have already removed a line from a SETTLED order — changing what
    // a customer is recorded as having bought, with the audit saying the
    // removal was refused.
    //
    // This is the ownership scenario for the bundle. There is no customer-
    // facing owner on the surface, so the boundary is order to order.
    const mine = await makeOrder();
    const theirs = await makeOrder({ email: "other@example.test" });
    const theirLine = await lineNamed(theirs.id, "Bag");

    expectError(await removeLine(mine.id, theirLine), 404);
    expect(
      await prisma.orderLine.findUnique({ where: { id: theirLine } }),
      "the line was removed from the other order anyway",
    ).not.toBeNull();
    expect(await prisma.orderLine.count({ where: { orderId: theirs.id } })).toBe(2);
  });

  it("404s a line that does not exist, and a second removal of the same line", async () => {
    const order = await makeOrder();
    const lineId = await lineNamed(order.id, "Strap");
    expectError(await removeLine(order.id, "no-such-line"), 404);
    expect((await removeLine(order.id, lineId)).statusCode).toBe(200);
    expectError(await removeLine(order.id, lineId), 404);
  });

  it("401s with no cookie and with a garbage token, and removes nothing", async () => {
    const order = await makeOrder();
    const lineId = await lineNamed(order.id, "Bag");
    expectError(await send("DELETE", `/admin/orders/${order.id}/lines/${lineId}`), 401);
    expectError(await removeLine(order.id, lineId, GARBAGE), 401);
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(2);
  });
});

// --- #1052: the by-id surface is not narrowed ------------------------------

describe("all five — an order belonging to another organisation (#1052)", () => {
  /**
   * 🔴 #1052 is `priority::high` and confirmed at runtime: the admin order LIST
   * is narrowed by `request.adminUser.organization.id`, and every by-id handler
   * resolves through `findOrderById(request.params.id)` with no organisation
   * clause. Lane 5 measured `GET /admin/orders/{id}`, `/close` and `/reopen`
   * and called their four endpoints a floor.
   *
   * This is the rest of that floor, and it is the half that WRITES.
   * `loadEditableOrder` — named in the issue — is what all four of this
   * bundle's endpoints resolve through, so the question here is not whether a
   * foreign operator can see the order. It is whether they can change what a
   * customer of another organisation is recorded as having bought, and what
   * that organisation is recorded as owing them.
   *
   * These scenarios asserted the behaviour as it WAS. #1052 is fixed: every
   * by-id handler resolves through `findOrderInOrganization` now, and each of
   * them answers 404. The write-side assertions are kept and inverted rather
   * than deleted — "the parcel did not move", "the total did not change", "the
   * line is still there" — because a 404 alone would also be produced by a
   * handler that refused everything, and the rows are what say the refusal
   * happened before the write rather than after it.
   */
  async function foreignOrder() {
    const org = await prisma.organization.create({
      data: { key: `other-${(nextSlug += 1)}`, name: "Another shop" },
    });
    return makeOrder({ organizationId: org.id, email: "theirbuyer@example.test" });
  }

  it("refuses to read another organisation's edit policy (#1052)", async () => {
    const theirs = await foreignOrder();
    expect((await policyOf(theirs.id)).statusCode).toBe(404);
  });

  it("refuses to rewrite another organisation's delivery address (#1052)", async () => {
    const theirs = await foreignOrder();
    const before = await prisma.order.findUniqueOrThrow({ where: { id: theirs.id } });
    expect((await putAddress(theirs.id, { address: ADDRESS })).statusCode).toBe(404);

    // The status is the smaller half. This is the write NOT landing on a row
    // that belongs to somebody else's shop.
    const row = await prisma.order.findUniqueOrThrow({ where: { id: theirs.id } });
    expect(row.shipTo, "a foreign operator moved their parcel").toEqual(before.shipTo);
  });

  it("refuses to add a line to another organisation's order (#1052)", async () => {
    const theirs = await foreignOrder();
    const before = await prisma.order.findUniqueOrThrow({
      where: { id: theirs.id },
      include: { lines: true },
    });
    expect((await addLine(theirs.id)).statusCode).toBe(404);

    const after = await prisma.order.findUniqueOrThrow({
      where: { id: theirs.id },
      include: { lines: true },
    });
    expect(after.lines).toHaveLength(before.lines.length);
    expect(
      [before.totalCents, after.totalCents],
      "a foreign operator changed what this shop's customer is recorded as owing",
    ).toEqual([100000, 100000]);
  });

  it("refuses to remove a line from another organisation's order (#1052)", async () => {
    const theirs = await foreignOrder();
    const lineId = await lineNamed(theirs.id, "Bag");
    expect((await removeLine(theirs.id, lineId)).statusCode).toBe(404);
    expect(await prisma.orderLine.findUnique({ where: { id: lineId } })).not.toBeNull();
  });

  it("refuses to move another organisation's order through its WORKFLOW (#1052)", async () => {
    // `PATCH /admin/orders/{id}/status` was the one endpoint in this family
    // still unmeasured, and it is the most consequential of the seven: a status
    // transition is not a field edit. It runs the workflow's effects — the
    // customer notification, the stock commitment, the event the shop's own
    // reporting reads — against a shop whose operator did not ask for any of it.
    //
    // It used to resolve through the same unnarrowed `findOrderById` as the
    // rest; `advanceOrderStatus` now takes the caller's reach and refuses
    // before the workflow is consulted at all.
    const theirs = await foreignOrder();
    const before = await prisma.order.findUniqueOrThrow({ where: { id: theirs.id } });

    const res = await send("PATCH", `/admin/orders/${theirs.id}/status`, { status: "paid" }, H());
    expect(res.statusCode).toBe(404);

    // The status is the smaller half here too — what matters is that none of
    // the transition's effects ran.
    const after = await prisma.order.findUniqueOrThrow({
      where: { id: theirs.id },
      include: { events: true },
    });
    expect(after.stateKey, "the workflow moved").toBe(before.stateKey);
    expect(
      after.events.map((e) => e.type),
      "a foreign operator wrote an event into this shop's order history",
    ).not.toContain("paid");

    // And the other direction, without which a handler that refused every
    // transition would satisfy everything above.
    //
    // 🔴 This used to move an order to `paid`, and it passed — because the
    // handler acted as the system (#930), and `settle_payment` is seeded
    // `allowAdmin: false` precisely so that "an admin does not declare an order
    // paid by hand". The control leg was exercising the defect it was meant to
    // rule out. It now makes a move an admin is actually allowed to make.
    const mine = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    expect(
      (await send("PATCH", `/admin/orders/${mine.id}/status`, { status: "handed_to_courier" }, H()))
        .statusCode,
    ).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: mine.id } })).stateKey).toBe(
      "handed_to_courier",
    );
  });

  it("the contrast: the same operator is refused by the ORDER-TO-ORDER boundary", async () => {
    // Worth keeping next to the five above, because it says the two boundaries
    // are separate checks rather than one check doing double duty. The
    // cross-ORDER guard on the line removal answers 404 for a line that is not
    // on this order even when both orders are the caller's own reach — so the
    // cross-ORGANISATION narrowing added for #1052 did not subsume it, and
    // removing either one would still fail a scenario here.
    const mine = await makeOrder();
    const theirs = await foreignOrder();
    const theirLine = await lineNamed(theirs.id, "Bag");

    expectError(await removeLine(mine.id, theirLine), 404);
    expect(await prisma.orderLine.findUnique({ where: { id: theirLine } })).not.toBeNull();
  });
});

// --- another organisation's product (#1115) ---------------------------------

describe("POST /admin/orders/{id}/lines — another organisation's product (#1115)", () => {
  it("🔴 refuses B's product on A's order before writing the line or touching B's stock", async () => {
    // `addLineToOrder` read NOTHING about the product: it wrote the body's id as
    // given and then `markProductSold` on it, so an id alone sold another
    // organisation's piece. Refused now as the desk refuses an unknown piece.
    const tag = Math.random().toString(36).slice(2, 8);
    const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
    const order = await makeOrder({ organizationId: a.id });
    const ours = await makeEntry();
    const theirs = await makeEntry();
    await prisma.entry.update({ where: { id: ours }, data: { organizationId: a.id } });
    await prisma.entry.update({ where: { id: theirs }, data: { organizationId: b.id } });
    const operator = await asOperatorIn(app, a, ["orders:manage"]);
    const lines = () => prisma.orderLine.count({ where: { orderId: order.id } });
    const before = await lines();

    const refused = await addLine(
      order.id,
      { productEntryId: theirs, kind: "PHYSICAL" },
      operator.headers,
    );
    expectError(refused, 422);
    expect(await lines()).toBe(before);
    const theirRow = await prisma.entry.findUniqueOrThrow({ where: { id: theirs } });
    expect((theirRow.data as { availability?: string }).availability).toBe("in_stock");

    const mine = await addLine(
      order.id,
      { productEntryId: ours, unitPriceCents: 5000 },
      operator.headers,
    );
    expect([mine.statusCode, mine.body]).toEqual([201, mine.body]);
  });
});

describe("an order in a currency of large minor amounts (#368)", () => {
  const large = 1_500_000_000;
  const bigOrder = () =>
    makeOrder({
      subtotalCents: large,
      totalCents: large,
      netCents: large,
      lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: large }],
    });
  const aLine = async (unitPriceCents: number, quantity = 1) => ({
    productEntryId: await makeEntry(),
    title: "Added",
    kind: "SERVICE",
    unitPriceCents,
    quantity,
  });

  it("🔴 takes a payment and a line over 100,000,000, and writes both", async () => {
    const order = await bigOrder();
    const paid = await send(
      "POST",
      `/admin/orders/${order.id}/payments`,
      { amountCents: 1_200_000_000, method: "bank_transfer" },
      H(),
    );
    expect(paid.statusCode, paid.body.slice(0, 300)).toBe(201);
    const ledger = await prisma.paymentTransaction.findFirstOrThrow({
      where: { relatedId: order.id },
    });
    expect(ledger.amountMinor).toBe(1_200_000_000);
    const added = await send(
      "POST",
      `/admin/orders/${order.id}/lines`,
      await aLine(400_000_000),
      H(),
    );
    expect(added.statusCode, added.body.slice(0, 300)).toBeLessThan(300);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after).toMatchObject({ totalCents: 1_900_000_000, paidCents: 1_200_000_000 });
  });

  it("🔴 refuses a line whose sum the columns cannot hold with a 422, and keeps nothing of it", async () => {
    // Written without frozen rules, so its money is recomputed by the other path.
    const order = await bigOrder();
    expect(order.rulesSnapshot).toBeNull();
    for (const line of [await aLine(700_000_000), await aLine(2_000_000_000, 10_000)]) {
      const res = await send("POST", `/admin/orders/${order.id}/lines`, line, H());
      expect(expectError(res, 422).key).toBe("money.amount_too_large");
    }
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(1);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.totalCents).toBe(large);
  });

  it("refuses at the schema what no column holds", async () => {
    const order = await bigOrder();
    const url = `/admin/orders/${order.id}`;
    const over = 2_147_483_648;
    const payment = { amountCents: over, method: "bank_transfer" };
    expectError(await send("POST", `${url}/payments`, payment, H()), 400, "REQUEST_VALIDATION");
    expectError(await send("POST", `${url}/lines`, await aLine(over), H()), 400);
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });
});
