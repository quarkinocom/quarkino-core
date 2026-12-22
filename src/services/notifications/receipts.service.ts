import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { decryptSecret } from "../../lib/crypto/secret-box.js";
import { logger } from "../../lib/logger.js";
import { listActiveChannelsOfTypes } from "../../repositories/notifications/notification.repository.js";
import { findProvider } from "./providers/registry.js";
import type { ProviderReceipt } from "./providers/types.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * What a provider tells us AFTER it accepted the message (M51 T51.4b, #342).
 *
 * ## The order is the design, and it is not negotiable
 *
 * Verify → deduplicate → persist → answer → resolve. Every step is there
 * because skipping it has a known failure:
 *
 *  - **Verify before parsing.** A parser is code, and running code on an
 *    unauthenticated body is the surface. The signature is computed over the
 *    RAW body for that reason — a re-serialised body is a different body.
 *  - **Deduplicate on the PROVIDER's event id**, in the database, by unique
 *    constraint and caught violation. Check-then-insert is the canonical
 *    webhook race and it loses under exactly the concurrency a retrying
 *    provider produces.
 *  - **Persist before answering.** A 202 is a promise that the callback will
 *    not be lost, and a promise made before the row exists is not one.
 *  - **Resolve afterwards.** The callback can arrive before the send
 *    transaction commits — providers do this — so a receipt naming an attempt
 *    that does not exist yet is PARKED and re-resolved by the sweep, never
 *    dropped and never bounced back for the provider to retry.
 *
 * ## And the endpoint is not an oracle
 *
 * Every verified callback answers `202 {"accepted":true}`, byte for byte,
 * whether the attempt exists, does not exist, or was already recorded. Anything
 * else turns a signed endpoint into a way to ask whether we sent a particular
 * message. `test/integration/notification-receipt-webhook.test.ts` asserts that
 * as a comparison between two responses rather than as prose, because a
 * property claimed in a comment has no checker.
 */

/** A parked receipt is terminal after this — visible, not retried forever. */
export const RECEIPT_PARK_WINDOW_MS = 24 * 60 * 60 * 1000;

export type ReceiptOutcome = "applied" | "parked" | "duplicate" | "unreadable";

/**
 * The channel whose secret signs this callback, and the signature check itself.
 *
 * Every ACTIVE channel of the provider's type is tried, because an instance may
 * configure two gateway accounts and each signs with its own secret. Constant
 * time per candidate, and a miss is indistinguishable from any other miss.
 */
export async function verifiedChannelFor(
  providerKey: string,
  raw: string,
  provided: string | undefined,
): Promise<{ id: string } | null> {
  if (!provided) return null;
  const channels = await listActiveChannelsOfTypes([providerKey]);
  for (const channel of channels) {
    const stored = (channel.config ?? {}) as Record<string, unknown>;
    const boxed = stored.webhookSecret;
    if (typeof boxed !== "string" || boxed.length === 0) continue;
    let secret: string;
    try {
      secret = decryptSecret(boxed);
    } catch {
      // A channel whose secret cannot be opened is a misconfiguration, not a
      // reason to refuse a callback another channel can verify.
      continue;
    }
    if (signatureMatches(raw, provided, secret)) return { id: channel.id };
  }
  return null;
}

