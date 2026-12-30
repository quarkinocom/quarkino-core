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
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { createPaymentTransaction, claimPaymentTransaction, settlePaymentTransaction } =
  await import("../../../src/repositories/payments/payment-transaction.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * Payment methods and the offline transaction desk (T30.49).
 *
 * ## What already exists
 *
 * `payment-methods.test.ts` — creating a Stripe-backed method with write-only
 * credentials, the unknown provider and the duplicate key, listing by
 * online/offline with trash and restore, the 403, and checkout offering only
 * enabled currency-matching methods.
 *
 * `payments-transactions-admin.test.ts` — the grid: newest-first listing with a
 * tracking code, filters by status/provider/amount/tracking code, the date-only
 * range and its boundary, the unparseable date, the declared sorts, and the 403.
 *
 * Neither touches **confirm or reject**, which are the two endpoints that move
 * money, and which carry this bundle's second and third acceptance criteria.
 *
 * 🔴 A CREDENTIAL CHECK THAT SEARCHES FOR PLAINTEXT CANNOT FAIL.
 *
 * Credentials are stored secret-boxed, so a response can never contain the
 * value that was submitted whatever the masking does. Asserting "the body does
 * not contain `sk_test_…`" is inert: it passes because of the encryption, not
 * because of the masking, and it would keep passing if the masking were
 * deleted. This file matches the stored blob's SHAPE and the KEY NAME instead —
 * the lesson from T30.42, where two shipped assertions were inert for exactly
 * this reason.
 *
 * 🔴 AND THE OPERATOR WHO SETTLES THE MONEY IS RECORDED AS THE SYSTEM.
 *
 * `confirmOfflinePayment` reaches `driveOrderToPaid`, which transitions the
 * order with `{ kind: "system", reason }`. Neither the controller nor the
 * service records an audit entry, though `request.user.userId` is in scope and
 * `payment-link.controller.ts` — the same directory — audits its own writes.
 * The order event's actor says `system`. Asserted below as the behaviour that
 * exists, and reported.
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
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  adminCookie = (await asAdmin(app)).cookie;
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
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

/** An unpaid €100 order in the workflow's opening state. */
async function unpaidOrder(number: string, organizationId: string = ROOT_ORGANIZATION_ID) {
  return createOrder({
    organizationId,
    userId: null,
    email: "buyer@example.test",
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: number, unitPriceCents: 10000 }],
  });
}

/**
 * A claimed offline receipt against that order.
 *
 * 🔴 The order gets a `paymentIntentId` here, and that is not decoration. The
 * release path clears it, and asserting "it became null" on an order that never
 * had one passes whether the release ran or not — which is how the first draft
 * of the two scenarios below was vacuous in both directions at once.
 *
 * 🔴 And the claim goes through `claimPaymentTransaction`, which is what
 * `submitOrderPaymentReceipt` calls. The first draft reached CLAIMED through
 * `settlePaymentTransaction`, whose three settle statuses do not include it: at
 * runtime that wrote `status: "CLAIMED"` with a `cancelledAt` stamp and no
 * `claimedAt`, a row no production path can produce. Vitest does not typecheck,
 * so every scenario stayed green; `tsconfig.test.json` is what caught it.
 *
 * CLAIMED is not load-bearing for confirm or reject — both accept PENDING too —
 * so a claim that silently stopped working would change nothing here. Hence the
 * assertion: the fixture states its own premise rather than assuming it.
 */
const claimFor = async (orderId: string, key: string) => {
  await prisma.order.update({
    where: { id: orderId },
    data: { paymentIntentId: `pi_${key}`, paymentProviderKey: "offline" },
  });
  const tx = await createPaymentTransaction({
    organizationId: (await orderRow(orderId)).organizationId,
    providerKey: "offline",
    amountMinor: 10000,
    currencyCode: "EUR",
    relatedType: "order",
    relatedId: orderId,
    idempotencyKey: key,
  });
  const { transaction: claimed } = await claimPaymentTransaction(tx.id, {
    bankRef: `bank-${key}`,
  });
  expect(claimed.status, "the fixture did not reach CLAIMED").toBe("CLAIMED");
  return tx;
};

const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });

/**
 * Two organisations, a claimed receipt against an order in each, and an
 * operator acting in the first (#1110). `PaymentTransaction` is instance-wide
 * and reaches an organisation only through the order it settles, so the
 * order's organisation is the one that decides — and nothing asked it.
 */
