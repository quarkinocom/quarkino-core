import { prisma } from "../../database/prisma.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import type { OrderWithDetail } from "../../repositories/order/order.repository.js";
import {
  customerVisibleOrderEntry,
  type CustomerVisibleEntry,
} from "../timeline/customer-projection.js";
import { loadGuestOrder, loadMyOrder, type GuestOrderProof } from "./order-read.service.js";

/**
 * The customer's order tracker (M50 T50.8, #229).
 *
 * ## One source, filtered — not a second story maintained by hand
 *
 * The storefront used to be handed `OrderDTO.events`: every `OrderEvent` row,
 * free-text `message` and all, including whatever an operator typed for their
 * colleagues. That was not a tracker, it was a disclosure. This reads the same
 * timeline an operator reads and applies one allow-list to it, so the two views
 * are demonstrably the same source with different filters (#229 AC 8) rather
 * than two stories that drift.
 *
 * ## Three inputs, one gate
 *
 * The workflow's events (through the `order_event` adapter, exactly as
 * `timeline.service.ts` reads them), the timeline's own recorded nodes, and the
 * order's returns. All three become candidate entries and all three pass
 * through `customerVisibleOrderEntry`. A second gate is how one of them ends up
 * with a rule the others do not have.
 *
 * ## Oldest first, unlike the operator's timeline
 *
 * The admin timeline is newest-first, because an operator opens a record to see
 * what just happened. A customer reads a tracker as a story from placed to
 * delivered, so this is ascending. It is a rendering decision and it is stated
 * here rather than left to the client, because a client that got it wrong would
 * show a delivered order as having just been created.
 */

export interface OrderTrackerEntryDTO {
  /** The family the entry came from: `workflow`, `fulfilment`, `claim`. */
  kind: string;
  type: string;
  /** Rendered from the catalogue, never from a stored message (#229 AC 3). */
  label: string;
  occurredAt: string;
  /**
   * The claim this entry belongs to, when it is one. Null for everything else.
   *
   * An order can carry two returns, and "Return received" twice with nothing to
   * tell them apart is worse than not showing it. The claim NUMBER, which the
   * customer already has, and not its id.
   */
  reference: string | null;
}

export interface OrderTrackerDTO {
  orderNumber: string;
  entries: OrderTrackerEntryDTO[];
}

interface Candidate {
  kind: string;
  type: string;
  occurredAt: Date;
  reference: string | null;
}

/**
 * The tracker for an order the caller has already been authorised to read.
 *
 * Takes the loaded order rather than an id, so there is no path into this
 * function that has not been through one of the two loaders in
 * `order-read.service.ts`.
 */
export async function buildOrderTracker(
  order: OrderWithDetail,
  locale: string,
): Promise<OrderTrackerDTO> {
  const [nodes, claims] = await Promise.all([
    prisma.timelineNode.findMany({
      where: { targetType: "order", targetId: order.id },
      select: { kind: true, type: true, occurredAt: true },
    }),
    prisma.claim.findMany({
      where: { orderId: order.id },
      select: { claimNumber: true, raisedAt: true, receivedAt: true, resolvedAt: true },
    }),
  ]);

  const candidates: Candidate[] = [
    // The workflow, through the same adapter the operator's timeline uses. Its
    // `kind` is `workflow` for every borrowed row, which is what lets the
    // allow-list distinguish "a state an owner added through the panel" from a
    // node type somebody declared in code.
    ...order.events.map((event) => ({
      kind: "workflow",
      type: event.type,
      occurredAt: event.createdAt,
      reference: null,
    })),
    ...nodes.map((node) => ({
      kind: node.kind,
      type: node.type,
      occurredAt: node.occurredAt,
      reference: null,
    })),
    // A claim keeps no event log — three timestamps and a current state — so
    // its milestones are derived. A null timestamp is a milestone that has not
    // happened, not a missing one.
    ...claims.flatMap((claim) => {
      const milestones: [string, Date | null][] = [
        ["raised", claim.raisedAt],
        ["received", claim.receivedAt],
        ["resolved", claim.resolvedAt],
      ];
      return milestones
        .filter((pair): pair is [string, Date] => pair[1] !== null)
        .map(([type, occurredAt]) => ({
          kind: "claim",
          type,
          occurredAt,
          reference: claim.claimNumber,
        }));
    }),
  ];

  const entries: OrderTrackerEntryDTO[] = [];
  for (const candidate of candidates) {
    const declared: CustomerVisibleEntry | undefined = customerVisibleOrderEntry(
      candidate.kind,
      candidate.type,
    );
    // Undeclared is invisible, with no fallback label. That is the fail-closed
    // half: an entry rendered as its own raw type would be a leak wearing an
    // ugly label rather than no leak at all.
    if (!declared) continue;
    entries.push({
      kind: candidate.kind,
      type: candidate.type,
      label: resolveMessage(declared.labelKey, locale),
      occurredAt: candidate.occurredAt.toISOString(),
      reference: candidate.reference,
    });
  }

  entries.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  return { orderNumber: order.orderNumber, entries };
}

/** The signed-in customer's own tracker. Refused exactly as the order read is. */
export async function getMyOrderTracker(
  userId: string,
  orderId: string,
  locale: string,
): Promise<OrderTrackerDTO> {
  return buildOrderTracker(await loadMyOrder(userId, orderId), locale);
}

/**
 * A guest's tracker, on the lookup's terms (#229 AC 6, D50.21).
 *
 * There is no `GET /orders/{id}/tracker` for a guest and there will not be: the
 * lookup is a POST precisely so an email never appears in a URL or a query
 * string, and a GET tracker would need one. So the guest's tracker travels with
 * the lookup response instead of on an endpoint of its own.
 */
export async function getGuestOrderTracker(
  orderNumber: string,
  proof: GuestOrderProof,
  locale: string,
): Promise<OrderTrackerDTO> {
  return buildOrderTracker(await loadGuestOrder(orderNumber, proof), locale);
}
