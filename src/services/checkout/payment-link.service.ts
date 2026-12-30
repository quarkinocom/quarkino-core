import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import {
  findOrderById,
  findOrderInOrganization,
} from "../../repositories/order/order.repository.js";
import type { OrgReach } from "../authz/org-reach.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { resolveOrderState } from "../order/workflow/workflow.service.js";
import { takesPayment } from "../order/order-balance.js";
import { paymentLinkUrl } from "../settings/payment-link-path.js";
import { organizationById } from "../settings/setting-resolution.js";
import { DRAFT_STATE_KEY } from "../order/order-desk.service.js";

/**
 * Payment links (M39 T39.5a) — the customer pays an order they did not build.
 *
 * The seam already existed and is the reason this is a small file:
 * `startPaymentForOrder` authorises a GUEST order by knowledge of its id alone.
 * An order id is not an expiring, revocable, single-purpose capability, and
 * must not become one by default — so this is that capability, made explicit
 * and given the four properties an id does not have: it expires, it can be
 * revoked, it is bound to one amount, and it is not the order's identifier.
 *
 * ## What the database holds
 *
 * A SHA-256 of the token and nothing else. The database never holds anything a
 * person could pay with, which is the difference between a leaked backup and a
 * leaked backup that also empties a shop's order book. The token is returned
 * ONCE, at mint, and is unrecoverable afterwards.
 *
 * ## Why there is no "invalidate" function
 *
 * T39.5b asks that every amount-changing path invalidate outstanding links, and
 * warns that this is a "remember to call it everywhere" bug waiting to happen.
 * So it is not built that way. The link records what the order was payable for
 * when it was minted, and the check at USE compares that against what the order
 * is payable for NOW. A path nobody has written yet cannot forget to call
 * something that is never called — the comparison is structural.
 */

/** How long a minted link lives unless the caller says otherwise. */
export const DEFAULT_PAYMENT_LINK_TTL_HOURS = 72;

/** Why a link cannot be used. Never disclosed to the payer — see `resolveLink`. */
export type PaymentLinkRefusal =
  "unknown" | "expired" | "revoked" | "amount_changed" | "order_not_payable" | "order_ended";

export interface MintedPaymentLink {
  id: string;
  /** The ONLY time this value exists outside the customer's inbox. */
  token: string;
  /** The shop's page that takes it, token and all; null while `payment_link_path` is empty. */
  url: string | null;
  expiresAt: Date;
  amountCents: number;
}

const hashToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

/**
 * What the order is payable for RIGHT NOW.
 *
 * The same arithmetic `startPaymentForOrder` does — total, less what store
 * credit covered, less what has already been received. Exported because the
 * amount binding is a comparison against it and the two must not drift.
 */
export function payableCentsOf(order: {
  totalCents: number;
  walletAppliedCents: number;
  paidCents: number;
}): number {
  return Math.max(0, order.totalCents - order.walletAppliedCents - order.paidCents);
}

/**
 * The order, if the caller's organisation reaches it — the same 404 an unknown
 * id gives otherwise (#1110).
 *
 * Every function below starts here. They used to read `findOrderById`, and the
 * order's own by-id handler had been narrowed (#850, #1052) while these, one
 * route segment further down, had not: an operator in one organisation was told
 * another's order did not exist and could then mint a live payment link on it.
 */
async function orderInReach(orderId: string, access: OrgReach) {
  const order = await findOrderInOrganization(orderId, access);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  return order;
}

/**
 * Mints a link for one order.
 *
 * 32 bytes of `randomBytes`, base64url — an unguessable value, not a signed one:
 * a signature would let anybody who obtained the key mint links for every order
 * in the shop, where a random token compromises exactly itself.
 *
 * `replaceExisting` revokes the order's live links first, and does it HERE,
 * after the order is resolved: done by the controller before the mint, it
 * revoked another organisation's links before anything had asked whose order
 * it was.
 */
export async function mintPaymentLink(
  orderId: string,
  access: OrgReach,
  actor: { adminUserId: string },
  opts: { ttlHours?: number; replaceExisting?: boolean } = {},
): Promise<MintedPaymentLink> {
  const order = await orderInReach(orderId, access);
  // A draft is not finalised (F-110): no stock is held for it and the workflow
  // has no move from it to paid, so money taken through its link landed on the
  // ledger with nowhere to go. Refused before any live link is revoked.
  if (order.stateKey === DRAFT_STATE_KEY) {
    throw new ConflictError({ messageKey: "order_payment.order_draft" });
  }
  // Nor for an order the link could not be used on (#348): the operator is told
  // now, where the payer would only have met a link that does not work.
  const state = await resolveOrderState(order.stateKey);
  if (order.paymentStatus === "PAID") {
    throw new ConflictError({ messageKey: "checkout.order_not_payable" });
  }
  if (!state || state.isTerminal) {
    throw new ConflictError({
      messageKey: "order_payment.order_ended",
      details: { status: order.stateKey },
    });
  }
  // One settled before is payable while it owes (#79).
  if (payableCentsOf(order) === 0 || (order.paidAt !== null && !(await takesPayment(order)))) {
    throw new ConflictError({ messageKey: "checkout.order_not_payable" });
  }
  if (opts.replaceExisting) await revokeLivePaymentLinks(orderId);

  const token = randomBytes(32).toString("base64url");
  const ttlHours = opts.ttlHours ?? DEFAULT_PAYMENT_LINK_TTL_HOURS;
  const expiresAt = new Date(Date.now() + ttlHours * 3_600_000);

  const link = await prisma.paymentLink.create({
    data: {
      orderId,
      tokenHash: hashToken(token),
      amountCents: payableCentsOf(order),
      expiresAt,
      createdBy: actor.adminUserId,
    },
  });
  const url = await paymentLinkUrl(token, organizationById(order.organizationId));
  return { id: link.id, token, url, expiresAt, amountCents: link.amountCents };
}

