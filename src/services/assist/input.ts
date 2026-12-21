import { translatabilityOf } from "../content/translatable-entry.js";
import { resolveFields } from "../content/entry-mappers.js";
import type { ContentTypeWithFields } from "../../repositories/content/content-type.repository.js";
import type { AssistActionDefinition } from "./types.js";

/**
 * What an assist action is allowed to see (M45 T45.3b, D45.4).
 *
 * This is the milestone's egress boundary, and it is an **ALLOW-LIST**. The
 * distinction from a redaction pass is the whole task: an allow-list that
 * forgets a field sends less than intended, and a redaction pass that forgets
 * one sends a secret. Only one of those failures is recoverable.
 *
 * Three rules, all enforced here rather than by review:
 *
 *   1. **Only the action's declared fields.** Nothing else on the entry is
 *      read, so a field added to a content type next year is invisible to every
 *      action until somebody names it.
 *   2. **Never a `never_send` field.** The translatability declaration
 *      (T45.2b) is a property of the field, not of the feature that reads it,
 *      so a field held back from a translator is held back from an assist
 *      action too — one declaration, both boundaries.
 *   3. **Never a column `personal-data.ts` reaches a person through.** Derived
 *      from that file and FAILING CLOSED — an unclassified model is refused
 *      outright. If a column is person data for erasure, it is person data for
 *      egress, and one map answers both.
 */

/*
 * Rule 3's allow-list and its boot guard live with the action's contract in
 * `define.ts`: the guard reads the personal-data map, whose modules' models are
 * known only once the units are composed, so it runs where the assist actions
 * are (M76 D76.4).
 */

/** What the builder is given — already read, already authorised by the caller. */
export interface AssistSubject {
  entry: { title: string; locale: string; data: Record<string, unknown> };
  type: ContentTypeWithFields;
  /** Term names on the entry, or the candidates an action chooses from. */
  termNames: readonly string[];
  /** The vocabulary an action may choose from (F-190). */
  candidateTermNames?: readonly string[];
}

export interface BuiltInput {
  input: Record<string, string>;
  /** Field keys that were dropped, and why — for the audit row and for a test. */
  omitted: { key: string; reason: "never_declared" | "never_send" | "empty" }[];
  /** True when a value was cut to the action's bound. */
  truncated: boolean;
}

/** A stored value as a string, or null when there is nothing to send. */
function asText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() === "" ? null : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  // An object or a list is a reference, an asset or a structure — never prose,
  // and never sent. An action that needs one declares the field it wants.
  return null;
}

/**
 * Build exactly what this action declared, and nothing else.
 *
 * The `omitted` list is not decoration: it is what makes an assertion about the
 * payload readable, and it is what an operator sees when an action produced
 * nothing useful because the entry was empty.
 */
export function buildAssistInput(
  action: AssistActionDefinition,
  subject: AssistSubject,
): BuiltInput {
  const fields = resolveFields(subject.type);
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const input: Record<string, string> = {};
  const omitted: BuiltInput["omitted"] = [];
  let truncated = false;

  // Rule 1: the action's declared list, and only that. The loop is over the
  // DECLARATION, never over the entry — which is what makes rule 1 structural
  // rather than a filter somebody could invert.
  for (const key of action.inputFields) {
    const field = byKey.get(key);
    if (!field) {
      omitted.push({ key, reason: "never_declared" });
      continue;
    }
    // Rule 2: one declaration, both boundaries.
    if (
      translatabilityOf({
        type: field.type,
        config: (field.config ?? null) as Record<string, unknown> | null,
      }) === "never_send"
    ) {
      omitted.push({ key, reason: "never_send" });
      continue;
    }
    const text = asText(subject.entry.data[key]);
    if (text === null) {
      omitted.push({ key, reason: "empty" });
      continue;
    }
    input[key] = text;
  }

  for (const item of action.context) {
    if (item === "title" && subject.entry.title.trim() !== "") input.title = subject.entry.title;
    if (item === "contentType") input.contentType = subject.type.key;
    if (item === "locale") input.locale = subject.entry.locale;
    if (item === "terms" && subject.termNames.length > 0) {
      input.terms = subject.termNames.join(", ");
    }
    if (item === "candidateTerms" && (subject.candidateTermNames ?? []).length > 0) {
      input.candidateTerms = subject.candidateTermNames!.join(", ");
    }
  }

  // Bounded per action. Truncated with a marker rather than refused, because a
  // long body is the ordinary case for `summarise_excerpt` and refusing it
  // would make the action useless on exactly the entries it is for; and
  // truncated per FIELD, so one long body cannot crowd the others out.
  const perField = Math.max(
    1,
    Math.floor(action.maxInputChars / Math.max(1, Object.keys(input).length)),
  );
  for (const [key, value] of Object.entries(input)) {
    if (value.length > perField) {
      input[key] = `${value.slice(0, perField)}…`;
      truncated = true;
    }
  }

  return { input, omitted, truncated };
}
