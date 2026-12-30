import {
  countOrdersInState,
  createOrderState,
  createOrderTransition,
  deleteOrderState,
  deleteOrderTransition,
  findOrderState,
  findOrderTransition,
  updateOrderState,
  updateOrderTransition,
} from "../../../repositories/order/order-workflow.repository.js";
import { CAPABILITIES } from "../../authz/capabilities.js";
import { FALLBACK_LOCALE } from "../../../i18n/locales.js";
import { resolveMessage } from "../../../i18n/message-catalog.js";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  type MessageTerm,
} from "../../../utils/app-error.js";
import { unknownSettingTerm } from "../../commerce/rule-words.js";
import { getDefaultLocale } from "../../i18n/locale-settings.js";
import { loadEntityTranslations } from "../../i18n/translation-store.js";
import { adminStateLabel } from "./state-label.js";
import { transitionLabel } from "./transition-label.js";
import { classifyEffectKeys, listOrderEffects } from "./effect-registry.js";
import { currentComposition } from "../../../modules/composed.js";
import { storedKeyFindings } from "./stored-keys.js";
import {
  bumpWorkflowVersion,
  bustWorkflowCache,
  loadOrderWorkflow,
  validateWorkflowGraph,
  unbackedMeanings,
  type UnbackedMeaning,
  type WorkflowProblem,
} from "./workflow.service.js";
import type { OrderStateCategory } from "../../../generated/prisma/enums.js";
import type { OrderStateShape, ResolvedOrderState, ResolvedOrderTransition } from "./types.js";

/**
 * Editing the workflow (M29 T29.13).
 *
 * Every write ends the same way: validate the graph the write would PRODUCE,
 * refuse it whole if the graph is incoherent, then bump the revision and drop
 * the cache. Validating the result rather than the change is what catches
 * "this edit orphans a state" — a per-field check never would.
 *
 * The security line: `effectKeys` are checked against the code registry here.
 * Data may select behaviour; it may never name behaviour that does not exist,
 * which is what stops a transition failing halfway through on a typo (AC13).
 */

const KEY_RE = /^[a-z][a-z0-9_]*$/;

const CATEGORIES: OrderStateCategory[] = [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "CANCELLED",
  "REFUNDED",
];

export interface OrderStateWrite {
  key: string;
  name: string;
  nameKey?: string | null;
  category: OrderStateCategory;
  isInitial?: boolean;
  isTerminal?: boolean;
  /** An order may be created directly into this state (M39 T39.1b). */
  isEntry?: boolean;
  sortOrder?: number;
  paid?: boolean;
  fulfilled?: boolean;
  stockCommitted?: boolean;
  customerVisible?: boolean;
}

export interface OrderTransitionWrite {
  key: string;
  label: string;
  fromKey: string;
  toKey: string;
  requiredCapability?: string | null;
  guardKeys?: string[];
  preEffectKeys?: string[];
  effectKeys?: string[];
  postEffectKeys?: string[];
  allowCustomer?: boolean;
  allowAdmin?: boolean;
  autoAfterMinutes?: number | null;
  sortOrder?: number;
}

/** The whole workflow plus the registry, for the admin screen. */
export async function getWorkflowForAdmin(locale: string = FALLBACK_LOCALE) {
  const [workflow, defaultLocale] = await Promise.all([loadOrderWorkflow(), getDefaultLocale()]);
  const names = await loadEntityTranslations(
    "orderState",
    workflow.states.map((state) => state.id),
  );
  return {
    version: workflow.version,
    // `name` and a move's `label` stay as stored: they are what the form sends back.
    states: workflow.states.map((state) => ({
      ...state,
      ...adminStateLabel(state, names.get(state.id) ?? {}, locale, defaultLocale),
    })),
    transitions: workflow.transitions.map((move) => ({
      ...move,
      ...transitionLabel(move, locale),
    })),
    // What an owner may point a transition at — the closed set, by kind.
    effects: listOrderEffects().map((effect) => ({
      key: effect.key,
      kind: effect.kind,
      description: effect.description,
    })),
    // Each problem keeps its `code` and `detail` (the state or the move it is
    // about), and is told in the reader's language beside them (#221).
    problems: validateWorkflowGraph(workflow.states, workflow.transitions).map((problem) => {
      const messageKey = `order_workflow.${problem.code}`;
      return {
        ...problem,
        messageKey,
        message: resolveMessage(messageKey, locale, { params: { detail: problem.detail } }),
      };
    }),
  };
}

