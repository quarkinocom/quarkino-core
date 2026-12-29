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
const { asAdminWithCapability, giveSystemRole } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * Paying an order somebody else built (T30.88) — four endpoints.
 *
 * ## Read this before adding to the file
 *
 * `test/integration/order-payments.test.ts` is 24 scenarios deep and it is
 * NOT a sweep — it is a per-criterion pass over M39 T39.5, and it already
 * carries almost every money property in this bundle's acceptance criteria:
 *
 * | AC | where it already lives |
 * | -- | ---------------------- |
 * | 1 — hash only, token returned once | `AC8 — only a HASH is stored…`, which also pins the list's exact 8 keys |
 * | 2 — every payer refusal is the same refusal | `AC5/AC7 — a wrong token and an expired one are indistinguishable` |
 * | 3 — a link-paid order settles like a storefront one | `AC1 — a recorded payment settles through the same transition a webhook drives` |
 * | 4 — the amount binding, per amount-changing path | `AC1/AC2 — every amount-changing path invalidates the link, per path` |
 * | 5 — idempotent, refuses more than owed | `AC2 — the same record submitted twice settles once`, `AC3 — more than is owed is refused` |
 * | 6 — the desk role does not hold the payments capability | `AC6/AC9 — it needs its own capability, which the desk role does not hold` |
 * | 7 — `paidCents` derived; reconciliation reports drift | `AC2/AC10 — paidCents is DERIVED…`, `AC5 — the reconciliation reports drift…` |
 * | 8 — no card data on any path | `AC10 — no card data is accepted, transmitted or stored on any path here` |
 *
 * So this file does NOT re-assert them. Two tests of one rule disagree the day
 * the rule changes, and the first draft of this file re-asserted five of the
 * eight — one of them (idempotency) more weakly than the test it duplicated,
 * with `expect([200, 201, 409]).toContain(status)` against an existing
 * assertion that pins 201, the transaction id and a count of one.
 *
 * ## What is left, which is what is here
 *
 * The existing file tests the money. It contains **no 401 at all** — not one,
 * across four endpoints that mint bearer credentials and move money — no
 * cross-order ownership case, no status-class check, and nothing that
 * enumerates the link states against each other. That is this bundle.
 */

let app: FastifyInstance;
let adminCookie: string;
let ordersOnlyCookie: string;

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
  const admin = await prisma.user.create({ data: { email: "desk@example.test", role: "ADMIN" } });
  await giveSystemRole(admin.id, "super_admin");
  adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  ordersOnlyCookie = (await asAdminWithCapability(app, ["orders:manage"])).cookie;
});

const H = () => ({ cookie: adminCookie });
const GARBAGE = { cookie: "access_token=not.a.jwt" };

function send(method: string, url: string, payload?: unknown, headers?: Record<string, string>) {
  return app.inject({
    method: method as "POST",
    url,
    ...(headers ? { headers } : {}),
    ...(payload === undefined ? {} : { payload }),
  } as never);
}

function makeOrder(overrides: Record<string, unknown> = {}) {
  return createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 120000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 120000,
    netCents: 98361,
    vatCents: 21639,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 120000 }],
    ...overrides,
  });
}

const mint = (orderId: string, body: Record<string, unknown> = {}, headers = H()) =>
  send("POST", `/admin/orders/${orderId}/payment-links`, body, headers);

const listLinks = (orderId: string, headers = H()) =>
  send("GET", `/admin/orders/${orderId}/payment-links`, undefined, headers);

const revoke = (orderId: string, linkId: string, headers = H()) =>
  send("DELETE", `/admin/orders/${orderId}/payment-links/${linkId}`, undefined, headers);

const statusOf = async (orderId: string, linkId: string): Promise<string> => {
  const res = await listLinks(orderId);
  expect(res.statusCode).toBe(200);
  const row = res.json().links.find((link: { id: string }) => link.id === linkId);
  expect(row, `link ${linkId} vanished from the list`).toBeDefined();
  return row.status;
};