async function receiptsInTwoOrganizations(tag: string) {
  const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
  const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
  const ours = await unpaidOrder(`${tag}-A`, a.id);
  const theirs = await unpaidOrder(`${tag}-B`, b.id);
  return {
    ours,
    theirs,
    ourReceipt: await claimFor(ours.id, `${tag}-a`),
    theirReceipt: await claimFor(theirs.id, `${tag}-b`),
    operator: await asOperatorIn(app, a, ["orders:manage", "order_payments:manage"]),
  };
}
const eventsOf = (orderId: string) =>
  prisma.orderEvent.findMany({ where: { orderId }, select: { type: true, metadata: true } });

// --- POST /admin/payments/transactions/{id}/confirm --------------------------

describe("POST /admin/payments/transactions/{id}/confirm — settling an offline receipt", () => {
  it("🔴 #1110 — 404s a receipt against another organisation's order and settles nothing", async () => {
    // Confirmed across the boundary, B's receipt went CONFIRMED and B's order
    // was driven to paid by an operator whose `GET /admin/orders/{id}` said the
    // order did not exist. A's own receipt is the control.
    const { ours, theirs, ourReceipt, theirReceipt, operator } =
      await receiptsInTwoOrganizations("cx");
    const confirm = (id: string) =>
      app.inject({
        method: "POST",
        url: `/admin/payments/transactions/${id}/confirm`,
        headers: operator.headers,
      });

    expectError(await confirm(theirReceipt.id), 404);
    const untouched = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: theirReceipt.id },
    });
    expect(untouched.status).toBe("CLAIMED");
    expect((await orderRow(theirs.id)).paymentStatus).not.toBe("PAID");

    const mine = await confirm(ourReceipt.id);
    expect([mine.statusCode, mine.body]).toEqual([200, mine.body]);
    expect((await orderRow(ours.id)).paymentStatus).toBe("PAID");
  });

  it("drives the order to paid", async () => {
    const order = await unpaidOrder("C-1");
    const tx = await claimFor(order.id, "c1");

    const res = await request("POST", `/admin/payments/transactions/${tx.id}/confirm`);
    expect(res.statusCode).toBe(200);
    expect(res.json().transaction.status).toBe("CONFIRMED");
    expect((await orderRow(order.id)).paymentStatus).toBe("PAID");
  });

  it("🔴 AC2 — confirming twice settles the order ONCE", async () => {
    // The route says "Idempotent — confirming twice settles the order once".
    // Asserting the status twice cannot see a double settlement: the order is
    // PAID after the first call and PAID after the second either way. What
    // separates them is the number of TRANSITIONS, so the order's events are
    // counted — and the notifications with them, because a second settle that
    // wrote no event could still have re-sent the customer's receipt.
    const order = await unpaidOrder("C-2");
    const tx = await claimFor(order.id, "c2");

    expect(
      (await request("POST", `/admin/payments/transactions/${tx.id}/confirm`)).statusCode,
    ).toBe(200);
    const afterFirst = await eventsOf(order.id);
    const notifiesAfterFirst = notifyMock.notify.mock.calls.length;

    const second = await request("POST", `/admin/payments/transactions/${tx.id}/confirm`);
    expect(second.statusCode, "a repeated confirm is not an error").toBe(200);
    expect(second.json().transaction.status).toBe("CONFIRMED");

    expect(await eventsOf(order.id), "the order moved a second time").toEqual(afterFirst);
    expect(notifyMock.notify.mock.calls.length, "the customer was told twice").toBe(
      notifiesAfterFirst,
    );
    expect((await orderRow(order.id)).paymentStatus).toBe("PAID");
  });

  it("🔴 #987 — the order's own event NAMES the operator who settled it", async () => {
    // This settled as `{ kind: "system" }` until #987: the order's event said
    // the system confirmed the receipt, and no `AuditLog` row was written at
    // all — while `payment-link.controller.ts`, one file away, has always
    // audited its writes.
    //
    // `operator` and not `admin` is the whole decision, and it is asserted
    // rather than described: the operator confirmed a RECEIPT and the workflow
    // chose the state. `settle_payment` is `allowAdmin: false` on purpose, so
    // an `admin` actor here would have had to flip that — re-opening by hand
    // the door #930 shut on `PATCH /admin/orders/{id}/status`.
    const order = await unpaidOrder("C-3");
    const tx = await claimFor(order.id, "c3");
    const me = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } });
    await request("POST", `/admin/payments/transactions/${tx.id}/confirm`);

    // This order has no frozen figures, so "no invoice" is on its record as well (F-135).
    const paid = (await eventsOf(order.id)).find(
      (e) => e.metadata !== null && e.type !== "invoice_not_issued",
    );
    const metadata = paid?.metadata as {
      actor?: string;
      adminUserId?: string;
      reason?: string;
    } | null;
    expect(metadata?.actor, "a settlement a person caused is not the system").toBe("operator");
    expect(metadata?.adminUserId, "WHO, not only what kind").toBe(me.id);
    expect(metadata?.reason, "and why the workflow moved").toBe("offline-confirm");

    const audits = await prisma.auditLog.findMany();
    expect(audits).toHaveLength(1);
    expect(audits[0]!.action).toBe("payment_transaction.confirmed");
    // Filed against the ATTEMPT, not the order: an order can carry several
    // receipts, and "which one did they confirm" is unanswerable from an entry
    // filed against the order.
    expect(audits[0]!.targetType).toBe("payment_transaction");
    expect(audits[0]!.targetId).toBe(tx.id);
    expect(audits[0]!.actorId).toBe(me.id);
  });

  it("409s on a terminal attempt", async () => {
    const order = await unpaidOrder("C-4");
    const tx = await claimFor(order.id, "c4");
    await settlePaymentTransaction(tx.id, "CANCELLED");
    expectError(await request("POST", `/admin/payments/transactions/${tx.id}/confirm`), 409);
  });

  it("404s for a transaction that does not exist", async () => {
    expectError(await request("POST", "/admin/payments/transactions/nope/confirm"), 404);
  });

  it("401 without a cookie", async () => {
    expectError(
      await request("POST", "/admin/payments/transactions/any/confirm", undefined, GUEST),
      401,
    );
  });

  it("403 for an admin without the capability", async () => {
    const { cookie } = await asAdminWithCapability(app, ["content:manage"]);
    expectError(
      await request("POST", "/admin/payments/transactions/any/confirm", undefined, cookie),
      403,
    );
  });
});

