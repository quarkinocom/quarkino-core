import {
  getFieldType,
  toRegistryKey,
  TRANSLATABILITY_RANK,
  type FieldTranslatability,
} from "../fields/index.js";
import type { ResolvedContentField } from "../../models/content/field.types.js";
import type { TranslateItem } from "../automation/providers/types.js";

/**
 * What of an entry may leave the system, and how it comes back (M45 T45.2b).
 *
 * This is the milestone's data-egress boundary for translation, and it is an
 * ALLOW-LIST: a value is collected only because its field type declared that it
 * may be, never because nothing objected. A redaction pass — collect everything,
 * then remove what looks sensitive — fails open, and the field it forgets is the
 * one that leaves.
 *
 * Two layers, and the second may only ever narrow:
 *
 *   1. the field TYPE's `translatability`, declared in the M35 registry and
 *      guarded at boot;
 *   2. a per-field `config.translatability` override, which may restrict and
 *      **never widen** — a `never_send` type stays `never_send` however the
 *      content type is configured, because otherwise the egress control would
 *      belong to whoever edits a content type.
 */

/** A collected string, addressed so the answer can be put back where it came from. */
export interface CollectedField {
  /**
   * A JSON path into the entry's `data`, or a bare field key.
   *
   * `body` · `items[2].caption` · `body#3` (the fourth text node of a rich-text
   * field). The path is how a per-item answer finds its way home, and it is why
   * a repeatable group can be translated at all.
   */
  path: string;
  text: string;
  format: "text" | "richtext";
}

/** The effective answer for one field: its override if it narrows, else its type's. */
export function translatabilityOf(field: {
  type: string;
  config?: Record<string, unknown> | null;
}): FieldTranslatability {
  const declared = getFieldType(toRegistryKey(field.type, "content"))?.translatability ?? "copy";
  const raw = field.config?.translatability;
  if (typeof raw !== "string" || !(raw in TRANSLATABILITY_RANK)) return declared;
  const override = raw as FieldTranslatability;
  // Restrict only. An override that would widen is IGNORED rather than refused,
  // because refusing would make a content type unsaveable over a field somebody
  // meant to protect — and ignoring fails closed, which is the direction that
  // matters.
  return TRANSLATABILITY_RANK[override] > TRANSLATABILITY_RANK[declared] ? override : declared;
}

/**
 * A rich-text value, split into its markup and its text runs.
 *
 * A narrow split on tags rather than a parser: the tags come back byte for byte
 * because they are never touched, which is a stronger guarantee than
 * "re-serialised faithfully" and needs no dependency. Entity-only and
 * whitespace-only runs are left alone — sending `&nbsp;` to a translator costs
 * money and comes back as something else.
 */
const TAG = /(<[^>]*>)/;

