import { logger } from "../../../lib/logger.js";
import { formatAmountForMessage } from "../../currency/format-amount.js";
import { notify } from "../../notifications/notify.js";
import { recordRecipients } from "../../notifications/record-contact.js";
import {
  returnUnitToShelf,
  settleOrderSaleReturned,
} from "../../../repositories/cart/reservation.repository.js";
import { recordMovement } from "../../inventory/ledger.js";
import {
  creditedSoFar,
  issueCreditNote,
  type CreditSelection,
} from "../../invoice/credit-note.service.js";
import { findInvoiceForOrder, type StoredDocument } from "../../invoice/invoice.service.js";
import { walletApi } from "../../../modules/wallet/public/index.js";
import { heldByWhomNow } from "../money-by-hand.js";
import { refundOrderPayment } from "../refund-claim.js";
import { storeCreditLeft } from "../store-credit-refund.js";
import { resolveSaleRules } from "../../commerce/sale-rules/resolve.js";
import { PRODUCT_TYPE_KEY } from "../../catalog/catalog-read.service.js";
import { shippingGivenBackByAnotherClaim } from "./claim.repository.js";
import { revokeDownloadsForOrder } from "../order-downloads.service.js";
import { plansGrantedByKinds, revokeLines } from "../line-kind-hooks.js";
import { endSubscriptionsForOrder, plansOnOrder } from "../../membership/subscription.service.js";
import {
  appendOrderEvent,
  findOrderById,
  hasOrderEventForClaim,
} from "../../../repositories/order/order.repository.js";
import { assertEffectDefinition } from "../../workflow/effect-registry.js";
import type { ClaimEffectDefinition } from "./claim-effects.js";
import type { ClaimEffectContext } from "./claim-types.js";
import { claimWord } from "./claim-word.js";

/**
 * Every effect this file defines, in the order it defines them: what commerce
 * contributes (M72 T72.3). Each is also registered as it is defined, which is
 * what answers where nothing was composed.
 */
const defined: ClaimEffectDefinition[] = [];
function define(definition: ClaimEffectDefinition): ClaimEffectDefinition {
  defined.push(assertEffectDefinition("claim", definition));
  return definition;
}

/**
 * What a claim's transitions DO (M40 T40.1e).
 *
 * Every consequence of a decision, each idempotent, each through the mechanism
 * that already owns it: stock through M38's movement ledger, money through the
 * payment provider that took it, and the document through T40.3c's single
 * issuing point. Nothing here reimplements any of those.
 *
 * ## The ordering is inherited, not invented
 *
 * The existing order effects call the provider in a `pre` handler, BEFORE
 * anything is written, so a refund failure never leaves a piece back in stock
 * while the customer is still charged. The claim keeps that ordering rather
 * than improving on it: `pre.refund_claim` moves the money, and the restock and
 * the credit note run inside the transaction afterwards. AC7 is the assertion
 * that a failed provider call leaves nothing behind.
 */

/** All the money functions below need: the claim. A move passes its whole context. */
type ClaimMoneyContext = Pick<ClaimEffectContext, "claim">;

/** The items an operator accepted, with something to give back. */
function acceptedItems(ctx: ClaimMoneyContext) {
  return ctx.claim.items.filter((item) => item.outcome === "ACCEPTED" && item.acceptedQty > 0);
}

/** What one accepted item gives back: its frozen line value, for the part accepted. */
function itemRefundMinor(item: ClaimEffectContext["claim"]["items"][number]): number {
  const ordered = Math.max(1, item.orderLine.quantity);
  const accepted = Math.min(item.acceptedQty, ordered);
  // Integer arithmetic throughout: a claim that refunds a fraction of a line
  // must still reconcile to the cent against the invoice it credits.
  return Math.round((item.lineGrossMinor * accepted) / ordered);
}

/**
 * What this claim returns, in minor units.
 *
 * The sum of the accepted items' own frozen line values, prorated by how much
 * of each line was accepted. Frozen at raise time (`lineGrossMinor`), so an
 * edit to the order afterwards cannot move what a finalised claim refunds.
 */
