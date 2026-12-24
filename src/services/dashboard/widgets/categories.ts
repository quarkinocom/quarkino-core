import { composedDerived } from "../../../modules/composed.js";
import { WIDGET_CATEGORIES } from "./types.js";

/**
 * The headings of the "add widget" picker, opened to modules (M81 T81.19).
 *
 * The list was a tuple in `types.ts`, so a module's tile had to stand under a
 * heading that is not its own. A unit now declares a category through
 * `widgetCategories`; the kernel contributes the fifteen it always had, under
 * the same names and in the same order.
 *
 * The kernel's are bare words. A module's is `<unit>.<name>`, which is what
 * lets `defineDashboardWidget` tell a module's key from a mistyped kernel one
 * where the widget's file is imported; the composition then holds the widget
 * to the categories composed with it.
 */
export interface WidgetCategoryDefinition {
  /** The kernel's are bare words; a module's is `<unit>.<name>`. */
  readonly key: string;
  /** The heading, in English: what is shown where `labelKey` has no message. */
  readonly label: string;
  /** The heading's message, in the declaring unit's namespace (#20 D14, D-012 G). */
  readonly labelKey?: string;
}

const MODULE_KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
/** A message key: a namespace, a dot, and the rest (`dashboard_widget.category.users`). */
const MESSAGE_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const KERNEL_KEY = /^[a-z][a-z0-9_]*$/;

/** Whether a key has the shape a module's category is declared in. */
export const isModuleWidgetCategory = (key: unknown): key is `${string}.${string}` =>
  typeof key === "string" && MODULE_KEY.test(key);

/** Whether `WIDGET_CATEGORIES` names this key: the kernel's, known before anything is composed. */
export const isKernelWidgetCategory = (key: unknown): boolean =>
  (WIDGET_CATEGORIES as readonly unknown[]).includes(key);

/** The unit a key is for: the part before the dot, or the kernel for a bare word. */
export const widgetCategoryUnit = (key: string): string =>
  key.includes(".") ? key.slice(0, key.indexOf(".")) : "kernel";

export function assertWidgetCategory(category: WidgetCategoryDefinition): void {
  const key = category?.key;
  if (typeof key !== "string" || !(KERNEL_KEY.test(key) || MODULE_KEY.test(key))) {
    throw new Error(
      `Widget category "${String(key)}": its key is a lower-case word, or \`<unit>.<name>\` ` +
        "for a module's.",
    );
  }
  if (typeof category.label !== "string" || category.label.trim() === "") {
    throw new Error(`Widget category "${key}": it must have a label, its heading in the picker.`);
  }
  if (category.labelKey !== undefined && !MESSAGE_KEY.test(category.labelKey)) {
    throw new Error(
      `Widget category "${key}": its label key must be dotted: "${category.labelKey}".`,
    );
  }
}

/** Declare a category. Frozen, and checked again where the units are composed. */
export function defineWidgetCategory<const C extends WidgetCategoryDefinition>(
  category: C,
): Readonly<C> {
  assertWidgetCategory(category);
  return Object.freeze(category);
}

const LABELS: Readonly<Record<(typeof WIDGET_CATEGORIES)[number], string>> = {
  users: "Users",
  security: "Security",
  sales: "Sales",
  leads: "Leads",
  content: "Content",
  system: "System",
  activity: "Activity",
  media: "Media",
  coupons: "Coupons",
  newsletter: "Newsletter",
  taxonomy: "Taxonomy",
  shipping: "Shipping",
  specs: "Specifications",
  cases: "Cases",
  ugc: "Comments and reviews",
};

/** The kernel's fifteen, in the order the catalogue always answered in. */
export const KERNEL_WIDGET_CATEGORIES: readonly WidgetCategoryDefinition[] = Object.freeze(
  WIDGET_CATEGORIES.map((key) =>
    defineWidgetCategory({ key, label: LABELS[key], labelKey: `dashboard_widget.category.${key}` }),
  ),
);

const CATEGORIES = composedDerived<
  WidgetCategoryDefinition,
  ReadonlyMap<string, WidgetCategoryDefinition>
>("widgetCategories", KERNEL_WIDGET_CATEGORIES, (categories) => {
  const map = new Map<string, WidgetCategoryDefinition>();
  for (const category of categories) {
    assertWidgetCategory(category);
    if (map.has(category.key)) {
      throw new Error(`Two widget categories are keyed "${category.key}".`);
    }
    map.set(category.key, category);
  }
  return map;
});

/** Every category declared here, the kernel's first and in its order. */
export function widgetCategories(): readonly WidgetCategoryDefinition[] {
  return [...CATEGORIES().values()];
}

const RANKS = new WeakMap<ReadonlyMap<string, unknown>, ReadonlyMap<string, number>>();

/**
 * Where a category stands in the catalogue: the kernel's in their order, a
 * module's after them in composition order, and one nobody declared here last.
 */
export function widgetCategoryRank(key: string): number {
  const categories = CATEGORIES();
  let ranks = RANKS.get(categories);
  if (!ranks) {
    ranks = new Map([...categories.keys()].map((each, index) => [each, index] as const));
    RANKS.set(categories, ranks);
  }
  return ranks.get(key) ?? ranks.size;
}