/**
 * Every link on an order, for the operator's view. Never the tokens.
 *
 * An order outside the caller's reach is a 404, not an empty list: `[]` for an
 * id that exists elsewhere was an answer to "is there an order with this id".
 */
export async function listPaymentLinks(orderId: string, access: OrgReach, now: Date = new Date()) {
  const order = await orderInReach(orderId, access);
  const links = await prisma.paymentLink.findMany({
    where: { orderId },
    orderBy: { createdAt: "desc" },
  });
  const payable = payableCentsOf(order);
  return links.map((link) => ({
    id: link.id,
    amountCents: link.amountCents,
    expiresAt: link.expiresAt.toISOString(),
    createdAt: link.createdAt.toISOString(),
    useCount: link.useCount,
    usedAt: link.usedAt?.toISOString() ?? null,
    revokedAt: link.revokedAt?.toISOString() ?? null,
    // The operator is told exactly WHY a link no longer works — they are the
    // one who has to mint the replacement. The payer is told nothing (AC7).
    status: link.revokedAt
      ? "revoked"
      : link.expiresAt.getTime() <= now.getTime()
        ? "expired"
        : link.amountCents !== payable
          ? "amount_changed"
          : "live",
  }));
}

export async function revokePaymentLink(
  linkId: string,
  orderId: string,
  access: OrgReach,
): Promise<void> {
  await orderInReach(orderId, access);
  const { count } = await prisma.paymentLink.updateMany({
    where: { id: linkId, orderId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) throw new NotFoundError({ messageKey: "payment_link.not_found" });
}

/**
 * Revokes every live link on an order — used when the operator mints a fresh
 * one. Not exported: its only caller is {@link mintPaymentLink}, after the
 * order is resolved in reach.
 */
async function revokeLivePaymentLinks(orderId: string): Promise<number> {
  const { count } = await prisma.paymentLink.updateMany({
    where: { orderId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return count;
}

export interface ResolvedPaymentLink {
  ok: true;
  linkId: string;
  orderId: string;
}

export interface RefusedPaymentLink {
  ok: false;
  reason: PaymentLinkRefusal;
}

/**
 * Resolves a presented token.
 *
 * **Every refusal looks the same from outside** (AC5/AC7). A wrong token, an
 * expired one and a revoked one must be indistinguishable, which rules out the
 * natural implementation of 404-for-missing and 410-for-expired: those two
 * answers together tell an enumerator which order ids exist. The `reason` here
 * is for the SERVER's audit line, never for the response.
 *
 * The hash comparison is `timingSafeEqual` over fixed-length digests. The
 * lookup is by hash, so the database has already leaked nothing; the constant
 * time is for the compare that follows, which costs nothing to get right.
 */
export async function resolvePaymentLink(
  token: string,
  now: Date = new Date(),
): Promise<ResolvedPaymentLink | RefusedPaymentLink> {
  if (typeof token !== "string" || token.length === 0) return { ok: false, reason: "unknown" };
  const presented = hashToken(token);
  const link = await prisma.paymentLink.findUnique({ where: { tokenHash: presented } });
  if (!link) return { ok: false, reason: "unknown" };

  const a = Buffer.from(link.tokenHash, "hex");
  const b = Buffer.from(presented, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "unknown" };

  if (link.revokedAt) return { ok: false, reason: "revoked" };
  if (link.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };

  const order = await findOrderById(link.orderId);
  if (!order) return { ok: false, reason: "unknown" };

  // The amount binding (T39.5b), checked here rather than invalidated by every
  // path that could change the total. An operator who edited the order after
  // sending the link would otherwise collect the wrong sum and never know.
  if (payableCentsOf(order) !== link.amountCents) {
    return { ok: false, reason: "amount_changed" };
  }
  if (order.paymentStatus === "PAID") return { ok: false, reason: "order_not_payable" };
  // A link minted on a finalised order that was then taken back to a draft
  // (F-110): what the order IS now decides, not what it was at minting.
  if (order.stateKey === DRAFT_STATE_KEY) return { ok: false, reason: "order_not_payable" };
  // An order that has ended (cancelled, refunded, delivered) has no paid state to move to: the link
  // is refused here, where the controller audits the refusal with this reason, not left to fail
  // later inside the payment start (F-519). Same test as recording money on the order.
  const state = await resolveOrderState(order.stateKey);
  if (!state || state.isTerminal) return { ok: false, reason: "order_ended" };
  // Nor for a settled order that was closed since, or whose money went back (#79).
  if (order.paidAt !== null && !(await takesPayment(order))) {
    return { ok: false, reason: "order_not_payable" };
  }

  return { ok: true, linkId: link.id, orderId: link.orderId };
}

/** Records that a link was used to start a payment. Never blocks the payment. */
export async function markPaymentLinkUsed(linkId: string): Promise<void> {
  await prisma.paymentLink.update({
    where: { id: linkId },
    data: { usedAt: new Date(), useCount: { increment: 1 } },
  });
}
