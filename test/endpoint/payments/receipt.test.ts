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
      if (command.__type === "head") {
        const body = objects.get(key);
        if (!body) throw Object.assign(new Error("NotFound"), { name: "NotFound" });
        return { ContentLength: body.length };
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
  // An upload reusing an object another row stored looks at it first (#178).
  class HeadObjectCommand {
    __type = "head";
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand };
});

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { setFeature } = await import("../../helpers/features.js");
const { updatePaymentMethodAdmin } =
  await import("../../../src/services/payments/payment-method.service.js");
const { createInvoice, findInvoice } =
  await import("../../fixtures/modules/payable-invoices/module.js");
const { METHOD, MODULES, notifications, prepareStorage, resetAll, started, uploadReceipt } =
  await import("./_fixtures.js");

/**
 * The payer's proof of an offline payment, for a payment of any kind (M81
 * T81.8): the receipt's bytes and the claim. In an instance with no shop
 * (AC15), so nothing here can be leaning on an order.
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

type Person = Awaited<ReturnType<typeof asUser>>;

/** A person with an invoice and an open offline payment for it. */
async function awaitingReceipt(amountMinor = 7_500) {
  const owner: Person = await asUser(app);
  const invoice = await createInvoice({ userId: owner.id, amountMinor });
  const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);
  return { owner, invoice, payment };
}

const claim = (cookie: string | undefined, id: string, body: unknown) =>
  app.inject({
    method: "POST",
    url: `/me/payments/${id}/receipt`,
    headers: cookie ? { cookie } : {},
    payload: body as never,
  });

describe("POST /me/payments/{id}/receipt/upload — the receipt's bytes", () => {
  it("AC6 — stores the receipt privately, for THIS payment, and answers only its id", async () => {
    const { owner, payment } = await awaitingReceipt();

    const res = await uploadReceipt(app, owner.cookie, payment.transactionId);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const { assetId } = res.json() as { assetId: string };
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
    // The intent names the PAYMENT, not the record: a receipt uploaded for one
    // payment is not a receipt for another payment of the same invoice.
    expect(asset.uploadIntent).toBe(`payment_receipt:${payment.transactionId}`);
    expect(asset.uploadIntentUsedAt).toBeNull();
    expect(asset.createdById).toBe(owner.id);
    const policy = await prisma.uploadPolicy.findUniqueOrThrow({
      where: { id: asset.uploadPolicyId! },
    });
    expect(policy).toMatchObject({ key: "payment_receipt", isPrivate: true });
    // The body locates nothing: no URL, no storage key.
    expect(res.body).not.toContain(asset.storageKey);
    expect(res.headers["cache-control"]).toContain("no-store");
    // 🔒 Private means the public media proxy does not serve it, to anybody.
    const publicRead = await app.inject({ method: "GET", url: `/media/${assetId}` });
    expect(publicRead.statusCode).toBe(404);
    // Uploading claims nothing.
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "PENDING" },
    );
  });

  it("a second, different input: a PDF is taken; a file the policy does not accept is refused", async () => {
    const { owner, payment } = await awaitingReceipt();
    const pdf = await uploadReceipt(app, owner.cookie, payment.transactionId, {
      filename: "slip.pdf",
      contentType: "application/pdf",
      bytes: Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"),
    });
    expect(pdf.statusCode, pdf.body.slice(0, 300)).toBe(201);

    const script = await uploadReceipt(app, owner.cookie, payment.transactionId, {
      filename: "slip.html",
      contentType: "text/html",
      bytes: Buffer.from("<html><script>alert(1)</script></html>"),
    });
    expect([400, 415, 422]).toContain(script.statusCode);
    expect(await prisma.asset.count()).toBe(1);
  });

  it("a payment that is not an open offline one is 409 payments.not_awaiting_receipt", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const gateway = await started(app, owner.cookie, invoice.id, METHOD.redirect);
    const closed = await started(app, owner.cookie, invoice.id, METHOD.offline);
    await prisma.paymentTransaction.update({
      where: { id: closed.transactionId },
      data: { status: "FAILED" },
    });

    for (const id of [gateway.transactionId, closed.transactionId]) {
      const res = await uploadReceipt(app, owner.cookie, id);
      expect(expectError(res, 409, "CONFLICT").key).toBe("payments.not_awaiting_receipt");
    }
    expect(await prisma.asset.count()).toBe(0);
  });

  it("AC9 — another person's payment, and an unknown one, are 404 and store nothing; anonymous is 401", async () => {
    const { payment } = await awaitingReceipt();
    const stranger = await asUser(app);

    expectError(await uploadReceipt(app, stranger.cookie, payment.transactionId), 404, "NOT_FOUND");
    expectError(await uploadReceipt(app, stranger.cookie, "no-such-payment"), 404, "NOT_FOUND");
    expectError(await uploadReceipt(app, undefined, payment.transactionId), 401);
    expect(await prisma.asset.count()).toBe(0);
  });

  it("with the feature off the route is 404, and nothing is stored", async () => {
    const { owner, payment } = await awaitingReceipt();
    await setFeature("payments", false);
    expect((await uploadReceipt(app, owner.cookie, payment.transactionId)).statusCode).toBe(404);
    expect(await prisma.asset.count()).toBe(0);
  });
});