export function splitRichText(html: string): { chunks: string[]; textIndexes: number[] } {
  const chunks = html.split(TAG).filter((chunk) => chunk !== "");
  const textIndexes: number[] = [];
  for (const [index, chunk] of chunks.entries()) {
    if (chunk.startsWith("<")) continue;
    if (chunk.trim() === "") continue;
    if (/^(?:&[a-z#0-9]+;|\s)+$/i.test(chunk)) continue;
    textIndexes.push(index);
  }
  return { chunks, textIndexes };
}

/** Put translated runs back between the tags they came from. */
export function reassembleRichText(
  chunks: readonly string[],
  replacements: ReadonlyMap<number, string>,
): string {
  return chunks.map((chunk, index) => replacements.get(index) ?? chunk).join("");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Sub-field definitions of a repeatable field-set, as the registry stores them. */
function subFieldsOf(field: {
  config?: Record<string, unknown> | null;
}): { key: string; type: string; config?: Record<string, unknown> | null }[] {
  const raw = field.config?.subFields;
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).flatMap((item) => {
    const key = item.key;
    const type = item.type;
    if (typeof key !== "string" || typeof type !== "string") return [];
    return [{ key, type, config: isRecord(item.config) ? item.config : null }];
  });
}

interface CollectSpec {
  key: string;
  type: string;
  config?: Record<string, unknown> | null;
}

/**
 * Collect what may be sent, from one entry's `data`.
 *
 * Returns nothing for a `copy`, a `never_send` or an empty value — so a field
 * held back is absent from the payload rather than present and blank, which is
 * what makes AC2's assertion (inspect the outgoing payload) meaningful.
 */
export function collectTranslatable(
  fields: readonly CollectSpec[],
  data: Readonly<Record<string, unknown>>,
  prefix = "",
): CollectedField[] {
  const out: CollectedField[] = [];
  for (const field of fields) {
    const answer = translatabilityOf(field);
    const value = data[field.key];
    const path = `${prefix}${field.key}`;

    if (answer === "structured") {
      // Each sub-field answers for itself, recursively — a caption inside a
      // repeatable group is prose and is translated as prose.
      if (!Array.isArray(value)) continue;
      for (const [index, item] of (value as unknown[]).entries()) {
        if (!isRecord(item)) continue;
        out.push(...collectTranslatable(subFieldsOf(field), item, `${path}[${index}].`));
      }
      continue;
    }
    if (answer === "copy" || answer === "never_send") continue;
    if (typeof value !== "string" || value.trim() === "") continue;

    if (answer === "rich_text") {
      const { chunks, textIndexes } = splitRichText(value);
      for (const index of textIndexes) {
        out.push({ path: `${path}#${index}`, text: chunks[index]!, format: "richtext" });
      }
      continue;
    }
    // `text` and `slug` both travel as text; what differs is what the JOB does
    // with the answer, which is the slug rule rather than the sending.
    out.push({ path, text: value, format: "text" });
  }
  return out;
}

/** The collected fields as the provider's batch input. */
export function toTranslateItems(collected: readonly CollectedField[]): TranslateItem[] {
  return collected.map((field) => ({
    key: field.path,
    text: field.text,
    format: field.format,
  }));
}

/**
 * Write the answers back into a copy of `data`.
 *
 * A path with no answer leaves the value it already had, which is what makes a
 * partial provider response a partial TRANSLATION rather than a partial entry:
 * the job then decides whether that is acceptable, and T45.2c's answer is that
 * it is not.
 */
export function applyTranslations(
  fields: readonly CollectSpec[],
  data: Readonly<Record<string, unknown>>,
  answers: ReadonlyMap<string, string>,
  prefix = "",
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  for (const field of fields) {
    const answer = translatabilityOf(field);
    const value = out[field.key];
    const path = `${prefix}${field.key}`;

    if (answer === "structured") {
      if (!Array.isArray(value)) continue;
      out[field.key] = (value as unknown[]).map((item, index) =>
        isRecord(item)
          ? applyTranslations(subFieldsOf(field), item, answers, `${path}[${index}].`)
          : item,
      );
      continue;
    }
    if (answer === "copy" || answer === "never_send") continue;
    if (typeof value !== "string") continue;

    if (answer === "rich_text") {
      const { chunks, textIndexes } = splitRichText(value);
      const replacements = new Map<number, string>();
      for (const index of textIndexes) {
        const translated = answers.get(`${path}#${index}`);
        if (translated !== undefined) replacements.set(index, translated);
      }
      if (replacements.size > 0) out[field.key] = reassembleRichText(chunks, replacements);
      continue;
    }
    const translated = answers.get(path);
    if (translated !== undefined) out[field.key] = translated;
  }
  return out;
}

/** The fields a content type declares, in the shape this module reads. */
export function toCollectSpecs(fields: readonly ResolvedContentField[]): CollectSpec[] {
  return fields.map((field) => ({
    key: field.key,
    type: field.type,
    config: (field.config ?? null) as Record<string, unknown> | null,
  }));
}