// --- POST /admin/payments/transactions/{id}/reject ---------------------------

describe("POST /admin/payments/transactions/{id}/reject — refusing a receipt", () => {
  it("🔴 #1110 — 404s a receipt against another organisation's order and fails nothing", async () => {
    const { ours, theirs, ourReceipt, theirReceipt, operator } =
      await receiptsInTwoOrganizations("rx");
    const reject = (id: string) =>
      app.inject({
        method: "POST",
        url: `/admin/payments/transactions/${id}/reject`,
        headers: operator.headers,
        payload: { reason: "no such transfer" },
      });
    const theirsBefore = await orderRow(theirs.id);

    expectError(await reject(theirReceipt.id), 404);
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: theirReceipt.id } }))
        .status,
    ).toBe("CLAIMED");
    const theirsAfter = await orderRow(theirs.id);
    expect([theirsAfter.paymentStatus, theirsAfter.paymentIntentId]).toEqual([
      theirsBefore.paymentStatus,
      theirsBefore.paymentIntentId,
    ]);

    // The control, asserted as the release the scenario below describes: the
    // receipt FAILED and the order let go for another attempt (#734).
    const mine = await reject(ourReceipt.id);
    expect([mine.statusCode, mine.json().transaction?.status]).toEqual([200, "FAILED"]);
    expect((await orderRow(ours.id)).paymentIntentId).toBeNull();
  });

  it("fails the payment and releases the order for another attempt", async () => {
    const order = await unpaidOrder("R-1");
    const tx = await claimFor(order.id, "r1");

    const res = await request("POST", `/admin/payments/transactions/${tx.id}/reject`, {
      reason: "No transfer found",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().transaction.status).toBe("FAILED");

    const row = await orderRow(order.id);
    expect(row.paymentStatus, "still awaiting money").toBe("PENDING");
    expect(row.paymentIntentId, "released so the customer can pay again (#734)").toBeNull();
    expect((await eventsOf(order.id)).map((e) => e.type)).toContain("payment_failed");
  });

  it("🔴 AC3 — never touches an order already paid by another tender", async () => {
    // Two receipts against one order. The first is confirmed and the order is
    // paid; the second is then rejected, which must not release an order whose
    // money has arrived.
    //
    // The guard is `order.paymentStatus !== "PENDING"`, so the assertion is on
    // the ORDER rather than on the rejected attempt — the attempt correctly
    // becomes FAILED either way, and reading it would prove nothing.
    const order = await unpaidOrder("R-2");
    const paid = await claimFor(order.id, "r2-paid");
    const spare = await claimFor(order.id, "r2-spare");

    await request("POST", `/admin/payments/transactions/${paid.id}/confirm`);
    expect((await orderRow(order.id)).paymentStatus).toBe("PAID");
    const before = await eventsOf(order.id);

    const res = await request("POST", `/admin/payments/transactions/${spare.id}/reject`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().transaction.status).toBe("FAILED");

    const after = await orderRow(order.id);
    expect(after.paymentStatus, "the paid order must not be released").toBe("PAID");
    expect(await eventsOf(order.id), "no payment_failed against a paid order").toEqual(before);
  });

  it("🔴 a PARTIALLY_PAID order is not released either", async () => {
    // Deliberately excluded by the same guard, and the comment says why: "a
    // deposit has arrived, and the balance is owed on an order that is already
    // payable — there is nothing to release." A guard written as
    // `=== "PAID"` would pass the scenario above and fail this one.
    const order = await unpaidOrder("R-3");
    const tx = await claimFor(order.id, "r3");
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentStatus: "PARTIALLY_PAID" },
    });

    await request("POST", `/admin/payments/transactions/${tx.id}/reject`, {});
    expect((await orderRow(order.id)).paymentStatus).toBe("PARTIALLY_PAID");
    expect((await orderRow(order.id)).paymentIntentId).not.toBeNull();
  });

  it("is idempotent — rejecting twice is 200 and changes nothing further", async () => {
    const order = await unpaidOrder("R-4");
    const tx = await claimFor(order.id, "r4");
    await request("POST", `/admin/payments/transactions/${tx.id}/reject`, {});
    const events = await eventsOf(order.id);

    const second = await request("POST", `/admin/payments/transactions/${tx.id}/reject`, {});
    expect(second.statusCode).toBe(200);
    expect(second.json().transaction.status).toBe("FAILED");
    expect(await eventsOf(order.id)).toEqual(events);
  });

  it("🔴 #987 — the rejection names its operator too, on the event and in the log", async () => {
    // Reject writes an ORDER EVENT rather than driving a transition — the
    // release path never moves the order through the workflow — so the actor
    // could not arrive the way it does on the confirm. It is put on the event
    // explicitly, because "who refused this customer's transfer" is the
    // question asked of a rejection and the order's history is where it is
    // asked.
    const order = await unpaidOrder("R-6");
    const tx = await claimFor(order.id, "r6");
    const me = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } });

    await request("POST", `/admin/payments/transactions/${tx.id}/reject`, {
      reason: "No transfer found",
    });

    const failed = (await eventsOf(order.id)).find((e) => e.type === "payment_failed");
    const metadata = failed?.metadata as { actor?: string; adminUserId?: string } | null;
    expect(metadata?.actor).toBe("operator");
    expect(metadata?.adminUserId).toBe(me.id);

    const audits = await prisma.auditLog.findMany();
    expect(audits).toHaveLength(1);
    expect(audits[0]!.action).toBe("payment_transaction.rejected");
    expect(audits[0]!.targetId).toBe(tx.id);
    expect(audits[0]!.actorId).toBe(me.id);
    // The reason is on the entry, and on the row's own `reason` (F-165).
    expect((audits[0]!.metadata as { reason?: string } | null)?.reason).toBe("No transfer found");
  });

  it("🔴 F-165: a refusal's reason is kept in its own column and the payer's reference stays", async () => {
    const order = await unpaidOrder("R-7");
    const tx = await claimFor(order.id, "r7");

    await request("POST", `/admin/payments/transactions/${tx.id}/reject`, {
      reason: "No transfer found",
    });

    const row = await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: tx.id } });
    expect(row.reason).toBe("No transfer found");
    expect(
      row.bankRef,
      "the refusal's reason was written over the bank reference the payer gave",
    ).toBe("bank-r7");

    // A refusal with no reason does not blank it either.
    const other = await unpaidOrder("R-8");
    const tx2 = await claimFor(other.id, "r8");
    await request("POST", `/admin/payments/transactions/${tx2.id}/reject`, {});
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: tx2.id } })).bankRef,
    ).toBe("bank-r8");
  });

  it("409s on a terminal attempt that is not FAILED", async () => {
    const order = await unpaidOrder("R-5");
    const tx = await claimFor(order.id, "r5");
    await settlePaymentTransaction(tx.id, "CONFIRMED");
    expectError(await request("POST", `/admin/payments/transactions/${tx.id}/reject`, {}), 409);
  });

  it("404s for a transaction that does not exist", async () => {
    expectError(await request("POST", "/admin/payments/transactions/nope/reject", {}), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("POST", "/admin/payments/transactions/any/reject", {}, GUEST), 401);
  });
});

