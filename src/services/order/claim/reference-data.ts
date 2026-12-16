import { defineReferenceData } from "../../../data/reference/define.js";
import { tableStore } from "../../../data/reference/stores.js";
import { assertShippedGraph, graphProblems } from "../../workflow/default-graph.js";
import { invalidDefinedClaimEffectKeys } from "./claim-effects.js";
import { CLAIM_REASONS, CLAIM_STATES, CLAIM_TRANSITIONS } from "./default-process.js";

/**
 * The default return process as reference data (M71 T71.4).
 *
 * Unlike the order workflow, nothing but the code writes the return process's
 * states and edges: there is no screen for them. So the split is the seed's own, where the code's
 * facts converge and the words are the operator's:
 *
 * - a state's category and flags converge; its name and place are defaults;
 * - a transition converges whole, which is how #1028's corrected gates reached
 *   the instances that had the wrong one;
 * - a reason is a default whole: the panel edits its name and its rules (D6 of
 *   #1470), and a sync must not put back what an operator changed. Its
 *   `isSystem` converges, because nobody edits that.
 *
 * When the panel gains a surface for the states or the transitions, the fields
 * it edits become defaults, the way the order workflow's are.
 */

const SINCE = "1.0.0";

const STATE_CONVERGE = [
  "category",
  "isInitial",
  "isTerminal",
  "customerCancellable",
  "goodsReceived",
  "decisionsOpen",
];
const STATE_DEFAULT = ["name", "nameKey", "sortOrder"];

export const claimStates = defineReferenceData({
  key: "claims.states",
  owner: "commerce",
  description: "The return process's states: raised, received, inspected, and how it ends.",
  since: SINCE,
  converge: STATE_CONVERGE,
  default: STATE_DEFAULT,
  rows: () =>
    CLAIM_STATES.map((state) => ({
      key: state.key,
      fields: {
        category: state.category,
        isInitial: state.isInitial ?? false,
        isTerminal: state.isTerminal ?? false,
        customerCancellable: state.customerCancellable ?? false,
        goodsReceived: state.goodsReceived ?? false,
        decisionsOpen: state.decisionsOpen ?? false,
        name: state.name,
        nameKey: state.nameKey,
        sortOrder: state.sortOrder,
      },
    })),
  store: tableStore({
    table: (tx) => tx.claimState,
    keyColumn: "key",
    fields: [...STATE_CONVERGE, ...STATE_DEFAULT],
  }),
});

const TRANSITION_FIELDS = [
  "label",
  "fromKey",
  "toKey",
  "requiredCapability",
  "guardKeys",
  "preEffectKeys",
  "effectKeys",
  "postEffectKeys",
  "allowCustomer",
  "allowAdmin",
  "sortOrder",
];

export const claimTransitions = defineReferenceData({
  key: "claims.transitions",
  owner: "commerce",
  description: "The return process's edges, each gated by a capability and naming its effects.",
  dependsOn: ["claims.states"],
  since: SINCE,
  converge: TRANSITION_FIELDS,
  default: [],
  rows: () => {
    assertShippedGraph(
      "return",
      graphProblems(
        CLAIM_TRANSITIONS,
        new Set(CLAIM_STATES.map((state) => state.key)),
        invalidDefinedClaimEffectKeys,
      ),
    );
    return CLAIM_TRANSITIONS.map((transition) => ({
      key: transition.key,
      fields: {
        label: transition.label,
        fromKey: transition.fromKey,
        toKey: transition.toKey,
        requiredCapability: transition.requiredCapability ?? null,
        guardKeys: transition.guardKeys ?? [],
        preEffectKeys: transition.preEffectKeys ?? [],
        effectKeys: transition.effectKeys ?? [],
        postEffectKeys: transition.postEffectKeys ?? [],
        allowCustomer: transition.allowCustomer ?? false,
        allowAdmin: transition.allowAdmin ?? true,
        sortOrder: transition.sortOrder,
      },
    }));
  },
  store: tableStore({
    table: (tx) => tx.claimTransition,
    keyColumn: "key",
    fields: TRANSITION_FIELDS,
  }),
});

const REASON_CONVERGE = ["isSystem"];
const REASON_DEFAULT = [
  "deadlineDays",
  "requiresEvidence",
  "restocks",
  "refundsShipping",
  "name",
  "nameKey",
  "isActive",
  "sortOrder",
];

export const claimReasons = defineReferenceData({
  key: "claims.reasons",
  owner: "commerce",
  description: "The five return reasons, each carrying its own deadline and rules.",
  since: SINCE,
  converge: REASON_CONVERGE,
  default: REASON_DEFAULT,
  rows: () =>
    CLAIM_REASONS.map((reason) => ({
      key: reason.key,
      fields: {
        deadlineDays: reason.deadlineDays,
        requiresEvidence: reason.requiresEvidence ?? false,
        restocks: reason.restocks ?? true,
        refundsShipping: reason.refundsShipping ?? false,
        name: reason.name,
        nameKey: reason.nameKey,
        isSystem: true,
        isActive: true,
        sortOrder: reason.sortOrder,
      },
    })),
  store: tableStore({
    table: (tx) => tx.claimReason,
    keyColumn: "key",
    fields: [...REASON_CONVERGE, ...REASON_DEFAULT],
  }),
});

export const CLAIM_REFERENCE_DATA = [claimStates, claimTransitions, claimReasons];
