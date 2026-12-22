import { VARIABLE_EXAMPLES } from "./variable-examples.js";

/**
 * What the panel needs to show one template variable (#155): its name, the
 * catalogue key of its label, and an example where one is honest. The key is
 * derived from the name, so one name has one label across every event that
 * declares it, and `test/contract/notification-variable-labels.test.ts` fails
 * for a declared name with no catalogue entry in every language.
 */
export interface VariableMeta {
  name: string;
  labelKey: string;
  example: string | null;
}

export function variableLabelKey(name: string): string {
  return `notification.variable.${name}`;
}

export function describeVariables(names: readonly string[]): VariableMeta[] {
  return names.map((name) => ({
    name,
    labelKey: variableLabelKey(name),
    example: VARIABLE_EXAMPLES[name] ?? null,
  }));
}
