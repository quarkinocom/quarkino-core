import { incomingPaymentWaysFor, paymentWayNames } from "../../modules/payments/public/index.js";
import { walletApi } from "../../modules/wallet/public/index.js";
import type {
  AdminOrderRefundView,
  CustomerOrderRefundView,
} from "../../models/order/order.types.js";
import {
  CUSTOMER_ORDER_REFUND_FIELDS,
  pickFields,
} from "../../models/order/customer-order.fields.js";
import {
  findCustomerRefundAttemptsForOrders,
  findOperatorRefundAttempts,
  findReturnRecorders,
} from "../../repositories/order/order.repository.js";
import { STORE_CREDIT_REFUND_KIND } from "./store-credit-refund.js";

/**
 * An order's refunds, as its customer and as an operator read them.
 *
 * Both reads are shaped by one function, {@link describeRefunds}, so the two
 * cannot disagree about an amount, a time, a status or where the money went.
 * What differs is which columns are read, and that is each reader's own query:
 * the customer's never selects what only an operator may know (F-065).
 */

/** What both readers need of a refund attempt to say what it came to. */
interface RefundFacts {
  orderId: string;
  outcome: "PENDING" | "SUCCEEDED" | "FAILED" | "ERROR";
  amountMinor: number;
  currencyCode: string;
  claimedAt: Date;
  answeredAt: Date | null;
  resolvedAt: Date | null;
  providerKey: string;
  byHand: boolean;
}

/** The part of a refund the customer and the operator read alike. */
type SharedRefund = Omit<CustomerOrderRefundView, "status"> & {
  status: CustomerOrderRefundView["status"] | "failed";
};

interface DescribedRefund<T> {
  orderId: string;
  refund: SharedRefund;
  /** The attempt it was read from; null for store credit given back. */
  attempt: T | null;
}

const STATUS = {
  SUCCEEDED: "succeeded",
  PENDING: "pending",
  // A call nobody heard back from: the money may be on its way.
  ERROR: "pending",
  FAILED: "failed",
} as const;

/**
 * The refunds of `ids`, oldest first: the attempts given, and the store credit
 * given back. One read each of the attempts, the credits and the ways the
 * orders were paid, and one of the methods' names, whatever the page holds.
 */
async function describeRefunds<T extends RefundFacts>(
  ids: readonly string[],
  readAttempts: Promise<T[]>,
): Promise<DescribedRefund<T>[]> {
  const [attempts, credits, paidWays] = await Promise.all([
    readAttempts,
    walletApi.creditsFor({ reference: { type: "order", ids }, kind: STORE_CREDIT_REFUND_KIND }),
    incomingPaymentWaysFor("order", ids),
  ]);
  // Each refund names the way IT went, never the order's latest payment: a
  // card refund stays the card's when cash came in after it, and money given
  // back by hand is named by how it was given back.
  const refundWays = attempts.map((attempt) => {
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
  const described: DescribedRefund<T>[] = attempts.map((attempt, index) => {
    const way = refundWays[index]!;
    return {
      orderId: attempt.orderId,
      attempt,
      refund: {
        amountCents: attempt.amountMinor,
        currency: attempt.currencyCode,
        at: (attempt.answeredAt ?? attempt.resolvedAt ?? attempt.claimedAt).toISOString(),
        status: STATUS[attempt.outcome],
        destination: way.destination,
        method: { key: way.key, label: wayNames.get(way.key) ?? "" },
      },
    };
  });
  for (const credit of credits) {
    described.push({
      orderId: credit.referenceId,
      attempt: null,
      refund: {
        amountCents: credit.amountMinor,
        currency: credit.currencyCode,
        at: credit.at.toISOString(),
        status: "succeeded",
        destination: "wallet",
        method: null,
      },
    });
  }
  return described.sort((a, b) => a.refund.at.localeCompare(b.refund.at));
}

/** The refunds of each of `ids` that has any, as its customer reads them. */
export async function customerRefundsFor(
  ids: readonly string[],
): Promise<Map<string, CustomerOrderRefundView[]>> {
  const byOrder = new Map<string, CustomerOrderRefundView[]>();
  for (const { orderId, refund } of await describeRefunds(
    ids,
    findCustomerRefundAttemptsForOrders(ids),
  )) {
    const { status } = refund;
    // The customer's query leaves a refused attempt out; so does this.
    if (status === "failed") continue;
    const list = byOrder.get(orderId) ?? [];
    // Through the allow-list, so a field added to the view above reaches the
    // customer only by being named there (F-065).
    list.push(pickFields({ ...refund, status }, CUSTOMER_ORDER_REFUND_FIELDS));
    byOrder.set(orderId, list);
  }
  return byOrder;
}

/**
 * One order's refunds as an operator reads them: the customer's, and the
 * attempts the gateway refused, each with what only an operator may know. The
 * caller has already been let in to the order.
 */
export async function operatorRefundsOf(orderId: string): Promise<AdminOrderRefundView[]> {
  const described = await describeRefunds([orderId], findOperatorRefundAttempts(orderId));
  const recorders = described.some(({ attempt }) => attempt?.byHand)
    ? await findReturnRecorders(orderId)
    : new Map<string, string>();
  return described.map(({ refund, attempt }) => ({
    ...refund,
    id: attempt?.id ?? null,
    outcome: attempt?.outcome ?? null,
    source: attempt ? (attempt.byHand ? "BY_HAND" : attempt.refundRefSource) : null,
    reference: attempt?.refundRef ?? null,
    failureReason: attempt?.failureReason ?? null,
    transactionId: attempt?.returnTransactionId ?? null,
    recordedByActorId: recorders.get(attempt?.returnTransactionId ?? "") ?? null,
    resolvedByActorId: attempt?.resolvedByActorId ?? null,
  }));
}
