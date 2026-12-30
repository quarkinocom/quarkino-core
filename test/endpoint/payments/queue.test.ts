import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

/**
 * The object store, in memory. A receipt upload writes BYTES, and without this
 * the S3 client retries an endpoint that is not there. Kept to the commands
 * these files can reach, on the `case-documents.test.ts` shape.
 */
const objects = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("@aws-sdk/client-s3", () => {
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        objects.set(key, command.input.Body as Buffer);
        return {};
      }
      if (command.__type === "get") {
        const body = objects.get(key);
        if (!body) {
          const error = new Error("NoSuchKey");
          error.name = "NoSuchKey";
          throw error;
        }
        const { Readable } = await import("node:stream");
        return { Body: Readable.from(body) };
      }
      if (command.__type === "delete") {
        objects.delete(key);
        return {};
      }
      return {};
    }
  }
  class PutObjectCommand {
    __type = "put";
    constructor(public input: Record<string, unknown>) {}
  }
  class GetObjectCommand {
    __type = "get";
    constructor(public input: Record<string, unknown>) {}
  }
  class DeleteObjectCommand {
    __type = "delete";
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand };
});

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { createInvoice, findInvoice } =
  await import("../../fixtures/modules/payable-invoices/module.js");
const { METHOD, MODULES, notifications, prepareStorage, resetAll, started, uploadReceipt } =
  await import("./_fixtures.js");

/**
 * The operator's payments queue in an instance with NO shop (M81 T81.8,
 * AC15): confirming and refusing a payment that is not an order's, and reading
 * its receipt, by a holder of `payments:review`. Until this task the queue's
 * only guards were `orders.*`, which nobody in such an instance can hold, so
 * the instance did not have a queue at all.
 *
 * An order's payment, and the two permissions side by side (AC16), are held
 * where the shop is composed: `test/endpoint/admin/payment-review.test.ts`.
 */

let app: FastifyInstance;

beforeAll(async () => {
  await prepareStorage();
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetAll(resetDatabase);
  vi.clearAllMocks();
});

/** An operator whose whole grant is the queue's capability. */
const reviewer = () => asAdminWithCapability(app, ["payments:review"]);
/** An operator of the same instance who does not hold it. */
const bystander = () => asAdmin(app, ["users:manage"]);

/** A claimed offline payment for an invoice, with an uploaded receipt. */
async function claimed(amountMinor = 12_000) {
  const owner = await asUser(app);
  const invoice = await createInvoice({ userId: owner.id, amountMinor });
  const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);
  const { assetId } = (await uploadReceipt(app, owner.cookie, payment.transactionId)).json() as {
    assetId: string;
  };
  const res = await app.inject({
    method: "POST",
    url: `/me/payments/${payment.transactionId}/receipt`,
    headers: { cookie: owner.cookie },
    payload: { receiptAssetId: assetId, reference: "TRX-551" },
  });
  if (res.statusCode !== 200) throw new Error(`the claim fixture failed: ${res.body}`);
  vi.clearAllMocks();
  return { owner, invoice, payment, assetId };
}

const post = (
  cookie: string | undefined,
  id: string,
  action: "confirm" | "reject",
  body?: unknown,
) =>
  app.inject({
    method: "POST",
    url: `/admin/payments/transactions/${id}/${action}`,
    headers: cookie ? { cookie } : {},
    ...(body === undefined ? {} : { payload: body as never }),
  });

