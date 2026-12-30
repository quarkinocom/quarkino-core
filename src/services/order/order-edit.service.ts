import { isInvoiced } from "../invoice/invoice.service.js";
import { checkedAddressExtras } from "../account/address-extras.js";
import type { AddressSnapshot } from "./order-composition.js";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  findOrderInOrganization,
  type OrgReach,
} from "../../repositories/order/order.repository.js";
import { prisma } from "../../database/prisma.js";
import {
  findOrderById,
  updateOrder,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { getDefaultLocale, isEnabledLocale } from "../i18n/locale-settings.js";
import { settleOrderWithNothingToPay } from "./order-payment-settlement.service.js";
import { lockPlacedOrder, rewriteOrderMoney } from "./order-recompose.js";
import { resolveOrderState } from "./workflow/workflow.service.js";
import type { OrderStateShape } from "./workflow/types.js";
import {
  reserveManyForOrder,
  returnOrderPiece,
  sellPieceToOrder,
} from "../../repositories/cart/reservation.repository.js";
import { unitForAdd } from "../../repositories/catalog/product-unit.repository.js";
import { lineKindFor, namedLineKind, type ProductKind } from "../catalog/product-kind.js";
import { getReservationConfig } from "../commerce/commerce-settings.js";
import type { CapabilitySet } from "../authz/capabilities.js";
import { buildPriceContext, resolvePricesFor } from "../catalog/price.service.js";
import { assertMayPrice } from "./order-pricing-right.js";
import { PRODUCT_TYPE_KEY } from "../catalog/product-type-key.js";
import { notify } from "../notifications/notify.js";
import { orderRecipients } from "./order-contact.js";
import { logger } from "../../lib/logger.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { findProductEntriesByIdsInOrganization } from "../../repositories/cart/cart.repository.js";

/**
 * Editing an order that already exists (M39 T39.1j).
 *
 * The hard half of "create and edit". Real orders change after they are placed:
 * a forgotten piece, a wrong address, an agreed extra. What makes this an
 * accounting liability rather than a feature is the temptation to let an edit
 * move money — so the rule the whole file is arranged around is:
 *
 *   **No edit ever moves money implicitly.** It records what is owed or what is
 *   refundable and leaves the settlement to an explicit act.
 *
 * That is why the settlement below is DERIVED rather than written: there is no
 * column an edit could quietly adjust, and no code path where a refund could be
 * issued as a side effect of changing an address.
 */

/**
 * What may be done to an order in a given state.
 *
 * **Derived from the state's FLAGS, never from its key** (AC8). A switch on
 * `stateKey` works until a shop adds `awaiting_collection`, at which point the
 * policy silently has no opinion about it — and an owner who renames a state
 * discovers the edit surface changed behaviour. The flags are the vocabulary
 * M29 T29.13 put there for exactly this; a test invents a state and watches the
 * policy follow its flags.
 */
export interface OrderEditPolicy {
  /** Lines may be added or removed. */
  mayEditLines: boolean;
  /** The destination and the courier may change. */
  mayEditAddress: boolean;
  /**
   * An amount-changing edit produces a balance to settle rather than a
   * silently-charged difference.
   */
  amountChangesNeedSettlement: boolean;
  /** Adding or removing a line has to move stock as well as the row. */
  stockFollows: boolean;
  /**
   * Set when the TOTAL may not change, with the reason — currently only
   * because an invoice has been issued and the credit-note path is M40's.
   *
   * On the policy rather than only in the refusal, so the panel can grey the
   * button out instead of letting an operator compose a change and meet a 409
   * at the end of it.
   */
  amountChangesRefusedBecause: string | null;
  /** Set when nothing may be edited, with the reason to tell the operator. */
  refusedBecause: string | null;
}

export function orderEditPolicy(
  state: OrderStateShape | null,
  order: { invoiced: boolean; closedAt: Date | null; reopened?: boolean },
): OrderEditPolicy {
  // CLOSED, and checked before anything else (M50 T50.5a, #278 AC 2).
  //
  // First because it is the most specific and the most actionable thing that
  // can be true of an order. A closed order is usually terminal too, and
  // `order_desk.edit_terminal` would be a true but useless answer — it tells an
  // operator the order is finished, when what they need to know is that
  // somebody closed the period and that a reopen is the way back. AC 2 asks for
  // an error that names the closure, and an error that names it second does
  // not.
  //
  // One branch, and it covers every ordinary mutation: lines, address, price
  // overrides and discretionary discounts all reach the edit surface through
  // this policy, which is why the freeze belongs here rather than on each
  // route. What does NOT reach it is the refund path, deliberately — AC 3.
  if (order.closedAt) {
    return {
      mayEditLines: false,
      mayEditAddress: false,
      amountChangesNeedSettlement: false,
      stockFollows: false,
      amountChangesRefusedBecause: "order_close.edit_closed",
      refusedBecause: "order_close.edit_closed",
    };
  }
  // A state the workflow no longer knows: an order sitting in a retired state
  // reads fine and has nowhere to go (T29.13 AC7), and nothing is editable on
  // it either — the flags that would decide are gone.
  if (!state) {
    return {
      mayEditLines: false,
      mayEditAddress: false,
      amountChangesNeedSettlement: false,
      stockFollows: false,
      amountChangesRefusedBecause: "order_desk.edit_state_unknown",
      refusedBecause: "order_desk.edit_state_unknown",
    };
  }
  // A DRAFT is not an order yet (F-115). It is edited at the desk, which holds
  // the piece, checks the version and asks for the discounts capability before
  // it takes a typed price; none of the state's flags would refuse it here, so
  // these routes were a way round all three.
  if (state.isEntry) {
    return {
      mayEditLines: false,
      mayEditAddress: false,
      amountChangesNeedSettlement: false,
      stockFollows: false,
      amountChangesRefusedBecause: "order_desk.edit_draft",
      refusedBecause: "order_desk.edit_draft",
    };
  }
  // REOPENED (F-200). Only a finished order can be closed, so a reopen that
  // still answered "finished" freed nothing here. What it is for is correcting
  // the record: the address may be put right. The lines may not. Goods that
  // have left and money that has settled are changed by a return or a refund.
  if (state.isTerminal && order.reopened) {
    return {
      mayEditLines: false,
      mayEditAddress: true,
      amountChangesNeedSettlement: state.paid,
      stockFollows: false,
      amountChangesRefusedBecause: "order_desk.edit_terminal",
      refusedBecause: null,
    };
  }
  if (state.isTerminal) {
    return {
      mayEditLines: false,
      mayEditAddress: false,
      amountChangesNeedSettlement: false,
      stockFollows: false,
      amountChangesRefusedBecause: "order_desk.edit_terminal",
      refusedBecause: "order_desk.edit_terminal",
    };
  }

  return {
    // The goods have LEFT us. Their lines are what is in the parcel, and an
    // order whose lines disagree with what was shipped is a dispute waiting to
    // be had.
    mayEditLines: !state.fulfilled,
    // An address may be corrected right up until the courier has it.
    mayEditAddress: !state.fulfilled,
    // Money has settled, so a change to the total is a debt in one direction or
    // the other — never a silent re-charge.
    amountChangesNeedSettlement: state.paid,
    // The pieces are spoken for, so adding one has to take it off the shelf and
    // removing one has to put it back.
    stockFollows: state.stockCommitted,
    // An invoice has been issued, so the total is a figure somebody may already
    // have filed. Reissuing it or raising a credit note is M40's.
    amountChangesRefusedBecause: order.invoiced ? "order_desk.edit_invoiced" : null,
    refusedBecause: null,
  };
}

/**
 * What an edit has left owing, in each direction.
 *
 * DERIVED, both of them (AC2/AC3). There is no column for "owed" and none for
 * "refundable", which is what makes "no edit moves money implicitly" a property
 * of the shape rather than a rule somebody has to keep following: an edit
 * changes the total, and these two numbers change with it. Issuing the refund
 * or taking the extra payment remains a separate, explicit act.
 */
export interface OrderSettlement {
  owedCents: number;
  refundableCents: number;
}

export function settlementOf(order: {
  totalCents: number;
  walletAppliedCents: number;
  paidCents: number;
}): OrderSettlement {
  const payable = order.totalCents - order.walletAppliedCents;
  return {
    owedCents: Math.max(0, payable - order.paidCents),
    refundableCents: Math.max(0, order.paidCents - payable),
  };
}

/** Loads an order and the policy that applies to it, or says why not. */
export async function loadEditableOrder(
  orderId: string,
  access: OrgReach,
): Promise<{ order: OrderWithDetail; policy: OrderEditPolicy }> {
  const order = await findOrderInOrganization(orderId, access);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  const state = await resolveOrderState(order.stateKey);
  // Asked only where the answer can matter: a finished order that is open now.
  const reopened =
    state?.isTerminal === true &&
    order.closedAt === null &&
    (await prisma.orderReopen.count({ where: { orderId: order.id } })) > 0;
  const invoiced = await isInvoiced(order);
  return { order, policy: orderEditPolicy(state, { ...order, invoiced, reopened }) };
}

/**
 * The order under its row lock, with the line and invoice rules asked again.
 *
 * `loadEditableOrder` answered from a read outside the transaction: a payment
 * that issues the invoice, a colleague's removal of the other line, or a close
 * can land in between. Decided here, two edits at once are one after the other.
 */
async function lockForLineEdit(tx: Prisma.TransactionClient, orderId: string) {
  const locked = await lockPlacedOrder(tx, orderId);
  if (!locked) throw new NotFoundError({ messageKey: "order.not_found" });
  const policy = orderEditPolicy(await resolveOrderState(locked.stateKey), {
    ...locked,
    invoiced: await isInvoiced(locked, tx),
  });
  assertPolicyAllows(policy, "mayEditLines");
  assertInvoiceAllowsAmountChange(policy);
  return { locked, policy };
}

/**
 * An edit that changes the total is refused once an invoice exists (AC5).
 *
 * Deliberately a REFUSAL rather than a silent divergence. Reissuing an invoice
 * or raising a credit note is M40's, and until that exists the honest outcome
 * is a blocked operator — an invoice that no longer matches its order is a
 * document somebody will rely on.
 */
function assertInvoiceAllowsAmountChange(policy: OrderEditPolicy): void {
  if (policy.amountChangesRefusedBecause) {
    throw new ConflictError({ messageKey: policy.amountChangesRefusedBecause });
  }
}

function assertPolicyAllows(policy: OrderEditPolicy, permission: keyof OrderEditPolicy): void {
  if (policy.refusedBecause) {
    throw new ConflictError({ messageKey: policy.refusedBecause });
  }
  if (permission === "mayEditLines" && !policy.mayEditLines) {
    // A reopened order's lines are finished, not on their way.
    throw new ConflictError({
      messageKey:
        policy.amountChangesRefusedBecause === "order_desk.edit_terminal"
          ? "order_desk.edit_terminal"
          : "order_desk.edit_lines_frozen",
    });
  }
  if (permission === "mayEditAddress" && !policy.mayEditAddress) {
    throw new ConflictError({ messageKey: "order_desk.edit_address_frozen" });
  }
}

/** What an edit was, in the words the customer is told it in. */
type EditSummary =
  | { key: "order_desk.edited_line_added" | "order_desk.edited_line_removed"; title: string }
  | { key: "order_desk.edited_address" };

/**
 * Tell the customer their order changed, unless the order is suppressed.
 *
 * `changeId` names THIS change, so two corrections both send and one change
 * told twice does not. The summary was that key until F-637, and a second
 * address correction was silently not mailed.
 */
async function notifyEdited(
  order: OrderWithDetail,
  summary: EditSummary,
  changeId: string,
): Promise<void> {
  if (order.notificationsSuppressed) return;
  try {
    const locale = await customerLocaleOf(order);
    await notify(
      "order.edited",
      {
        orderNumber: order.orderNumber,
        summary: resolveMessage(summary.key, locale, {
          params: "title" in summary ? { title: summary.title } : {},
        }),
      },
      {
        ...orderRecipients(order),
        // Pinned, so the sentence and the mail around it are in one language.
        locale,
        dedupeKey: `order-edited:${order.id}:${changeId}`,
      },
    );
  } catch (err) {
    // An edit must not fail because an SMTP host was slow.
    logger.error({ err, orderId: order.id }, "order-edited notification failed");
  }
}

/** The order's own language, else its customer's, else the instance's. */
async function customerLocaleOf(order: OrderWithDetail): Promise<string> {
  const candidates = [order.locale];
  if (!order.locale && order.userId) {
    const user = await prisma.user.findUnique({
      where: { id: order.userId },
      select: { locale: true },
    });
    candidates.push(user?.locale ?? null);
  }
  for (const candidate of candidates) {
    if (candidate && (await isEnabledLocale(candidate))) return candidate;
  }
  return getDefaultLocale();
}

/**
 * The order after an edit, settled where what has arrived now covers it (#79):
 * by the same move as a recorded payment, since no payment is left to make it.
 * One that was settled already was written as it is with its money.
 */
async function settledIfCovered(orderId: string): Promise<OrderWithDetail> {
  const order = await findOrderById(orderId);
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  const open = order.paymentStatus === "PENDING" || order.paymentStatus === "PARTIALLY_PAID";
  if (open && (await settleOrderWithNothingToPay(order, "order.event.paid_after_edit"))) {
    return (await findOrderById(orderId)) ?? order;
  }
  return order;
}

export interface EditOrderLineInput {
  productEntryId: string;
  /** Which variant, for a product sold in several (M79, #1350). */
  productUnitId?: string | null;
  title: string;
  reference?: string | null;
  unitPriceCents: number;
  quantity?: number;
  kind: ProductKind;
}

/**
 * What the catalogue asks for the piece today, as a draft's line is priced: for
 * this customer, in this variant. Null where it asks nothing, or asks in another
 * currency than the order's, which no typed number can be compared with.
 */
async function cataloguePriceFor(
  order: { userId: string | null; currency: string },
  product: { id: string; data: unknown },
  productUnitId: string | null,
): Promise<number | null> {
  const context = await buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, userId: order.userId });
  if (context.currency.code !== order.currency) return null;
  const prices = await resolvePricesFor(
    [
      {
        id: product.id,
        data: (product.data ?? {}) as Record<string, unknown>,
        ...(productUnitId ? { productUnitId } : {}),
        key: product.id,
      },
    ],
    context,
  );
  return prices.get(product.id)?.amountMinor ?? null;
}