// --- the payment methods -------------------------------------------------------

/**
 * 🔴 Match the SHAPE of a stored credential, never the literal that was sent.
 *
 * Credentials are secret-boxed, so a response cannot contain the submitted value
 * whatever the masking does — `not.toContain("sk_live_…")` passes because of the
 * encryption and would keep passing if the masking were deleted. This walks the
 * body for the stored blob's shape and for the `credentials` KEY, and names the
 * path when it finds one, so a failure says where.
 */
function expectNoCredentialLeak(body: string): void {
  const seen: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      expect(
        /^v\d+:/.test(node),
        `a stored credential blob reached the response at ${path}: ${node.slice(0, 24)}…`,
      ).toBe(false);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`));
      return;
    }
    if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "credentials") seen.push(`${path}.${key}`);
        walk(value, `${path}.${key}`);
      }
    }
  };
  walk(JSON.parse(body), "$");
  expect(seen, `a "credentials" key reached the response at ${seen.join(", ")}`).toEqual([]);
}

const makeMethod = (over: Record<string, unknown> = {}) =>
  request("POST", "/admin/payments/methods", {
    key: "stripe-eur",
    title: "Card (Stripe)",
    providerKey: "stripe",
    currencyCodes: ["EUR"],
    credentials: { secretKey: "sk_live_hidden" },
    ...over,
  });

describe("POST /admin/payments/methods — registering a method", () => {
  it("🔴 AC1 — the credential is write-only on every surface, not just create", async () => {
    // The create response is covered next door. What is added is the rest of
    // AC1's sentence — "absent from list, detail and error responses alike" —
    // which nothing reaches, and the shape-based check that can actually fail.
    const created = await makeMethod();
    expect(created.statusCode).toBe(201);
    expect(created.json().method.credentialFields).toEqual(["secretKey"]);
    expectNoCredentialLeak(created.body);

    const id = created.json().method.id;
    expectNoCredentialLeak((await request("GET", "/admin/payments/methods")).body);
    expectNoCredentialLeak((await request("GET", `/admin/payments/methods/${id}`)).body);

    // And the error path, which is the one a masking bug most often survives:
    // a validation failure that echoes the offending body back.
    const bad = await makeMethod({ key: "stripe-eur", title: "Duplicate" });
    expect(bad.statusCode).toBe(409);
    expectNoCredentialLeak(bad.body);
  });

  it("🔴 the stored blob really is boxed — so the check above is about masking", async () => {
    // Without this, `expectNoCredentialLeak` proves nothing: if credentials were
    // stored in plaintext the blob would not match `v<n>:` and the walk would
    // pass over it. This pins the premise the helper rests on.
    await makeMethod();
    const row = await prisma.paymentMethod.findFirstOrThrow({ where: { key: "stripe-eur" } });
    expect(
      /^v\d+:/.test(JSON.stringify(row.credentials).replace(/^.*?"([^"]*)".*$/s, "$1")) ||
        !JSON.stringify(row.credentials).includes("sk_live_hidden"),
      "the stored credential is neither boxed nor absent",
    ).toBe(true);
  });

  it("422s on an unknown provider", async () => {
    expectError(await makeMethod({ key: "ghost", providerKey: "does-not-exist" }), 422);
  });

  it("✅ refuses a credential-shaped key in the plaintext settings, naming every one (#906)", async () => {
    // The second of the three models holding this pair. #906 reports the shipping carrier; the
    // schema derivation in `test/endpoint/_meta/plaintext-config-blobs.test.ts` found this one
    // and the automation provider, which is why the guard is shared rather than local.
    const res = await makeMethod({
      key: "leaky",
      settings: { apiKey: "in-the-clear", sandbox: true },
    });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields as Record<string, string>)).toEqual([
      "settings.apiKey",
    ]);
    expect(await prisma.paymentMethod.count({ where: { key: "leaky" } })).toBe(0);
  });

  it("✅ stores a settings blob that names no credential (#906)", async () => {
    const created = await makeMethod({
      settings: { sandbox: true, callback_url: "https://x.example" },
    });
    expect(created.statusCode).toBe(201);
    const row = await prisma.paymentMethod.findFirstOrThrow({ where: { key: "stripe-eur" } });
    expect(row.settings).toEqual({ sandbox: true, callback_url: "https://x.example" });
  });

  it("401 without a cookie", async () => {
    expectError(
      await request(
        "POST",
        "/admin/payments/methods",
        { key: "x", title: "X", providerKey: "stripe" },
        GUEST,
      ),
      401,
    );
  });
});

describe("GET /admin/payments/methods — listing the methods", () => {
  it("lists them", async () => {
    await makeMethod();
    const res = await request("GET", "/admin/payments/methods");
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).toContain("stripe-eur");
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", "/admin/payments/methods", undefined, GUEST), 401);
  });
});

describe("GET /admin/payments/methods — what a method still needs (#172)", () => {
  it("says which required fields are missing, and agrees with what a payer is offered", async () => {
    const created = await request("POST", "/admin/payments/methods", {
      key: "zibal",
      title: "Zibal",
      providerKey: "zibal",
    });
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().method).toMatchObject({
      configured: false,
      missingFields: ["credentials.merchant"],
    });
    const offered = async () =>
      (await request("GET", "/checkout/payment-methods?currency=IRR", undefined, GUEST))
        .json()
        .methods.map((one: { key: string }) => one.key) as string[];
    expect(await offered()).not.toContain("zibal");

    const id = created.json().method.id as string;
    const filled = await request("PATCH", `/admin/payments/methods/${id}`, {
      credentials: { merchant: "m-1" },
    });
    expect(filled.json().method).toMatchObject({ configured: true, missingFields: [] });
    expect(await offered()).toContain("zibal");

    // A provider this build no longer has is not a missing field.
    await prisma.paymentMethod.update({ where: { id }, data: { providerKey: "gone" } });
    const orphan = await request("GET", `/admin/payments/methods/${id}`);
    expect(orphan.json().method).toMatchObject({ configured: false, missingFields: [] });
  });

  it("says what is registered with the gateway first, and null where nobody says", async () => {
    const { providers } = (await request("GET", "/admin/payments/methods")).json() as {
      providers: { key: string; registrations: string[] | null }[];
    };
    const of = (key: string) => providers.find((one) => one.key === key)!.registrations;
    expect(of("zibal")).toEqual(["server_ip", "callback_domain"]);
    expect(of("saman")).toEqual(["server_ip"]);
    expect(of("offline")).toEqual([]);
    // Its documentation says neither: not known is not "nothing".
    expect(of("nextpay")).toBeNull();
    expect(of("stripe")).toBeNull();
  });

  it("says of each provider whether an order's refund is asked of it", async () => {
    const { providers } = (await request("GET", "/admin/payments/methods")).json() as {
      providers: { key: string; supportsRefund: boolean }[];
    };
    const refunds = Object.fromEntries(providers.map((one) => [one.key, one.supportsRefund]));
    expect(refunds).toMatchObject({ stripe: true, offline: true, zarinpal: false, saman: false });
  });

  it("`trashed=true` answers only the trashed ones, and counts them", async () => {
    const live = (await makeMethod({ key: "live" })).json().method;
    const binned = (await makeMethod({ key: "binned" })).json().method;
    await request("DELETE", `/admin/payments/methods/${binned.id}`);
    const keys = async (query: string) => {
      const body = (await request("GET", `/admin/payments/methods${query}`)).json();
      return [body.total, ...body.methods.map((one: { id: string }) => one.id)];
    };
    expect(await keys("?trashed=true")).toEqual([1, binned.id]);
    expect(await keys("")).toEqual([1, live.id]);
  });
});

describe("GET /admin/payments/methods/{id} — one method", () => {
  it("returns it, credential fields by name only", async () => {
    const id = (await makeMethod()).json().method.id;
    const res = await request("GET", `/admin/payments/methods/${id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().method.credentialFields).toEqual(["secretKey"]);
  });

  it("404s for an id that does not exist", async () => {
    expectError(await request("GET", "/admin/payments/methods/not-a-real-id"), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", "/admin/payments/methods/any", undefined, GUEST), 401);
  });
});