function assertKey(key: string, field: string): void {
  if (!KEY_RE.test(key)) {
    throw new ValidationError(
      { [field]: "order_workflow.invalid_key" },
      { messageKey: "order_workflow.invalid_key", params: { key } },
    );
  }
}

/** What the refusal says of a claim nothing backs: the names and the words the form shows (#362). */
function unbackedWords(
  found: UnbackedMeaning,
  states: OrderStateShape[],
  transitions: ResolvedOrderTransition[],
): { state: MessageTerm; promise: MessageTerm; reason: MessageTerm } {
  const state = states.find(({ key }) => key === found.state);
  const move = transitions.find(({ key }) => key === found.via);
  const refund = found.effectKey === "pre.refund_payment";
  const effect = `order_workflow_word.effect_word.${refund ? "refund_payment" : "mark_paid"}`;
  const reason = move ? "unbacked_move" : state?.isInitial ? "unbacked_start" : "unbacked_entry";
  return {
    state: state?.nameKey
      ? { key: "validation.setting_named", terms: { name: state.nameKey } }
      : unknownSettingTerm(state?.name ?? found.state),
    promise: `order_workflow_word.promise.${refund ? "refunded" : "paid"}`,
    reason: {
      key: `order_workflow_word.${reason}`,
      terms: { effect, ...(move ? { move: unknownSettingTerm(move.label) } : {}) },
    },
  };
}

/**
 * Refuse a graph that no longer holds together, naming the offending piece.
 *
 * `tolerate` exists for one honest case: reachability is a property of the
 * EDGES, so a brand-new state necessarily has none yet. Refusing it would make
 * a new state impossible to create through the API at all. It is reported in
 * `problems` instead, and the moment an owner wires an edge the transition
 * write enforces the rule properly.
 */
async function assertGraphCoherent(
  states: OrderStateShape[],
  transitions: ResolvedOrderTransition[],
  tolerate: WorkflowProblem["code"][] = [],
): Promise<void> {
  const problems = validateWorkflowGraph(states, transitions).filter(
    (problem) => !tolerate.includes(problem.code),
  );
  if (problems.length > 0) {
    const first = problems[0];
    throw new ConflictError({
      messageKey: `order_workflow.${first?.code ?? "invalid_graph"}`,
      params: { detail: first?.detail ?? "" },
    });
  }

  // A state's meaning has to be brought about by something (#700). Checked
  // against the graph as it WOULD BE, which is why it lives here beside the
  // structural rules rather than in each of the four write paths: removing the
  // last backing transition is refused on the same footing as adding a state
  // that claims something nothing does.
  //
  // 422 rather than the 409 above, and the difference is real: the graph
  // problems are about a shape two writes could race into, this is about a
  // description that is false as written.
  const unbacked = unbackedMeanings(states, transitions);
  if (unbacked.length > 0) {
    const first = unbacked[0]!;
    const words = unbackedWords(first, states, transitions);
    throw new ValidationError(
      { states: "order_workflow.unbacked_meaning" },
      {
        messageKey: "order_workflow.unbacked_meaning",
        // The raw keys, for a client: the sentence says the names (#362).
        fieldParams: {
          states: {
            state: first.state,
            demand: first.demand,
            effectKey: first.effectKey,
            via: first.via,
          },
        },
        terms: { state: words.state, promise: words.promise, reason: words.reason },
      },
    );
  }
  await Promise.resolve();
}

/**
 * The two moves the order desk makes a draft by (#348): `finalise_draft`, from
 * the draft to where every order starts, and `abandon_draft`, to a cancelled
 * state, which the expiry sweep makes as well. Without one of them drafts pile
 * up, holding their pieces, with no way forward or out.
 */
