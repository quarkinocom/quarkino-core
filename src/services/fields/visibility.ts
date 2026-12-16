import { ValidationError } from "../../utils/app-error.js";
import type { FieldCondition, FieldConditionValue } from "./types.js";

/**
 * Conditional visibility, promoted out of one registry into the one that serves
 * five surfaces (M58 T58.2, #188).
 *
 * `SaleFieldDependency` + `dependencySatisfied()` already did this for the
 * sale-rules panels and only for them. Everything here is that mechanism with
 * the panel taken out of it: the same `{ field, equals }` shape, the same
 * equality, and the same rule that a dependent field is unwritable while its
 * condition is unmet. T58.8 reduces the sale-rules copy to an adapter over this
 * one, because a milestone that adds the capability without retiring the
 * duplicate has produced a SIXTH place that knows what a field is.
 *
 * ## What lives here and what does not
 *
 * This file is pure and knows nothing about validation: it compares values it
 * is handed, and it refuses a malformed DEFINITION. Deciding which values to
 * compare is the engine's job (`resolveHiddenFields` in `validate.ts`), because
 * only the engine can coerce a controlling field's raw input through that
 * field's own type — a ticked HTML checkbox arrives as `"on"`, and a condition
 * that compared it to `true` raw would silently never fire.
 */

/** Whether a condition is met by the record's COERCED values. */
export function conditionMet(
  condition: FieldCondition | null | undefined,
  values: Record<string, unknown> | undefined,
): boolean {
  if (!condition) return true;
  const current = values?.[condition.field];
  const expected: FieldConditionValue = condition.equals;
  // A list compares by content, not by identity — the same answer
  // `dependencySatisfied` gives, for the same reason: a multiselect's value is
  // an array and `===` would never match one.
  if (Array.isArray(expected) || Array.isArray(current)) {
    return JSON.stringify(current ?? null) === JSON.stringify(expected);
  }
  // `undefined` and `null` are one answer here: a key absent from the record
  // and a key explicitly cleared are the same state to whoever is reading it.
  return (current ?? null) === (expected ?? null);
}

/** A stored condition is JSON. This is the only place that decides what is one. */
export function parseFieldCondition(raw: unknown): FieldCondition | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const candidate = raw as { field?: unknown; equals?: unknown };
  if (typeof candidate.field !== "string" || candidate.field === "") return null;
  const equals = candidate.equals;
  const isValue =
    equals === null ||
    typeof equals === "string" ||
    typeof equals === "number" ||
    typeof equals === "boolean" ||
    (Array.isArray(equals) && equals.every((item) => typeof item === "string"));
  if (!isValue) return null;
  return { field: candidate.field, equals };
}

/** One field's declaration, as much of it as this guard needs. */
export interface ConditionalField {
  key: string;
  visibleWhen?: FieldCondition | null;
}

/**
 * Every condition in a record points at a field that exists, and the graph is
 * acyclic (T58.2 AC 5).
 *
 * Refused when the DEFINITION is written, not when a value is validated. A
 * cycle discovered at validation time is a request that hangs, and a condition
 * naming a field somebody later detached is a field that can never be shown —
 * both are silent, and both are cheap to refuse at the one moment somebody is
 * looking at the whole record's field list.
 *
 * The `field` parameter names the request property to attach the refusal to, so
 * the same guard serves a form's assignment array and a content type's
 * single-field attach.
 */
export function assertConditionsResolvable(
  fields: readonly ConditionalField[],
  field = "visibleWhen",
): void {
  const byKey = new Map<string, ConditionalField>();
  for (const declared of fields) byKey.set(declared.key, declared);

  for (const declared of fields) {
    const condition = declared.visibleWhen;
    if (!condition) continue;
    if (condition.field === declared.key) {
      throw new ValidationError(
        { [field]: "field.condition_self" },
        { messageKey: "field.condition_self", params: { key: declared.key } },
      );
    }
    if (!byKey.has(condition.field)) {
      throw new ValidationError(
        { [field]: "field.condition_unknown_field" },
        {
          messageKey: "field.condition_unknown_field",
          params: { key: declared.key, target: condition.field },
        },
      );
    }
  }

  // The cycle walk is separate from the checks above so that its message can
  // name the whole ring. "b depends on a" is not actionable when the problem is
  // that a depends on c and c depends on b.
  const state = new Map<string, "visiting" | "done">();
  const walk = (key: string, trail: string[]): void => {
    const seen = state.get(key);
    if (seen === "done") return;
    if (seen === "visiting") {
      const ring = trail.slice(trail.indexOf(key));
      throw new ValidationError(
        { [field]: "field.condition_cycle" },
        { messageKey: "field.condition_cycle", params: { cycle: [...ring, key].join(" → ") } },
      );
    }
    state.set(key, "visiting");
    const next = byKey.get(key)?.visibleWhen?.field;
    if (next) walk(next, [...trail, key]);
    state.set(key, "done");
  };
  for (const declared of fields) walk(declared.key, []);
}
