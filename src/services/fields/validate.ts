import { getFieldType } from "./registry.js";
import { conditionMet } from "./visibility.js";
import type {
  FieldContext,
  FieldRejection,
  FieldResolution,
  FieldSpec,
  FieldValueResult,
} from "./types.js";

/**
 * The one entry point every surface calls (M35 T35.1b AC6).
 *
 * There is no `surface` parameter and no branch on one. Everything a type could
 * need is either on the `spec` an author defined or in the `resolution` the
 * caller pre-fetched — which is what lets content, forms, spec sheets, settings
 * and profile fields share a single engine instead of four that drift.
 *
 * The empty case is handled HERE rather than in each type, because it is the
 * same question for all of them and three of the four current validators answer
 * it differently at the top of their own loop (`docs/field-registry.md` D4).
 * Doing it once is most of what "one engine" means.
 */

const EMPTY_RESOLUTION: FieldResolution = { assetKinds: new Map(), referenceTypes: new Map() };

/** Is this raw input "not provided"? The union of what the four validators call empty. */
export function isEmptyInput(raw: unknown): boolean {
  return (
    raw === undefined ||
    raw === null ||
    (typeof raw === "string" && raw.trim() === "") ||
    (Array.isArray(raw) && raw.length === 0)
  );
}

/** Marker for a type whose `onEmpty` says the key is left out entirely. */
export const OMIT: unique symbol = Symbol("omit-field");

export type FieldOutcome = { ok: true; value: unknown } | { ok: true; omit: true } | FieldRejection;

/**
 * What the ENGINE is given, as opposed to what a TYPE is given (M58 T58.2).
 *
 * The distinction is load-bearing and is exit criterion 3 in one type: `hidden`
 * is a fact about the whole record, so it belongs to the engine, and it is
 * deliberately NOT on {@link FieldContext} — the object handed to
 * `type.validate` is built key by key below and cannot carry it. A type that
 * could see its siblings is a type that can branch on them, and every field
 * validator in this codebase became testable by not being able to.
 */
const EMPTY_HIDDEN: ReadonlySet<string> = new Set<string>();

export interface FieldEvaluation extends Partial<FieldContext> {
  /** Keys the record has hidden. Produced once by {@link resolveHiddenFields}. */
  hidden?: ReadonlySet<string>;
  /**
   * Keys this actor may not write (M58 T58.3, #192). Produced once by
   * `unwritableKeys`, and this is the ONE place the write direction is
   * enforced.
   */
  unwritable?: ReadonlySet<string>;
}

/**
 * Which of a record's fields are hidden, evaluated ONCE, before any of them is
 * validated (M58 T58.2, #188).
 *
 * ## Why the controlling value is validated first
 *
 * Because a condition compares against what the field MEANS, not against what
 * the wire happened to carry. A ticked HTML checkbox posts `"on"`; a number
 * field posts `"3"`. A condition written as `{ field: "has_company", equals:
 * true }` — the only way anybody would write it — would never once fire if it
 * were compared against the raw string, and it would fail silently, which is
 * the worst available outcome for a visibility rule. So each CONTROLLING field
 * is put through the engine first and the condition is evaluated against the
 * coerced answer.
 *
 * Only controlling fields are pre-validated, and their errors are discarded:
 * the record is about to be validated properly, and a controller that does not
 * validate leaves its dependants hidden, which is the same answer as a
 * controller that was never answered.
 *
 * ## One pass, deliberately
 *
 * A field whose controller is itself hidden is evaluated against that
 * controller's stored answer rather than against its hidden-ness. That is the
 * right reading — the answer is what it is — and it is also why this cannot
 * loop. Cycles are refused when the definition is written
 * (`assertConditionsResolvable`), not walked here.
 */