function draftMovesOf(
  states: readonly OrderStateShape[],
  transitions: readonly ResolvedOrderTransition[],
): Set<string> {
  const entries = new Set(states.filter((state) => state.isEntry).map((state) => state.key));
  const byKey = new Map(states.map((state) => [state.key, state]));
  const moves = new Set<string>();
  for (const move of transitions) {
    if (!entries.has(move.fromKey)) continue;
    const target = byKey.get(move.toKey);
    if (target?.isInitial) moves.add("finalise_draft");
    // By its key: the desk and the sweep look for this one.
    if (move.key === "abandon_draft" && target?.category === "CANCELLED") {
      moves.add("abandon_draft");
    }
  }
  return moves;
}

/**
 * Refuses a write that takes one of them away. What is compared is the graph
 * before and after, so a workflow that has no drafts, or that lost a move before
 * this rule, can still be edited, and mended.
 */
function assertDraftsKeepTheirMoves(
  before: { states: OrderStateShape[]; transitions: ResolvedOrderTransition[] },
  states: readonly OrderStateShape[],
  transitions: readonly ResolvedOrderTransition[],
): void {
  // The draft state itself retired, with no draft in it: the shop has no desk.
  if (!states.some((state) => state.isEntry)) return;
  const kept = draftMovesOf(states, transitions);
  for (const move of draftMovesOf(before.states, before.transitions)) {
    if (!kept.has(move)) {
      throw new ConflictError({
        messageKey: "order_workflow.draft_move_required",
        params: { move },
      });
    }
  }
}

/** The graph as it would look with `state` added or replaced. */
function withState(
  workflow: { states: OrderStateShape[] },
  state: OrderStateShape,
): OrderStateShape[] {
  const rest = workflow.states.filter((existing) => existing.key !== state.key);
  // A second initial state is a mistake, so setting one clears the others —
  // the graph validator would otherwise refuse an edit that reads as obvious.
  const cleared = state.isInitial
    ? rest.map((existing) => ({ ...existing, isInitial: false }))
    : rest;
  return [...cleared, state];
}

function toResolvedState(input: OrderStateWrite): OrderStateShape {
  return {
    key: input.key,
    name: input.name,
    nameKey: input.nameKey ?? null,
    category: input.category,
    isInitial: input.isInitial ?? false,
    isTerminal: input.isTerminal ?? false,
    isEntry: input.isEntry ?? false,
    sortOrder: input.sortOrder ?? 0,
    paid: input.paid ?? false,
    fulfilled: input.fulfilled ?? false,
    stockCommitted: input.stockCommitted ?? false,
    customerVisible: input.customerVisible ?? true,
  };
}

export async function saveOrderState(input: OrderStateWrite): Promise<ResolvedOrderState> {
  assertKey(input.key, "key");
  if (!CATEGORIES.includes(input.category)) {
    throw new ValidationError(
      { category: "order_workflow.invalid_category" },
      { messageKey: "order_workflow.invalid_category" },
    );
  }

  const state = toResolvedState(input);
  const workflow = await loadOrderWorkflow();
  const nextStates = withState(workflow, state);
  await assertGraphCoherent(nextStates, workflow.transitions, ["unreachable_state"]);
  assertDraftsKeepTheirMoves(workflow, nextStates, workflow.transitions);

  const data = {
    name: state.name,
    nameKey: state.nameKey,
    category: state.category,
    isInitial: state.isInitial,
    isTerminal: state.isTerminal,
    isEntry: state.isEntry,
    sortOrder: state.sortOrder,
    paid: state.paid,
    fulfilled: state.fulfilled,
    stockCommitted: state.stockCommitted,
    customerVisible: state.customerVisible,
  };

  const existing = await findOrderState(state.key);
  const saved = existing
    ? await updateOrderState(state.key, data)
    : await createOrderState({ key: state.key, ...data });
  // Only one state may be the entry point.
  if (state.isInitial) {
    for (const other of workflow.states) {
      if (other.key !== state.key && other.isInitial) {
        await updateOrderState(other.key, { isInitial: false });
      }
    }
  }

  await bumpWorkflowVersion();
  return { ...state, id: saved.id };
}