/** Constant-time HMAC-SHA256 over the RAW body, hex — the house pattern. */
function signatureMatches(raw: string, provided: string, secret: string): boolean {
  const expected = Buffer.from(createHmac("sha256", secret).update(raw).digest("hex"));
  const given = Buffer.from(provided);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Does this provider type accept callbacks at all? */
export function providerAcceptsReceipts(providerKey: string): boolean {
  const provider = findProvider(providerKey);
  return provider?.receipts === "webhook" && typeof provider.parseReceipt === "function";
}

/** Translate a verified body through the provider's own reader. */
export function readReceipt(providerKey: string, payload: unknown): ProviderReceipt | null {
  if (payload === null || typeof payload !== "object") return null;
  return findProvider(providerKey)?.parseReceipt?.(payload) ?? null;
}

/**
 * Persist one verified callback, then apply it if its attempt is there.
 *
 * Returns what happened, for the log and for the tests — never for the
 * response, which is identical in every case.
 */
export async function recordReceipt(
  providerKey: string,
  receipt: ProviderReceipt,
  now = new Date(),
): Promise<ReceiptOutcome> {
  const reportedAt = receipt.at ?? now;
  try {
    await prisma.notificationReceipt.create({
      data: {
        providerKey,
        eventId: receipt.eventId,
        attemptId: receipt.attemptId,
        state: receipt.state,
        code: receipt.code?.slice(0, 64) ?? null,
        reportedAt,
        expiresAt: new Date(now.getTime() + RECEIPT_PARK_WINDOW_MS),
      },
    });
  } catch (err) {
    // P2002 on (providerKey, eventId): the provider sent this one before. The
    // guard is the constraint and this is the catch — never a prior SELECT,
    // which loses to the concurrency a retrying provider produces (#342 AC4).
    if (isUniqueViolation(err)) {
      return "duplicate";
    }
    throw err;
  }

  return (await applyParkedReceipts(receipt.attemptId, now)) ? "applied" : "parked";
}

/**
 * Apply every unresolved receipt for one attempt, if that attempt now exists.
 *
 * The applied state is the LAST one the provider reported, by its own clock:
 * a callback chain that ends `undelivered` is a message that did not arrive,
 * whatever order the callbacks reached us in.
 */
export async function applyParkedReceipts(attemptId: string, now = new Date()): Promise<boolean> {
  const attempt = await prisma.notificationAttempt.findUnique({ where: { id: attemptId } });
  if (!attempt) return false;

  const parked = await prisma.notificationReceipt.findMany({
    where: { attemptId, resolvedAt: null },
    orderBy: { reportedAt: "asc" },
  });
  if (parked.length === 0) return true;

  const last = parked[parked.length - 1]!;
  // 🔒 Never over a newer state (F-527). The provider's clock decides, and the
  // comparison is in the write itself so two receipts applied together cannot
  // cross: a receipt older than what the attempt already holds is resolved and
  // changes nothing.
  await prisma.$transaction([
    prisma.notificationAttempt.updateMany({
      where: {
        id: attemptId,
        OR: [{ receiptAt: null }, { receiptAt: { lte: last.reportedAt } }],
      },
      data: { receiptState: last.state, receiptCode: last.code, receiptAt: last.reportedAt },
    }),
    prisma.notificationReceipt.updateMany({
      where: { id: { in: parked.map((row) => row.id) } },
      data: { resolvedAt: now },
    }),
  ]);
  return true;
}

/**
 * The sweep: place the receipts that arrived before their attempt existed.
 *
 * Rides M43's scheduler rather than adding a second clock (D51.6, T43.3c's
 * precedent). Expired receipts are left alone and left visible — a receipt
 * nobody could place after a day is a fact about an integration, and deleting
 * it is how that fact stops being available to the person debugging it.
 */
export async function sweepUnresolvedReceipts(now = new Date()): Promise<{
  applied: number;
  stillParked: number;
  expired: number;
}> {
  const parked = await prisma.notificationReceipt.findMany({
    where: { resolvedAt: null },
    select: { attemptId: true, expiresAt: true },
  });

  const live = parked.filter((row) => row.expiresAt > now);
  const expired = parked.length - live.length;

  let applied = 0;
  for (const attemptId of new Set(live.map((row) => row.attemptId))) {
    try {
      if (await applyParkedReceipts(attemptId, now)) applied++;
    } catch (err) {
      logger.error({ err, attemptId }, "unresolved notification receipt could not be applied");
    }
  }

  return { applied, stillParked: live.length - applied, expired };
}
