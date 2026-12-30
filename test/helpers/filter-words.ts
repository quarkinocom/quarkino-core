import type { TinySchemaProperty } from "../../src/utils/tiny-schema.js";

/**
 * What a report's or an exporter's filter lacks: its label, its description or
 * a choice's word, each judged by the caller's own `problem`, and any value its
 * `enum` allows with no word at all.
 */
export function filterProblems(
  where: string,
  filter: TinySchemaProperty,
  problem: (key: string | undefined, literal: string) => string | null,
) {
  const unworded = (filter.enum ?? []).filter(
    (value) => !filter.options?.some((option) => option.value === value),
  );
  return [
    [where, problem(filter.labelKey, filter.label ?? "")] as const,
    ...(filter.description === undefined
      ? []
      : [[`${where} description`, problem(filter.descriptionKey, filter.description)] as const]),
    ...(filter.options ?? []).map(
      (option) =>
        [`${where} value ${option.value}`, problem(option.labelKey, option.label)] as const,
    ),
    ...unworded.map((value) => [`${where} value ${value}`, "has no word"] as const),
  ].filter(([, why]) => why !== null);
}
