import { toRegistryKey, LEGACY_CONTROLS } from "../../src/services/fields/legacy.js";
import type { FieldResolution, FieldSpec, Strictness } from "../../src/services/fields/types.js";
import {
  ContentFieldType,
  FormFieldType,
  SpecKeyType,
  SettingType,
} from "../../src/generated/prisma/enums.js";

/**
 * The parity corpus (M35 T35.1e).
 *
 * Built from the four ENUMS rather than hand-listed, the way
 * `test/unit/personal-data.test.ts` derives its corpus from `schema.prisma`.
 * A hand-written corpus can be complete on the day it is written; one generated
 * from the enums cannot rot. That is T35.1e's AC5 — "a definition whose type has
 * no mapping fails loudly rather than defaulting" — made mechanical instead of
 * hoped for: add a value to any of the four enums, leave it without probes, and
 * a test fails before a migration ever sees it.
 */

/** The four legacy vocabularies, read from the generated enums. */
export const SURFACE_ENUMS = {
  content: Object.values(ContentFieldType) as string[],
  form: Object.values(FormFieldType) as string[],
  spec: Object.values(SpecKeyType) as string[],
  setting: Object.values(SettingType) as string[],
} as const;

export type ParitySurface = keyof typeof SURFACE_ENUMS;
export const PARITY_SURFACES = Object.keys(SURFACE_ENUMS) as ParitySurface[];

/**
 * A knob a definition may carry.
 *
 * Not every surface has every one: settings have no `minLength` column and no
 * notion of `required` at all. A probe that needs a knob its surface lacks is
 * SKIPPED there rather than compared, because supporting it everywhere is the
 * additive half of the merge (`docs/field-registry.md` D2, D3) and comparing
 * against a knob the old code never had would report a difference where there
 * is only a new capability.
 */
export type Knob = "required" | "options" | "minLength" | "maxLength" | "min" | "max";

export const SURFACE_KNOBS: Readonly<Record<ParitySurface, readonly Knob[]>> = {
  content: ["required", "options", "minLength", "maxLength", "min", "max"],
  form: ["required", "options", "minLength", "maxLength"],
  spec: ["required", "options", "maxLength", "min", "max"],
  setting: ["options", "maxLength"],
};

/** One input, and the definition it is read against. */
export interface ParityProbe {
  /** Stable id — it keys the committed baseline, so renaming one loses its record. */
  name: string;
  raw: unknown;
  required?: boolean;
  options?: string[];
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
}

/** Which knobs a probe needs, so a surface that lacks one can skip it. */
export function knobsUsed(probe: ParityProbe): Knob[] {
  const knobs: Knob[] = [];
  if (probe.required !== undefined) knobs.push("required");
  if (probe.options !== undefined) knobs.push("options");
  if (probe.minLength !== undefined) knobs.push("minLength");
  if (probe.maxLength !== undefined) knobs.push("maxLength");
  if (probe.min !== undefined) knobs.push("min");
  if (probe.max !== undefined) knobs.push("max");
  return knobs;
}

/**
 * What every type is asked, whatever it is.
 *
 * These are the boundaries `docs/field-registry.md` §5 names — an empty string,
 * an empty array, a numeric string, a `"true"` — asked of all nineteen rather
 * than only of the types they obviously belong to. Most of the differences the
 * inventory found were at exactly these edges, and they were found because
 * somebody asked a text field what it does with `[]`.
 */
const UNIVERSAL: ParityProbe[] = [
  { name: "absent", raw: undefined },
  { name: "null", raw: null },
  { name: "empty-string", raw: "" },
  { name: "blank-string", raw: "   " },
  { name: "empty-array", raw: [] },
  { name: "required-absent", raw: undefined, required: true },
  { name: "required-empty-string", raw: "", required: true },
  { name: "numeric-string", raw: "42" },
  { name: "string-true", raw: "true" },
  { name: "number-zero", raw: 0 },
  { name: "boolean-false", raw: false },
  { name: "object", raw: { nope: 1 } },
];

const OPTIONS = ["red", "green"];

/** Asset and entry ids the resolution below knows about. */
export const PARITY_IMAGE_ID = "asset-image";
export const PARITY_VIDEO_ID = "asset-video";
export const PARITY_ENTRY_ID = "entry-article";

