import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";
import { giveSystemRole } from "../../helpers/actors.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

/**
 * The object store, in memory (#1091).
 *
 * The receipt upload writes BYTES, and without this the S3 client retries a
 * real endpoint that is not there — which is a 500 after fifty seconds rather
 * than a failure that names itself. Kept to the four commands this file can
 * reach, on the `case-documents.test.ts` shape.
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

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop, setSetting, guestCheckout, makeOfflineMethod, guestCartWith, ADDRESS } =
  await import("./_fixtures.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * The bank-transfer path: starting an offline attempt and claiming it paid
 * (M30 T30.20, #589).
 *
 * ## 🔴 This is where #862 stopped being a leak and became a robbery
 *
 * `POST /checkout/{orderId}/offline-payment/receipt` is how a customer asserts
 * *"I have sent the money."* Nothing is verified at this point — that is the
 * whole design, and it is why the attempt lands in an operator's confirmation
 * queue rather than settling the order.
 *
 * The refusal used to read `order.userId && order.userId !== requesterUserId`. A
 * guest order has `userId === null`, so the conjunction was false and the
 * refusal never fired: a caller **sending no cookie at all** could open an
 * attempt against somebody else's guest order and move it to `CLAIMED` with an
 * invented reference. An operator confirming it — which is what the queue is for
 * — marked the order paid, and the goods shipped with no money received.
 *
 * 🔴 It was a **stated decision**, not a forgotten guard, and `loadPayableOrder`
 * said so in as many words:
 *
 * > A user order requires its owner; a guest order is authorised by its id alone.
 *
 * Defensible for *reading* an order. Inherited, undiscussed, by an endpoint where
 * a stranger asserts that money has moved. The policy now lives in ONE place
 * (`order-access.ts`) so a future endpoint on this surface gets the rule by
 * asking for it rather than by somebody remembering to copy a sentence.
 *
 * A guest order records the hash of the `cart_token` it was placed from. S5/S6
 * are inverted; S5b/S6b are the sharper half — a stranger who has a cart of their
 * own holds a VALID token that is simply not this one, so a guard checking for
 * the presence of a token rather than its value would pass S5 and fail S5b.
 *
 * S7 is the control — the same calls against a signed-in customer's order are
 * refused — and it is what keeps the rest honest if ownership is ever removed
 * wholesale rather than fixed.
 *
 * ## What the admin half holds, and why it is not restated here
 *
 * A confirmation moving the order to paid exactly once, a rejection releasing it
 * back to payable, and the `orders:manage` capability on both, are held by
 * `test/integration/payments-offline.test.ts`. This document owns the customer
 * doors only.
 */