export function claimRefundMinor(ctx: ClaimMoneyContext): number {
  return acceptedItems(ctx).reduce((total, item) => total + itemRefundMinor(item), 0);
}

/** A claim's money, split between the card and the store credit (#9: F-097). */
export interface ClaimRefundSplit {
  /** What the claim gives back in all, before the shop's wallet rule. */
  totalMinor: number;
  /** The delivery fee inside `totalMinor`, where the reason gives it back. */
  shippingMinor: number;
  /** The card's share: what the gateway is asked for. */
  cardMinor: number;
  /** The store credit's share, or 0 where the shop does not give it back. */
  walletMinor: number;
}

/**
 * Splits the claim's amount ONCE, in the order's own proportion, so the card
 * and the store credit together give back what was accepted (#9: F-097).
 *
 * The card used to be asked for the whole accepted amount and the wallet's
 * share of the same amount was credited on top: €60 accepted on an order paid
 * 40% by store credit gave back €72. The wallet's share obeys the shop's rule,
 * as an order's own reversal does (`effect.refund_to_wallet`): where
 * `wallet_refundable` is false it is not given back, and it is NOT moved onto
 * the card, which never took it.
 *
 * Both effects that move the money read this one function, so the two halves
 * cannot drift apart.
 */
export async function claimRefundSplit(ctx: ClaimMoneyContext): Promise<ClaimRefundSplit> {
  const shippingMinor = await claimShippingMinor(ctx);
  const totalMinor = claimRefundMinor(ctx) + shippingMinor;
  const order = ctx.claim.order;
  const walletShare =
    order.walletAppliedCents > 0
      ? Math.min(
          order.walletAppliedCents,
          Math.round((totalMinor * order.walletAppliedCents) / Math.max(1, order.totalCents)),
        )
      : 0;
  const cardMinor = totalMinor - walletShare;
  if (walletShare <= 0 || !order.userId) {
    return { totalMinor, shippingMinor, cardMinor, walletMinor: 0 };
  }
  const sale = (await resolveSaleRules(PRODUCT_TYPE_KEY)).values;
  const walletMinor = sale.wallet_refundable === false ? 0 : walletShare;
  return { totalMinor, shippingMinor, cardMinor, walletMinor };
}

/** What a claim would give back if every item still open were accepted (#172). */
export interface ClaimRefundIfAccepted extends ClaimRefundSplit {
  /** The pieces' part of `totalMinor`. */
  itemsMinor: number;
}

/**
 * What the claim gives back if it is accepted as it stands: an item nobody has
 * decided counts with the whole quantity asked for, an accepted one with the
 * quantity accepted, a rejected one with nothing.
 *
 * The undecided items are marked accepted on a COPY and the split a
 * finalisation uses is asked, so this figure cannot have a formula of its own.
 * Like that split, it is what the claim asks to give back: the gateway part is
 * still bounded, when the money moves, by what is left of the payment.
 */
export async function claimRefundIfAccepted(
  claim: ClaimEffectContext["claim"],
): Promise<ClaimRefundIfAccepted> {
  const items = claim.items.map((item) =>
    item.outcome === "PENDING"
      ? { ...item, outcome: "ACCEPTED" as const, acceptedQty: item.requestedQty }
      : item,
  );
  const split = await claimRefundSplit({ claim: { ...claim, items } });
  return { ...split, itemsMinor: split.totalMinor - split.shippingMinor };
}

/**
 * The delivery fee a claim gives back (#9: F-207): all of it, where the
 * reason says the fee comes back too (the fault was the shop's) and something
 * was accepted, and no other claim on the order has already given it back.
 * `refundsShipping` was stored on the reason and read by nothing.
 *
 * ⚠️ Once per order SEQUENTIALLY. Two claims on one order finalised at the
 * same moment can both find the fee unreturned; the card's part of both is
 * still bounded, under the order's lock, by what the card took.
 */