/** What the engine is handed instead of a database (D10). */
export const PARITY_RESOLUTION: FieldResolution = {
  assetKinds: new Map([
    [PARITY_IMAGE_ID, "IMAGE"],
    [PARITY_VIDEO_ID, "VIDEO"],
  ]),
  referenceTypes: new Map([[PARITY_ENTRY_ID, "article"]]),
};

/** Per-type probes, keyed by REGISTRY key — `RADIO` and `CHECKBOX` share theirs. */
const SPECIFIC: Record<string, ParityProbe[]> = {
  text: [
    { name: "plain", raw: "hello" },
    { name: "padded", raw: "  hello  " },
    { name: "too-short", raw: "ab", minLength: 5 },
    { name: "at-min", raw: "abcde", minLength: 5 },
    { name: "too-long", raw: "abcdef", maxLength: 3 },
    { name: "at-max", raw: "abc", maxLength: 3 },
  ],
  textarea: [
    { name: "plain", raw: "a longer answer" },
    { name: "too-long", raw: "abcdef", maxLength: 3 },
  ],
  richtext: [
    { name: "html", raw: "<p>hello</p>" },
    { name: "padded-kept", raw: "  <p>x</p>  " },
    { name: "too-long", raw: "<p>abcdef</p>", maxLength: 3 },
  ],
  number: [
    { name: "integer", raw: 7 },
    { name: "float", raw: 7.5 },
    { name: "negative", raw: -1 },
    { name: "not-a-number", raw: "seven" },
    { name: "infinity", raw: Number.POSITIVE_INFINITY },
    { name: "below-min", raw: 1, min: 5 },
    { name: "at-min", raw: 5, min: 5 },
    { name: "above-max", raw: 9, max: 5 },
  ],
  boolean: [
    { name: "true", raw: true },
    { name: "string-false", raw: "false" },
    { name: "checkbox-on", raw: "on" },
    { name: "checkbox-off", raw: "off" },
    { name: "one", raw: 1 },
    { name: "zero", raw: 0 },
    { name: "yes", raw: "yes" },
    { name: "gibberish", raw: "maybe" },
    { name: "required-true", raw: true, required: true },
    { name: "required-false", raw: false, required: true },
  ],
  date: [
    { name: "iso-date", raw: "2026-08-27" },
    { name: "iso-date-time", raw: "2026-08-27T10:30:00Z" },
    { name: "iso-offset", raw: "2026-08-27T10:30:00+03:30" },
    { name: "slashes", raw: "3/4/2020" },
    { name: "words", raw: "27 August 2026" },
    { name: "impossible", raw: "2026-13-45" },
    { name: "not-a-date", raw: "banana" },
  ],
  select: [
    { name: "in-list", raw: "red", options: OPTIONS },
    { name: "not-in-list", raw: "blue", options: OPTIONS },
    { name: "no-options", raw: "red" },
    { name: "number-for-option", raw: 1, options: OPTIONS },
  ],
  multiselect: [
    { name: "one", raw: ["red"], options: OPTIONS },
    { name: "both", raw: ["red", "green"], options: OPTIONS },
    { name: "duplicate", raw: ["red", "red"], options: OPTIONS },
    { name: "stray", raw: ["red", "blue"], options: OPTIONS },
    { name: "not-a-list", raw: "red", options: OPTIONS },
    { name: "number-member", raw: [1], options: OPTIONS },
  ],
  email: [
    { name: "plain", raw: "a@b.co" },
    { name: "uppercase", raw: "A@B.CO" },
    { name: "padded", raw: "  a@b.co " },
    { name: "no-at", raw: "ab.co" },
    { name: "spaces", raw: "a b@c.co" },
  ],
  phone: [
    { name: "e164", raw: "+393331234567" },
    { name: "punctuated", raw: "+39 (333) 123-4567" },
    { name: "leading-zero", raw: "0333123" },
    { name: "letters", raw: "call-me" },
  ],
  url: [
    { name: "https", raw: "https://example.com/x" },
    { name: "http", raw: "http://example.com" },
    { name: "javascript", raw: "javascript:alert(1)" },
    { name: "no-scheme", raw: "example.com" },
  ],
  image: [
    { name: "bare-id", raw: PARITY_IMAGE_ID },
    { name: "wrapped", raw: { assetId: PARITY_IMAGE_ID, alt: "a cat" } },
    { name: "wrong-kind", raw: PARITY_VIDEO_ID },
    { name: "missing", raw: "asset-nope" },
    { name: "no-asset-id", raw: { alt: "a cat" } },
  ],
  video: [
    { name: "bare-id", raw: PARITY_VIDEO_ID },
    { name: "wrong-kind", raw: PARITY_IMAGE_ID },
    { name: "missing", raw: "asset-nope" },
  ],
  gallery: [
    { name: "two-images", raw: [PARITY_IMAGE_ID, { assetId: PARITY_IMAGE_ID, alt: "x" }] },
    { name: "one-bad", raw: [PARITY_IMAGE_ID, "asset-nope"] },
    { name: "not-a-list", raw: PARITY_IMAGE_ID },
  ],
  album: [
    { name: "titled", raw: [{ assetId: PARITY_IMAGE_ID, title: "t", caption: "c" }] },
    { name: "title-too-long", raw: [{ assetId: PARITY_IMAGE_ID, title: "x".repeat(501) }] },
    { name: "too-many", raw: Array.from({ length: 201 }, () => PARITY_IMAGE_ID) },
    { name: "not-a-list", raw: PARITY_IMAGE_ID },
  ],
  file: [
    { name: "id", raw: "asset-uploaded" },
    { name: "padded-id", raw: "  asset-uploaded  " },
  ],
  reference: [
    { name: "exists", raw: PARITY_ENTRY_ID },
    { name: "missing", raw: "entry-nope" },
  ],
  taxonomy: [
    { name: "list", raw: ["term-1", "term-2"] },
    { name: "single-string", raw: "term-1" },
    { name: "blank-member", raw: ["term-1", "  "] },
  ],
  group: [
    { name: "empty-items", raw: [{}] },
    { name: "not-a-list", raw: { a: 1 } },
  ],
};