describe("POST /checkout/{orderId}/offline-payment — open a bank-transfer attempt", () => {
  let app: FastifyInstance;
  let shop: Shop;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
    const admin = await prisma.user.create({ data: { email: "root@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    await makeOfflineMethod(app, adminCookie, "bank");
  });

  const start = (orderId: string, paymentMethodKey: string, cookie?: string) =>
    app.inject({
      method: "POST",
      url: `/checkout/${orderId}/offline-payment`,
      ...(cookie ? { headers: { cookie } } : {}),
      payload: { paymentMethodKey },
    });

  it("S1 — an offline attempt opens PENDING with a tracking code and calls no gateway", async () => {
    const { orderId, cookie } = await guestCheckout(app, shop, "offline");

    const res = await start(orderId, "bank", cookie);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    const { payment } = res.json() as {
      payment: { transactionId: string; status: string; providerKey: string; trackingCode: string };
    };
    expect(payment).toMatchObject({ status: "PENDING", providerKey: "offline" });
    expect(payment.trackingCode).toBeTruthy();

    // Round-trip: the attempt is a row, and the order points back at it so a
    // receipt and a confirmation can find it.
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "PENDING", providerKey: "offline", relatedId: orderId },
    );
    await expectPersisted("order", { id: orderId }, { paymentProviderKey: "offline" });
  });

  it("S2 — a second, different input: starting twice returns the SAME attempt", async () => {
    const { orderId, cookie } = await guestCheckout(app, shop, "twice-offline");

    const first = await start(orderId, "bank", cookie);
    const second = await start(orderId, "bank", cookie);
    expect(second.statusCode).toBe(201);

    const idOf = (r: { json: () => unknown }) =>
      (r.json() as { payment: { transactionId: string } }).payment.transactionId;
    // Idempotent by `order-offline:<orderId>`. The count is what proves it —
    // both calls answer 201 with a tracking code either way.
    expect(idOf(second)).toBe(idOf(first));
    expect(await prisma.paymentTransaction.count({ where: { relatedId: orderId } })).toBe(1);
  });

  it("S3 — an unknown payment method key is refused and opens nothing", async () => {
    const { orderId, cookie } = await guestCheckout(app, shop, "unknown-method");
    expectError(await start(orderId, "no-such-method", cookie), 404);
    expect(await prisma.paymentTransaction.count({ where: { relatedId: orderId } })).toBe(0);
  });

  it("S4 — an unknown order id is a 404", async () => {
    expectError(await start("order-that-never-existed", "bank"), 404);
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("S5 404 — a STRANGER with no cookie cannot open an attempt on a guest's order (#862)", async () => {
    // INVERTED. It asserted the 201, and named the cause: `order.userId &&`
    // short-circuits for a guest order, so the refusal never fired.
    const { orderId } = await guestCheckout(app, shop, "victim-start");
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.userId).toBeNull();
    expect(order.guestTokenHash, "the order recorded no credential").toBeTruthy();

    // No cookie of any kind.
    expectError(await start(orderId, "bank"), 404);
    // The refusal has to leave nothing behind: an attempt row created before the
    // refusal would still reach the operator's queue.
    expect(await prisma.paymentTransaction.count({ where: { relatedId: orderId } })).toBe(0);
  });

  it("S5b 404 — somebody ELSE's cart token does not open an attempt either", async () => {
    // A stranger with a cart of their own holds a valid `cart_token`. A guard
    // that checked for the PRESENCE of one rather than its value would pass S5.
    const { orderId } = await guestCheckout(app, shop, "victim-start-b");
    const { cookie: someoneElse } = await guestCartWith(app, "bystander-start");

    expectError(await start(orderId, "bank", someoneElse), 404);
    expect(await prisma.paymentTransaction.count({ where: { relatedId: orderId } })).toBe(0);
  });

  it("🔴 S6 — the control: a stranger CANNOT open an attempt on a signed-in customer's order", async () => {
    const user = await prisma.user.create({ data: { email: "member@example.com" } });
    const memberCookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const { cookie: cartCk } = await guestCartWith(app, "member-order");
    const created = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: `${memberCookie}; ${cartCk}` },
      payload: { shippingMethodId: shop.homeMethodId, address: ADDRESS, consentAccepted: true },
    });
    const orderId = (created.json() as { order: { id: string } }).order.id;

    // 🔴 This is what proves the guard exists and works when reached — and what
    // stops a fix that removed ownership entirely from leaving S5 green.
    expectError(await start(orderId, "bank"), 404);
    expect(await prisma.paymentTransaction.count({ where: { relatedId: orderId } })).toBe(0);
  });
});