describe("POST /me/payments/{id}/receipt — the claim that an offline payment was made", () => {
  it("AC6 — an uploaded receipt moves the payment to CLAIMED, spends the receipt, and tells ops the kind and the amount, once", async () => {
    const { owner, invoice, payment } = await awaitingReceipt(7_500);
    const { assetId } = (await uploadReceipt(app, owner.cookie, payment.transactionId)).json() as {
      assetId: string;
    };

    const res = await claim(owner.cookie, payment.transactionId, { receiptAssetId: assetId });

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json()).toMatchObject({
      payment: { transactionId: payment.transactionId, status: "CLAIMED", awaitingReceipt: true },
    });
    const row = await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CLAIMED", receiptAssetId: assetId },
    );
    expect(row.claimedAt).not.toBeNull();
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
    expect(asset.uploadIntentUsedAt, "the intent must be single-use").not.toBeNull();
    // A claim is the payer's word: the module is told nothing until it is confirmed.
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });

    const told = notifications(notifyMock.notify, "payments.receipt_submitted");
    expect(told).toHaveLength(1);
    expect(told[0]!.payload).toMatchObject({
      transactionId: payment.transactionId,
      kind: "fixture_invoice",
      amount: "75.00",
      currency: "EUR",
      trackingCode: payment.trackingCode,
    });
    // The payer by the name the panel shows, never by address.
    expect(told[0]!.payload.payer).toBeTruthy();
    expect(told[0]!.payload.payer).not.toContain("@");
    expect(told[0]!.options.dedupeKey).toBe(`payment-receipt:${payment.transactionId}`);
  });

  it("a second, different input: a bank reference alone claims it, and a second proof moves nothing and tells nobody again", async () => {
    const { owner, payment } = await awaitingReceipt();

    const first = await claim(owner.cookie, payment.transactionId, { reference: "  TRX-99812 " });
    const second = await claim(owner.cookie, payment.transactionId, { reference: "TRX-99813" });

    expect(first.statusCode, first.body.slice(0, 200)).toBe(200);
    expect(second.statusCode).toBe(200);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CLAIMED", bankRef: "TRX-99813" },
    );
    expect(notifications(notifyMock.notify, "payments.receipt_submitted")).toHaveLength(1);
    // The reference is the desk's to read, not the payer's own view's.
    expect(second.body).not.toContain("TRX-99813");
  });

  it("🔴 #257: proof sent in two steps is kept whole, in either order; a half given again replaces its own", async () => {
    const { owner, payment } = await awaitingReceipt();
    const send = async (body: Record<string, unknown>) =>
      expect((await claim(owner.cookie, payment.transactionId, body)).statusCode).toBe(200);
    const upload = async () =>
      (
        (await uploadReceipt(app, owner.cookie, payment.transactionId)).json() as {
          assetId: string;
        }
      ).assetId;
    const kept = async () => {
      const row = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: payment.transactionId },
      });
      return [row.bankRef, row.receiptAssetId];
    };

    await send({ reference: "TRX-1" });
    const first = await upload();
    await send({ receiptAssetId: first });
    expect(await kept()).toEqual(["TRX-1", first]);

    await send({ reference: "TRX-2" });
    expect(await kept()).toEqual(["TRX-2", first]);
  });

  it("no proof at all is a 422, and the payment stays PENDING", async () => {
    const { owner, payment } = await awaitingReceipt();
    const res = await claim(owner.cookie, payment.transactionId, {});
    expect(expectError(res, 422, "VALIDATION_FAILED").key).toBe("payment.receipt_required");
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "PENDING" },
    );
    expect(notifications(notifyMock.notify, "payments.receipt_submitted")).toHaveLength(0);
  });

  it("AC9 — a receipt uploaded for one payment cannot be claimed on another, nor by another person, nor twice", async () => {
    const { owner, invoice, payment } = await awaitingReceipt();
    const other = await started(app, owner.cookie, invoice.id, METHOD.offline);
    const { assetId } = (await uploadReceipt(app, owner.cookie, payment.transactionId)).json() as {
      assetId: string;
    };

    // On the payer's OTHER payment of the same invoice.
    const crossed = await claim(owner.cookie, other.transactionId, { receiptAssetId: assetId });
    expect(expectError(crossed, 422, "VALIDATION_FAILED").key).toBe(
      "payment.receipt_asset_not_found",
    );
    // An id that names nothing answers the same thing: no oracle for which ids exist.
    const missing = await claim(owner.cookie, other.transactionId, { receiptAssetId: "no-asset" });
    expect(expectError(missing, 422, "VALIDATION_FAILED").message).toBe(
      expectError(crossed, 422, "VALIDATION_FAILED").message,
    );
    await expectPersisted("paymentTransaction", { id: other.transactionId }, { status: "PENDING" });
    expect(
      (await prisma.asset.findUniqueOrThrow({ where: { id: assetId } })).uploadIntentUsedAt,
    ).toBeNull();

    // On its own payment it is taken, once.
    expect(
      (await claim(owner.cookie, payment.transactionId, { receiptAssetId: assetId })).statusCode,
    ).toBe(200);
    const spent = await claim(owner.cookie, payment.transactionId, { receiptAssetId: assetId });
    expect(expectError(spent, 422, "VALIDATION_FAILED").key).toBe(
      "payment.receipt_asset_not_found",
    );
  });

  it("🔴 F-168: a method trashed or renamed after the payer started still takes their receipt", async () => {
    const trashed = await awaitingReceipt();
    await prisma.paymentMethod.update({
      where: { key: METHOD.offline },
      data: { deletedAt: new Date() },
    });
    // The payer's own view says the same as the route: still awaiting, instructions kept.
    const view = await app.inject({
      method: "GET",
      url: `/me/payments/${trashed.payment.transactionId}`,
      headers: { cookie: trashed.owner.cookie },
    });
    expect(view.json()).toMatchObject({
      payment: { awaitingReceipt: true, instructions: expect.stringContaining("IBAN") },
    });
    const upload = await uploadReceipt(app, trashed.owner.cookie, trashed.payment.transactionId);
    expect(
      upload.statusCode,
      "a payer who had started a transfer was told it no longer awaits a receipt, because the " +
        "method it was started through is in the trash",
    ).toBe(201);
    const claimed = await claim(trashed.owner.cookie, trashed.payment.transactionId, {
      receiptAssetId: (upload.json() as { assetId: string }).assetId,
    });
    expect(claimed.statusCode, claimed.body.slice(0, 300)).toBe(200);
    await expectPersisted(
      "paymentTransaction",
      { id: trashed.payment.transactionId },
      { status: "CLAIMED" },
    );

    // Renamed: the attempt names a key no method has any more.
    await prisma.paymentMethod.update({
      where: { key: METHOD.offline },
      data: { deletedAt: null },
    });
    const renamed = await awaitingReceipt();
    // As the operator does it: through the method's own update, which carries the
    // new key to the payments made through the old one.
    const method = await prisma.paymentMethod.findUniqueOrThrow({ where: { key: METHOD.offline } });
    await updatePaymentMethodAdmin(method.id, { key: "pay_transfer_v2" });
    const afterRename = await uploadReceipt(
      app,
      renamed.owner.cookie,
      renamed.payment.transactionId,
    );
    expect(afterRename.statusCode, afterRename.body.slice(0, 300)).toBe(201);
  });

  it("AC9 — another person's payment is a 404 and is not claimed; an anonymous caller is 401", async () => {
    const { payment } = await awaitingReceipt();
    const stranger = await asUser(app);

    const res = await claim(stranger.cookie, payment.transactionId, { reference: "FORGED-1" });

    expect(expectError(res, 404, "NOT_FOUND").key).toBe("payments.payment_not_found");
    expectError(await claim(undefined, payment.transactionId, { reference: "FORGED-2" }), 401);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "PENDING", bankRef: null },
    );
    expect(notifications(notifyMock.notify, "payments.receipt_submitted")).toHaveLength(0);
  });

  it("a gateway's payment, and a settled one, are 409 payments.not_awaiting_receipt", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const gateway = await started(app, owner.cookie, invoice.id, METHOD.redirect);
    const settled = await started(app, owner.cookie, invoice.id, METHOD.offline);
    await prisma.paymentTransaction.update({
      where: { id: settled.transactionId },
      data: { status: "CONFIRMED" },
    });

    for (const id of [gateway.transactionId, settled.transactionId]) {
      const res = await claim(owner.cookie, id, { reference: "TRX-1" });
      expect(expectError(res, 409, "CONFLICT").key).toBe("payments.not_awaiting_receipt");
    }
    await expectPersisted(
      "paymentTransaction",
      { id: gateway.transactionId },
      { status: "PENDING" },
    );
  });

  it("a body field the route does not take is a 400 naming it", async () => {
    const { owner, payment } = await awaitingReceipt();
    expectValidationError(
      await claim(owner.cookie, payment.transactionId, { reference: "R", status: "CONFIRMED" }),
    );
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "PENDING" },
    );
  });

  it("with the feature off the route is 404, and nothing is claimed", async () => {
    const { owner, payment } = await awaitingReceipt();
    await setFeature("payments", false);
    expect((await claim(owner.cookie, payment.transactionId, { reference: "R" })).statusCode).toBe(
      404,
    );
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "PENDING" },
    );
  });
});
