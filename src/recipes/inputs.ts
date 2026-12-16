import { isKnownLocale, knownLocaleCodes } from "../i18n/locales.js";
import { currencyDefaults } from "../lib/money/currency-defaults.js";
import type { Recipe, RecipeInput } from "./types.js";

/**
 * A recipe's inputs: whether a value fits its input, and the recipe with the
 * values put in (M71 T71.7, D71.3).
 *
 * Two places a placeholder may stand, and they resolve differently:
 *
 * - **Inside text**, `"Welcome to {{inputs.siteName}}"`: the value is written
 *   into the string, whatever the input's type.
 * - **As the whole value**, `"percent": "{{inputs.vatRate}}"`: the value takes
 *   the input's type, so an integer input gives a number. Only a field the
 *   schema offers a placeholder to accepts one there; anywhere else, the
 *   schema refuses a string where it wants a number or a boolean.
 *
 * No expression, filter or condition: `{{inputs.a + 1}}` is refused before it
 * is ever resolved.
 */

export type InputValue = string | number | boolean;

const WHOLE = /^\{\{inputs\.([a-z][a-zA-Z0-9]*)\}\}$/;
const EMBEDDED = /\{\{inputs\.([a-z][a-zA-Z0-9]*)\}\}/g;
const COUNTRY = /^[A-Z]{2}$/;

/** Why `value` does not fit `input`, or null when it does. */
export function inputValueProblem(input: RecipeInput, value: unknown): string | null {
  switch (input.type) {
    case "string":
      if (typeof value !== "string") return "must be a string";
      if (input.maxLength !== undefined && value.length > input.maxLength) {
        return `is longer than ${input.maxLength} characters`;
      }
      return null;
    case "enum":
      return typeof value === "string" && input.values.includes(value)
        ? null
        : `must be one of ${input.values.map((v) => JSON.stringify(v)).join(", ")}`;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) return "must be an integer";
      if (input.minimum !== undefined && value < input.minimum) {
        return `must be at least ${input.minimum}`;
      }
      if (input.maximum !== undefined && value > input.maximum) {
        return `must be at most ${input.maximum}`;
      }
      return null;
    case "boolean":
      return typeof value === "boolean" ? null : "must be true or false";
    case "currency":
      if (typeof value !== "string") return "must be a currency code";
      try {
        currencyDefaults(value);
        return null;
      } catch {
        return `"${value}" is not a currency this runtime knows`;
      }
    case "locale":
      return typeof value === "string" && isKnownLocale(value)
        ? null
        : `must be a locale the platform knows (${knownLocaleCodes().join(", ")})`;
    case "country":
      return typeof value === "string" &&
        COUNTRY.test(value) &&
        new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }).of(value) !== undefined
        ? null
        : "must be an ISO 3166-1 alpha-2 country code";
  }
}

/** Every input at its default. */
export function inputDefaults(recipe: Recipe): Record<string, InputValue> {
  return Object.fromEntries(
    Object.entries(recipe.inputs ?? {}).map(([name, input]) => [name, input.default]),
  );
}

function resolveValue(value: unknown, values: Readonly<Record<string, InputValue>>): unknown {
  if (typeof value === "string") {
    const whole = WHOLE.exec(value);
    if (whole) return values[whole[1]!] ?? value;
    return value.replace(EMBEDDED, (placeholder, name: string) =>
      name in values ? String(values[name]) : placeholder,
    );
  }
  if (Array.isArray(value)) return value.map((item) => resolveValue(item, values));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolveValue(item, values)]),
    );
  }
  return value;
}

/**
 * The recipe's steps with every placeholder replaced by its value. Property
 * names are never resolved, and neither is anything outside the steps. A
 * placeholder naming no value is left as it is, for validation to report.
 */
export function resolveRecipe(
  recipe: Recipe,
  values: Readonly<Record<string, InputValue>>,
): Recipe {
  return { ...recipe, steps: resolveValue(recipe.steps, values) as Recipe["steps"] };
}