/**
 * Puts another line on an order that already exists.
 *
 * The catalogue's price is anybody's who may edit the order; any other takes
 * the desk's pricing right (#348). It was the body's number as given, so whoever
 * could edit an order could sell a piece on it for nothing.
 *
 * When the state says the stock is committed, the piece is taken in the same
 * transaction as the line (#337): SOLD, through the movement path a settled
 * order uses, where the order is paid; HELD for the order where it is not, as
 * its other pieces are, so the payment sells it and a cancellation lets it go.
 * A piece somebody else holds or bought refuses the edit, and nothing is
 * written.
 */
export async function addLineToOrder(
  orderId: string,
  input: EditOrderLineInput,
  access: OrgReach,
  actor: { capabilities: CapabilitySet },
): Promise<{
  order: OrderWithDetail;
  settlement: OrderSettlement;
  cataloguePriceCents: number | null;
}> {
  const loaded = await loadEditableOrder(orderId, access);
  const { order } = loaded;
  assertPolicyAllows(loaded.policy, "mayEditLines");
  assertInvoiceAllowsAmountChange(loaded.policy);

  // The product must be the ORDER's organisation's, and must exist (#1115).
  // This wrote the body's id as given and then `markProductSold` on it: any
  // organisation's piece went SOLD on an id alone, with nothing read at all.
  // Refused as the desk refuses an unknown piece, before anything is written.
  const [product] = await findProductEntriesByIdsInOrganization(
    [input.productEntryId],
    order.organizationId,
  );
  if (!product || product.deletedAt) {
    throw new ValidationError(
      { productEntryId: "order_desk.piece_not_sellable" },
      {
        messageKey: "order_desk.piece_not_sellable",
        params: { reference: input.productEntryId },
      },
    );
  }

  // Asked before anything is written (M76 T76.5): any kind composed here, a
  // module's included, and one nobody answers to is the field typed wrong.
  const { kind, lineKind } = namedLineKind(input.kind);

  // Which unit, also before anything is written (#1350). A product sold by
  // variant has no unit of its own to mark sold: asked after the line and the
  // money were written, the order kept both and answered 409.
  const chosen = await unitForAdd(product.id, input.productUnitId ?? null);
  if (!chosen.ok) {
    if (chosen.reason === "required") {
      throw new ValidationError(
        { productUnitId: "cart.variant_required" },
        { messageKey: "cart.variant_required" },
      );
    }
    throw new ValidationError(
      { productUnitId: "order_desk.piece_not_sellable" },
      { messageKey: "order_desk.piece_not_sellable", params: { reference: product.title } },
    );
  }
  const productUnitId = chosen.unit?.id ?? null;
  const variantId = chosen.unit && !chosen.unit.isImplicit ? chosen.unit.id : null;
  const cataloguePriceCents = await cataloguePriceFor(order, product, variantId);
  if (input.unitPriceCents !== cataloguePriceCents) assertMayPrice(actor.capabilities);
  const quantity = Math.max(1, input.quantity ?? 1);
  // Read before the transaction opens, not inside it (#126).
  const { ttlHours } = await getReservationConfig(PRODUCT_TYPE_KEY);

  const lineId = await prisma.$transaction(async (tx) => {
    const { locked, policy } = await lockForLineEdit(tx, orderId);
    const line = await tx.orderLine.create({
      data: {
        orderId,
        productEntryId: input.productEntryId,
        // Which unit was sold, so taking the line off returns that one.
        productUnitId,
        quantity,
        title: input.title,
        reference: input.reference ?? null,
        unitPriceCents: input.unitPriceCents,
        kind,
      },
    });
    // The money is computed again under the rules the order was PLACED with,
    // never today's: its frozen figures are what its invoice and its refunds
    // are built on. Arithmetic on the totals is not enough (F-114): it raised
    // the net by the gross and left the VAT where it was.
    await rewriteOrderMoney(tx, locked);
    // AFTER the line, because a serial-tracked sale names the piece on it; in
    // the same transaction, so a piece that cannot be had takes the line back
    // with it (#337). Decided from the state under the lock.
    if (policy.stockFollows && lineKind.holdsStock) {
      const piece = { productEntryId: input.productEntryId, productUnitId, quantity };
      const taken = policy.amountChangesNeedSettlement
        ? await sellPieceToOrder(orderId, piece, tx)
        : (await reserveManyForOrder(
            [piece],
            orderId,
            new Date(Date.now() + ttlHours * 60 * 60 * 1000),
            tx,
          )) === null;
      if (!taken) {
        throw new ConflictError({
          messageKey: "order_desk.piece_taken",
          params: { reference: input.reference ?? product.title },
        });
      }
    }
    return line.id;
  });

  const updated = await settledIfCovered(orderId);
  await notifyEdited(
    updated,
    { key: "order_desk.edited_line_added", title: input.title },
    `added:${lineId}`,
  );
  return { order: updated, settlement: settlementOf(updated), cataloguePriceCents };
}