async function claimShippingMinor(ctx: ClaimMoneyContext): Promise<number> {
  const order = ctx.claim.order;
  if (!ctx.claim.reason.refundsShipping || order.shippingCents <= 0) return 0;
  if (claimRefundMinor(ctx) <= 0) return 0;
  if (await shippingGivenBackByAnotherClaim(order.id, ctx.claim.id)) return 0;
  return order.shippingCents;
}

/**
 * What the claim's credit note reverses: the invoice lines of the items that
 * came back (#1325).
 *
 * A claim names its lines, and the credit note used to forget them: it credited
 * the claim's AMOUNT across every line of the invoice, so returning an untaxed
 * service took back a share of the tax of a bag nobody returned, and the
 * note's lines credited products that never left the customer.
 *
 * An invoice line does not name the order line it was issued from. It holds
 * its position, and an invoice is issued from the order's lines in the order
 * every read of an order has them (`orderInclude`: by id), so the position is
 * the link. It is checked, not trusted: a line whose money is not the order
 * line's is not that line. Where any item cannot be placed, or the named lines
 * have less left than the claim refunds, the note falls back to the amount,
 * which credits the same money and is what every claim did before.
 */
async function claimCreditSelection(
  ctx: ClaimEffectContext,
  invoice: StoredDocument,
  amountMinor: number,
): Promise<CreditSelection> {
  const byAmount: CreditSelection = { by: "amount", grossMinor: amountMinor };
  if (!ctx.tx) return byAmount;

  const orderLines = await ctx.tx.orderLine.findMany({
    where: { orderId: ctx.claim.orderId },
    select: { id: true, netCents: true, taxCents: true },
    orderBy: { id: "asc" },
  });
  const invoiceLineOf = new Map<string, StoredDocument["lines"][number]>();
  for (const [position, orderLine] of orderLines.entries()) {
    const line = invoice.lines.find((candidate) => candidate.sortOrder === position);
    if (
      line &&
      line.netMinor === (orderLine.netCents ?? 0) &&
      line.taxMinor === (orderLine.taxCents ?? 0)
    ) {
      invoiceLineOf.set(orderLine.id, line);
    }
  }

  const lines: { lineId: string; grossMinor: number }[] = [];
  for (const item of acceptedItems(ctx)) {
    const line = invoiceLineOf.get(item.orderLineId);
    if (!line) return byAmount;
    // The same figure, rounded the same way, as `claimRefundMinor` sums.
    lines.push({ lineId: line.id, grossMinor: itemRefundMinor(item) });
  }

  // What is left on each named line, across every earlier note: the figure
  // the issuing point itself bounds a credit by.
  const { byLineId: credited } = await creditedSoFar(ctx.tx, invoice.id);
  const asked = new Map<string, number>();
  for (const line of lines) asked.set(line.lineId, (asked.get(line.lineId) ?? 0) + line.grossMinor);
  for (const [lineId, gross] of asked) {
    const line = invoice.lines.find((candidate) => candidate.id === lineId)!;
    if (gross > line.grossMinor - (credited.get(lineId) ?? 0)) return byAmount;
  }
  return { by: "lines", lines };
}

// --- guards -----------------------------------------------------------------

define({
  key: "guard.every_item_decided",
  kind: "guard",
  description: "Every item on the claim has an outcome — no finalising a half-inspected return.",
  run: (ctx) => {
    const undecided = ctx.claim.items.filter((item) => item.outcome === "PENDING");
    if (undecided.length === 0) return Promise.resolve({ ok: true });
    return Promise.resolve({
      ok: false,
      reasonKey: "claim.item_undecided",
      // NAMES the item. "Some item is undecided" on a claim with nine lines is
      // not something an operator can act on.
      reasonParams: { item: undecided.map((item) => item.orderLine.title).join(", ") },
    });
  },
});

define({
  key: "guard.customer_confirmed",
  kind: "guard",
  // Named for the door it was written for and NOT limited to it: what it
  // refuses is a one-click withdrawal, whoever clicks. Since #1030 an operator
  // can send `confirm` too — the admin body schema forbade the field, so the
  // guard was refusing a request that had no way to satisfy it. The key is left
  // alone because it is seeded onto transition rows and the order workflow has
  // its own guard of the same name; the description is what a reader acts on.
  description:
    "The caller asked for this explicitly — a one-click withdrawal is refused, from either door.",
  run: (ctx) =>
    Promise.resolve(
      ctx.input.confirm === true
        ? { ok: true }
        : { ok: false, reasonKey: "claim.cancel_must_confirm" },
    ),
});