// --- POST /admin/orders/{id}/payment-links ----------------------------------

describe("POST /admin/orders/{id}/payment-links — minting a link the customer pays through", () => {
  it("🔴 400s a supplied amount and a ttl of zero — statuses this route does not declare", async () => {
    // The amount is bound at mint FROM the order and is not the caller's to
    // supply. A body property the route accepted and ignored would be a link
    // minted for an amount nobody chose — so the closed schema is the control,
    // and the status it answers with is undeclared (#994). The route declares
    // 201, 401, 403, 404.
    const order = await makeOrder();
    expectError(await mint(order.id, { amountCents: 1 }), 400, "REQUEST_VALIDATION");
    expectError(await mint(order.id, { ttlHours: 0 }), 400, "REQUEST_VALIDATION");
  });

  it("🔴 answers the address to send, once the shop has said where its page is (#348)", async () => {
    const order = await makeOrder();
    const bare = await mint(order.id);
    expect(bare.statusCode, bare.body).toBe(201);
    expect(bare.json().link.url).toBeNull();

    await prisma.setting.createMany({
      data: [
        {
          key: "storefront_url",
          group: "seo",
          label: "s",
          type: "URL",
          value: "https://shop.example",
        },
        {
          key: "payment_link_path",
          group: "seo",
          label: "p",
          type: "TEXT",
          value: "/pay/{token}",
        },
      ],
    });
    const { link } = (await mint(order.id)).json();
    expect(link.url).toBe(`https://shop.example/pay/${link.token}`);
    // As the token, it is in no later answer.
    expect((await listLinks(order.id)).body).not.toContain(link.token);
  });

  it("🔴 409s an order that is paid or has ended, and leaves its live link alone (#348)", async () => {
    const paid = await makeOrder();
    const { id } = (await mint(paid.id)).json().link;
    await prisma.order.update({
      where: { id: paid.id },
      data: { stateKey: "paid", paymentStatus: "PAID", paidCents: 120000 },
    });
    const refused = await mint(paid.id, { replaceExisting: true });
    expect(expectError(refused, 409).key).toBe("checkout.order_not_payable");

    const ended = await makeOrder();
    await prisma.order.update({ where: { id: ended.id }, data: { stateKey: "cancelled" } });
    const over = await mint(ended.id);
    expect(expectError(over, 409).key).toBe("order_payment.order_ended");
    // The state's key is a client's to name, not a word of the sentence (#358).
    expect(over.json().error.message).not.toContain("cancelled");
    expect(over.json().error.details).toEqual({ status: "cancelled" });

    const links = await prisma.paymentLink.findMany();
    expect(links.map((link) => [link.id, link.revokedAt])).toEqual([[id, null]]);
  });

  it("404s an order that does not exist, and mints nothing", async () => {
    expectError(await mint("no-such-order"), 404);
    expect(await prisma.paymentLink.count()).toBe(0);
  });

  it("401s with no cookie and with a garbage token; 403s an orders-only admin", async () => {
    const order = await makeOrder();
    expectError(await send("POST", `/admin/orders/${order.id}/payment-links`, {}), 401);
    expectError(await mint(order.id, {}, GARBAGE), 401);
    expectError(await mint(order.id, {}, { cookie: ordersOnlyCookie }), 403);
    // A refusal that had already minted would be the same refusal.
    expect(await prisma.paymentLink.count()).toBe(0);
  });
});

// --- GET /admin/orders/{id}/payment-links -----------------------------------

