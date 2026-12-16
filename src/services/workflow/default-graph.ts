import { CAPABILITIES } from "../authz/capabilities.js";

/**
 * What is wrong with a workflow graph the code ships (M71 T71.4 AC5).
 *
 * The order and claim workflows name their behaviour by key: a transition's
 * guards and effects are looked up in a registry, and its gate is a
 * capability. A key that names nothing fails a transition halfway at run time,
 * and a gate that is not a capability refuses everybody (#1028). The admin
 * write path refuses both; the reference-data sync writes the shipped graph
 * without that path, so it asks the same questions here, before anything is
 * written, and fails the definition naming every problem.
 */

export interface GraphTransition {
  key: string;
  fromKey: string;
  toKey: string;
  requiredCapability?: string;
  guardKeys?: readonly string[];
  preEffectKeys?: readonly string[];
  effectKeys?: readonly string[];
  postEffectKeys?: readonly string[];
}

type Kind = "guard" | "pre" | "effect" | "post";

const SLOTS: ReadonlyArray<{ field: keyof GraphTransition; kind: Kind }> = [
  { field: "guardKeys", kind: "guard" },
  { field: "preEffectKeys", kind: "pre" },
  { field: "effectKeys", kind: "effect" },
  { field: "postEffectKeys", kind: "post" },
];

/** One line per problem; empty when the graph is sound. */
export function graphProblems(
  transitions: readonly GraphTransition[],
  stateKeys: ReadonlySet<string>,
  invalidKeys: (references: string[], expected: Kind) => string[],
): string[] {
  const problems: string[] = [];
  for (const transition of transitions) {
    for (const end of [transition.fromKey, transition.toKey]) {
      if (!stateKeys.has(end)) problems.push(`${transition.key}: no state "${end}"`);
    }
    const gate = transition.requiredCapability;
    if (gate !== undefined && !(CAPABILITIES as readonly string[]).includes(gate)) {
      problems.push(`${transition.key}: "${gate}" is not a capability`);
    }
    for (const slot of SLOTS) {
      const keys = (transition[slot.field] as readonly string[] | undefined) ?? [];
      for (const bad of invalidKeys([...keys], slot.kind)) {
        problems.push(
          `${transition.key}: ${slot.field} names "${bad}", which no ${slot.kind} handler is`,
        );
      }
    }
  }
  return problems;
}

/** Throw when the graph has any problem, naming the workflow and every one. */
export function assertShippedGraph(name: string, problems: readonly string[]): void {
  if (problems.length === 0) return;
  throw new Error(
    `The shipped ${name} workflow is wrong, so none of it was written:\n  - ${problems.join("\n  - ")}`,
  );
}