/**
 * Retire a state. Refused while orders are sitting in it — not because they
 * would break (they keep the key and read fine, AC7) but because silently
 * stranding a customer's order is a decision an owner should make explicitly,
 * by moving the orders first.
 */
export async function removeOrderState(key: string): Promise<void> {
  const existing = await findOrderState(key);
  if (!existing) {
    throw new NotFoundError({ messageKey: "order_workflow.state_not_found", params: { key } });
  }

  const inUse = await countOrdersInState(key);
  if (inUse > 0) {
    throw new ConflictError({
      messageKey: "order_workflow.state_in_use",
      params: { count: inUse },
    });
  }

  const workflow = await loadOrderWorkflow();
  const nextStates = workflow.states.filter((state) => state.key !== key);
  // Deleting a state cascades its edges away, so the check must see that too.
  const nextTransitions = workflow.transitions.filter(
    (transition) => transition.fromKey !== key && transition.toKey !== key,
  );
  assertDraftsKeepTheirMoves(workflow, nextStates, nextTransitions);
  await assertGraphCoherent(nextStates, nextTransitions);

  await deleteOrderState(key);
  await bumpWorkflowVersion();
}

function toResolvedTransition(input: OrderTransitionWrite): ResolvedOrderTransition {
  return {
    key: input.key,
    label: input.label,
    fromKey: input.fromKey,
    toKey: input.toKey,
    requiredCapability: input.requiredCapability ?? null,
    guardKeys: input.guardKeys ?? [],
    preEffectKeys: input.preEffectKeys ?? [],
    effectKeys: input.effectKeys ?? [],
    postEffectKeys: input.postEffectKeys ?? [],
    allowCustomer: input.allowCustomer ?? false,
    allowAdmin: input.allowAdmin ?? true,
    autoAfterMinutes: input.autoAfterMinutes ?? null,
    sortOrder: input.sortOrder ?? 0,
  };
}