describe("GET /admin/orders/{id}/payment-links — what the operator may see", () => {
  it("🔴 tells the four states apart, which is the operator's half of the enumeration rule", async () => {
    // The PAYER is told one thing for every refusal — `POST /checkout/pay-link`
    // carries that, deliberately, so 404-for-missing and 410-for-expired cannot
    // be used to learn which orders exist. The OPERATOR is the complement: they
    // have to mint the replacement, so they are told exactly which it is.
    //
    // The existing coverage asserts `amount_changed` on a link, singly. All
    // four in ONE order is the part that is new: a status computed from the
    // wrong link, or a branch that falls through to "live", shows up here as a
    // duplicate value and cannot show up at all in four separate orders.
    const order = await makeOrder();
    const live = (await mint(order.id)).json().link.id;
    const expired = (await mint(order.id)).json().link.id;
    const revoked = (await mint(order.id)).json().link.id;
    const moved = (await mint(order.id)).json().link.id;

    await prisma.paymentLink.update({
      where: { id: expired },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect((await revoke(order.id, revoked)).statusCode).toBe(200);
    await prisma.paymentLink.update({ where: { id: moved }, data: { amountCents: 999 } });

    expect({
      live: await statusOf(order.id, live),
      expired: await statusOf(order.id, expired),
      revoked: await statusOf(order.id, revoked),
      moved: await statusOf(order.id, moved),
    }).toEqual({
      live: "live",
      expired: "expired",
      revoked: "revoked",
      moved: "amount_changed",
    });
  });

  it("🔴 an amount change leaves the link ROW untouched — the refusal is a comparison, not a write", async () => {
    // The existing per-path test already proves the binding is evaluated at
    // USE: two of its four paths are bare `prisma.order.update` calls, so
    // nothing could have called an invalidation, and the link is refused
    // anyway. That settles the design question and this file does not re-open
    // it.
    //
    // What it does not assert is the other half — that the link row is
    // UNCHANGED. That is what says why the link is refused, and it is what
    // would quietly stop being true if someone later "fixed" this by writing
    // `revokedAt` from an amount-change hook: every existing assertion here
    // would stay green, and a revoked-at-read link could no longer be
    // distinguished from one an operator revoked on purpose.
    const order = await makeOrder();
    const linkId = (await mint(order.id)).json().link.id;
    expect(await statusOf(order.id, linkId)).toBe("live");

    await prisma.order.update({ where: { id: order.id }, data: { totalCents: 130000 } });

    expect(await statusOf(order.id, linkId)).toBe("amount_changed");
    const row = await prisma.paymentLink.findUniqueOrThrow({ where: { id: linkId } });
    expect(
      { revokedAt: row.revokedAt, amountCents: row.amountCents },
      "the amount change wrote to the link instead of being compared against it",
    ).toEqual({ revokedAt: null, amountCents: 120000 });
  });

  it("pins the cache directive, which is set here and nowhere global", async () => {
    // There is no `no-store` anywhere under src/plugins — this header is one
    // line in one handler. The sibling DELETE returns the SAME list payload
    // from the same `listPaymentLinks` and sets nothing; both are harmless
    // today because the payload carries nothing payable, which is exactly why
    // the protection should be a property under test rather than a line
    // somebody remembers.
    const order = await makeOrder();
    await mint(order.id);
    const res = await listLinks(order.id);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });

  it("answers an order that does not exist exactly as it answers another organisation's (#1110)", async () => {
    // This used to be `200 {"links":[]}` for any id, pinned so that the answer
    // never confirmed which order ids exist. The property is kept and the means
    // changed: the handler now resolves the order in the caller's organisation,
    // so an unknown id and ANOTHER organisation's order get the same 404, and
    // the only orders whose existence it confirms are ones `GET
    // /admin/orders/{id}` already shows this operator. The empty list was the
    // leak it was meant to prevent — for an order with links, they were B's.
    const order = await makeOrder();
    const empty = await listLinks(order.id);
    expect([empty.statusCode, empty.json()]).toEqual([200, { links: [] }]);
    expectError(await listLinks("no-such-order"), 404);
  });

  it("401s with no cookie and with a garbage token; 403s an admin with neither right", async () => {
    const order = await makeOrder();
    expectError(await send("GET", `/admin/orders/${order.id}/payment-links`), 401);
    expectError(await listLinks(order.id, GARBAGE), 401);
    const nobody = await asAdminWithCapability(app, ["settings:manage"]);
    expectError(await listLinks(order.id, { cookie: nobody.cookie }), 403);
  });

  it("🔴 reading the links is `orders.view`, which minting and revoking are not", async () => {
    // Three rights across four endpoints of one resource, and this is the
    // widest: anyone who may look at an order may see which links exist, for
    // how much, and whether each still works. That is the deliberate design —
    // the operator who answers the phone is not always the one who minted the
    // link — and it is safe only because the list carries nothing payable.
    //
    // Asserted as an asymmetry rather than as two separate 403s, because the
    // property is the GAP between them: an `orders:manage` actor reads, and the
    // same actor cannot mint or revoke.
    const order = await makeOrder();
    const linkId = (await mint(order.id)).json().link.id;
    const asOrders = { cookie: ordersOnlyCookie };

    expect((await listLinks(order.id, asOrders)).statusCode).toBe(200);
    expectError(await mint(order.id, {}, asOrders), 403);
    expectError(await revoke(order.id, linkId, asOrders), 403);
  });
});

// --- DELETE /admin/orders/{id}/payment-links/{linkId} ------------------------

describe("DELETE /admin/orders/{id}/payment-links/{linkId} — revoking a link", () => {
  it("revokes it, and the list says so", async () => {
    const order = await makeOrder();
    const linkId = (await mint(order.id)).json().link.id;
    const res = await revoke(order.id, linkId);
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    expect(
      (await prisma.paymentLink.findUniqueOrThrow({ where: { id: linkId } })).revokedAt,
    ).not.toBeNull();
    expect(await statusOf(order.id, linkId)).toBe("revoked");
  });

  it("404s a second revoke, rather than reporting success twice", async () => {
    // An idempotent revoke would be a defensible design; it is not this one.
    // A 200 on the second call would mean the operator cannot tell "I revoked
    // it" from "somebody else already did" — on the one action here a customer
    // notices immediately.
    const order = await makeOrder();
    const linkId = (await mint(order.id)).json().link.id;
    expect((await revoke(order.id, linkId)).statusCode).toBe(200);
    expectError(await revoke(order.id, linkId), 404);
  });

  it("🔴 404s a link that belongs to another order, and leaves it live", async () => {
    // The 404 is half the claim. A handler that revoked by linkId alone and
    // only afterwards noticed the order did not match would answer exactly this
    // 404 and have already killed a live link — a customer's payment page going
    // dead because an operator mistyped an order id, with the audit trail
    // saying the revoke was refused.
    //
    // There is no customer-facing owner on this surface, so the boundary that
    // matters is order to order rather than user to user.
    const mine = await makeOrder();
    const theirs = await makeOrder({ email: "other@example.test" });
    const theirLink = (await mint(theirs.id)).json().link.id;

    expectError(await revoke(mine.id, theirLink), 404);
    expect(await statusOf(theirs.id, theirLink)).toBe("live");
  });

  it("404s an unknown link; 401 with no cookie and with a garbage token; 403 orders-only", async () => {
    const order = await makeOrder();
    const linkId = (await mint(order.id)).json().link.id;
    expectError(await revoke(order.id, "no-such-link"), 404);
    expectError(await send("DELETE", `/admin/orders/${order.id}/payment-links/${linkId}`), 401);
    expectError(await revoke(order.id, linkId, GARBAGE), 401);
    expectError(await revoke(order.id, linkId, { cookie: ordersOnlyCookie }), 403);
    expect(await statusOf(order.id, linkId)).toBe("live");
  });
});

// --- POST /admin/orders/{id}/payments ---------------------------------------

const record = (orderId: string, body: Record<string, unknown>, headers = H()) =>
  send("POST", `/admin/orders/${orderId}/payments`, body, headers);

const CASH = { amountCents: 120000, method: "bank_transfer" };

describe("POST /admin/orders/{id}/payments — money that arrived somewhere else", () => {
  it("🔴 400s a body with no amount and one with no method — statuses this route does not declare", async () => {
    // The card-data case belongs to the same closed schema and is already
    // asserted by `AC10 — no card data is accepted…`, which also proves nothing
    // reached storage. These two are the rest of the required set, and the
    // status is undeclared: the route declares 201, 401, 403, 404, 409, 422.
    const order = await makeOrder();
    expectError(await record(order.id, { method: "cash" }), 400, "REQUEST_VALIDATION");
    expectError(await record(order.id, { amountCents: 1000 }), 400, "REQUEST_VALIDATION");
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("🔴 paidCents is derived BY THIS ENDPOINT, not merely by the recompute function", async () => {
    // The existing `AC2/AC10 — paidCents is DERIVED` writes a lie and then
    // calls `recomputePaidCents(orderId)` directly. That proves the derivation
    // function is correct. It does not prove this endpoint USES it — a handler
    // doing `paidCents: { increment: amountCents }` leaves that test green,
    // because the function it calls is never the function under test.
    //
    // So this one writes the lie and then drives the ENDPOINT, and the figure
    // it asserts is the one the endpoint wrote.
    const order = await makeOrder();
    expect((await record(order.id, { amountCents: 40000, method: "cash" })).statusCode).toBe(201);

    // The lie is written DOWNWARD, and that detail is load-bearing. `owed` is
    // computed from this very column, so an upward lie makes the order look
    // over-paid and the next payment is refused 422 before anything recomputes
    // — the first draft of this scenario did exactly that and learned nothing.
    // Downward, the endpoint accepts the payment, and what it then writes is
    // the answer: 50000 if derived from the two transactions, 10000 if
    // incremented from the column.
    await prisma.order.update({ where: { id: order.id }, data: { paidCents: 0 } });
    const second = await record(order.id, { amountCents: 10000, method: "cash" });
    expect([second.statusCode, second.body]).toEqual([201, second.body]);

    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paidCents,
      "paidCents was incremented from the column rather than derived from the transactions",
    ).toBe(50000);
  });

  it("404s an unknown order; 401 with no cookie and with a garbage token", async () => {
    // The 403 for an operator holding the whole desk is already asserted by
    // `AC6/AC9 — it needs its own capability, which the desk role does not
    // hold`, against a role built with `order_desk:manage`. The 401s are not
    // asserted anywhere: the existing file has no 401 in it at all.
    expectError(await record("no-such-order", CASH), 404);
    const order = await makeOrder();
    expectError(await send("POST", `/admin/orders/${order.id}/payments`, CASH), 401);
    expectError(await record(order.id, CASH, GARBAGE), 401);
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });
});

// --- another organisation's order (#1110) -----------------------------------
//
// The by-id money routes one segment below `/admin/orders/{id}` read the order
// by id alone after #850 and #1052 narrowed the order's own handlers. An
// operator in A was told B's order did not exist, and then minted a live link
// on it and recorded a payment that moved it to PARTIALLY_PAID. Each scenario
// asserts the 404 AND that B's rows did not move — a 404 thrown after the write
// would pass the first half — and drives A's own order as the control, because
// a route that refuses everybody would pass both.

const { asOperatorIn } = await import("../../helpers/actors.js");

async function twoOrganizations() {
  const tag = Math.random().toString(36).slice(2, 8);
  const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
  const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
  return {
    a,
    ours: await makeOrder({ organizationId: a.id }),
    theirs: await makeOrder({ organizationId: b.id }),
  };
}

/** A live link on an order, written directly — B's, which A must not see or touch. */
const liveLink = (orderId: string) =>
  prisma.paymentLink.create({
    data: {
      orderId,
      tokenHash: `hash-${Math.random().toString(36).slice(2)}`,
      amountCents: 120000,
      expiresAt: new Date(Date.now() + 3_600_000),
      createdBy: "someone-in-b",
    },
  });

describe("POST /admin/orders/{id}/payment-links — another organisation's order (#1110)", () => {
  it("🔴 404s B's order, mints nothing and — with replaceExisting — revokes nothing", async () => {
    const { a, ours, theirs } = await twoOrganizations();
    const theirLink = await liveLink(theirs.id);
    const operator = await asOperatorIn(app, a, ["order_desk:manage", "orders:manage"]);

    expectError(await mint(theirs.id, {}, operator.headers), 404);
    // `replaceExisting` used to run in the controller BEFORE the mint looked
    // the order up, so B's live links were revoked by a request that then 404d.
    expectError(await mint(theirs.id, { replaceExisting: true }, operator.headers), 404);
    const links = await prisma.paymentLink.findMany({ where: { orderId: theirs.id } });
    expect(links.map((l) => [l.id, l.revokedAt])).toEqual([[theirLink.id, null]]);

    expect((await mint(ours.id, {}, operator.headers)).statusCode).toBe(201);
  });
});

describe("GET /admin/orders/{id}/payment-links — another organisation's order (#1110)", () => {
  it("🔴 404s B's order rather than answering an empty list", async () => {
    const { a, ours, theirs } = await twoOrganizations();
    await liveLink(theirs.id);
    const operator = await asOperatorIn(app, a, ["orders:manage"]);

    // `{"links":[]}` for an id that exists elsewhere was itself the answer to
    // "is there an order with this id" — and with a link on it, it was B's.
    expectError(await listLinks(theirs.id, operator.headers), 404);
    const mine = await listLinks(ours.id, operator.headers);
    expect([mine.statusCode, mine.json().links]).toEqual([200, []]);
  });
});

describe("DELETE /admin/orders/{id}/payment-links/{linkId} — another organisation's order (#1110)", () => {
  it("🔴 404s B's link on B's order and leaves it live", async () => {
    const { a, ours, theirs } = await twoOrganizations();
    const theirLink = await liveLink(theirs.id);
    const ourLink = await liveLink(ours.id);
    const operator = await asOperatorIn(app, a, ["order_desk:manage", "orders:manage"]);

    expectError(await revoke(theirs.id, theirLink.id, operator.headers), 404);
    expect(
      (await prisma.paymentLink.findUniqueOrThrow({ where: { id: theirLink.id } })).revokedAt,
    ).toBeNull();

    expect((await revoke(ours.id, ourLink.id, operator.headers)).statusCode).toBe(200);
  });
});

describe("POST /admin/orders/{id}/payments — another organisation's order (#1110)", () => {
  it("🔴 404s B's order and records nothing: no transaction, no PARTIALLY_PAID", async () => {
    const { a, ours, theirs } = await twoOrganizations();
    const operator = await asOperatorIn(app, a, ["order_payments:manage", "orders:manage"]);
    const before = await prisma.order.findUniqueOrThrow({ where: { id: theirs.id } });

    expectError(
      await record(theirs.id, { amountCents: 100, method: "bank_transfer" }, operator.headers),
      404,
    );
    const after = await prisma.order.findUniqueOrThrow({ where: { id: theirs.id } });
    expect([after.paymentStatus, after.paidCents]).toEqual([
      before.paymentStatus,
      before.paidCents,
    ]);
    expect(await prisma.paymentTransaction.count({ where: { relatedId: theirs.id } })).toBe(0);

    const mine = await record(
      ours.id,
      { amountCents: 100, method: "bank_transfer" },
      operator.headers,
    );
    expect([mine.statusCode, mine.body]).toEqual([201, mine.body]);
  });
});

// --- POST /admin/orders/{id}/payments/returns -------------------------------

describe("POST /admin/orders/{id}/payments/returns — money given back by hand (#9: F-101)", () => {
  const BACK = { amountCents: 100, method: "cash", reason: "Paid twice." };
  const giveBack = (orderId: string, body: unknown, headers: Record<string, string> = H()) =>
    send("POST", `/admin/orders/${orderId}/payments/returns`, body, headers);

  it("🔴 S1 writes it down, takes it off what was paid, and audits who and why", async () => {
    const order = await makeOrder();
    expect((await record(order.id, { amountCents: 500, method: "cash" })).statusCode).toBe(201);
    const res = await giveBack(order.id, BACK);
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    expect(res.json()).toMatchObject({ paidCents: 400, status: "PARTIALLY_PAID" });

    const out = await prisma.paymentTransaction.findFirstOrThrow({ where: { direction: "OUT" } });
    expect(out).toMatchObject({
      id: (res.json() as { transactionId: string }).transactionId,
      amountMinor: 100,
      status: "CONFIRMED",
      reason: "Paid twice.",
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "order.payment_returned" },
    });
    expect(audit.metadata).toMatchObject({ amountCents: 100, reason: "Paid twice." });
  });

  it("S2 400s a body with no amount, no method or no reason", async () => {
    const order = await makeOrder();
    for (const field of ["amountCents", "method", "reason"] as const) {
      const body = Object.fromEntries(Object.entries(BACK).filter(([key]) => key !== field));
      expectError(await giveBack(order.id, body), 400, "REQUEST_VALIDATION");
    }
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("S3 404s an unknown order; 401 with no cookie and with a garbage token", async () => {
    expectError(await giveBack("no-such-order", BACK), 404);
    const order = await makeOrder();
    expectError(await send("POST", `/admin/orders/${order.id}/payments/returns`, BACK), 401);
    expectError(await giveBack(order.id, BACK, GARBAGE), 401);
  });

  it("🔴 S4 404s another organisation's order and writes nothing", async () => {
    const { a, theirs } = await twoOrganizations();
    const operator = await asOperatorIn(app, a, ["order_payments:manage", "orders:manage"]);
    expectError(await giveBack(theirs.id, BACK, operator.headers), 404);
    expect(await prisma.paymentTransaction.count({ where: { relatedId: theirs.id } })).toBe(0);
  });
});

describe("POST /admin/orders/{id}/payments — two at the same moment, with no key", () => {
  /**
   * Both requests are past everything they decide from a read, and neither has
   * written: the test holds the order's row until both are waiting for it. Not a
   * delay, and a build that takes no lock simply runs through.
   */
  async function together(orderId: string, amounts: number[]) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
        held();
        await released;
      },
      { timeout: 20_000 },
    );
    await holding;
    let answered = 0;
    const requests = amounts.map((amountCents) =>
      send("POST", `/admin/orders/${orderId}/payments`, { amountCents, method: "cash" }, H()).then(
        (res) => {
          answered += 1;
          return res;
        },
      ),
    );
    const waiting = async () => {
      const [row] = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      return Number(row!.n);
    };
    const until = Date.now() + 8_000;
    while ((await waiting()) + answered < amounts.length && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    release();
    await holder;
    return Promise.all(requests);
  }
  const received = async (orderId: string) =>
    (
      await prisma.paymentTransaction.findMany({
        where: { relatedType: "order", relatedId: orderId, status: "CONFIRMED" },
      })
    ).map((row) => row.amountMinor);

  it("🔴 records the whole amount once; the other is told there is nothing to pay", async () => {
    const order = await makeOrder();
    const answers = await together(order.id, [120000, 120000]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([201, 409]);
    const refused = answers.find((res) => res.statusCode === 409)!;
    expect(refused.json().error.key).toBe("checkout.order_not_payable");
    expect(await received(order.id)).toEqual([120000]);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row).toMatchObject({ paidCents: 120000, paymentStatus: "PAID" });
  });

  it("🔴 never more than is owed between them: the second is told what is left", async () => {
    const order = await makeOrder();
    const answers = await together(order.id, [80000, 80000]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([201, 422]);
    expect(answers.find((res) => res.statusCode === 422)!.json().error.key).toBe(
      "order_desk.payment_exceeds_owed",
    );
    expect(await received(order.id)).toEqual([80000]);
  });

  it("two equal instalments that both fit are two payments, as F-107 decided", async () => {
    const order = await makeOrder();
    const answers = await together(order.id, [60000, 60000]);
    expect(answers.map((res) => res.statusCode)).toEqual([201, 201]);
    expect(await received(order.id)).toEqual([60000, 60000]);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row).toMatchObject({ paidCents: 120000, paymentStatus: "PAID" });
  });
});