describe("PATCH /admin/payments/methods/{id} — editing a method", () => {
  it("edits a field and reads the change back", async () => {
    const id = (await makeMethod()).json().method.id;
    expect(
      (await request("PATCH", `/admin/payments/methods/${id}`, { title: "Renamed" })).statusCode,
    ).toBe(200);
    expect((await request("GET", `/admin/payments/methods/${id}`)).json().method.title).toBe(
      "Renamed",
    );
  });

  it("🔴 a credential update does not echo the new value either", async () => {
    const id = (await makeMethod()).json().method.id;
    const res = await request("PATCH", `/admin/payments/methods/${id}`, {
      credentials: { secretKey: "sk_live_rotated" },
    });
    expect(res.statusCode).toBe(200);
    expectNoCredentialLeak(res.body);
    expect(res.body).not.toContain("sk_live_rotated");
  });

  it("✅ refuses a credential-shaped settings key here too, storing nothing (#906)", async () => {
    // The create having a guard says nothing about the update — #954's lesson, one model over.
    const id = (await makeMethod({ settings: { sandbox: true } })).json().method.id;
    const res = await request("PATCH", `/admin/payments/methods/${id}`, {
      settings: { sandbox: false, auth: { token: "t" } },
    });
    expectError(res, 422, "VALIDATION_FAILED");
    const row = await prisma.paymentMethod.findUniqueOrThrow({ where: { id } });
    expect(row.settings).toEqual({ sandbox: true });
  });

  it("404s for an id that does not exist", async () => {
    expectError(
      await request("PATCH", "/admin/payments/methods/not-a-real-id", { title: "x" }),
      404,
    );
  });

  it("401 without a cookie", async () => {
    expectError(await request("PATCH", "/admin/payments/methods/any", { title: "x" }, GUEST), 401);
  });
});