/** Takes a line off an order, returning its piece to stock if it was committed. */
export async function removeLineFromOrder(
  orderId: string,
  lineId: string,
  access: OrgReach,
): Promise<{ order: OrderWithDetail; settlement: OrderSettlement }> {
  const { order, policy: before } = await loadEditableOrder(orderId, access);
  assertPolicyAllows(before, "mayEditLines");
  assertInvoiceAllowsAmountChange(before);

  const line = order.lines.find((candidate) => candidate.id === lineId);
  if (!line) throw new NotFoundError({ messageKey: "order_desk.line_not_found" });

  await prisma.$transaction(async (tx) => {
    const { locked, policy } = await lockForLineEdit(tx, orderId);
    // Asked under the lock: two operators taking one of two lines each saw two
    // and left the order with none.
    if (!locked.lines.some((candidate) => candidate.id === lineId)) {
      throw new NotFoundError({ messageKey: "order_desk.line_not_found" });
    }
    if (locked.lines.length === 1) {
      throw new ConflictError({ messageKey: "order_desk.lines_required" });
    }
    await tx.orderLine.delete({ where: { id: lineId } });
    await rewriteOrderMoney(tx, locked);
    // 🔴 A committed piece is SOLD, and a release moves only a held one: the
    // line went and its piece stayed sold for ever. A line of a kind that holds
    // stock gives back what THIS order sold or holds of it (F-090), with its
    // movement; a service line never took one, and must not return one another
    // order sold. In the line's own transaction, and not caught: a piece that
    // could not be returned used to be lost in silence, off the order and off
    // the shelf. Now the edit is refused whole and can be tried again.
    if (policy.stockFollows && line.productEntryId && lineKindFor(line.kind)?.holdsStock === true) {
      await returnOrderPiece(
        orderId,
        {
          productEntryId: line.productEntryId,
          productUnitId: line.productUnitId,
          quantity: line.quantity,
        },
        tx,
      );
    }
  });

  const updated = await settledIfCovered(orderId);
  await notifyEdited(
    updated,
    { key: "order_desk.edited_line_removed", title: line.title },
    `removed:${lineId}`,
  );
  return { order: updated, settlement: settlementOf(updated) };
}

/** Corrects where an order is going. Changes no money, so no invoice gate. */
export async function setOrderAddress(
  orderId: string,
  given: AddressSnapshot,
  access: OrgReach,
): Promise<OrderWithDetail> {
  const { order, policy } = await loadEditableOrder(orderId, access);
  assertPolicyAllows(policy, "mayEditAddress");
  const address = (await checkedAddressExtras(given)) as unknown as Prisma.InputJsonValue;
  // A repeat of the address it already has corrects nothing, so nobody is told.
  if (isDeepStrictEqual(order.shipTo, address)) return order;

  // Through the repository's own edit path, which reads the before-state inside
  // the write's transaction and captures (#756). `shipTo` is tracked as
  // `changed` rather than `values` — it is a person's address, and `Order`
  // survives an erasure as a fiscal record — so the history says that the
  // destination moved without keeping a copy of where it was.
  const updated = await updateOrder(orderId, { shipTo: address });
  await notifyEdited(
    updated,
    { key: "order_desk.edited_address" },
    `address:${updated.updatedAt.getTime()}`,
  );
  return updated;
}
