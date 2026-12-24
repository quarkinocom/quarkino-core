import { DEFAULT_MAX_INPUT } from "../../../utils/safe-regex.js";
import { asciiDigits } from "../../../utils/phone.js";
import {
  CHECKSUM_ALGORITHMS,
  isChecksumAlgorithm,
  passesCheckDigit,
} from "../../../utils/check-digit.js";
import { defineFieldType } from "../define.js";
import { sanitizeRichText } from "../rich-text.js";
import {
  accept,
  configOf,
  MAX_PATTERN_LENGTH,
  numberOption,
  patternOption,
  reject,
} from "./helpers.js";
import type { FieldSpec, FieldTypeDefinition, FieldValueResult } from "../types.js";

/**
 * The types every surface has, or nearly (M35 T35.1c).
 *
 * Ported from `src/services/content/field-validation.ts`,
 * `src/services/form/validation.ts`, `src/services/spec/spec-validation.ts` and
 * `src/services/settings/setting-value.ts`, against the mapping in
 * `docs/field-registry.md`. Where those four disagreed, the difference carries
 * the decision recorded there.
 */

/**
 * RFC 3339: a full date, optionally a time. `docs/field-registry.md` D9.
 *
 * This is the content validator's rule verbatim, adopted as the single one. The
 * space separator is what RFC 3339 §5.6 permits in place of `T`; the loose
 * `Date.parse` the form validator used is gone, because `3/4/2020` is the third
 * of April or the fourth of March depending on who reads it.
 */
const RFC_3339 =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** The wire encodings for yes and no. `docs/field-registry.md` D5. */
const TRUTHY = new Set(["true", "on", "1", "yes"]);
const FALSY = new Set(["false", "off", "0", "no"]);

/**
 * A settled boolean, checked against `required` (`docs/field-registry.md` D13).
 *
 * The four validators disagreed about what a REQUIRED boolean means. A form
 * refused an unticked box; content and spec sheets refused an ABSENT value but
 * accepted an explicit `false`. Only one of those is coherent, because D5 also
 * records that an absent value and an unticked box are the same wire — so
 * "must be present" is a question that cannot be asked of a checkbox, and the
 * only meaning left for `required` is "must be true".
 *
 * The form's reading is therefore adopted everywhere. It is the consent gate
 * ("I accept the terms") and it is the STRICTER of the two, so nothing that was
 * refused before is accepted now.
 *
 * The key is `field.required` rather than one of its own: an unticked box IS
 * the field not provided, said in the only way a checkbox can say it.
 */
function settle(spec: FieldSpec, value: boolean): FieldValueResult {
  if (spec.required && !value) return reject("field.required");
  return accept(value);
}

/** Length bounds, read from the definition's config. Shared by every string type. */
function checkLength(spec: FieldSpec, value: string, patterned = false): FieldValueResult {
  const c = configOf(spec);
  const min = numberOption(c.minLength);
  const max = numberOption(c.maxLength);
  if (min !== undefined && value.length < min) {
    return reject("field.text.too_short", { min });
  }
  if (max !== undefined && value.length > max) {
    return reject("field.text.too_long", { max });
  }
  // #146: a text field may ask for a format. Checked on the value as stored
  // (trimmed), after the length.
  const pattern = patterned ? patternOption(c.pattern) : undefined;
  if (pattern) {
    // Never run the expression on more than 1000 characters, or the field's own
    // maximum when it is lower: a long value is refused before matching, not
    // matched slowly. A larger maximum does not lift it (the guard's bound
    // assumes it).
    const cap = Math.min(max ?? DEFAULT_MAX_INPUT, DEFAULT_MAX_INPUT);
    if (value.length > cap) return reject("field.text.too_long", { max: cap });
    if (!pattern.test(value)) return reject("field.text.pattern");
  }
  return accept(value);
}

/**
 * A text field whose value ends in a check digit (`config.checksum`).
 *
 * The value is a number written in digits, so Persian and Arabic digits are
 * read as ASCII and stored that way (one identifier, one stored form, however
 * the keyboard typed it), and then checked by the named algorithm. Checked
 * before the length and the pattern, on the folded value, so a `maxLength` or
 * a `^\d{10}$` written for ASCII digits holds for a Persian keyboard too.
 */
function checkDigitOf(spec: FieldSpec, value: string): string | FieldValueResult {
  const algorithm = configOf(spec).checksum;
  if (!isChecksumAlgorithm(algorithm)) return value;
  const digits = asciiDigits(value);
  return passesCheckDigit(algorithm, digits) ? digits : reject("field.text.checksum");
}

/**
 * A string, read strictly or coercively per the definition (D1).
 *
 * `trim` is false for rich text only: whitespace inside authored HTML is the
 * author's, and the content validator has always stored it untouched.
 */