describe("GET /admin/payments/transactions — the payments queue", () => {
  const list = (cookie: string | undefined, query = "") =>
    app.inject({
      method: "GET",
      url: `/admin/payments/transactions${query}`,
      headers: cookie ? { cookie } : {},
    });
  interface Grid {
    transactions: { id: string; status: string; relatedType: string; opsFlag: string | null }[];
    total: number;
  }

  it("is read by a holder of payments:review, filtered by kind and by status", async () => {
    const { payment } = await claimed();
    const other = await claimed(3_000);
    await prisma.paymentTransaction.update({
      where: { id: other.payment.transactionId },
      data: { relatedType: "another_kind" },
    });
    const admin = await reviewer();

    const all = (await list(admin.cookie)).json() as Grid;
    expect(all.total).toBe(2);
    const byKind = (await list(admin.cookie, "?kind=fixture_invoice")).json() as Grid;
    expect(byKind.transactions.map((row) => row.id)).toEqual([payment.transactionId]);
    expect(byKind.transactions[0]).toMatchObject({ status: "CLAIMED", opsFlag: null });
    const byStatus = (await list(admin.cookie, "?status=CONFIRMED")).json() as Grid;
    expect(byStatus.transactions).toEqual([]);
    const both = (await list(admin.cookie, "?kind=another_kind&status=CLAIMED")).json() as Grid;
    expect(both.transactions.map((row) => row.id)).toEqual([other.payment.transactionId]);
  });

  it("is refused to an operator who holds neither right (403), and to an anonymous caller (401)", async () => {
    await claimed();
    expectError(await list((await bystander()).cookie), 403, "FORBIDDEN");
    expectError(await list(undefined), 401);
  });
});

describe("POST /admin/payments/transactions/{id}/confirm — an operator approves a receipt", () => {
  it("AC7 — CONFIRMED, the kind is told once, the payer is told, the act is audited with the operator's id; a second approval changes nothing", async () => {
    const { owner, invoice, payment } = await claimed(12_000);
    const admin = await reviewer();

    const res = await post(admin.cookie, payment.transactionId, "confirm");

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json()).toEqual({
      transaction: { id: payment.transactionId, status: "CONFIRMED" },
    });
    const row = await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CONFIRMED", opsFlag: null },
    );
    expect(row.confirmedAt).not.toBeNull();
    expect(await findInvoice(invoice.id)).toMatchObject({
      status: "PAID",
      paidCount: 1,
      paidTransactionId: payment.transactionId,
      paidBy: "operator",
    });

    const told = notifications(notifyMock.notify, "payments.confirmed");
    expect(told).toHaveLength(1);
    expect(told[0]!.payload).toMatchObject({
      amount: "120.00",
      currency: "EUR",
      kind: "fixture_invoice",
      trackingCode: payment.trackingCode,
    });
    expect(told[0]!.options).toMatchObject({
      user: owner.email,
      dedupeKey: `payment-confirmed:${payment.transactionId}`,
    });

    const audit = await prisma.auditLog.findMany({
      where: { action: "payment_transaction.confirmed", targetId: payment.transactionId },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actorId).toBe(admin.id);

    // A second approval is answered as the first was, and moves nothing.
    const again = await post(admin.cookie, payment.transactionId, "confirm");
    expect(again.statusCode).toBe(200);
    expect((await findInvoice(invoice.id))?.paidCount).toBe(1);
    expect(notifications(notifyMock.notify, "payments.confirmed")).toHaveLength(1);
  });

  it("a second, different input: a PENDING payment with no receipt yet can be confirmed by the desk too", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 900 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);

    const res = await post((await reviewer()).cookie, payment.transactionId, "confirm");

    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CONFIRMED" },
    );
    expect((await findInvoice(invoice.id))?.paidCount).toBe(1);
  });

  it("a transfer approved after the invoice expired is still confirmed, and the kind is told it came late", async () => {
    const owner = await asUser(app);
    const onTime = await createInvoice({ userId: owner.id, amountMinor: 700 });
    const overdue = await createInvoice({ userId: owner.id, amountMinor: 900 });
    const first = await started(app, owner.cookie, onTime.id, METHOD.offline);
    const second = await started(app, owner.cookie, overdue.id, METHOD.offline);
    // The payer was given the bank details in time; the money and the
    // operator's approval arrive after the invoice's last day.
    await prisma.$executeRaw`
      UPDATE "fixture_invoices" SET "expires_at" = now() - interval '1 day' WHERE "id" = ${overdue.id}`;
    const desk = await reviewer();

    expect((await post(desk.cookie, first.transactionId, "confirm")).statusCode).toBe(200);
    expect((await post(desk.cookie, second.transactionId, "confirm")).statusCode).toBe(200);

    // The money is here, so the attempt is confirmed; what it buys now is the kind's to decide.
    await expectPersisted(
      "paymentTransaction",
      { id: second.transactionId },
      { status: "CONFIRMED" },
    );
    expect(await findInvoice(overdue.id)).toMatchObject({ paidCount: 1, paidLate: true });
    expect(await findInvoice(onTime.id)).toMatchObject({ paidCount: 1, paidLate: false });
  });

  it("a payment whose kind nobody here declares is settled and flagged for ops, never dropped", async () => {
    const { payment } = await claimed();
    await prisma.paymentTransaction.update({
      where: { id: payment.transactionId },
      data: { relatedType: "a_removed_modules_kind" },
    });

    const res = await post((await reviewer()).cookie, payment.transactionId, "confirm");

    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CONFIRMED", opsFlag: "payments.kind_undeclared" },
    );
  });

  it("a refused or cancelled payment cannot be confirmed (409), and an unknown id is 404", async () => {
    const { invoice, payment } = await claimed();
    const admin = await reviewer();
    await post(admin.cookie, payment.transactionId, "reject", { reason: "Not our account." });

    expectError(await post(admin.cookie, payment.transactionId, "confirm"), 409, "CONFLICT");
    expectError(await post(admin.cookie, "no-such-transaction", "confirm"), 404, "NOT_FOUND");
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "FAILED" },
    );
    expect((await findInvoice(invoice.id))?.paidCount).toBe(0);
  });

  it("is refused to an operator without payments:review (403) and to an anonymous caller (401), and nothing settles", async () => {
    const { invoice, payment } = await claimed();

    expectError(await post((await bystander()).cookie, payment.transactionId, "confirm"), 403);
    expectError(await post(undefined, payment.transactionId, "confirm"), 401);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CLAIMED" },
    );
    expect((await findInvoice(invoice.id))?.paidCount).toBe(0);
    expect(notifications(notifyMock.notify, "payments.confirmed")).toHaveLength(0);
  });
});

