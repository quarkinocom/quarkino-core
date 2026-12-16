import type { Prisma } from "../../generated/prisma/client.js";
import { loadOrderWorkflow } from "./workflow/workflow.service.js";

/**
 * What a customer may see of an order (M39 T39.1b).
 *
 * The order desk introduces the first order a customer must never be shown: a
 * DRAFT, which an operator is still building and which may hold a piece, a
 * negotiated price and a half-typed address. Excluding it endpoint by endpoint
 * would work today and rot tomorrow — the next customer-facing order route
 * would simply forget, and nothing would say so.
 *
 * So there is ONE predicate, and it is not "is this a draft". It is
 * `OrderState.customerVisible`, the flag M29 T29.13 already put on the state
 * for exactly this and which nothing had yet read. Every customer-facing read
 * composes it, and an owner who invents a second internal state gets the same
 * protection with no code change at all.
 *
 * The back office is deliberately unaffected: an operator is meant to see the
 * draft they are building.
 */

/** The state keys a customer may be shown an order in. */
export async function customerVisibleStateKeys(): Promise<string[]> {
  const workflow = await loadOrderWorkflow();
  return workflow.states.filter((state) => state.customerVisible).map((state) => state.key);
}

/**
 * The `where` fragment every customer-facing order query composes.
 *
 * A state that has been RETIRED since an order entered it is not in the list,
 * and the order would vanish from the customer's history — so a key the
 * workflow no longer knows counts as visible, which is the same "it reads fine,
 * it simply has nowhere to go" rule `transitionsFrom` applies (T29.13 AC7).
 * Expressed as a negative — "not in the hidden set" — for precisely that reason.
 */
export async function customerVisibleOrderFilter(): Promise<Prisma.OrderWhereInput> {
  const workflow = await loadOrderWorkflow();
  const hidden = workflow.states
    .filter((state) => !state.customerVisible)
    .map((state) => state.key);
  return hidden.length === 0 ? {} : { stateKey: { notIn: hidden } };
}

/**
 * May this order be shown to the customer it belongs to? A retired state reads
 * as visible, for the reason above.
 */
export async function isCustomerVisibleOrder(order: { stateKey: string }): Promise<boolean> {
  const state = (await loadOrderWorkflow()).stateByKey.get(order.stateKey);
  return state ? state.customerVisible : true;
}
