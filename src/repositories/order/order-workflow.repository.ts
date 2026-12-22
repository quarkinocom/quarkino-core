import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";

/**
 * The order workflow's rows (M29 T29.13). Read on every order transition and on
 * every order read that offers "what can I do next", so the service caches the
 * whole graph; this layer just fetches it.
 */

export type OrderStateRow = Prisma.OrderStateGetPayload<object>;
export type OrderTransitionRow = Prisma.OrderTransitionGetPayload<object>;

export function listOrderStates(): Promise<OrderStateRow[]> {
  return prisma.orderState.findMany({ orderBy: [{ sortOrder: "asc" }, { key: "asc" }] });
}

export function listOrderTransitions(): Promise<OrderTransitionRow[]> {
  return prisma.orderTransition.findMany({ orderBy: [{ sortOrder: "asc" }, { key: "asc" }] });
}

export function findOrderState(key: string): Promise<OrderStateRow | null> {
  return prisma.orderState.findUnique({ where: { key } });
}

export function findOrderTransition(key: string): Promise<OrderTransitionRow | null> {
  return prisma.orderTransition.findUnique({ where: { key } });
}

export function createOrderState(data: Prisma.OrderStateCreateInput): Promise<OrderStateRow> {
  return prisma.orderState.create({ data });
}

export function updateOrderState(
  key: string,
  data: Prisma.OrderStateUpdateInput,
): Promise<OrderStateRow> {
  return prisma.orderState.update({ where: { key }, data });
}

export function deleteOrderState(key: string): Promise<OrderStateRow> {
  return prisma.orderState.delete({ where: { key } });
}

export function createOrderTransition(
  data: Prisma.OrderTransitionUncheckedCreateInput,
): Promise<OrderTransitionRow> {
  return prisma.orderTransition.create({ data });
}

export function updateOrderTransition(
  key: string,
  data: Prisma.OrderTransitionUncheckedUpdateInput,
): Promise<OrderTransitionRow> {
  return prisma.orderTransition.update({ where: { key }, data });
}

export function deleteOrderTransition(key: string): Promise<OrderTransitionRow> {
  return prisma.orderTransition.delete({ where: { key } });
}

/**
 * The workflow revision counter, kept as a Setting row so it is visible to the
 * settings screen and survives without a table of its own. `upsertSetting`
 * deliberately does not update on conflict (it is a seed helper), so the bump
 * is written here.
 */
const VERSION_KEY = "order_workflow_version";

export async function readWorkflowVersion(): Promise<number> {
  const row = await prisma.setting.findUnique({ where: { key: VERSION_KEY } });
  const value = row?.value;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 1;
}

export async function writeWorkflowVersion(version: number): Promise<void> {
  await prisma.setting.upsert({
    where: { key: VERSION_KEY },
    update: { value: version },
    create: {
      key: VERSION_KEY,
      group: "commerce",
      label: "Order workflow revision",
      type: "NUMBER",
      value: version,
      isPublic: false,
    },
  });
}

/** How many orders are sitting in a state — the delete guard's question. */
export function countOrdersInState(stateKey: string): Promise<number> {
  return prisma.order.count({ where: { stateKey } });
}

/**
 * Orders that have sat in `fromKey` longer than `minutes`, oldest first. The
 * auto-transition sweep's only query; bounded so one slow run cannot starve
 * the worker.
 */
export function findOrdersDueForAutoTransition(
  fromKey: string,
  minutes: number,
  limit: number,
  /** The last id of the page before, to read the next page past it (F-512). */
  after?: string,
  /** The instant the window is measured from; one value for every page of a run. */
  now: Date = new Date(),
): Promise<{ id: string }[]> {
  const cutoff = new Date(now.getTime() - minutes * 60 * 1000);
  return prisma.order.findMany({
    where: { stateKey: fromKey, updatedAt: { lte: cutoff } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: limit,
    ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    select: { id: true },
  });
}