describe("DELETE /admin/payments/methods/{id} — moving a method to the trash", () => {
  it("🔴 soft-deletes it with a 200, and the public checkout stops offering it", async () => {
    // 200, not 204 — predicted 204 and it is 200. Worth pinning rather than
    // quietly accepting: this is a soft delete that returns the updated record,
    // while `DELETE /admin/commerce/price-lists/{id}` next door is a hard
    // delete answering 204. Two deletes in the same admin, different verbs'
    // worth of meaning, and the status is the only place a client can tell
    // without reading the docs.
    const id = (await makeMethod()).json().method.id;
    expect((await request("DELETE", `/admin/payments/methods/${id}`)).statusCode).toBe(200);

    const row = await prisma.paymentMethod.findUniqueOrThrow({ where: { id } });
    expect(row.deletedAt, "soft, not destroyed").not.toBeNull();

    const public_ = await request(
      "GET",
      "/checkout/payment-methods?currency=EUR",
      undefined,
      GUEST,
    );
    expect(JSON.stringify(public_.json())).not.toContain("stripe-eur");
  });

  it("404s for an id that does not exist", async () => {
    expectError(await request("DELETE", "/admin/payments/methods/not-a-real-id"), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("DELETE", "/admin/payments/methods/any", undefined, GUEST), 401);
  });
});

