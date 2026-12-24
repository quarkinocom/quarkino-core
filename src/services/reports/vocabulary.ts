import { composedDerived } from "../../modules/composed.js";
import { REPORT_CATEGORIES, REPORT_DATASETS } from "./types.js";

/**
 * The two vocabularies a report is declared in, opened to modules (M81
 * T81.19): the dataset its cached answers are retired by, and the category it
 * stands under in the panel's picker.
 *
 * Both were tuples in `types.ts`, so a module's report had to borrow a
 * dataset it does not write (and be retired by somebody else's writes, or
 * never) and stand under a heading that is not its own. A unit now declares
 * its own through `reportDatasets` and `reportCategories`; the kernel
 * contributes the four and the five it always had, under the same names.
 *
 * The kernel's are bare words. A module's is `<unit>.<name>`, which is what
 * lets `defineReport` tell a module's key from a mistyped kernel one before
 * anything is composed: a definition is checked where its file is imported,
 * and the composition then holds it to the keys composed with it.
 */

/** A module's key in either vocabulary: `<unit>.<name>`. */
const MODULE_KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const KERNEL_KEY = /^[a-z][a-z0-9_]*$/;

/** Whether a key has the shape a module's dataset or category is declared in. */
export const isModuleReportKey = (key: unknown): key is `${string}.${string}` =>
  typeof key === "string" && MODULE_KEY.test(key);

/** The unit a key is for: the part before the dot, or the kernel for a bare word. */
export const reportKeyUnit = (key: string): string =>
  key.includes(".") ? key.slice(0, key.indexOf(".")) : "kernel";

/**
 * How a closed period of a dataset can change, which is what caching one
 * indefinitely rests on (M43 T43.1c AC4).
 *
 * - `append_only`: it cannot. Rows are written once, for the moment they are
 *   written at, and never revised, so nothing lands in a past window. The
 *   `reason` is that argument, and it carries an obligation: the first path
 *   that revises a row or backdates one makes the dataset an `epoch` one.
 * - `epoch`: it can, and every writing path that can do it calls
 *   `reportsChanged(organizationId, dataset)`, which retires the organisation's
 *   cached answers for the dataset. `bumpedBy` names those paths, as
 *   `invalidation.ts` enumerates the kernel's: a path missing from the list is
 *   a closed period served stale for as long as its entry lives.
 */
export type ReportDatasetInvalidation =
  | { readonly kind: "append_only"; readonly reason: string }
  | { readonly kind: "epoch"; readonly bumpedBy: readonly string[] };

export interface ReportDatasetDefinition {
  /** The kernel's are bare words; a module's is `<unit>.<name>`. */
  readonly key: string;
  /** The tables the dataset stands for, in a sentence. */
  readonly description: string;
  readonly invalidation: ReportDatasetInvalidation;
}

export interface ReportCategoryDefinition {
  /** The kernel's are bare words; a module's is `<unit>.<name>`. */
  readonly key: string;
  /** The heading in the report picker, in English: what is shown where `labelKey` has no message. */
  readonly label: string;
  /** The heading's message, in the declaring unit's namespace (#20 D14, D-012 G). */
  readonly labelKey?: string;
}

const keyed = (what: string, key: unknown): string => {
  if (typeof key !== "string" || !(KERNEL_KEY.test(key) || MODULE_KEY.test(key))) {
    throw new Error(
      `${what} "${String(key)}": its key is a lower-case word, or \`<unit>.<name>\` for a module's.`,
    );
  }
  return key;
};

export function assertReportDataset(dataset: ReportDatasetDefinition): void {
  const name = `Report dataset "${keyed("Report dataset", dataset?.key)}"`;
  if (typeof dataset.description !== "string" || dataset.description.trim() === "") {
    throw new Error(`${name}: it must say which tables it stands for.`);
  }
  const invalidation = dataset.invalidation;
  if (invalidation?.kind === "append_only") {
    if (typeof invalidation.reason !== "string" || invalidation.reason.trim() === "") {
      throw new Error(
        `${name}: an append-only dataset gives the reason a closed period of it cannot change. ` +
          "A cached answer is kept indefinitely on that argument.",
      );
    }
    return;
  }
  if (invalidation?.kind === "epoch") {
    const paths = invalidation.bumpedBy;
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      paths.some((path) => typeof path !== "string" || path.trim() === "")
    ) {
      throw new Error(
        `${name}: an epoch dataset names the writing paths that call \`reportsChanged\` for it. ` +
          "With none, a closed period would be served stale for as long as its entry lives.",
      );
    }
    return;
  }
  throw new Error(
    `${name}: it must say how a closed period is invalidated, \`append_only\` with the reason ` +
      "or `epoch` with the paths that bump it.",
  );
}

/** Declare a dataset. Frozen, and checked again where the units are composed. */
export function defineReportDataset<const D extends ReportDatasetDefinition>(
  dataset: D,
): Readonly<D> {
  assertReportDataset(dataset);
  return Object.freeze(dataset);
}

