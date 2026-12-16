import {
  listOrderStates,
  listOrderTransitions,
  readWorkflowVersion,
  writeWorkflowVersion,
  type OrderStateRow,
  type OrderTransitionRow,
} from "../../../repositories/order/order-workflow.repository.js";
import { NotFoundError } from "../../../utils/app-error.js";
import type {
  OrderStateShape,
  OrderWorkflow,
  ResolvedOrderState,
  ResolvedOrderTransition,
} from "./types.js";

/**
 * Reading the workflow (M29 T29.13).
 *
 * The graph is small (a dozen rows) and read on every order request, so it is
 * held in process behind a short TTL and dropped outright on any workflow
 * write. In-process rather than Redis on purpose: this is the hot path of every
 * order read, the data is tiny, and a stale copy is bounded by the TTL — the
 * same trade the feature registry makes.
 */

const CACHE_TTL_MS = 30_000;

let cached: { workflow: OrderWorkflow; at: number } | null = null;

function toState(row: OrderStateRow): ResolvedOrderState {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    nameKey: row.nameKey,
    category: row.category,
    isInitial: row.isInitial,
    isTerminal: row.isTerminal,
    isEntry: row.isEntry,
    sortOrder: row.sortOrder,
    paid: row.paid,
    fulfilled: row.fulfilled,
    stockCommitted: row.stockCommitted,
    customerVisible: row.customerVisible,
  };
}

function toTransition(row: OrderTransitionRow): ResolvedOrderTransition {
  return {
    key: row.key,
    label: row.label,
    fromKey: row.fromKey,
    toKey: row.toKey,
    requiredCapability: row.requiredCapability,
    guardKeys: row.guardKeys,
    preEffectKeys: row.preEffectKeys,
    effectKeys: row.effectKeys,
    postEffectKeys: row.postEffectKeys,
    allowCustomer: row.allowCustomer,
    allowAdmin: row.allowAdmin,
    autoAfterMinutes: row.autoAfterMinutes,
    sortOrder: row.sortOrder,
  };
}

/** The stored revision number (1 until a workflow write bumps it). */
export function getWorkflowVersion(): Promise<number> {
  return readWorkflowVersion();
}

/** Bump the revision and drop the cache — every workflow write ends here. */
export async function bumpWorkflowVersion(): Promise<number> {
  const next = (await readWorkflowVersion()) + 1;
  await writeWorkflowVersion(next);
  bustWorkflowCache();
  return next;
}

export function bustWorkflowCache(): void {
  cached = null;
}

/** The whole graph, indexed. Cached for a few seconds; busted on any edit. */
export async function loadOrderWorkflow(): Promise<OrderWorkflow> {
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.workflow;

  const [stateRows, transitionRows, version] = await Promise.all([
    listOrderStates(),
    listOrderTransitions(),
    getWorkflowVersion(),
  ]);

  const states = stateRows.map(toState);
  const transitions = transitionRows.map(toTransition);
  const stateByKey = new Map(states.map((state) => [state.key, state]));
  const transitionsFrom = new Map<string, ResolvedOrderTransition[]>();
  for (const transition of transitions) {
    const list = transitionsFrom.get(transition.fromKey) ?? [];
    list.push(transition);
    transitionsFrom.set(transition.fromKey, list);
  }

  const workflow: OrderWorkflow = { version, states, transitions, stateByKey, transitionsFrom };
  cached = { workflow, at: Date.now() };
  return workflow;
}

/** The state an order is in. Null when its state was retired (AC7). */
export async function resolveOrderState(stateKey: string): Promise<ResolvedOrderState | null> {
  return (await loadOrderWorkflow()).stateByKey.get(stateKey) ?? null;
}

/** The workflow's entry point — what a newly created order starts in. */
export async function initialStateKey(): Promise<string> {
  const workflow = await loadOrderWorkflow();
  const initial = workflow.states.find((state) => state.isInitial);
  if (!initial) {
    throw new NotFoundError({ messageKey: "order_workflow.no_initial_state" });
  }
  return initial.key;
}

/**
 * The moves available from a state. An order whose state was retired gets an
 * empty list rather than an error — it reads fine, it simply has nowhere left
 * to go until an owner restores the state or moves it by hand (AC7).
 */
export async function transitionsFrom(stateKey: string): Promise<ResolvedOrderTransition[]> {
  return (await loadOrderWorkflow()).transitionsFrom.get(stateKey) ?? [];
}

/**
 * A state whose declared meaning nothing in the workflow can bring about (#700).
 *
 * Two flags on a state are not descriptions — they are CLAIMS the rest of the
 * application acts on. `paid: true` is what an invoice, a refund and a customer's
 * "what did I pay" all read; `category: "REFUNDED"` is what says money went back.
 * A workflow can declare either without any transition that does the thing, and
 * every read afterwards is confidently wrong.
 *
 * ## The rule is about ENTERING the meaning, not about every edge
 *
 * The issue asks for "a state declaring `paid: true` with no inbound transition
 * carrying `effect.mark_paid`". Taken literally that refuses the shop's own
 * seeded workflow: five states carry `paid: true` — paid, handed to courier,
 * shipped, out for delivery, delivered — and only the first is entered by the
 * transition that settles the money. The others inherit it, correctly, because
 * an order does not stop being paid when it is packed.
 *
 * So the rule is on the BOUNDARY: an edge that moves an order from not-paid to
 * paid must be the edge that marks it paid. Inside the region there is nothing
 * to prove. The same shape answers for `REFUNDED`, and the same shape catches
 * the case an inbound-edge rule cannot see at all — a paid state an order is
 * created directly INTO, which has no inbound edge to inspect.
 */
