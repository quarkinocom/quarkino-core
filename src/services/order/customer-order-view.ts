import {
  incomingPaymentWaysFor,
  latestPaymentRecordsFor,
  paymentWayNames,
} from "../../modules/payments/public/index.js";
import { toCustomerOrderDTO } from "../../models/order/order.mappers.js";
import type { CustomerOrderRefundView, CustomerOrderView } from "../../models/order/order.types.js";
import {
  CUSTOMER_ORDER_REFUND_FIELDS,
  pickFields,
} from "../../models/order/customer-order.fields.js";
import { findProductEntriesByIds } from "../../repositories/cart/cart.repository.js";
import { findUnitsForLines } from "../../repositories/catalog/product-unit.repository.js";
import {
  findBookedSlotsForOrders,
  findCustomerRefundAttemptsForOrders,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import { walletApi } from "../../modules/wallet/public/index.js";
import { STORE_CREDIT_REFUND_KIND } from "./store-credit-refund.js";
import { productImagesOf } from "../catalog/catalog-read.service.js";
import { loadOrderWorkflow } from "./workflow/workflow.service.js";
import { localizedOrderStateName } from "./workflow/state-label.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { cancellationOf, cancellationReasonMessageKey } from "./cancellation-reasons.js";

/** Where a customer-facing read is rendered for: the reader's language and the API's address. */
export interface CustomerOrderReader {
  locale: string;
  /** Prefixes a product image's media path (`PUBLIC_APP_URL`); empty for a relative one. */
  baseUrl?: string;
}

/**
 * The order as its customer's pages read it: the allow-listed order
 * (`toCustomerOrderDTO`, F-065) and what a storefront would otherwise ask
 * four more endpoints for. The state's group and its name in the reader's
 * language, the latest payment attempt, the delivery seat, and on each line
 * the variant, the product's page and picture.
 *
 * One pass for a page of orders, whatever it holds: the workflow (cached), one
 * read each of the payments, their methods, the seats, the products, their
 * units and their images, the refund attempts and the store-credit refunds,
 * and one name per distinct state. A product that is
 * gone or unpublished leaves its line with no slug and no image: the line is
 * the order's, the page is the catalogue's.
 */
export async function presentCustomerOrders(
  orders: readonly OrderWithDetail[],
  reader: CustomerOrderReader,
): Promise<CustomerOrderView[]> {
  if (orders.length === 0) return [];
  const ids = orders.map((order) => order.id);
  const lines = orders.flatMap((order) => order.lines);
  const entryIds = [
    ...new Set(lines.flatMap((line) => (line.productEntryId ? [line.productEntryId] : []))),
  ];
  const unitIds = lines.flatMap((line) => (line.productUnitId ? [line.productUnitId] : []));

  const [workflow, payments, slots, entries, units, refundAttempts, walletRefunds, paidWays] =
    await Promise.all([
      loadOrderWorkflow(),
      latestPaymentRecordsFor("order", ids),
      findBookedSlotsForOrders(ids),
      findProductEntriesByIds(entryIds),
      findUnitsForLines(unitIds),
      findCustomerRefundAttemptsForOrders(ids),
      walletApi.creditsFor({
        reference: { type: "order", ids },
        kind: STORE_CREDIT_REFUND_KIND,
      }),
      incomingPaymentWaysFor("order", ids),
    ]);
  // Each refund names the way IT went, never the order's latest payment: a
  // card refund stays the card's when cash came in after it, and money given
  // back by hand is named by how it was given back.
  const refundWays = refundAttempts.map((attempt) => {
    const ways = paidWays.get(attempt.orderId) ?? [];
    if (attempt.byHand) {
      const key = attempt.providerKey;
      const paidThatWay = ways.some((way) => way.key === key || way.providerKey === key);
      return { key, destination: paidThatWay ? "original_method" : "other_method" } as const;
    }
    // A gateway refunds to what it took: the method its payment was made with.
    const paid = ways.filter((way) => way.providerKey === attempt.providerKey).at(-1);
    return { key: paid?.key ?? attempt.providerKey, destination: "original_method" } as const;
  });
  const wayNames = await paymentWayNames(refundWays.map((way) => way.key));
  const refundsByOrder = new Map<string, CustomerOrderRefundView[]>();
  const addRefund = (orderId: string, refund: CustomerOrderRefundView) => {
    const list = refundsByOrder.get(orderId) ?? [];
    // Through the allow-list, so a field added to the view above reaches the
    // customer only by being named there (F-065).
    list.push(pickFields(refund, CUSTOMER_ORDER_REFUND_FIELDS));
    refundsByOrder.set(orderId, list);
  };
  refundAttempts.forEach((attempt, index) => {
    const way = refundWays[index]!;
    addRefund(attempt.orderId, {
      amountCents: attempt.amountMinor,
      currency: attempt.currencyCode,
      at: (attempt.answeredAt ?? attempt.resolvedAt ?? attempt.claimedAt).toISOString(),
      // An ERROR is a call nobody heard back from: to the buyer it is still on its way.
      status: attempt.outcome === "SUCCEEDED" ? "succeeded" : "pending",
      destination: way.destination,
      method: { key: way.key, label: wayNames.get(way.key) ?? "" },
    });
  });
  for (const credit of walletRefunds) {
    addRefund(credit.referenceId, {
      amountCents: credit.amountMinor,
      currency: credit.currencyCode,
      at: credit.at.toISOString(),
      status: "succeeded",
      destination: "wallet",
      method: null,
    });
  }
  for (const list of refundsByOrder.values()) list.sort((a, b) => a.at.localeCompare(b.at));
  const live = entries.filter((entry) => !entry.deletedAt && entry.status === "PUBLISHED");
  const liveById = new Map(live.map((entry) => [entry.id, entry]));
  const images = await productImagesOf(live, reader.baseUrl ?? "");

  const cancelledStates = new Set(
    workflow.states.filter((state) => state.category === "CANCELLED").map((state) => state.key),
  );

  // One name per state on the page, not one per order.
  const labels = new Map<string, string>();
  for (const key of new Set(orders.map((order) => order.stateKey))) {
    const state = workflow.stateByKey.get(key);
    labels.set(key, state ? await localizedOrderStateName(state, reader.locale) : key);
  }

  return orders.map((order) => {
    const base = toCustomerOrderDTO(order);
    const payment = payments.get(order.id);
    const byId = new Map(order.lines.map((line) => [line.id, line]));
    const cancellation = cancellationOf(order, cancelledStates);
    return {
      ...base,
      statusCategory: workflow.stateByKey.get(order.stateKey)?.category ?? categoryOf(order),
      statusLabel: labels.get(order.stateKey) ?? order.stateKey,
      lastPayment: payment
        ? {
            transactionId: payment.transactionId,
            status: payment.status,
            trackingCode: payment.trackingCode,
            method: payment.method,
            failedAt: payment.failedAt,
            cancelledAt: payment.cancelledAt,
          }
        : null,
      deliverySlot: slots.get(order.id) ?? null,
      cancellation: cancellation
        ? {
            ...cancellation,
            reason: resolveMessage(
              cancellationReasonMessageKey(cancellation.reasonKey),
              reader.locale,
            ),
          }
        : null,
      refunds: refundsByOrder.get(order.id) ?? [],
      lines: base.lines.map((line) => {
        const stored = byId.get(line.id);
        const unit = stored?.productUnitId ? units.get(stored.productUnitId) : undefined;
        const entry = line.productEntryId ? liveById.get(line.productEntryId) : undefined;
        return {
          ...line,
          variant:
            unit && !unit.isImplicit
              ? {
                  productUnitId: unit.id,
                  optionValues: (unit.optionValues ?? {}) as Record<string, unknown>,
                }
              : null,
          slug: entry?.slug ?? null,
          image: entry ? (images.get(entry.id) ?? null) : null,
        };
      }),
    };
  });
}

/** One order, as {@link presentCustomerOrders} renders a page of them. */
export async function presentCustomerOrder(
  order: OrderWithDetail,
  reader: CustomerOrderReader,
): Promise<CustomerOrderView> {
  const [view] = await presentCustomerOrders([order], reader);
  return view!;
}

/**
 * The group of an order whose state the workflow no longer has (a custom state
 * an operator deleted under it): read from what the order itself records.
 */
function categoryOf(order: OrderWithDetail): CustomerOrderView["statusCategory"] {
  if (order.cancelledAt) return "CANCELLED";
  if (order.paidAt) return "PROCESSING";
  return "PENDING";
}