function stringType(
  key: string,
  label: string,
  trim: boolean,
  /**
   * `rich_text` for the one that stores markup (M45 T45.2b).
   *
   * The distinction is the whole of AC3: sending the serialised form and hoping
   * is the shortcut, and sending the TEXT NODES and putting the tags back is
   * the work. A type that lied about which it was would lose a document's
   * structure on its first translation.
   */
  translatability: "text" | "rich_text" = "text",
  /** What the value is made before it is measured and stored (#1285). */
  clean: (value: string) => string = (value) => value,
  /** Whether the definition's config may carry a `pattern` (#146): plain text, not markup. */
  patterned = false,
): FieldTypeDefinition {
  return defineFieldType({
    key,
    label,
    kind: "string",
    strictness: "coercing",
    onEmpty: "null",
    /** Text, a number, a date: the value IS the content, and it travels. */
    copyBehaviour: "value",
    translatability,
    valueSchema: { type: "string" },
    configSchema: {
      type: "object",
      properties: {
        minLength: { type: "integer" },
        maxLength: { type: "integer" },
        ...(patterned
          ? {
              pattern: { type: "string", minLength: 1, maxLength: MAX_PATTERN_LENGTH },
              checksum: { type: "string", enum: [...CHECKSUM_ALGORITHMS] },
            }
          : {}),
      },
      additionalProperties: true,
    },
    capabilities: { sortable: true, filterable: true, searchable: true, localisable: true },
    validate: (spec, raw, context) => {
      if (context.strictness === "strict" && typeof raw !== "string") {
        return reject("field.text.must_be_text");
      }
      const value = clean(trim ? String(raw).trim() : String(raw));
      if (!patterned) return checkLength(spec, value);
      const checked = checkDigitOf(spec, value);
      return typeof checked === "string" ? checkLength(spec, checked, true) : checked;
    },
  });
}

export const simpleFieldTypes: FieldTypeDefinition[] = [
  stringType("text", "Text", true, "text", (value) => value, true),
  stringType("textarea", "Long text", true, "text", (value) => value, true),
  // Sanitised on write, then bounded: the length is of what is stored (#1285).
  stringType("richtext", "Rich text", false, "rich_text", sanitizeRichText),

  defineFieldType({
    key: "number",
    label: "Number",
    kind: "number",
    strictness: "coercing",
    onEmpty: "null",
    /** Text, a number, a date: the value IS the content, and it travels. */
    copyBehaviour: "value",
    /** A quantity means the same thing in every language. */
    translatability: "copy",
    valueSchema: { type: "number" },
    configSchema: {
      type: "object",
      properties: {
        min: { type: "number" },
        max: { type: "number" },
        // #1130: a price in cents is a count, and the database indexes it as
        // an `int`. Without this a decimal passed the field and was refused
        // by nothing that could name the field.
        integer: { type: "boolean" },
      },
      additionalProperties: true,
    },
    capabilities: { sortable: true, filterable: true, searchable: false, localisable: false },
    validate: (spec, raw, context) => {
      if (context.strictness === "strict" && typeof raw !== "number") {
        return reject("field.number.must_be_number");
      }
      const value = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (!Number.isFinite(value)) return reject("field.number.invalid");
      // D3: min/max were honoured by content and specs only. Supporting them
      // everywhere is additive — no form field or setting carries the config.
      const c = configOf(spec);
      if (c.integer === true && !Number.isInteger(value)) {
        return reject("field.number.must_be_integer");
      }
      const min = numberOption(c.min);
      const max = numberOption(c.max);
      if (min !== undefined && value < min) {
        return reject("field.number.too_small", { min });
      }
      if (max !== undefined && value > max) {
        return reject("field.number.too_large", { max });
      }
      return accept(value);
    },
  }),

  defineFieldType({
    key: "boolean",
    label: "Yes / no",
    kind: "boolean",
    strictness: "coercing",
    // The content default. A spec key overrides to `omit` and a setting to
    // `null`; a form field keeps `false`, which is the only reading available
    // when an unchecked box and an absent field are indistinguishable.
    onEmpty: "false",
    /** Text, a number, a date: the value IS the content, and it travels. */
    copyBehaviour: "value",
    /** Yes is yes. */
    translatability: "copy",
    valueSchema: { type: "boolean" },
    // `CHECKBOX` was never a type (D5). It is this, drawn as a box.
    controls: ["checkbox", "switch"],
    capabilities: { sortable: true, filterable: true, searchable: false, localisable: false },
    validate: (spec, raw, context) => {
      if (typeof raw === "boolean") return settle(spec, raw);
      if (context.strictness === "strict") {
        return reject("field.boolean.invalid");
      }
      if (typeof raw === "number" && (raw === 0 || raw === 1)) {
        return settle(spec, raw === 1);
      }
      const text = String(raw).trim().toLowerCase();
      if (TRUTHY.has(text)) return settle(spec, true);
      if (FALSY.has(text)) return settle(spec, false);
      // D5's fix. A ticked HTML checkbox posts "on"; the form validator read
      // that as `false` and recorded a yes as a no with no error. Now the wire
      // encodings are values and anything else is refused, rather than answered
      // on the sender's behalf.
      return reject("field.boolean.invalid");
    },
  }),

  defineFieldType({
    key: "date",
    label: "Date",
    kind: "date",
    strictness: "coercing",
    onEmpty: "null",
    /** Text, a number, a date: the value IS the content, and it travels. */
    copyBehaviour: "value",
    /** An instant, stored in one format. Its PRESENTATION is localised on read. */
    translatability: "copy",
    valueSchema: { type: "string", format: "date-time" },
    capabilities: { sortable: true, filterable: true, searchable: false, localisable: false },
    validate: (_spec, raw) => {
      const value = String(raw).trim();
      if (!RFC_3339.test(value) || Number.isNaN(Date.parse(value))) {
        return reject("field.date.invalid");
      }
      return accept(value);
    },
  }),
];