export interface UnbackedMeaning {
  /** The state making the claim. */
  state: string;
  /** What made the demand — the flag or the category, as written. */
  demand: string;
  /** The effect key that would satisfy it. */
  effectKey: string;
  /** Where the claim is entered without it: a transition key, or the way in. */
  via: string;
}

interface MeaningRule {
  demand: string;
  holds: (state: OrderStateShape) => boolean;
  effectKey: string;
  slot: "effectKeys" | "preEffectKeys";
}

/**
 * The two claims that must be backed, and nothing else (D7A.1).
 *
 * Deliberately a table of two rather than a rule engine: every entry here is a
 * decision that a particular flag means a particular thing has happened, and
 * that is a judgement about the domain, not a pattern.
 */
const MEANING_RULES: MeaningRule[] = [
  {
    demand: "paid: true",
    holds: (state) => state.paid,
    effectKey: "effect.mark_paid",
    slot: "effectKeys",
  },
  {
    demand: 'category: "REFUNDED"',
    holds: (state) => state.category === "REFUNDED",
    effectKey: "pre.refund_payment",
    slot: "preEffectKeys",
  },
];

/** Does this transition carry the key, parameter or no parameter? */
function carries(keys: string[], effectKey: string): boolean {
  return keys.some((reference) => reference.split(":")[0] === effectKey);
}

/**
 * Every claim the graph makes that nothing in it can bring about.
 *
 * Pure, and taking the graph as it WOULD BE after a write, so removing the last
 * backing transition is refused on the same footing as adding an unbacked state.
 */
export function unbackedMeanings(
  states: OrderStateShape[],
  transitions: ResolvedOrderTransition[],
): UnbackedMeaning[] {
  const byKey = new Map(states.map((state) => [state.key, state]));
  const found: UnbackedMeaning[] = [];
  for (const rule of MEANING_RULES) {
    for (const transition of transitions) {
      const to = byKey.get(transition.toKey);
      const from = byKey.get(transition.fromKey);
      if (!to || !from || !rule.holds(to) || rule.holds(from)) continue;
      if (!carries(transition[rule.slot], rule.effectKey)) {
        found.push({
          state: to.key,
          demand: rule.demand,
          effectKey: rule.effectKey,
          via: transition.key,
        });
      }
    }
    for (const state of states) {
      // A way IN is a boundary crossing with no edge to inspect: an order
      // created directly into a state that claims to be paid was never marked
      // paid by anything.
      if (!rule.holds(state) || !(state.isInitial || state.isEntry)) continue;
      found.push({
        state: state.key,
        demand: rule.demand,
        effectKey: rule.effectKey,
        via: state.isInitial ? "the starting state" : "a state orders are created into",
      });
    }
  }
  return found;
}

export interface WorkflowProblem {
  code: "unreachable_state" | "duplicate_edge" | "no_initial_state" | "multiple_initial_states";
  detail: string;
}

/**
 * Is this graph coherent? Three questions, each of which has bitten a real
 * workflow engine: can every state be reached from the start; is any move
 * described twice; is there exactly one way in.
 *
 * A terminal state with no way out is FINE — that is what terminal means. What
 * is not fine is a state nothing leads to, because an order can never get
 * there and the owner will not know why.
 */
export function validateWorkflowGraph(
  states: OrderStateShape[],
  transitions: ResolvedOrderTransition[],
): WorkflowProblem[] {
  const problems: WorkflowProblem[] = [];
  if (states.length === 0) return problems;

  const initial = states.filter((state) => state.isInitial);
  if (initial.length === 0) {
    problems.push({ code: "no_initial_state", detail: "no state is marked as the starting one" });
  } else if (initial.length > 1) {
    problems.push({
      code: "multiple_initial_states",
      detail: initial.map((state) => state.key).join(", "),
    });
  }

  const seenEdges = new Set<string>();
  for (const transition of transitions) {
    const edge = `${transition.fromKey}→${transition.toKey}`;
    if (seenEdges.has(edge)) problems.push({ code: "duplicate_edge", detail: edge });
    seenEdges.add(edge);
  }

  // Breadth-first from every way IN: the initial state, plus any state an
  // order can be created directly into (M39 T39.1b). A draft has no incoming
  // edge by design — an operator makes one, nothing moves into it — and without
  // counting it as a root it would report as an orphan for ever, which would
  // also block every subsequent state edit through `assertGraphCoherent`.
  const outgoing = new Map<string, string[]>();
  for (const transition of transitions) {
    outgoing.set(transition.fromKey, [
      ...(outgoing.get(transition.fromKey) ?? []),
      transition.toKey,
    ]);
  }
  const roots = states.filter((state) => state.isInitial || state.isEntry);
  const reached = new Set<string>(roots.map((state) => state.key));
  const queue = [...reached];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    for (const next of outgoing.get(current) ?? []) {
      if (reached.has(next)) continue;
      reached.add(next);
      queue.push(next);
    }
  }
  for (const state of states) {
    if (!reached.has(state.key)) {
      problems.push({ code: "unreachable_state", detail: state.key });
    }
  }

  return problems;
}
