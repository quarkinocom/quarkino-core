import type { Prisma } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import type { KindLine, KindOrder, LineKind } from "../../modules/commerce/public/line-kinds.js";
import type { OrderWithDetail } from "../../repositories/order/order.repository.js";
import { whereForOrg } from "../authz/scope.js";
import { requireLineKind } from "../catalog/product-kind.js";

/**
 * What a kind of line does once its order is paid, or the sale reversed (M76
 * T76.5): its `fulfil`, `revoke` and `grants` hooks, run by the order effects
 * that already deliver the built-in kinds. None of the built-ins has a hook;
 * commerce delivers their downloads itself.
 */

type OrderLineRow = OrderWithDetail["lines"][number];

/** A line as a kind's hooks see it: nothing of the order's money or state. */
function asKindLine(line: OrderLineRow): KindLine {
  return {
    id: line.id,
    productEntryId: line.productEntryId,
    quantity: line.quantity,
    title: line.title,
  };
}

function asKindOrder(order: OrderWithDetail): KindOrder {
  return { id: order.id, userId: order.userId, organizationId: order.organizationId };
}

/** The order's lines, by the kind each was sold under, in the order's line order. */
function linesByKind(
  order: Pick<OrderWithDetail, "lines">,
  lineIds?: readonly string[],
): Map<LineKind, KindLine[]> {
  const groups = new Map<LineKind, KindLine[]>();
  for (const line of order.lines) {
    if (lineIds && !lineIds.includes(line.id)) continue;
    const kind = requireLineKind(line.kind);
    groups.set(kind, [...(groups.get(kind) ?? []), asKindLine(line)]);
  }
  return groups;
}

/**
 * Each kind's own delivery of the order's paid lines, after the paid state
 * commits. Every kind is run even when one fails, so one module cannot keep
 * another's buyer waiting; the first failure is then rethrown, which records
 * the post-effect as failed while the payment stands.
 */
export async function fulfilLines(order: OrderWithDetail): Promise<void> {
  const failures: unknown[] = [];
  for (const [kind, lines] of linesByKind(order)) {
    if (!kind.fulfil) continue;
    try {
      await kind.fulfil(lines, asKindOrder(order));
    } catch (error) {
      failures.push(error);
      logger.error(
        { err: error, orderId: order.id, lines: lines.map((line) => line.id) },
        "a line kind failed to fulfil its paid lines; the payment stands",
      );
    }
  }
  if (failures.length > 0) throw failures[0];
}

/** Each kind's taking back of what it delivered, inside the reversing move's transaction. */
export async function revokeLines(
  order: OrderWithDetail,
  tx: Prisma.TransactionClient,
  /** Only these lines, for a return of part of the order (#9: F-195). */
  lineIds?: readonly string[],
): Promise<void> {
  for (const [kind, lines] of linesByKind(order, lineIds)) {
    if (kind.revoke) await kind.revoke(lines, asKindOrder(order), tx);
  }
}

/**
 * The membership plans the order's lines confer through their kinds' `grants`.
 *
 * 🔒 Looked up by key in the ORDER's organisation, where plan keys are unique:
 * a kind names a key, never a plan, so it cannot confer a membership another
 * organisation sells. A key this organisation has no active plan for grants
 * nothing, and is logged.
 */
export async function plansGrantedByKinds(
  tx: Prisma.TransactionClient,
  order: OrderWithDetail,
  /** Only what these lines confer (#9: F-195). */
  lineIds?: readonly string[],
): Promise<{ id: string }[]> {
  const keys = new Set<string>();
  for (const [kind, lines] of linesByKind(order, lineIds)) {
    if (!kind.grants) continue;
    for (const line of lines) for (const key of kind.grants(line)) keys.add(key);
  }
  if (keys.size === 0) return [];
  const plans = await tx.membershipPlan.findMany({
    where: {
      ...whereForOrg("own_org", order.organizationId),
      key: { in: [...keys] },
      active: true,
    },
    select: { id: true, key: true },
  });
  const missing = [...keys].filter((key) => !plans.some((plan) => plan.key === key));
  if (missing.length > 0) {
    logger.warn(
      { orderId: order.id, organizationId: order.organizationId, keys: missing },
      "a line kind grants plans this organisation has no active plan for; nothing was granted for them",
    );
  }
  return plans.map((plan) => ({ id: plan.id }));
}
