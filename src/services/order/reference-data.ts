import { defineReferenceData } from "../../data/reference/define.js";
import { tableStore } from "../../data/reference/stores.js";
import { assertShippedGraph, graphProblems } from "../workflow/default-graph.js";
import { invalidDefinedEffectKeys } from "./workflow/effect-registry.js";
import { ORDER_STATES, ORDER_TRANSITIONS } from "./workflow/default-workflow.js";

/**
 * The default order workflow as reference data (M71 T71.4).
 *
 * Every field of every state and transition is a default (AC5): the workflow
 * screen edits them (M29 T29.13), and the sync never undoes it. The seed
 * rewrote the whole graph on every run, so an owner's renamed state or added
 * effect lasted until the next deploy. A state or edge an operator deleted is
 * not recreated. The effect and guard keys the shipped transitions name are
 * checked against the registry before anything is written.
 */

const SINCE = "1.0.0";

const STATE_FIELDS = [
  "name",
  "nameKey",
  "category",
  "isInitial",
  "isTerminal",
  "isEntry",
  "sortOrder",
  "paid",
  "fulfilled",
  "stockCommitted",
  "customerVisible",
];

export const orderStates = defineReferenceData({
  key: "order.states",
  owner: "commerce",
  description: "The eight states of the default order workflow, and the draft it can start from.",
  since: SINCE,
  converge: [],
  default: STATE_FIELDS,
  rows: () =>
    ORDER_STATES.map((state) => ({
      key: state.key,
      fields: {
        name: state.name,
        nameKey: state.nameKey,
        category: state.category,
        isInitial: state.isInitial ?? false,
        isTerminal: state.isTerminal ?? false,
        isEntry: state.isEntry ?? false,
        sortOrder: state.sortOrder,
        paid: state.paid ?? false,
        fulfilled: state.fulfilled ?? false,
        stockCommitted: state.stockCommitted ?? false,
        customerVisible: state.customerVisible ?? true,
      },
    })),
  store: tableStore({ table: (tx) => tx.orderState, keyColumn: "key", fields: STATE_FIELDS }),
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
  "autoAfterMinutes",
  "sortOrder",
];

export const orderTransitions = defineReferenceData({
  key: "order.transitions",
  owner: "commerce",
  description: "The default order workflow's edges, each naming its guards and effects by key.",
  dependsOn: ["order.states"],
  since: SINCE,
  converge: [],
  default: TRANSITION_FIELDS,
  rows: () => {
    assertShippedGraph(
      "order",
      graphProblems(
        ORDER_TRANSITIONS,
        new Set(ORDER_STATES.map((state) => state.key)),
        invalidDefinedEffectKeys,
      ),
    );
    return ORDER_TRANSITIONS.map((transition) => ({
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
        autoAfterMinutes: transition.autoAfterMinutes ?? null,
        sortOrder: transition.sortOrder,
      },
    }));
  },
  store: tableStore({
    table: (tx) => tx.orderTransition,
    keyColumn: "key",
    fields: TRANSITION_FIELDS,
  }),
});