describe("POST /admin/payments/transactions/{id}/reject — an operator refuses a receipt", () => {
  it("AC8 — FAILED, the kind is told it closed, and the payer is told the reason", async () => {
    const { owner, invoice, payment } = await claimed();
    const admin = await reviewer();
    const reason = "The amount on the receipt is not the amount owed.";

    const res = await post(admin.cookie, payment.transactionId, "reject", { reason });

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json()).toEqual({ transaction: { id: payment.transactionId, status: "FAILED" } });
    const row = await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "FAILED", reason },
    );
    expect(row.failedAt).not.toBeNull();
    expect(await findInvoice(invoice.id)).toMatchObject({
      status: "OPEN",
      paidCount: 0,
      closedCount: 1,
      closeReason: reason,
    });

    const told = notifications(notifyMock.notify, "payments.rejected");
    expect(told).toHaveLength(1);
    expect(told[0]!.payload).toMatchObject({ reason, amount: "120.00", kind: "fixture_invoice" });
    expect(told[0]!.options).toMatchObject({ user: owner.email });
    // And the payer reads it on their own payment.
    const mine = await app.inject({
      method: "GET",
      url: `/me/payments/${payment.transactionId}`,
      headers: { cookie: owner.cookie },
    });
    expect(mine.json()).toMatchObject({ payment: { status: "FAILED", rejectionReason: reason } });

    const audit = await prisma.auditLog.findMany({
      where: { action: "payment_transaction.rejected", targetId: payment.transactionId },
    });
    expect(audit.map((entry) => entry.actorId)).toEqual([admin.id]);

    // A second refusal is answered as the first was, and tells nobody again.
    expect((await post(admin.cookie, payment.transactionId, "reject", { reason })).statusCode).toBe(
      200,
    );
    expect((await findInvoice(invoice.id))?.closedCount).toBe(1);
    expect(notifications(notifyMock.notify, "payments.rejected")).toHaveLength(1);
  });

  it("without a reason, or with one longer than 300 characters, it is 422 and nothing is refused", async () => {
    const { invoice, payment } = await claimed();
    const admin = await reviewer();

    for (const body of [{}, { reason: "   " }, { reason: null }, { reason: "x".repeat(301) }]) {
      const res = await post(admin.cookie, payment.transactionId, "reject", body);
      expect(expectError(res, 422, "VALIDATION_FAILED").key).toBe(
        "payments.reject_reason_required",
      );
    }
    // 300 characters exactly is a reason.
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CLAIMED" },
    );
    expect((await findInvoice(invoice.id))?.closedCount).toBe(0);
    const longest = await post(admin.cookie, payment.transactionId, "reject", {
      reason: "y".repeat(300),
    });
    expect(longest.statusCode).toBe(200);
  });

  it("a confirmed payment cannot be refused (409), and an unknown id is 404", async () => {
    const { payment } = await claimed();
    const admin = await reviewer();
    await post(admin.cookie, payment.transactionId, "confirm");

    expectError(
      await post(admin.cookie, payment.transactionId, "reject", { reason: "Too late." }),
      409,
      "CONFLICT",
    );
    expectError(
      await post(admin.cookie, "no-such-transaction", "reject", { reason: "None." }),
      404,
      "NOT_FOUND",
    );
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CONFIRMED" },
    );
  });

  it("is refused to an operator without payments:review (403) and to an anonymous caller (401)", async () => {
    const { payment } = await claimed();
    expectError(
      await post((await bystander()).cookie, payment.transactionId, "reject", { reason: "No." }),
      403,
    );
    expectError(await post(undefined, payment.transactionId, "reject", { reason: "No." }), 401);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CLAIMED" },
    );
  });
});

