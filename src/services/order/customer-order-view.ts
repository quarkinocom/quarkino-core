import {
  latestPaymentRecordsFor,
  paymentFailureMessageKey,
} from "../../modules/payments/public/index.js";
import { toCustomerOrderDTO } from "../../models/order/order.mappers.js";
import type { CustomerOrderView } from "../../models/order/order.types.js";
import { findProductEntriesByIds } from "../../repositories/cart/cart.repository.js";
import { findUnitsForLines } from "../../repositories/catalog/product-unit.repository.js";
import {
  findBookedSlotsForOrders,
  type OrderWithDetail,
} from "../../repositories/order/order.repository.js";
import { customerRefundsFor } from "./order-refunds.js";
import { issuedInvoiceNumbersFor } from "../invoice/invoice.service.js";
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

  const [workflow, payments, slots, entries, units, refunds, invoices] = await Promise.all([
    loadOrderWorkflow(),
    latestPaymentRecordsFor("order", ids),
    findBookedSlotsForOrders(ids),
    findProductEntriesByIds(entryIds),
    findUnitsForLines(unitIds),
    customerRefundsFor(ids),
    issuedInvoiceNumbersFor(ids),
  ]);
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
      // Set exactly when `GET /me/orders/{id}/invoice` answers it, by that read's
      // rule (`getMyInvoice`). The order's own column has only a number from
      // before the documents: an invoice issued since is known by its document.
      invoiceNumber: order.paidAt ? (invoices.get(order.id) ?? order.invoiceNumber) : null,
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
            failure: payment.failure
              ? {
                  ...payment.failure,
                  reason: resolveMessage(
                    paymentFailureMessageKey(payment.failure.reasonKey),
                    reader.locale,
                  ),
                }
              : null,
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
      refunds: refunds.get(order.id) ?? [],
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