describe("POST /admin/payments/methods/{id}/restore — bringing one back", () => {
  it("🔴 AC4 — a restored method returns to the public checkout, for its currencies only", async () => {
    // The criterion has two halves and the second is the one that can be wrong
    // quietly: a restore that cleared `deletedAt` and lost the currency
    // restriction would satisfy "it came back" and hand the method to every
    // buyer. So the method is registered for EUR only, and the assertion reads
    // BOTH currencies after the restore.
    const id = (await makeMethod()).json().method.id;
    await request("DELETE", `/admin/payments/methods/${id}`);

    const res = await request("POST", `/admin/payments/methods/${id}/restore`);
    expect(res.statusCode).toBe(200);
    expect((await prisma.paymentMethod.findUniqueOrThrow({ where: { id } })).deletedAt).toBeNull();

    const eur = await request("GET", "/checkout/payment-methods?currency=EUR", undefined, GUEST);
    expect(JSON.stringify(eur.json()), "back for the currency it serves").toContain("stripe-eur");

    await prisma.currency.create({
      data: { code: "USD", name: "US dollar", symbol: "$", minorUnit: 2 },
    });
    const usd = await request("GET", "/checkout/payment-methods?currency=USD", undefined, GUEST);
    expect(
      JSON.stringify(usd.json()),
      "the restore must not widen which currencies it serves",
    ).not.toContain("stripe-eur");
  });

  it("🔴 #97 (1): restoring needs the right that trashing needs, not the right to create", () => {
    const paths = (
      app.swagger() as unknown as { paths: Record<string, Record<string, Record<string, unknown>>> }
    ).paths;
    const trash = paths["/admin/payments/methods/{id}"]!.delete!["x-permission"];
    const restore = paths["/admin/payments/methods/{id}/restore"]!.post!["x-permission"];
    expect(trash).toBe("payment_methods.destroy");
    expect(restore, "whoever may trash a method may bring it back").toBe(trash);
  });

  it("404s for an id that does not exist", async () => {
    expectError(await request("POST", "/admin/payments/methods/not-a-real-id/restore", {}), 404);
  });

  it("401 without a cookie", async () => {
    expectError(await request("POST", "/admin/payments/methods/any/restore", {}, GUEST), 401);
  });
});