describe("GET /admin/payments/transactions/{id}/receipt — the receipt, for the operator who may review the payment", () => {
  const read = (cookie: string | undefined, id: string) =>
    app.inject({
      method: "GET",
      url: `/admin/payments/transactions/${id}/receipt`,
      headers: cookie ? { cookie } : {},
    });

  it("🔴 a receipt whose opening cannot be recorded is not sent, and the next one is", async () => {
    const { payment } = await claimed();
    const opener = await reviewer();
    const lost = vi
      .spyOn(prisma.auditLog, "create")
      .mockRejectedValueOnce(new Error("the row is lost"));
    const res = await read(opener.cookie, payment.transactionId);
    lost.mockRestore();
    expect(expectError(res, 503).key).toBe("payments.receipt_not_recorded");
    expect(res.headers["content-disposition"]).toBeUndefined();
    expect((await read(opener.cookie, payment.transactionId)).statusCode).toBe(200);
  });

  it("AC6 — is read by a holder of payments:review, as a download, and by nobody else", async () => {
    const { owner, payment, assetId } = await claimed();

    const opener = await reviewer();
    const res = await read(opener.cookie, payment.transactionId);

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    // #158 F: an operator opening somebody's private file is on record.
    const opened = await prisma.auditLog.findFirstOrThrow({
      where: { action: "payment_receipt.opened", targetId: payment.transactionId },
    });
    expect(opened.actorId).toBe(opener.id);
    expect(opened.metadata).toEqual({ assetId });
    expect(res.headers["content-type"]).toContain("image/png");
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.rawPayload.subarray(1, 4).toString()).toBe("PNG");

    // Nobody else: an operator without the capability, the payer's own
    // session, a stranger, an anonymous caller, and the public media proxy.
    expectError(await read((await bystander()).cookie, payment.transactionId), 403);
    expect([401, 403]).toContain((await read(owner.cookie, payment.transactionId)).statusCode);
    expect([401, 403]).toContain(
      (await read((await asUser(app)).cookie, payment.transactionId)).statusCode,
    );
    expectError(await read(undefined, payment.transactionId), 401);
    expect((await app.inject({ method: "GET", url: `/media/${assetId}` })).statusCode).toBe(404);
  });

  it("a payment with no uploaded receipt, and an unknown id, are 404", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 900 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);
    const admin = await reviewer();

    const none = expectError(await read(admin.cookie, payment.transactionId), 404, "NOT_FOUND");
    expect(none.key).toBe("payments.receipt_not_found");
    expectError(await read(admin.cookie, "no-such-transaction"), 404, "NOT_FOUND");
  });
});