describe("POST /checkout/{orderId}/offline-payment/receipt — claim the transfer sent", () => {
  let app: FastifyInstance;
  let shop: Shop;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
    const admin = await prisma.user.create({ data: { email: "root@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    await makeOfflineMethod(app, adminCookie, "bank");
  });

  const submit = (orderId: string, payload: Record<string, unknown>, cookie?: string) =>
    app.inject({
      method: "POST",
      url: `/checkout/${orderId}/offline-payment/receipt`,
      ...(cookie ? { headers: { cookie } } : {}),
      payload,
    });

  /** A guest order with an offline attempt already open. */
  async function claimable(slug: string) {
    const { orderId, cookie } = await guestCheckout(app, shop, slug);
    const started = await app.inject({
      method: "POST",
      url: `/checkout/${orderId}/offline-payment`,
      headers: { cookie },
      payload: { paymentMethodKey: "bank" },
    });
    expect(started.statusCode, started.body.slice(0, 200)).toBe(201);
    return { orderId, cookie };
  }

  it("S1 — a bank reference moves the attempt to CLAIMED", async () => {
    const { orderId, cookie } = await claimable("claimed");

    const res = await submit(orderId, { reference: "IT-BANK-9911" }, cookie);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect((res.json() as { payment: { status: string } }).payment.status).toBe("CLAIMED");

    // Round-trip: CLAIMED on the row, and the order is NOT paid — a claim is an
    // assertion awaiting an operator, never a settlement.
    await expectPersisted("paymentTransaction", { relatedId: orderId }, { status: "CLAIMED" });
    await expectPersisted("order", { id: orderId }, { paymentStatus: "PENDING" });
  });

  it("S2 — a second, different input: claiming again is accepted and stays CLAIMED", async () => {
    const { orderId, cookie } = await claimable("reclaim");
    await submit(orderId, { reference: "FIRST-REF" }, cookie);

    const again = await submit(orderId, { reference: "SECOND-REF" }, cookie);
    expect([200, 409]).toContain(again.statusCode);
    // Either answer is defensible; what must not happen is a second transaction.
    expect(await prisma.paymentTransaction.count({ where: { relatedId: orderId } })).toBe(1);
    await expectPersisted("order", { id: orderId }, { paymentStatus: "PENDING" });
  });

  it("🔴 S3 — a receipt with no proof at all is refused", async () => {
    const { orderId, cookie } = await claimable("noproof");

    const res = await submit(orderId, {}, cookie);
    // At least one of a reference or an uploaded asset. A claim with neither is
    // an assertion with nothing behind it, and an operator confirming it would
    // have nothing to check against a bank statement.
    expect([400, 422]).toContain(res.statusCode);
    await expectPersisted("paymentTransaction", { relatedId: orderId }, { status: "PENDING" });
  });

  it("🔴 S4 — a receipt naming an asset id that does not exist is refused", async () => {
    const { orderId, cookie } = await claimable("badasset");

    const res = await submit(orderId, { receiptAssetId: "asset-that-never-existed" }, cookie);
    expect([400, 404, 422]).toContain(res.statusCode);
    await expectPersisted("paymentTransaction", { relatedId: orderId }, { status: "PENDING" });
  });

  const upload = (orderId: string, cookie?: string, over: Record<string, string> = {}) => {
    const boundary = "----receipt";
    const filename = over.filename ?? "slip.png";
    const contentType = over.contentType ?? "image/png";
    // A one-pixel PNG: real bytes, because the policy sniffs the type rather
    // than trusting the part's header.
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        `Content-Type: ${contentType}\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    return app.inject({
      method: "POST",
      url: `/checkout/${orderId}/offline-payment/receipt/upload`,
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
        ...(cookie ? { cookie } : {}),
      },
      payload: Buffer.concat([head, bytes, tail]),
    });
  };

  it("U1 201 — the receipt has a door of its own, and what it stores is private (#1091)", async () => {
    // 🔴 There was NO door. `grep -rn "receipt" src/routes/` found the submit
    // and the two admin confirm/reject routes and nothing that accepts bytes,
    // so a customer could not produce a legitimate `receiptAssetId` at all —
    // and the submit checked only that the id named a row. The field's only
    // reachable values were ids they were never meant to have.
    const { orderId, cookie } = await claimable("receipt-upload");

    const res = await upload(orderId, cookie);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const { assetId } = res.json() as { assetId: string };
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
    // 🔒 The three properties that make the id worth accepting later: stamped
    // for THIS order, unspent, and stored under a private policy — a transfer
    // receipt names a bank account.
    expect(asset.uploadIntent).toBe(`payment_receipt:${orderId}`);
    expect(asset.uploadIntentUsedAt).toBeNull();
    // A GUEST, and that is the whole block: `claimable` checks out without an
    // account, because the submit endpoint beside this one is
    // `authenticateOptional` and a door only members could reach would leave
    // the guest half of the flow exactly where #1091 found it. `createdById`
    // being null is what lets the same guest cite it — the actor half of
    // `assetReferenceRefusal` matches null to null.
    expect(asset.createdById).toBeNull();
    const policy = await prisma.uploadPolicy.findUniqueOrThrow({
      where: { id: asset.uploadPolicyId! },
    });
    expect(policy.key).toBe("payment_receipt");
    expect(policy.isPrivate).toBe(true);
    // The body locates nothing: no URL, no storage key.
    expect(res.body).not.toContain(asset.storageKey);
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("U2 200 — the uploaded id is accepted, and spent (#1091)", async () => {
    const { orderId, cookie } = await claimable("receipt-cite");
    const { assetId } = (await upload(orderId, cookie)).json() as { assetId: string };

    const res = await submit(orderId, { receiptAssetId: assetId }, cookie);

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    await expectPersisted("paymentTransaction", { relatedId: orderId }, { status: "CLAIMED" });
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
    expect(asset.uploadIntentUsedAt, "the intent must be single-use").not.toBeNull();
  });

  it("🔴 U3 — a receipt uploaded for ANOTHER order is refused (#1091)", async () => {
    // The shape the issue is about, in its mildest form: the caller owns both
    // orders and still may not move a receipt between them, because a payment
    // proof that is not about this payment is not proof.
    const mine = await claimable("receipt-mine");
    const other = await claimable("receipt-other");
    const { assetId } = (await upload(other.orderId, other.cookie)).json() as { assetId: string };

    const res = await submit(mine.orderId, { receiptAssetId: assetId }, mine.cookie);

    expect([400, 404, 422]).toContain(res.statusCode);
    await expectPersisted("paymentTransaction", { relatedId: mine.orderId }, { status: "PENDING" });
  });

  it("🔴 U4 — an asset with no intent at all is refused (#1091)", async () => {
    // The sharp form. Before #1091 this passed: any row in the `assets` table
    // could be cited, so an operator opening the payment to confirm it would be
    // shown somebody's case document, and the payment record would assert a
    // relationship that does not exist.
    const { orderId, cookie } = await claimable("receipt-borrowed");
    const borrowed = await prisma.asset.create({
      data: {
        kind: "RAW",
        storageKey: `media/${Math.random().toString(36).slice(2)}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 100,
        originalName: "someone-elses-passport.pdf",
        checksum: `sum-${Math.random().toString(36).slice(2)}`,
      },
    });

    const res = await submit(orderId, { receiptAssetId: borrowed.id }, cookie);

    expect([400, 404, 422]).toContain(res.statusCode);
    await expectPersisted("paymentTransaction", { relatedId: orderId }, { status: "PENDING" });
  });

  it("🔴 U5 — the same receipt cannot be submitted twice (#1091)", async () => {
    const first = await claimable("receipt-spend-1");
    const second = await claimable("receipt-spend-2");
    const { assetId } = (await upload(first.orderId, first.cookie)).json() as { assetId: string };
    expect(
      (await submit(first.orderId, { receiptAssetId: assetId }, first.cookie)).statusCode,
    ).toBe(200);

    const reused = await submit(second.orderId, { receiptAssetId: assetId }, second.cookie);

    expect([400, 404, 422]).toContain(reused.statusCode);
    await expectPersisted(
      "paymentTransaction",
      { relatedId: second.orderId },
      { status: "PENDING" },
    );
  });

  it("U7 404 — a stranger cannot upload against somebody else's order (#1091)", async () => {
    // The same access rule as the submit, through the same `loadPayableOrder`,
    // and the same 404 rather than a 403: a 403 would confirm the id names a
    // real order, which is the one bit the caller was missing.
    const { orderId } = await claimable("receipt-stranger");
    const { cookie: someoneElse } = await guestCartWith(app, "bystander-upload");

    expectError(await upload(orderId), 404);
    expectError(await upload(orderId, someoneElse), 404);
    expect(
      await prisma.asset.count({ where: { uploadIntent: `payment_receipt:${orderId}` } }),
    ).toBe(0);
  });

  it("U8 — a file the policy does not accept is refused (#1091)", async () => {
    const { orderId, cookie } = await claimable("receipt-badtype");

    const res = await upload(orderId, cookie, {
      filename: "payload.html",
      contentType: "text/html",
    });

    expect(res.statusCode, res.body.slice(0, 200)).toBeGreaterThanOrEqual(400);
    expect(
      await prisma.asset.count({ where: { uploadIntent: `payment_receipt:${orderId}` } }),
    ).toBe(0);
  });

  it("S5 — an order with no offline attempt to claim is a 404", async () => {
    const { orderId, cookie } = await guestCheckout(app, shop, "noattempt");
    expectError(await submit(orderId, { reference: "REF" }, cookie), 404);
  });

  it("S6 404 — a STRANGER cannot claim a guest's order paid with a forged reference (#862)", async () => {
    // INVERTED, and this is the serious half of #862. It asserted the 200: the
    // attempt moved to CLAIMED and sat in the operator's confirmation queue
    // looking exactly like a genuine claim, so confirming it — which is what
    // that queue is for — marked the order paid and shipped the goods with no
    // money received.
    const { orderId } = await claimable("victim-receipt");

    // No cookie of any kind. A reference the caller invented.
    expectError(await submit(orderId, { reference: "FORGED-BANK-REF" }), 404);

    // The STATUS, not the response: a refusal that still moved the row would
    // leave the forged claim in the queue regardless of what the caller was told.
    await expectPersisted("paymentTransaction", { relatedId: orderId }, { status: "PENDING" });
  });

  it("S6b 404 — and not with somebody else's cart token", async () => {
    const { orderId } = await claimable("victim-receipt-b");
    const { cookie: someoneElse } = await guestCartWith(app, "bystander-receipt");

    expectError(await submit(orderId, { reference: "FORGED-BANK-REF" }, someoneElse), 404);
    await expectPersisted("paymentTransaction", { relatedId: orderId }, { status: "PENDING" });
  });

  it("🔴 S7 — the control: a stranger CANNOT claim a signed-in customer's order", async () => {
    const user = await prisma.user.create({ data: { email: "member2@example.com" } });
    const memberCookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const { cookie: cartCk } = await guestCartWith(app, "member-receipt");
    const created = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: `${memberCookie}; ${cartCk}` },
      payload: { shippingMethodId: shop.homeMethodId, address: ADDRESS, consentAccepted: true },
    });
    const orderId = (created.json() as { order: { id: string } }).order.id;
    await app.inject({
      method: "POST",
      url: `/checkout/${orderId}/offline-payment`,
      headers: { cookie: memberCookie },
      payload: { paymentMethodKey: "bank" },
    });

    expectError(await submit(orderId, { reference: "FORGED" }), 404);
    // 🔴 Still PENDING — the forged claim did not reach it.
    await expectPersisted("paymentTransaction", { relatedId: orderId }, { status: "PENDING" });
  });

  it("S8 — the receipt response is private and must not be cached", async () => {
    const { orderId, cookie } = await claimable("nocache-receipt");
    const res = await submit(orderId, { reference: "REF-1" }, cookie);
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("S9 — eight simultaneous submissions claim the attempt exactly once (#1019)", async () => {
    // #1019 was filed with no reproduction, which is why it outlived #884 next
    // door: `claimPaymentTransaction` read the status, checked it, and then
    // wrote with `where: { id }`, returning `changed: current.status ===
    // "PENDING"` — a value from the previous statement. Every concurrent
    // submitter was told it had claimed the attempt, and each one appended its
    // own `payment_receipt_submitted` event to the order.
    //
    // Nothing about the payment row itself looked wrong: one attempt, status
    // CLAIMED, one `claimedAt`. The damage was entirely in what `changed`
    // caused, which is the same silence #884 had — and why a test over the
    // CONSEQUENCE is the only one that would have caught either.
    const { orderId, cookie } = await claimable("concurrent-receipt");

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => submit(orderId, { reference: `REF-RACE-${i}` }, cookie)),
    );

    // Every submitter is answered. A lost claim is not an error — the receipt
    // arrived, it is on the row, and the attempt is claimed.
    expect(results.map((r) => r.statusCode)).toEqual(Array(8).fill(200));
    for (const res of results) {
      expect((res.json() as { payment: { status: string } }).payment.status).toBe("CLAIMED");
    }

    const events = await prisma.orderEvent.count({
      where: { orderId, type: "payment_receipt_submitted" },
    });
    expect(
      events,
      "eight simultaneous receipt submissions appended ${events} events. Exactly one caller can " +
        "move the attempt out of PENDING, so exactly one can be told it did — `changed` is the " +
        "database's answer now, not a comparison against a value read a statement earlier.",
    ).toBe(1);

    // And the row is claimed once, carrying one of the references.
    const row = await prisma.paymentTransaction.findFirstOrThrow({ where: { relatedId: orderId } });
    expect(row.status).toBe("CLAIMED");
    expect(row.bankRef).toMatch(/^REF-RACE-\d$/);
  });
});