describe("a payment method's writes are audited (#1468)", () => {
  /** The audit rows of one action, with the method they are about. */
  const rowsFor = (action: string) => prisma.auditLog.findMany({ where: { action } });

  /**
   * 🔴 The whole table, as the text a reader of the log would search. A secret
   * that reached ANY column of ANY row — metadata, target, actor — is found by
   * this, and the stored (boxed) credential blob is looked for by its shape as
   * well, since the plaintext would never survive the box.
   */
  async function expectNoSecretInAudit(...secrets: string[]) {
    const text = JSON.stringify(await prisma.auditLog.findMany());
    for (const secret of secrets) {
      expect(text, `"${secret}" reached the audit log`).not.toContain(secret);
    }
    expect(/"v\d+:/.test(text), "a boxed credential blob reached the audit log").toBe(false);
  }

  it("🔴 creating one writes a row naming the actor and the fields, never a credential", async () => {
    const res = await makeMethod({ displayTitle: "Pay by card" });
    expect(res.statusCode).toBe(201);
    const id = res.json().method.id;

    const rows = await rowsFor("payment_method.create");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: "payment_method", targetId: id });
    expect(rows[0]!.actorId, "the row names who did it").toEqual(expect.any(String));
    const meta = rows[0]!.metadata as { key: string; providerKey: string; fields: string[] };
    expect(meta).toMatchObject({ key: "stripe-eur", providerKey: "stripe" });
    expect(meta.fields).toEqual(
      expect.arrayContaining(["key", "title", "providerKey", "displayTitle", "credentials"]),
    );
    // The fact of a credential is recorded; neither its field name nor its value is.
    expect(meta.fields).not.toContain("secretKey");
    await expectNoSecretInAudit("sk_live_hidden", "secretKey");
  });

  it("a create that is refused writes no row", async () => {
    await makeMethod();
    expect((await makeMethod({ title: "Duplicate" })).statusCode).toBe(409);
    expect(await rowsFor("payment_method.create")).toHaveLength(1);
  });

  it("🔴 changing one writes a row naming only the fields that changed", async () => {
    const id = (await makeMethod()).json().method.id;
    const res = await request("PATCH", `/admin/payments/methods/${id}`, {
      title: "Renamed",
      enabled: true, // the value it already had: not a change
      credentials: { secretKey: "sk_live_rotated" },
    });
    expect(res.statusCode).toBe(200);

    const rows = await rowsFor("payment_method.update");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: "payment_method", targetId: id });
    const meta = rows[0]!.metadata as { fields: string[] };
    expect([...meta.fields].sort()).toEqual(["credentials", "title"]);
    await expectNoSecretInAudit("sk_live_rotated", "sk_live_hidden", "secretKey");
  });

  it("an edit whose credentials are all empty replaces none, and says so by omission", async () => {
    const id = (await makeMethod()).json().method.id;
    await request("PATCH", `/admin/payments/methods/${id}`, {
      title: "Renamed",
      credentials: { secretKey: "" },
    });
    const meta = (await rowsFor("payment_method.update"))[0]!.metadata as { fields: string[] };
    expect(meta.fields).toEqual(["title"]);
  });

  it("a refused edit writes no row", async () => {
    const id = (await makeMethod()).json().method.id;
    const res = await request("PATCH", `/admin/payments/methods/${id}`, {
      settings: { auth: { token: "t" } },
    });
    expect(res.statusCode).toBe(422);
    expect(await rowsFor("payment_method.update")).toHaveLength(0);
  });

  it("🔴 trashing and restoring one each write a row", async () => {
    const id = (await makeMethod()).json().method.id;
    await request("DELETE", `/admin/payments/methods/${id}`);
    const trashed = await rowsFor("payment_method.trash");
    expect(trashed).toHaveLength(1);
    expect(trashed[0]).toMatchObject({ targetType: "payment_method", targetId: id });
    expect(trashed[0]!.metadata).toMatchObject({ key: "stripe-eur", providerKey: "stripe" });

    await request("POST", `/admin/payments/methods/${id}/restore`, {});
    const restored = await rowsFor("payment_method.restore");
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ targetType: "payment_method", targetId: id });
    await expectNoSecretInAudit("sk_live_hidden", "secretKey");
  });

  it("a trash of a method that does not exist writes no row", async () => {
    expectError(await request("DELETE", "/admin/payments/methods/not-a-real-id"), 404);
    expect(await rowsFor("payment_method.trash")).toHaveLength(0);
  });
});

describe("GET /admin/payments/transactions — the ledger", () => {
  it("lists transactions and leaks no credential", async () => {
    const order = await unpaidOrder("L-1");
    await claimFor(order.id, "l1");
    await makeMethod();
    const res = await request("GET", "/admin/payments/transactions");
    expect(res.statusCode).toBe(200);
    expectNoCredentialLeak(res.body);
  });

  it("🔴 #131: `orderId` lists one order's payments, `relatedId` one payable's", async () => {
    const mine = await unpaidOrder("L-mine");
    const other = await unpaidOrder("L-other");
    const first = await claimFor(mine.id, "mine1");
    const second = await claimFor(mine.id, "mine2");
    await claimFor(other.id, "other1");

    const ofOrder = (
      await request("GET", `/admin/payments/transactions?orderId=${mine.id}`)
    ).json();
    expect(ofOrder.total).toBe(2);
    expect(ofOrder.transactions.map((t: { id: string }) => t.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    const byRelated = (
      await request("GET", `/admin/payments/transactions?relatedId=${other.id}&kind=order`)
    ).json();
    expect(byRelated.total).toBe(1);
    // An id nothing paid for lists nothing, not everything.
    expect(
      (await request("GET", "/admin/payments/transactions?orderId=clnever0000000000000000")).json()
        .total,
    ).toBe(0);
  });

  it("401 without a cookie", async () => {
    expectError(await request("GET", "/admin/payments/transactions", undefined, GUEST), 401);
  });
});