define({
  key: "guard.rejection_reason_given",
  kind: "guard",
  description:
    "A rejection says why: the move carries a note, or an item on the claim carries the reason it was refused.",
  run: (ctx) => {
    const noted = Boolean(ctx.input.note?.trim());
    const itemReason = ctx.claim.items.some(
      (item) => item.outcome === "REJECTED" && Boolean(item.rejectedReason?.trim()),
    );
    return Promise.resolve(
      noted || itemReason
        ? { ok: true }
        : { ok: false, reasonKey: "claim.move_rejection_reason_required" },
    );
  },
});

// --- pre-transaction (the outside world) ------------------------------------

define({
  key: "pre.refund_claim",
  kind: "pre",
  description: "Refunds the accepted amount at the provider that took the payment, first.",
  // PRE, exactly as `pre.refund_payment` is on an order, and for the same
  // reason: the provider call cannot be rolled back, so it happens before
  // anything is written. If it throws, nothing is restocked and no credit note
  // is issued (AC7).
  //
  // 🔴 THE MONEY LEAVING NOW COUNTS AGAINST THE ORDER IT LEFT (#665).
  //
  // This handler used to bound itself by reading `order.refundedCents` — and
  // then never wrote it. `refundedMinor` landed on the CLAIM and nothing in
  // this path ever incremented the order's total. So a claim accepted for €60
  // paid €60 and left `Order.refundedCents` at 0; an ordinary refund on the
  // same order then saw the full €100 still refundable and paid it. €160 left
  // a €100 order, SEQUENTIALLY — one operator, no race at all.
  //
  // It was an omission rather than a design: the path already read
  // `order.refundedCents` as its bound, which is the author saying the order's
  // refunded total IS the bound. A separate claim ledger would have had to
  // consult both. The read and the missing write were two halves of one
  // intention and only one was written.
  //
  // `refundOrderPayment` is now the single place a card refund is decided —
  // the order's row lock, the re-read under it, the clamp to the CARD portion
  // (M29 T29.17c; the wallet part goes back separately), and the increment, all
  // in one atomic claim before the gateway is called. The claim keeps
  // `refundedMinor` as its own record; it just stops being the only one.
  run: async (ctx) => {
    // The CARD's share only (#9: F-097): the store credit's share goes back
    // through `effect.refund_claim_to_wallet`, from the same split.
    const { cardMinor: amountMinor } = await claimRefundSplit(ctx);
    if (amountMinor <= 0) return;

    // Keyed by the CLAIM (#9: F-096): a second finalisation, or one retried
    // after an effect below failed, answers from this refund instead of
    // paying what is left of the card part as well. The key is looked up
    // under the order's row lock, before anything is allocated.
    const paid = await refundOrderPayment(ctx.claim.orderId, amountMinor, {
      key: `refund:claim:${ctx.claim.id}`,
    });
    await sayWhatIsDueByHand(ctx, amountMinor - (paid?.allocation.amountMinor ?? 0));
    // Null means there was nothing to take back — an unsettled payment, or a
    // balance already fully returned. Neither is a refund, so neither is
    // recorded as one.
    if (!paid) return;

    // What the refund ALLOCATED (#9: F-098), which the order's lock clamps to
    // what is left of the card's part — not what was asked for.
    ctx.patch.refundedMinor = paid.allocation.amountMinor;
  },
});

/**
 * What no gateway could give back, because a person took it (#9: F-101) or
 * because the gateway that did has no refund (#79): said
 * on the order, once per claim, until an operator records the return.
 */