export async function saveOrderTransition(
  input: OrderTransitionWrite,
): Promise<ResolvedOrderTransition> {
  assertKey(input.key, "key");
  const transition = toResolvedTransition(input);
  const workflow = await loadOrderWorkflow();

  for (const endpoint of [transition.fromKey, transition.toKey]) {
    if (!workflow.stateByKey.has(endpoint)) {
      throw new NotFoundError({
        messageKey: "order_workflow.state_not_found",
        params: { key: endpoint },
      });
    }
  }

  // 🔒 Data selects behaviour from the registry; it never describes it.
  //
  // Two different mistakes, reported differently (#700). A key that names
  // nothing is a typo. A key whose handler is real but of the wrong KIND is a
  // line in the wrong list — `pre.refund_payment` in `effectKeys` is not
  // unknown, it is two fields from home — and an owner told "unknown effect"
  // about a key they can see in the registry has been sent to look for the
  // wrong problem. Four kinds, so twelve ways to be in the wrong list.
  const slots = [
    { field: "guardKeys", kind: "guard", keys: transition.guardKeys },
    { field: "preEffectKeys", kind: "pre", keys: transition.preEffectKeys },
    { field: "effectKeys", kind: "effect", keys: transition.effectKeys },
    { field: "postEffectKeys", kind: "post", keys: transition.postEffectKeys },
  ] as const;
  const unknown: string[] = [];
  const misplaced: { reference: string; actual: string; field: string }[] = [];
  for (const slot of slots) {
    const verdict = classifyEffectKeys([...slot.keys], slot.kind);
    unknown.push(...verdict.unknown);
    misplaced.push(...verdict.misplaced.map((entry) => ({ ...entry, field: slot.field })));
  }
  if (unknown.length > 0) {
    throw new ValidationError(
      { effectKeys: "order_workflow.unknown_effect" },
      { messageKey: "order_workflow.unknown_effect", params: { key: unknown.join(", ") } },
    );
  }
  if (misplaced.length > 0) {
    const first = misplaced[0]!;
    const home = slots.find((slot) => slot.kind === first.actual)!.field;
    throw new ValidationError(
      { [first.field]: "order_workflow.effect_wrong_kind" },
      {
        messageKey: "order_workflow.effect_wrong_kind",
        params: {
          key: first.reference,
          kind: first.actual,
          field: first.field,
          home,
        },
      },
    );
  }

  // The boot refuses a notify naming an event this instance does not send; the
  // save asks the same check (F-201), so a typo in the panel is a 422 now and
  // not the next deploy's failure.
  const composition = currentComposition();
  if (composition) {
    const unknownEvent = storedKeyFindings(
      [
        {
          key: transition.key,
          guardKeys: transition.guardKeys,
          preEffectKeys: transition.preEffectKeys,
          effectKeys: transition.effectKeys,
          postEffectKeys: transition.postEffectKeys,
        },
      ],
      composition,
      "orderEffects",
    ).find((finding) => finding.problem === "unknown_event");
    if (unknownEvent) {
      throw new ValidationError(
        { [unknownEvent.column]: "order_workflow.unknown_event" },
        {
          messageKey: "order_workflow.unknown_event",
          params: { key: unknownEvent.reference, event: unknownEvent.arg ?? "" },
        },
      );
    }
  }

  if (
    transition.requiredCapability &&
    !(CAPABILITIES as readonly string[]).includes(transition.requiredCapability)
  ) {
    throw new ValidationError(
      { requiredCapability: "order_workflow.unknown_capability" },
      {
        messageKey: "order_workflow.unknown_capability",
        params: { key: transition.requiredCapability },
      },
    );
  }

  const nextTransitions = [
    ...workflow.transitions.filter((existing) => existing.key !== transition.key),
    transition,
  ];
  assertDraftsKeepTheirMoves(workflow, workflow.states, nextTransitions);
  await assertGraphCoherent(workflow.states, nextTransitions);

  const data = {
    label: transition.label,
    fromKey: transition.fromKey,
    toKey: transition.toKey,
    requiredCapability: transition.requiredCapability,
    guardKeys: transition.guardKeys,
    preEffectKeys: transition.preEffectKeys,
    effectKeys: transition.effectKeys,
    postEffectKeys: transition.postEffectKeys,
    allowCustomer: transition.allowCustomer,
    allowAdmin: transition.allowAdmin,
    autoAfterMinutes: transition.autoAfterMinutes,
    sortOrder: transition.sortOrder,
  };

  const existing = await findOrderTransition(transition.key);
  if (existing) {
    await updateOrderTransition(transition.key, data);
  } else {
    // The `(from, to)` unique index is the real guard against two rules for
    // one move; catching it here turns a P2002 into the 409 the API promises.
    const clash = workflow.transitions.find(
      (other) => other.fromKey === transition.fromKey && other.toKey === transition.toKey,
    );
    if (clash) {
      throw new ConflictError({
        messageKey: "order_workflow.duplicate_edge",
        params: { detail: `${transition.fromKey}→${transition.toKey}` },
      });
    }
    await createOrderTransition({ key: transition.key, ...data });
  }

  await bumpWorkflowVersion();
  return transition;
}

export async function removeOrderTransition(key: string): Promise<void> {
  const existing = await findOrderTransition(key);
  if (!existing) throw new NotFoundError({ messageKey: "order_workflow.transition_not_found" });

  const workflow = await loadOrderWorkflow();
  const nextTransitions = workflow.transitions.filter((transition) => transition.key !== key);
  assertDraftsKeepTheirMoves(workflow, workflow.states, nextTransitions);
  await assertGraphCoherent(workflow.states, nextTransitions);

  await deleteOrderTransition(key);
  await bumpWorkflowVersion();
}

/** Test seam — drop the in-process copy without a write. */
export { bustWorkflowCache };