export function assertReportCategory(category: ReportCategoryDefinition): void {
  const name = `Report category "${keyed("Report category", category?.key)}"`;
  if (typeof category.label !== "string" || category.label.trim() === "") {
    throw new Error(`${name}: it must have a label, its heading in the report picker.`);
  }
}

/** Declare a category. Frozen, and checked again where the units are composed. */
export function defineReportCategory<const C extends ReportCategoryDefinition>(
  category: C,
): Readonly<C> {
  assertReportCategory(category);
  return Object.freeze(category);
}

/**
 * The kernel's four datasets, under the names `REPORT_DATASETS` gives them and
 * with the argument `types.ts` and `invalidation.ts` make for each. They are
 * the kernel's because a kernel report reads them whichever modules run.
 */
export const KERNEL_REPORT_DATASETS: readonly ReportDatasetDefinition[] = Object.freeze([
  defineReportDataset({
    key: "orders",
    description: "Orders, their money, their payment date, refunds and cancellations.",
    invalidation: { kind: "epoch", bumpedBy: ["createOrder", "updateOrder"] },
  }),
  defineReportDataset({
    key: "inventory",
    description: "Stock movements, reservations and the waitlist.",
    invalidation: {
      kind: "epoch",
      bumpedBy: ["recordMovement", "the reservation transitions", "a waitlist join"],
    },
  }),
  defineReportDataset({
    key: "notifications",
    description: "Notification attempts and the cost each was charged at send.",
    invalidation: {
      kind: "append_only",
      reason:
        "An attempt is written once, with the cost the provider charged at send, and never " +
        "revised, so nothing lands in a past window.",
    },
  }),
  defineReportDataset({
    key: "prices",
    description: "Price bars, one per civil day a price was observed on.",
    invalidation: {
      kind: "append_only",
      reason:
        "A bar is only ever written for the day it is observed on, so a past window cannot " +
        "acquire one; today's series is kept fresh by a short open-period lifetime.",
    },
  }),
]);

const LABELS: Readonly<Record<(typeof REPORT_CATEGORIES)[number], string>> = {
  commerce: "Commerce",
  catalog: "Catalogue",
  people: "People",
  tax: "Tax",
  operations: "Operations",
};

/** The kernel's five categories, in the order the picker always listed them. */
export const KERNEL_REPORT_CATEGORIES: readonly ReportCategoryDefinition[] = Object.freeze(
  REPORT_CATEGORIES.map((key) =>
    defineReportCategory({ key, label: LABELS[key], labelKey: `kernel_report.category.${key}` }),
  ),
);

function byKey<T extends { readonly key: string }>(
  what: string,
  check: (entry: T) => void,
): (entries: readonly T[]) => ReadonlyMap<string, T> {
  return (entries) => {
    const map = new Map<string, T>();
    for (const entry of entries) {
      check(entry);
      if (map.has(entry.key)) throw new Error(`Two report ${what} are keyed "${entry.key}".`);
      map.set(entry.key, entry);
    }
    return map;
  };
}

const DATASETS = composedDerived<
  ReportDatasetDefinition,
  ReadonlyMap<string, ReportDatasetDefinition>
>("reportDatasets", KERNEL_REPORT_DATASETS, byKey("datasets", assertReportDataset));

const CATEGORIES = composedDerived<
  ReportCategoryDefinition,
  ReadonlyMap<string, ReportCategoryDefinition>
>("reportCategories", KERNEL_REPORT_CATEGORIES, byKey("categories", assertReportCategory));

/** The dataset declared here under this key: the kernel's where nothing is composed. */
export function reportDataset(key: string): ReportDatasetDefinition | undefined {
  return DATASETS().get(key);
}

/** Every dataset declared here, the kernel's first and in its order. */
export function reportDatasets(): readonly ReportDatasetDefinition[] {
  return [...DATASETS().values()];
}

/** Every category declared here, the kernel's first and in its order. */
export function reportCategories(): readonly ReportCategoryDefinition[] {
  return [...CATEGORIES().values()];
}

/**
 * Where a category stands in the picker: the kernel's in their order, a
 * module's after them in composition order, and one nobody declared here last.
 */
export function reportCategoryRank(key: string): number {
  const categories = CATEGORIES();
  let ranks = RANKS.get(categories);
  if (!ranks) {
    ranks = new Map([...categories.keys()].map((each, index) => [each, index] as const));
    RANKS.set(categories, ranks);
  }
  return ranks.get(key) ?? ranks.size;
}

const RANKS = new WeakMap<ReadonlyMap<string, unknown>, ReadonlyMap<string, number>>();

/** Whether `REPORT_DATASETS` names this key: the kernel's, known before anything is composed. */
export const isKernelReportDataset = (key: unknown): boolean =>
  (REPORT_DATASETS as readonly unknown[]).includes(key);

/** Whether `REPORT_CATEGORIES` names this key. */
export const isKernelReportCategory = (key: unknown): boolean =>
  (REPORT_CATEGORIES as readonly unknown[]).includes(key);
