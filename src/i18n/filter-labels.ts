import { resolveMessage } from "./message-catalog.js";
import type { MessageTerm, MessageTerms } from "../utils/app-error.js";
import type {
  TinySchema,
  TinySchemaOption,
  TinySchemaProperty,
  TinySchemaRule,
} from "../utils/tiny-schema.js";

/**
 * The words of a declared filter in the reader's language (backlog 1474).
 *
 * A report and an exporter declare their filters as a small JSON Schema, and
 * the panel draws its form from it. Each filter names its messages beside its
 * type, in the namespace of the unit that contributes the definition, and they
 * are resolved here as a catalogue is answered. What a value is checked
 * against (type, `enum`, bounds, default) is passed through as declared.
 *
 * Every function returns a copy: a definition is shared by every request, and
 * a word written into it would be the next reader's, in this reader's language.
 */

/** A choice as answered: `labelKey` null where the label is a literal. */
export interface AnsweredFilterOption {
  value: string;
  label: string;
  labelKey: string | null;
}

/** A filter as answered. `options` is absent where the filter declares no list of values. */
export type AnsweredFilter = Omit<TinySchemaProperty, "options" | "labelKey" | "descriptionKey"> & {
  label: string;
  labelKey: string | null;
  descriptionKey?: string | null;
  options?: AnsweredFilterOption[];
};

export type AnsweredFilterSchema = Omit<TinySchema, "properties"> & {
  properties: Record<string, AnsweredFilter>;
};

const inLocale = (key: string | undefined, literal: string, locale: string): string =>
  key ? resolveMessage(key, locale, { fallback: literal }) : literal;

/** A filter's label. One that declares none (a module's own) is called by its key. */
export function filterLabel(
  key: string,
  filter: TinySchemaProperty | undefined,
  locale: string,
): { label: string; labelKey: string | null } {
  return {
    label: inLocale(filter?.labelKey, filter?.label ?? key, locale),
    labelKey: filter?.labelKey ?? null,
  };
}

/** The declared choices, or the bare values of an `enum` that words none. */
function choices(filter: TinySchemaProperty): readonly TinySchemaOption[] | undefined {
  return (
    filter.options ?? filter.enum?.map((value) => ({ value: String(value), label: String(value) }))
  );
}

function answeredFilter(key: string, filter: TinySchemaProperty, locale: string): AnsweredFilter {
  const { options: _options, descriptionKey, ...checked } = filter;
  const offered = choices(filter);
  return {
    ...checked,
    ...filterLabel(key, filter, locale),
    ...(filter.description === undefined
      ? {}
      : {
          description: inLocale(descriptionKey, filter.description, locale),
          descriptionKey: descriptionKey ?? null,
        }),
    ...(offered === undefined
      ? {}
      : {
          options: offered.map((option) => ({
            value: option.value,
            label: inLocale(option.labelKey, option.label, locale),
            labelKey: option.labelKey ?? null,
          })),
        }),
  };
}

/** A `filterSchema` as a catalogue answers it: what was declared, in the reader's words. */
export function localiseFilterSchema(schema: TinySchema, locale: string): AnsweredFilterSchema {
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(schema.properties).map(([key, filter]) => [
        key,
        answeredFilter(key, filter, locale),
      ]),
    ),
  };
}

/** Something a refusal names: by its message in the reader's language, or by its literal. */
export interface Named {
  label?: string;
  labelKey?: string;
}

/**
 * The placeholders of a refusal that names things an operator sees by a label.
 * A literal goes in `params`, for a term is read as a key and not as text.
 */
export function namedInRefusal(
  names: Readonly<Record<string, Named & { key: string }>>,
  terms: MessageTerms = {},
): { params: Record<string, string>; terms: MessageTerms } {
  const params: Record<string, string> = {};
  const words: Record<string, MessageTerm | readonly MessageTerm[]> = { ...terms };
  for (const [placeholder, { key, label, labelKey }] of Object.entries(names)) {
    params[placeholder] = label ?? key;
    if (labelKey) words[placeholder] = labelKey;
  }
  return { params, terms: words };
}

/** What a value had to be, as the words that end "The filter X …". */
export function ruleBroken(filter: TinySchemaProperty, rule: TinySchemaRule): MessageTerm {
  if (rule === "minimum" || rule === "maximum")
    return { key: `validation.value_rule.${rule}`, params: { limit: filter[rule]! } };
  if (rule !== "one_of") return `validation.value_rule.${rule}`;
  // A choice in words where every one has a message, else the values as they are spelled.
  const offered = (choices(filter) ?? []).filter(
    (option) => !filter.enum || filter.enum.some((value) => String(value) === option.value),
  );
  const keys = offered.flatMap((option) => (option.labelKey ? [option.labelKey] : []));
  return {
    key: "validation.value_rule.one_of",
    ...(keys.length === offered.length
      ? { terms: { allowed: keys } }
      : { params: { allowed: offered.map((option) => option.label).join(", ") } }),
  };
}
