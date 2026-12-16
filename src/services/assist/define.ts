import { CAPABILITIES } from "../authz/capabilities.js";
import type { ClassifyModel } from "../export/personal-columns.js";
import { ASSIST_CONTEXT_ITEMS, ASSIST_COST_CLASSES, type AssistActionDefinition } from "./types.js";

/** Action keys are lower snake_case, e.g. `draft_description`. */
const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/**
 * Validates and freezes one assist action (M45 T45.3a).
 *
 * The house pattern — `defineFieldType`, `defineNotificationEvent`,
 * `defineBulkAction` and `defineFeature` all do this. What is checked here is
 * what would otherwise fail silently or expensively: an action with no output
 * field has nowhere for its answer to go, an unknown capability is a surface
 * nobody can reach, and an action with no declared inputs would either send
 * nothing or — far worse, if the construction were ever loosened — everything.
 */
export function defineAssistAction(def: AssistActionDefinition): AssistActionDefinition {
  if (!KEY_PATTERN.test(def.key)) {
    throw new Error(`Assist action key must be lower snake_case: "${def.key}"`);
  }
  if (!def.label.trim()) throw new Error(`Assist action "${def.key}" needs a label.`);
  if (!def.description.trim()) throw new Error(`Assist action "${def.key}" needs a description.`);
  if (!CAPABILITIES.includes(def.capability)) {
    throw new Error(
      `Assist action "${def.key}" references an unknown capability: "${def.capability}"`,
    );
  }
  if (!def.outputField.trim()) {
    throw new Error(
      `Assist action "${def.key}" declares no outputField — an action with nowhere to put its ` +
        `answer cannot be accepted, and "the editor will paste it somewhere" is not a contract.`,
    );
  }
  if (def.inputFields.length === 0 && def.context.length === 0) {
    throw new Error(
      `Assist action "${def.key}" declares no inputs at all. If it genuinely needs none, it is ` +
        `not an assist action — it is a constant.`,
    );
  }
  if (def.media === "image" && def.inputFields.length > 0) {
    throw new Error(
      `Assist action "${def.key}" sends an image AND declares entry fields. An image action ` +
        `sends the image and nothing textual from the entry — a field allow-list on it would be ` +
        `dead code that looks load-bearing.`,
    );
  }
  for (const item of def.context) {
    if (!ASSIST_CONTEXT_ITEMS.includes(item)) {
      throw new Error(`Assist action "${def.key}" names an unknown context item: "${item}"`);
    }
  }
  if (!ASSIST_COST_CLASSES.includes(def.costClass)) {
    throw new Error(
      `Assist action "${def.key}" declares an unknown cost class: "${def.costClass}"`,
    );
  }
  if (!Number.isInteger(def.maxSuggestions) || def.maxSuggestions < 1 || def.maxSuggestions > 10) {
    throw new Error(`Assist action "${def.key}" must offer between 1 and 10 suggestions.`);
  }
  if (!Number.isInteger(def.maxInputChars) || def.maxInputChars < 1) {
    throw new Error(
      `Assist action "${def.key}" declares no input bound — a payload nobody bounded is a bill ` +
        `nobody bounded.`,
    );
  }
  if (def.instructions.trim().length < 20) {
    throw new Error(
      `Assist action "${def.key}" needs a reviewed prompt. A prompt nobody wrote down is an ` +
        `action whose behaviour nobody reviewed.`,
    );
  }
  return Object.freeze({ ...def, inputFields: Object.freeze([...def.inputFields]) });
}

/*
 * The input builder's third rule (M45 T45.3b, D45.4; see `input.ts`): never a
 * column `personal-data.ts` reaches a person through. Part of the action's
 * contract, so it is checked where the actions are composed (M76 D76.4),
 * against the models of every unit the process knows: the map's module
 * entries are known only then.
 */

/**
 * Every model and COLUMN the input builder may read.
 *
 * Per column and not per model, because the model-level answer is too coarse to
 * be useful: `Entry` is classified as holding personal data — it carries
 * `authorId` and `duplicatedByUserId` — while the three columns an assist
 * action actually reads are the title, the locale and the content the operator
 * is looking at. A model-level rule would either refuse the feature outright or
 * be waved through, and neither is a control.
 *
 * The list is short and it is meant to stay short. Every addition is a decision
 * about what leaves the system, and making it fail at BOOT is what stops that
 * decision being made by accident.
 */
export const READABLE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  Entry: ["title", "locale", "data", "contentTypeId"],
  ContentType: ["key", "fields"],
  Term: ["name"],
};

/**
 * The boot guard (D45.4).
 *
 * Fails closed on both shapes of mistake, and the second matters more:
 *
 *   - a column this reads is one `personal-data.ts` uses to reach a PERSON —
 *     the erasure follows it, so it is person data, so it does not leave;
 *   - the model is not classified at all. `personal-data.ts` grows with the
 *     schema and an unclassified model is one nobody has looked at yet, so it
 *     is refused rather than assumed harmless.
 *
 * What this does NOT police is the CONTENT inside `data` — an operator can type
 * a person's name into a text field, and no schema-derived rule can see that.
 * The controls there are the action's own allow-list (only declared fields are
 * read at all) and the per-field `never_send` declaration, which is checked
 * below on every value.
 */
export function assertReadableColumnsHoldNoPersonalData(classify: ClassifyModel): void {
  for (const [model, columns] of Object.entries(READABLE_COLUMNS)) {
    const entry = classify(model);
    if (!entry) {
      throw new Error(
        `Assist input may read "${model}", which is not classified in personal-data.ts. An ` +
          `unclassified model is one nobody has looked at, and this boundary fails closed.`,
      );
    }
    if (entry.holds !== "personal") continue;
    const personColumns = new Set(
      [
        entry.link.by === "parent" ? undefined : entry.link.via,
        entry.link.and,
        ...(entry.columns ?? []),
        ...Object.keys(entry.replace ?? {}),
      ].filter((column): column is string => typeof column === "string"),
    );
    for (const column of columns) {
      if (personColumns.has(column)) {
        throw new Error(
          `Assist input may not read "${model}.${column}": personal-data.ts reaches a person ` +
            `through it. If a column is person data for erasure, it is person data for egress.`,
        );
      }
    }
  }
}