export function resolveHiddenFields(
  specs: readonly FieldSpec[],
  raw: Record<string, unknown> | null | undefined,
  context: Partial<FieldContext> = {},
): ReadonlySet<string> {
  const conditional = specs.filter((spec) => spec.visibleWhen);
  if (conditional.length === 0) return EMPTY_HIDDEN;

  const values = raw ?? {};
  const controllers = new Set(conditional.map((spec) => spec.visibleWhen?.field));
  const coerced: Record<string, unknown> = {};
  for (const spec of specs) {
    if (!controllers.has(spec.key)) continue;
    const outcome = validateFieldValue(spec, values[spec.key], context);
    if (outcome.ok && !("omit" in outcome)) coerced[spec.key] = outcome.value;
  }

  const hidden = new Set<string>();
  for (const spec of conditional) {
    if (!conditionMet(spec.visibleWhen, coerced)) hidden.add(spec.key);
  }
  return hidden;
}

export function validateFieldValue(
  spec: FieldSpec,
  raw: unknown,
  context: FieldEvaluation = {},
): FieldOutcome {
  const type = getFieldType(spec.type);
  if (!type) {
    // A definition naming a type nobody registered. Refused rather than
    // skipped: skipping would let a broken definition quietly accept anything.
    return { ok: false, messageKey: "field.unknown_type", params: { type: spec.type } };
  }

  if (context.unwritable?.has(spec.key)) {
    // 🔒 T58.3 AC 2. A write CONTAINING the field is refused; a write OMITTING
    // it succeeds and the surface carries the stored value forward
    // (`preserveWithheld`). Silently DROPPING a submitted value is forbidden and
    // is the tempting third answer: it is a lost update the caller believes
    // succeeded, and the caller is an operator who will not look again.
    //
    // Before the visibility check, deliberately. Permission is the stronger
    // statement — a field the actor may not touch is refused whether or not the
    // record happens to be showing it — and telling them a field is "not shown
    // right now" would suggest that changing another answer would let them in.
    if (!isEmptyInput(raw)) {
      return { ok: false, messageKey: "field.not_writable" };
    }
    return { ok: true, omit: true };
  }

  if (context.hidden?.has(spec.key)) {
    // A hidden field has no value. That is ONE rule with two visible halves,
    // and they are the two the task's ACs ask to be chosen between:
    //
    //   AC 2 — its `required` does not apply. The most common bug in every
    //   implementation of this feature is evaluating obligation before
    //   visibility, which makes a form impossible to submit for exactly the
    //   people the condition was written to spare.
    //
    //   AC 3 — a submitted value is REFUSED, not ignored and not stored. The
    //   panel evaluates the same declaration the server does (AC 7), so a
    //   client sending one has got it wrong and should be told. Storing it is
    //   forbidden outright: the value reappears the day the controlling field
    //   changes back, as an answer nobody gave.
    //
    // AC 4 follows from the pair rather than being a third decision: the write
    // carries no value for a hidden field, so whatever the record held for it
    // does not survive the save. Cleared, not retained — a stored answer to a
    // question the record says was not asked is a claim the record does not
    // support, and it is the same value AC 3 refuses to accept, arriving by a
    // slower route.
    if (!isEmptyInput(raw)) {
      return {
        ok: false,
        messageKey: "field.hidden_not_writable",
        params: { field: spec.visibleWhen?.field ?? spec.key },
      };
    }
    return { ok: true, omit: true };
  }

  if (isEmptyInput(raw)) {
    if (spec.required) return { ok: false, messageKey: "field.required" };
    // The definition's own answer wins over the type's default: three of the
    // four systems being merged answer this differently, and the answer decides
    // what is STORED rather than what is accepted.
    switch (spec.onEmpty ?? type.onEmpty) {
      case "omit":
        return { ok: true, omit: true };
      case "false":
        return { ok: true, value: false };
      case "null":
        return { ok: true, value: null };
    }
  }

  const result: FieldValueResult = type.validate(spec, raw, {
    resolution: context.resolution ?? EMPTY_RESOLUTION,
    depth: context.depth ?? 0,
    // Resolved here, once, so a type reads a declared property instead of
    // deciding for itself — which is what makes D1 a property and not a branch.
    strictness: spec.strictness ?? type.strictness,
    // Handed in rather than imported: a structured type needs the engine, and
    // importing it back would be a cycle.
    validateChild: context.validateChild ?? validateFieldValue,
  });
  // Returned as-is, so a structured type's per-path `children` survives. A
  // rebuild here would flatten a repeatable group's failures into its first one.
  return result;
}
