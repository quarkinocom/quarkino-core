import { prisma } from "../../../database/prisma.js";
import { NotFoundError } from "../../../utils/app-error.js";
import type { ClaimWorkflow, ResolvedClaimState, ResolvedClaimTransition } from "./claim-types.js";

/**
 * Reading the claim workflow (M40 T40.1a).
 *
 * The same shape as `order/workflow/workflow.service.ts`, for the same reasons:
 * the graph is a dozen rows, it is read on every claim request, so it is held
 * in process behind a short TTL and dropped on any workflow write.
 */

const CACHE_TTL_MS = 30_000;

let cached: { workflow: ClaimWorkflow; at: number } | null = null;

export function bustClaimWorkflowCache(): void {
  cached = null;
}

/** The whole graph, indexed. Cached for a few seconds; busted on any edit. */
export async function loadClaimWorkflow(): Promise<ClaimWorkflow> {
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.workflow;

  const [stateRows, transitionRows] = await Promise.all([
    prisma.claimState.findMany({ orderBy: [{ sortOrder: "asc" }, { key: "asc" }] }),
    prisma.claimTransition.findMany({ orderBy: [{ sortOrder: "asc" }, { key: "asc" }] }),
  ]);

  const states: ResolvedClaimState[] = stateRows.map((row) => ({
    key: row.key,
    name: row.name,
    nameKey: row.nameKey,
    category: row.category,
    isInitial: row.isInitial,
    isTerminal: row.isTerminal,
    sortOrder: row.sortOrder,
    customerCancellable: row.customerCancellable,
    goodsReceived: row.goodsReceived,
    decisionsOpen: row.decisionsOpen,
    customerVisible: row.customerVisible,
  }));

  const transitions: ResolvedClaimTransition[] = transitionRows.map((row) => ({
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
    sortOrder: row.sortOrder,
  }));

  const stateByKey = new Map(states.map((state) => [state.key, state]));
  const transitionsFrom = new Map<string, ResolvedClaimTransition[]>();
  for (const transition of transitions) {
    const list = transitionsFrom.get(transition.fromKey) ?? [];
    list.push(transition);
    transitionsFrom.set(transition.fromKey, list);
  }

  // The claim graph has no revision counter of its own. It does not need one:
  // an order's `workflowVersion` exists so a REPLAYED transition knows which
  // graph it was placed under, and a claim is raised and resolved inside days.
  // The column on `Claim` records the order workflow's version at raise time,
  // which is the number an auditor would actually ask about.
  const workflow: ClaimWorkflow = { version: 1, states, transitions, stateByKey, transitionsFrom };
  cached = { workflow, at: Date.now() };
  return workflow;
}

/** The state a claim is in. Null when its state was retired. */
export async function resolveClaimState(stateKey: string): Promise<ResolvedClaimState | null> {
  return (await loadClaimWorkflow()).stateByKey.get(stateKey) ?? null;
}

/** What a newly raised claim starts in. */
export async function initialClaimStateKey(): Promise<string> {
  const workflow = await loadClaimWorkflow();
  const initial = workflow.states.find((state) => state.isInitial);
  if (!initial) throw new NotFoundError({ messageKey: "claim.no_initial_state" });
  return initial.key;
}

/** The moves available from a state, before authorisation narrows them. */
export async function claimTransitionsFrom(stateKey: string): Promise<ResolvedClaimTransition[]> {
  return (await loadClaimWorkflow()).transitionsFrom.get(stateKey) ?? [];
}