async function sayWhatIsDueByHand(ctx: ClaimEffectContext, unpaidMinor: number): Promise<void> {
  if (unpaidMinor <= 0) return;
  const { orderId, id: claimId } = ctx.claim;
  const { byPersonMinor: heldMinor } = await heldByWhomNow(orderId);
  const amountMinor = Math.min(unpaidMinor, heldMinor);
  if (amountMinor <= 0 || (await hasOrderEventForClaim(orderId, "refund_due", claimId))) return;
  await appendOrderEvent(orderId, {
    type: "refund_due",
    messageKey: "order.event.refund_due",
    metadata: { amountMinor, claimId },
  });
}

/**
 * The stock-movement reasons a return writes. Stock reasons, not message keys:
 * named here so they are not read as a refusal's `reasonKey`.
 */
const STOCK_REASON = { customerReturn: "customer_return", damaged: "damaged" } as const;

// --- in-transaction effects --------------------------------------------------

define({
  key: "effect.restock_accepted",
  kind: "effect",
  description:
    "Returns each accepted item to stock, or withdraws it, according to its reason's rule.",
  // The reason's rule decides, not the effect (D40.3). A damaged return is
  // WITHDRAWN with its reason rather than restocked — so "how much did damage
  // cost us this quarter" is answerable from movements rather than from prose,
  // and a damaged piece can never become purchasable again.
  run: async (ctx) => {
    if (!ctx.tx) return;
    const restocks = ctx.claim.reason.restocks;

    for (const item of acceptedItems(ctx)) {
      const productUnitId = item.orderLine.productUnitId;
      if (!productUnitId) continue; // nothing stock-tracked on this line

      // The inspector's own finding overrides the reason's default: a piece
      // returned under "changed my mind" that arrives broken must not go back
      // on the shelf because the reason said it could.
      const sellable = restocks && !item.damaged;
      const movement = {
        productUnitId,
        inventoryItemId: item.inventoryItemId,
        documentType: "claim",
        documentId: ctx.claim.id,
        note: item.inspectedReason ?? item.claimedReason,
        ...(ctx.actor.kind === "admin" ? { actorId: ctx.actor.adminUserId } : {}),
      };
      // The goods came back either way, so the return is always written. The
      // sale already took them out of stock: a damaged piece written off
      // WITHOUT first coming back was taken out twice (#8: F-095), and the
      // ledger's sum fell one below the shelf.
      const back = await recordMovement(ctx.tx, {
        ...movement,
        quantity: item.acceptedQty,
        kind: "returned_in",
        reasonKey: STOCK_REASON.customerReturn,
      });
      if (!sellable) {
        await recordMovement(ctx.tx, {
          ...movement,
          // Thrown away where it came back to, not where nothing arrived.
          stockLocationId: back.stockLocationId,
          quantity: -item.acceptedQty,
          kind: "written_off",
          reasonKey: STOCK_REASON.damaged,
        });
      } else {
        // And a good piece is buyable again: a sold-out unit whose goods came
        // back must not stay sold out (#8: F-095).
        await returnUnitToShelf(ctx.tx, productUnitId);
      }

      // What came back is off the order's sale: a cancellation or a return
      // after the claim must not book it back a second time (#8: F-092).
      await settleOrderSaleReturned(ctx.tx, ctx.claim.orderId, productUnitId, item.acceptedQty);

      if (item.inventoryItemId) {
        // The piece's own state follows the movement. `WITHDRAWN` is what M38
        // added the state for: not sellable and not gone, retained for history.
        await ctx.tx.inventoryItem.update({
          where: { id: item.inventoryItemId },
          data: { state: sellable ? "AVAILABLE" : "WITHDRAWN" },
        });
      }
    }
  },
});