/** Every probe for one registry key, universal boundaries first. */
export function probesFor(registryKey: string): ParityProbe[] {
  const specific = SPECIFIC[registryKey];
  if (!specific) return [];
  return [...UNIVERSAL, ...specific];
}

/** Which registry keys the corpus knows — the coverage test reads this. */
export const PROBED_KEYS = Object.keys(SPECIFIC);

/**
 * The strictness and empty policy each surface's definitions carry.
 *
 * `docs/field-registry.md` D1 and D4. These are not engine branches — they are
 * what the migration writes onto each definition, and the parity run is what
 * proves the values chosen reproduce the four old behaviours exactly.
 */
export function surfaceStrictness(surface: ParitySurface): Strictness {
  return surface === "spec" ? "strict" : "coercing";
}

export function surfaceOnEmpty(surface: ParitySurface, registryKey: string) {
  if (surface === "spec") return "omit" as const;
  if (surface === "setting") return "null" as const;
  return registryKey === "boolean" ? ("false" as const) : ("null" as const);
}

/** The probe as a registry definition — what the new engine is asked. */
export function registrySpec(
  surface: ParitySurface,
  enumValue: string,
  probe: ParityProbe,
): FieldSpec {
  const registryKey = toRegistryKey(enumValue, surface);
  const config: Record<string, unknown> = {};
  if (probe.options) config.options = probe.options.map((value) => ({ value }));
  if (probe.minLength !== undefined) config.minLength = probe.minLength;
  if (probe.maxLength !== undefined) config.maxLength = probe.maxLength;
  if (probe.min !== undefined) config.min = probe.min;
  if (probe.max !== undefined) config.max = probe.max;

  return {
    key: "probe",
    label: "Probe",
    type: registryKey,
    // Settings have no `required` at all — the old validator never reads one,
    // so a definition on that surface cannot carry it.
    required: surface === "setting" ? false : Boolean(probe.required),
    config,
    control: LEGACY_CONTROLS[enumValue] ?? null,
    strictness: surfaceStrictness(surface),
    onEmpty: surfaceOnEmpty(surface, registryKey),
  };
}

/** One comparable answer, from either engine. */
export interface Verdict {
  accepted: boolean;
  /** The stored value, JSON-normalised. `"<omitted>"` when the key is left out. */
  value: unknown;
}

export const OMITTED = "<omitted>";

/** JSON-normalise so two engines' answers compare by value, not by identity. */
export function normalise(value: unknown): unknown {
  if (value === undefined) return OMITTED;
  return JSON.parse(JSON.stringify(value)) as unknown;
}

/** The id a probe carries in the committed baseline. */
export function probeId(surface: ParitySurface, enumValue: string, probe: ParityProbe): string {
  return `${surface}/${enumValue}/${probe.name}`;
}
