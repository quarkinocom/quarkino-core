import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /webhooks/notifications/{providerKey}  (tier 3, machine).
 * Scenarios: docs/endpoints/scenarios/webhooks/POST_webhooks_notifications_providerKey.md
 * Depends on: none — the provider calls back after a send it already accepted.
 *
 * 🔴 THIS IS THE ONE OF THE FOUR THAT GETS IDEMPOTENCE RIGHT.
 *
 * `recordReceipt` inserts and catches the unique violation instead of asking
 * first, and its own comment is the rule the other three are measured against:
 * "Check-then-insert is the canonical webhook race and it loses under exactly
 * the concurrency a retrying provider produces." The Stripe surface does ask
 * first (#882) and the payment settlement decides `changed` with a read (#884).
 * This file asserts the correct behaviour so the contrast is in the repository
 * rather than only in two issue descriptions.
 *
 * The race itself and the 24-hour expiry are covered in depth by
 * `test/integration/notification-receipt-webhook.test.ts`, which drives two
 * concurrent inserts and the sweep directly. This file is the ENDPOINT's half:
 * what a provider sees, and that it sees the same thing whatever it asks about.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  documentRenderQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
  scheduleNotificationReminders: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { expectRowCount } = await import("../../helpers/round-trip.js");
const { sweepUnresolvedReceipts, RECEIPT_PARK_WINDOW_MS } =
  await import("../../../src/services/notifications/receipts.service.js");
const { postSigned, sign, TWILIO_SECRET } = await import("./_fixtures.js");

let app: FastifyInstance;
const URL = "/webhooks/notifications/SMS_TWILIO";

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

/** An active SMS channel whose secret signs the callbacks. */
async function armedChannel(): Promise<string> {
  const channel = await prisma.notificationChannel.create({
    data: {
      name: `Twilio ${Math.random().toString(36).slice(2)}`,
      type: "SMS_TWILIO",
      isActive: true,
      config: {
        accountSid: `AC${"0".repeat(32)}`,
        authToken: encryptSecret("t"),
        fromNumber: "+15550000000",
        // The secret lives on the CHANNEL, not in an env var — an instance may
        // run two gateway accounts and each signs with its own.
        webhookSecret: encryptSecret(TWILIO_SECRET),
      },
    },
  });
  return channel.id;
}

/** An attempt a callback can name. */
async function seedAttempt(channelId: string): Promise<string> {
  const delivery = await prisma.notificationDelivery.create({
    data: {
      eventKey: "order.confirmation",
      channelType: "SMS_TWILIO",
      channelKind: "sms",
      channelId,
      audience: "USER",
      recipient: "+15551234567",
      status: "SENT",
    },
  });
  const attempt = await prisma.notificationAttempt.create({
    data: {
      deliveryId: delivery.id,
      routePosition: 0,
      attemptNumber: 1,
      channelId,
      channelType: "SMS_TWILIO",
      outcome: "OK",
    },
  });
  return attempt.id;
}

const receipt = (attemptId: string, sid: string, status = "delivered") =>
  JSON.stringify({ MessageSid: sid, attemptId, MessageStatus: status });

const send = (raw: string, secret = TWILIO_SECRET) => postSigned(app, URL, raw, sign(raw, secret));

/**
 * Headers that must match, excluding the per-request rate-limit counters.
 *
 * The bundle's AC 5 asks for byte-identical "status, headers and body". A
 * counter that decrements on every request cannot be identical between two
 * requests and says nothing about the attempt — so it is excluded BY NAME
 * rather than by comparing bodies only and calling that headers.
 */
const VOLATILE = new Set(["date", "x-ratelimit-remaining", "x-ratelimit-reset"]);
function stableHeaders(headers: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers)
      .filter(([key]) => !VOLATILE.has(key.toLowerCase()))
      .map(([key, value]) => [key.toLowerCase(), String(value)])
      .sort(),
  );
}