define({
  key: "effect.issue_credit_note",
  kind: "effect",
  description: "Issues the credit note for exactly the accepted amount, once per claim.",
  // Through T40.3c's SINGLE issuing point. The claim does not write its own
  // note: a second issuing path is how the database bound on total credits
  // stops being the only bound.
  run: async (ctx) => {
    if (!ctx.tx) return;
    const amountMinor = claimRefundMinor(ctx);
    if (amountMinor <= 0) return;

    const invoice = await findInvoiceForOrder(ctx.claim.orderId);
    if (!invoice) {
      // An order with no stored invoice has nothing to credit AGAINST. Logged
      // rather than thrown: refusing to finalise a return because a historical
      // order was never backfilled would strand the customer's money, and the
      // refund itself has already gone through.
      logger.warn(
        { claimId: ctx.claim.id, orderId: ctx.claim.orderId },
        "claim finalised without a credit note: the order has no stored invoice",
      );
      return;
    }

    await issueCreditNote(ctx.tx, {
      invoiceId: invoice.id,
      selection: await claimCreditSelection(ctx, invoice, amountMinor),
      // The CLAIM is the refund this note accompanies, so a replayed
      // finalisation finds the note that already exists instead of issuing a
      // second (AC6).
      refundReference: `claim:${ctx.claim.id}`,
      reasonKey: `claim.reason.${ctx.claim.reasonKey}`,
      ...(ctx.claim.note ? { reasonNote: ctx.claim.note } : {}),
    });
  },
});

define({
  key: "effect.revoke_returned_lines",
  kind: "effect",
  description:
    "Takes back what the returned lines granted: their downloads, the memberships only they bought, and what their kind delivered.",
  // A claim that paid back a file or a membership left the downloads working
  // and the membership running (#9: F-195): `effect.revoke_downloads` and
  // `effect.cancel_subscription` hang on the ORDER's moves, and a return moves
  // only its own lines. This ends what those lines granted and nothing else —
  // a file bought on another line of the same order keeps working.
  //
  // A line any of whose quantity was accepted is taken back whole: a grant or
  // a membership is one per line, and cannot be returned in part. In the
  // transaction, like the order's own revocation: if the move rolls back, the
  // customer keeps what they are still paying for.
  run: async (ctx) => {
    if (!ctx.tx) return;
    const returned = [...new Set(acceptedItems(ctx).map((item) => item.orderLineId))];
    if (returned.length === 0) return;
    // The claim's own order, which the transition resolved through the
    // claim's scoped read; its lines are not changed by this move.
    const order = await findOrderById(ctx.claim.orderId);
    if (!order) return;

    await revokeDownloadsForOrder(order.id, `claim:${ctx.claim.id}`, ctx.tx, returned);
    await revokeLines(order, ctx.tx, returned);

    // The memberships the returned lines bought, less any a line still kept
    // buys too: the customer paid for that one and still has it.
    const kept = order.lines.filter((line) => !returned.includes(line.id)).map((line) => line.id);
    const plansOf = async (lineIds: string[]) =>
      new Set(
        [
          ...(await plansOnOrder(
            ctx.tx!,
            order.lines.filter((line) => lineIds.includes(line.id)),
          )),
          ...(await plansGrantedByKinds(ctx.tx!, order, lineIds)),
        ].map((plan) => plan.id),
      );
    const stillBought = await plansOf(kept);
    const ending = [...(await plansOf(returned))].filter((id) => !stillBought.has(id));
    if (ending.length > 0) {
      await endSubscriptionsForOrder(ctx.tx, order.id, new Date(), ending);
    }
  },
});

define({
  key: "effect.refund_claim_to_wallet",
  kind: "effect",
  description: "Returns the wallet-paid share of a claim as store credit (idempotent).",
  run: async (ctx) => {
    if (!ctx.tx) return;
    const order = ctx.claim.order;
    if (!order.userId || order.walletAppliedCents <= 0) return;

    // The wallet's share of THIS claim, from the split the card's refund read
    // (#9: F-097), and 0 where the shop does not give store credit back.
    // One credit per claim however many times finalisation is replayed, and
    // never more than the order's reversal and other claims left (#59).
    const idempotencyKey = `wallet-refund:claim:${ctx.claim.id}`;
    const { walletMinor } = await claimRefundSplit(ctx);
    if (walletMinor <= 0) return;
    const walletShare = Math.min(walletMinor, await storeCreditLeft(ctx.tx, order, idempotencyKey));
    if (walletShare <= 0) return;

    await walletApi.creditInTx(ctx.tx, {
      owner: { userId: order.userId, walletId: order.walletId },
      currencyCode: order.currency,
      amountMinor: walletShare,
      kind: "order_refund",
      reference: { type: "order", id: order.id },
      idempotencyKey,
    });
    // What the claim gave back is what moved: the card's share, recorded by
    // `pre.refund_claim`, and this.
    const card = typeof ctx.patch.refundedMinor === "number" ? ctx.patch.refundedMinor : 0;
    ctx.patch.refundedMinor = card + walletShare;
  },
});

