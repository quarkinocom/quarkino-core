/**
 * A recipe's own words in several languages (#305).
 *
 * Where a kind's schema says `$defs/text`, a recipe may give a plain string, the
 * same in every language, or `{ "en": "Standard delivery", "fa": "ارسال عادی" }`.
 * `en` is required. Before a step is planned, every such object is replaced by
 * the text of the instance's default language, falling back to `en`, so a kind
 * reads a string as it always did. The whole map is kept beside the step, by
 * the JSON pointer of its field, for a kind whose record holds translations.
 *
 * The walk follows the kind's schema rather than the data's shape: a free-form
 * object (a menu item's `config`) that happens to look like `{ en, fa }` is the
 * kind's data, not a recipe's words, and is left alone.
 */

/** A text in several languages, `en` among them. */
export type LocalizedText = Readonly<Record<string, string>>;

/** The languages a recipe is applied in: the instance's default and every enabled one. */
export interface RecipeLanguages {
  readonly default: string;
  readonly enabled: readonly string[];
}

/** The ref a kind's schema uses for a recipe's own words. */
export const TEXT_REF = "#/$defs/text";

/** The words of `text` in `locale`, or in English where it has none. */
export function textIn(text: LocalizedText, locale: string): string {
  return text[locale] ?? text.en!;
}

export function isLocalizedText(value: unknown): value is LocalizedText {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    typeof (value as Record<string, unknown>).en === "string" &&
    entries.every(([, words]) => typeof words === "string")
  );
}

type SchemaNode = Readonly<Record<string, unknown>>;
type Defs = Readonly<Record<string, SchemaNode>>;

function deref(node: SchemaNode, defs: Defs, seen: ReadonlySet<string>): SchemaNode | null {
  const ref = node.$ref;
  if (typeof ref !== "string") return node;
  if (seen.has(ref) || !ref.startsWith("#/$defs/")) return null;
  return defs[ref.slice("#/$defs/".length)] ?? null;
}

/**
 * The step's data with every localized text as `locale`'s words, and the maps
 * those words came from, by the JSON pointer of their field.
 */
export function localizeStepData(
  data: unknown,
  schema: SchemaNode | undefined,
  defs: Defs,
  locale: string,
): { data: unknown; texts: Record<string, LocalizedText> } {
  const texts: Record<string, LocalizedText> = {};

  const walk = (
    value: unknown,
    node: SchemaNode | undefined,
    path: string,
    seen: Set<string>,
  ): unknown => {
    if (!node) return value;
    if (node.$ref === TEXT_REF) {
      if (!isLocalizedText(value)) return value;
      texts[path] = value;
      return textIn(value, locale);
    }
    const ref = typeof node.$ref === "string" ? node.$ref : null;
    const resolved = deref(node, defs, seen);
    if (!resolved) return value;
    const inner = ref ? new Set([...seen, ref]) : seen;
    if (resolved !== node) return walk(value, resolved, path, inner);

    for (const branch of [
      ...((node.anyOf as SchemaNode[]) ?? []),
      ...((node.oneOf as SchemaNode[]) ?? []),
    ]) {
      const walked = walk(value, branch, path, inner);
      if (walked !== value) return walked;
    }
    // An object or an array comes back as itself unless a text inside it moved,
    // so a branch above that changed nothing is told from one that did.
    if (Array.isArray(value)) {
      const items = node.items as SchemaNode | undefined;
      if (!items) return value;
      // A step down the data starts a new chain of refs: a menu item's children
      // are menu items, and the recursion ends with the data.
      const walked = value.map((item, i) => walk(item, items, `${path}/${i}`, new Set()));
      return walked.some((item, i) => item !== value[i]) ? walked : value;
    }
    if (value !== null && typeof value === "object") {
      const properties = node.properties as Record<string, SchemaNode> | undefined;
      if (!properties) return value;
      const entries = Object.entries(value);
      const walked = entries.map(
        ([key, field]) => [key, walk(field, properties[key], `${path}/${key}`, new Set())] as const,
      );
      return walked.some(([, field], i) => field !== entries[i]![1])
        ? Object.fromEntries(walked)
        : value;
    }
    return value;
  };

  return { data: walk(data, schema, "", new Set()), texts };
}
