import type { AutomationSettingField } from "./types.js";

/**
 * The settings the shipped adapters read, declared once, and how one is read
 * back. What a form offers, what a save refuses and what an adapter reads are
 * the same declaration, so none of the three can say something else.
 */

export function stringSetting(
  settings: Readonly<Record<string, unknown>>,
  name: string,
): string | null {
  const value = settings[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

export function numberSetting(
  settings: Readonly<Record<string, unknown>>,
  name: string,
): number | null {
  const value = settings[name];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * An http(s) address with nothing after its path: the key travels in a header
 * and has no place in a setting, which is stored and answered in the clear.
 */
const WEB_ADDRESS = /^\s*https?:\/\/[^\s?#@]+\s*$/i;

/**
 * Minor units per million of the unit the vendor reports. In the instance's
 * usage currency (`automation_usage_currency`), as every ledger row is.
 */
const PRICE_FIELD: AutomationSettingField = {
  name: "pricePerMillionMinor",
  labelKey: "automation.field.price_per_million",
  hintKey: "automation.field_hint.price_per_million",
  type: "number",
  required: false,
  min: 0,
};

const timeoutField = (defaultMs: number): AutomationSettingField => ({
  name: "timeoutMs",
  labelKey: "automation.field.timeout",
  hintKey: "automation.field_hint.timeout",
  type: "number",
  required: false,
  min: 1_000,
  max: 300_000,
  default: defaultMs,
});

/** `endpoint` takes a query string, as some vendors want a version in one. */
export function httpJsonSettingFields(defaultTimeoutMs: number): AutomationSettingField[] {
  return [
    {
      name: "endpoint",
      labelKey: "automation.field.endpoint",
      hintKey: "automation.field_hint.endpoint",
      type: "string",
      required: true,
    },
    {
      name: "model",
      labelKey: "automation.field.model",
      hintKey: "automation.field_hint.model_optional",
      type: "string",
      required: false,
    },
    timeoutField(defaultTimeoutMs),
    PRICE_FIELD,
  ];
}

export function openaiCompatibleSettingFields(defaultTimeoutMs: number): AutomationSettingField[] {
  return [
    {
      name: "baseUrl",
      labelKey: "automation.field.base_url",
      hintKey: "automation.field_hint.base_url",
      type: "string",
      required: true,
      pattern: WEB_ADDRESS,
      patternMessageKey: "automation.field_shape.web_address",
    },
    {
      name: "model",
      labelKey: "automation.field.model",
      hintKey: "automation.field_hint.model",
      type: "string",
      required: true,
    },
    timeoutField(defaultTimeoutMs),
    PRICE_FIELD,
  ];
}

const isAbsent = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "");

/** The required settings a row has not got. */
export function missingSettings(
  fields: readonly AutomationSettingField[],
  settings: Readonly<Record<string, unknown>>,
): string[] {
  return fields
    .filter((field) => field.required && isAbsent(settings[field.name]))
    .map((field) => field.name);
}

/**
 * What is wrong with the values given, by setting name, as `validation.*` keys.
 * A setting nobody declared is not judged: `settings` stays an open object, and
 * a row may hold what an adapter of a later version reads.
 */
export function settingProblems(
  fields: readonly AutomationSettingField[],
  settings: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const field of fields) {
    const value = settings[field.name];
    if (isAbsent(value)) continue;
    if (typeof value !== field.type || (typeof value === "number" && !Number.isFinite(value))) {
      problems[field.name] = "validation.invalid";
    } else if (typeof value === "number") {
      if (value < (field.min ?? -Infinity) || value > (field.max ?? Infinity)) {
        problems[field.name] = "validation.invalid";
      }
    } else if (typeof value === "string" && field.pattern && !field.pattern.test(value)) {
      problems[field.name] = field.patternMessageKey ?? "validation.pattern";
    }
  }
  return problems;
}