define({
  key: "effect.record_received",
  kind: "effect",
  description: "Stamps when the returned goods arrived.",
  run: (ctx) => {
    ctx.patch.receivedAt = new Date();
    return Promise.resolve();
  },
});

define({
  key: "effect.record_resolved",
  kind: "effect",
  description: "Stamps when the claim was resolved, and what it returned.",
  run: (ctx) => {
    ctx.patch.resolvedAt = new Date();
    // What MOVED, as the effects that moved it recorded it (#9: F-098), and
    // nothing where nothing did: an unpaid order, a rejected claim, a
    // workflow without a refund. The accepted amount was written on every way
    // out, so a claim on an order nobody paid said it had given €60 back.
    if (ctx.patch.refundedMinor === undefined) ctx.patch.refundedMinor = 0;
    return Promise.resolve();
  },
});

// --- post-commit (never rolls the state change back) -------------------------

define({
  key: "post.notify",
  kind: "post",
  description:
    "Sends the notification event named after the colon, e.g. `post.notify:claim.raised`.",
  run: async (ctx, arg) => {
    if (!arg) {
      logger.warn({ transition: ctx.transition.key }, "post.notify used without an event key");
      return;
    }
    if (ctx.input.notifyUser === false) return;
    // An order an operator marked silent stays silent about its returns too.
    // The promise made was "this customer hears nothing about this order", and
    // a return is about that order.
    if (ctx.claim.order.notificationsSuppressed) return;

    // What the operator wrote with the move comes first (F-521): it is the reason for the whole
    // rejection, and the per-item reasons follow it. A message that said nothing was the worst
    // thing to send on a refusal.
    const rejected = [
      ctx.input.note?.trim() ?? "",
      ...ctx.claim.items
        .filter((item) => item.outcome === "REJECTED" && item.rejectedReason)
        .map((item) => `${item.orderLine.title}: ${item.rejectedReason ?? ""}`),
    ]
      .filter((part) => part.length > 0)
      .join("; ");

    await notify(
      arg,
      {
        claimNumber: ctx.claim.claimNumber,
        orderNumber: ctx.claim.order.orderNumber,
        stateName: await claimWord(ctx.toState, ctx.claim.locale),
        stateKey: ctx.toState.key,
        reasonName: await claimWord(ctx.claim.reason, ctx.claim.locale),
        rejectionReason: rejected,
        // What the claim recorded as given back (#9: F-098), not what was
        // accepted: the customer is told what reached them.
        formattedRefund: await formatAmountForMessage(
          ctx.claim.refundedMinor,
          ctx.claim.order.currency,
        ),
      },
      {
        ...recordRecipients(ctx.claim),
        // The language the claim was raised in — a guest claimant has no
        // account to read a preference from.
        ...(ctx.claim.locale ? { locale: ctx.claim.locale } : {}),
        // Deduped per claim AND transition, so a replayed move cannot send a
        // second copy (T40.1g AC5). The dedupe lives in the job id.
        dedupeKey: `${arg}-${ctx.claim.id}-${ctx.toState.key}`,
      },
    );
  },
});

define({
  key: "post.notify_ops",
  kind: "post",
  description: "Sends an ops-audience event, e.g. `post.notify_ops:claim.raised.ops`.",
  run: async (ctx, arg) => {
    if (!arg) return;
    await notify(
      arg,
      {
        claimNumber: ctx.claim.claimNumber,
        orderNumber: ctx.claim.order.orderNumber,
        reasonName: await claimWord(ctx.claim.reason),
      },
      { dedupeKey: `${arg}-${ctx.claim.id}-${ctx.toState.key}` },
    );
  },
});

export const claimEffects: readonly ClaimEffectDefinition[] = defined;