describe("POST /webhooks/notifications/{providerKey} — a provider's delivery receipt", () => {
  it("S1 202 — a verified receipt for a known attempt is applied to the attempt", async () => {
    const channelId = await armedChannel();
    const attemptId = await seedAttempt(channelId);

    const res = await send(receipt(attemptId, "SM1"));
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: true });

    // The 202 says nothing about what happened, by design — so the outcome is
    // read from the rows.
    const attempt = await prisma.notificationAttempt.findUniqueOrThrow({
      where: { id: attemptId },
    });
    expect(attempt.receiptState).toBe("delivered");
    expect(attempt.receiptAt).not.toBeNull();
    await expectRowCount("notificationReceipt", { attemptId, resolvedAt: null }, 0);
  });

  it("S2 202 — a terminal failure is the second verified path, and carries its code", async () => {
    const channelId = await armedChannel();
    const attemptId = await seedAttempt(channelId);

    const raw = JSON.stringify({
      MessageSid: "SM2",
      attemptId,
      MessageStatus: "undelivered",
      ErrorCode: "30003",
    });
    expect((await send(raw)).statusCode).toBe(202);

    const attempt = await prisma.notificationAttempt.findUniqueOrThrow({
      where: { id: attemptId },
    });
    expect(attempt.receiptState).toBe("undelivered");
    expect(attempt.receiptCode).toBe("30003");
  });

  it("S3 202 — 🔴 a known and an unknown attempt are answered identically (bundle AC 5)", async () => {
    const channelId = await armedChannel();
    const attemptId = await seedAttempt(channelId);

    const known = await send(receipt(attemptId, "SM-known"));
    const unknown = await send(receipt("cmnot0000000000000000000", "SM-unknown"));

    // Compared between two ACTUAL responses, not two expectations that happen
    // to agree: a later change adding a reason to one of them reopens the
    // oracle and fails here. Anything else makes a signed endpoint a way to ask
    // whether we sent a particular message.
    expect(known.statusCode).toBe(unknown.statusCode);
    expect(known.body).toBe(unknown.body);
    expect(stableHeaders(known.headers)).toEqual(stableHeaders(unknown.headers));

    // And the two really did take different paths, or the comparison is vacuous.
    await expectRowCount("notificationReceipt", { attemptId }, 1);
    await expectRowCount(
      "notificationReceipt",
      { attemptId: "cmnot0000000000000000000", resolvedAt: null },
      1,
    );
  });

  it("S4 202 — a duplicate and an unreadable payload answer the same way too (AC 5)", async () => {
    const channelId = await armedChannel();
    const attemptId = await seedAttempt(channelId);
    const raw = receipt(attemptId, "SM-dup");

    const first = await send(raw);
    const duplicate = await send(raw);
    const junk = await postSigned(app, URL, "not json", sign("not json", TWILIO_SECRET));

    for (const other of [duplicate, junk]) {
      expect(other.statusCode).toBe(first.statusCode);
      expect(other.body).toBe(first.body);
      expect(stableHeaders(other.headers)).toEqual(stableHeaders(first.headers));
    }
    // The duplicate really was deduplicated — one row, by the unique constraint
    // on (providerKey, eventId) and a caught violation, never a prior SELECT.
    await expectRowCount("notificationReceipt", { eventId: "SM-dup" }, 1);
  });

  it("S5 404 — an unknown provider key is refused before any secret is read", async () => {
    const raw = receipt("x", "SM1");
    const signed = await postSigned(
      app,
      "/webhooks/notifications/NOT_A_PROVIDER",
      raw,
      sign(raw, TWILIO_SECRET),
    );
    expect(signed.statusCode).toBe(404);
    expect(signed.json()).toEqual({ error: "unknown_provider" });

    // A provider that exists but does not do receipts is also a 404: the
    // question is "does this surface accept callbacks", not "is this a channel".
    const noReceipts = await postSigned(app, "/webhooks/notifications/EMAIL_SMTP", raw, undefined);
    expect(noReceipts.statusCode).toBe(404);
    expect(noReceipts.body).toBe(signed.body);
  });

  it("S6 503 — no armed channel of that type is distinguishable from a bad signature (AC 2)", async () => {
    const raw = receipt("x", "SM1");
    // No channel at all: the surface exists and is not armed.
    const unarmed = await send(raw);
    expect(unarmed.statusCode).toBe(503);
    expect(unarmed.json()).toEqual({ error: "webhook_not_configured" });

    await armedChannel();
    const forged = await postSigned(app, URL, raw, sign(raw, "not-the-secret"));
    expect(forged.statusCode).toBe(401);
    expect(forged.json()).toEqual({ error: "invalid_signature" });
    expect(unarmed.statusCode).not.toBe(forged.statusCode);
  });

  it("S7 401 — 🔴 a valid signature over MODIFIED content is refused (bundle AC 1)", async () => {
    const channelId = await armedChannel();
    const attemptId = await seedAttempt(channelId);
    const raw = receipt(attemptId, "SM-tamper", "undelivered");
    const signature = sign(raw, TWILIO_SECRET);
    const tampered = raw.replace("undelivered", "delivered__");
    expect(tampered).not.toBe(raw);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);

    const res = await postSigned(app, URL, tampered, signature);
    expect(res.statusCode).toBe(401);
    // Nothing was written, and in particular the attempt was not marked
    // delivered by a forgery.
    const attempt = await prisma.notificationAttempt.findUniqueOrThrow({
      where: { id: attemptId },
    });
    expect(attempt.receiptState).not.toBe("delivered");
    await expectRowCount("notificationReceipt", { eventId: "SM-tamper" }, 0);
  });

  it("S8 401 — a channel whose secret does not match is not a channel that verifies", async () => {
    await armedChannel();
    const raw = receipt("x", "SM1");
    expect((await postSigned(app, URL, raw, undefined)).statusCode).toBe(401);
    expect((await postSigned(app, URL, raw, "")).statusCode).toBe(401);
    expect((await postSigned(app, URL, raw, "not-hex-at-all")).statusCode).toBe(401);
  });

  it("S9 202 — 🔴 a receipt that arrives BEFORE its attempt is parked, then swept (bundle AC 6)", async () => {
    const channelId = await armedChannel();
    // The provider calls back before the send transaction commits — providers
    // do this, and the callback must be neither dropped nor bounced back.
    const attemptId = "cmparked00000000000000000";
    expect((await send(receipt(attemptId, "SM-early"))).statusCode).toBe(202);
    await expectRowCount("notificationReceipt", { attemptId, resolvedAt: null }, 1);

    // Now the attempt exists.
    const delivery = await prisma.notificationDelivery.create({
      data: {
        eventKey: "order.confirmation",
        channelType: "SMS_TWILIO",
        channelKind: "sms",
        channelId,
        audience: "USER",
        recipient: "+15551234567",
        status: "SENT",
      },
    });
    await prisma.notificationAttempt.create({
      data: {
        id: attemptId,
        deliveryId: delivery.id,
        routePosition: 0,
        attemptNumber: 1,
        channelId,
        channelType: "SMS_TWILIO",
        outcome: "OK",
      },
    });

    const swept = await sweepUnresolvedReceipts();
    expect(swept.applied).toBe(1);
    // The same state the in-order case reaches (S1), which is the criterion —
    // not merely "the row was touched".
    const attempt = await prisma.notificationAttempt.findUniqueOrThrow({
      where: { id: attemptId },
    });
    expect(attempt.receiptState).toBe("delivered");
    await expectRowCount("notificationReceipt", { attemptId, resolvedAt: null }, 0);
  });

  it("S10 202 — 🔴 a receipt nobody could place is terminal and VISIBLE, not retried (AC 6)", async () => {
    await armedChannel();
    expect((await send(receipt("cmneverexists000000000000", "SM-orphan"))).statusCode).toBe(202);

    const swept = await sweepUnresolvedReceipts(
      new Date(Date.now() + RECEIPT_PARK_WINDOW_MS + 60_000),
    );
    expect(swept.expired).toBe(1);
    expect(swept.applied).toBe(0);

    // Left alone and left readable. Deleting it is how "this integration sends
    // receipts for attempts we never made" stops being available to whoever is
    // debugging it.
    await expectRowCount("notificationReceipt", { eventId: "SM-orphan" }, 1);
  });

  it("S11 202 — a verified receipt naming an attempt from another system does nothing (AC 4)", async () => {
    const channelId = await armedChannel();
    const attemptId = await seedAttempt(channelId);
    const before = await prisma.notificationAttempt.findUniqueOrThrow({ where: { id: attemptId } });

    // A well-formed callback for somebody else's attempt id.
    expect((await send(receipt("cmsomebodyelse0000000000", "SM-foreign"))).statusCode).toBe(202);

    const after = await prisma.notificationAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    expect(after.receiptState).toBe(before.receiptState);
    expect(after.receiptAt).toEqual(before.receiptAt);
  });

  it("S12 — 🔴 the comparison is constant-time, asserted at the source (bundle AC 1)", () => {
    const source = readFileSync(
      join(import.meta.dirname, "../../../src/services/notifications/receipts.service.ts"),
      "utf8",
    );
    const verifier = source.slice(source.indexOf("function signatureMatches"));
    expect(verifier).toContain("timingSafeEqual");
    expect(verifier).not.toMatch(/expected\s*===\s*given|given\s*===\s*expected/);
  });
});
