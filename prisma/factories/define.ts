import { faker } from "@faker-js/faker";
import { NEUTRAL_ORDER_PREFIX } from "../../src/services/settings/site-identity.js";

/**
 * The factory contract behind `npm run dummy` (M30 T30.4).
 *
 * Volume data lives here rather than in a recipe or the reference data on
 * purpose. Those are what a fresh deployment installs, so they must stay small,
 * fast and meaningful. Inflating them to get realistic query plans would make
 * every new instance slower and stranger for no benefit to the instance's owner
 * (`docs/data-lifecycle.md`).
 *
 * Two properties matter more than convenience:
 *
 * **Determinism.** The same `--seed` produces byte-identical data, so two perf
 * runs are comparable. A benchmark against randomly different datasets measures
 * the dataset, not the change.
 *
 * **Tagging.** Every generated row is marked, so `--clean` can remove exactly
 * what the generator made and nothing else. A `--clean` that deletes real data
 * would be the worst outcome in this milestone, so the tag is not optional and
 * not inferred.
 */

/** Marks a generated row. Present in emails, slugs, keys and JSON payloads. */
export const DUMMY_TAG = "dummy";

/** `dummy-<n>@dummy.test` — recognisable, and impossible to confuse with a real address. */
export const dummyEmail = (sequence: number): string => `${DUMMY_TAG}-${sequence}@dummy.test`;

/**
 * What a generated order's number starts with, and the ONE place it is decided.
 *
 * The factory writes it and `--clean` deletes by it. Until M69 the two were
 * separate literals: the de-brand (#121) moved the factory to the neutral prefix
 * and left the cleanup reading the client's, so `--clean` had matched no
 * generated order since — and its test, comparing the plan with a copy of its
 * own literal, could not tell.
 */
export const DUMMY_ORDER_PREFIX = `${NEUTRAL_ORDER_PREFIX}-DUMMY-`;

/** `ORD-DUMMY-0000042` — the order factory's number for the n-th generated order. */
export const dummyOrderNumber = (sequence: number): string =>
  `${DUMMY_ORDER_PREFIX}${String(sequence).padStart(7, "0")}`;

/** The JSON marker written into `data`-style columns so a row can be identified. */
export const dummyMarker = (): Record<string, boolean> => ({ __dummy: true });

/**
 * Reset the shared generator to a known point. Called once per run, so a run is
 * reproducible end to end rather than per factory.
 */
export function seedRandom(seed: number): void {
  faker.seed(seed);
  faker.setDefaultRefDate("2026-01-01T00:00:00.000Z");
}

/** The generators a factory may use. Passing them in keeps `build` easy to test. */
export interface FactoryContext {
  /** 0-based index of the row within this run — use it for anything that must be unique. */
  sequence: number;
  /** Seeded faker. Locale-aware: `fa` produces real RTL text, not ASCII filler. */
  faker: typeof faker;
  /** The locale this row is being generated for. */
  locale: "en" | "fa";
  /** Ids of already-generated dependencies, keyed by model. */
  refs: Record<string, string[]>;
}

export interface FactoryDefinition<TRow> {
  /** Prisma model name, and the `--model` value on the CLI. */
  model: string;
  /**
   * Models whose rows must exist before this one can be built.
   *
   * A need with its own factory is ordered ahead of this model and generated.
   * A need WITHOUT one is structural configuration — content types, currencies,
   * workflow states — which exists in every database and is never generated at
   * volume. Those are looked up at run time instead, and the runner fails with a
   * clear message if the table is empty.
   */
  needs?: string[];
  /** Build one row. Pure: no database access, no I/O. */
  build(context: FactoryContext): TRow;
  /** Rows per chunk. Lower it for wide rows to keep memory bounded. */
  chunkSize?: number;
}

export type AnyFactory = FactoryDefinition<Record<string, unknown>>;

export function defineFactory<TRow extends Record<string, unknown>>(
  definition: FactoryDefinition<TRow>,
): FactoryDefinition<TRow> {
  return { chunkSize: 5_000, ...definition };
}

/**
 * Order factories so a model's dependencies are generated before it. Throws on a
 * cycle rather than looping, and names the models involved — a cycle is a bug in
 * the declarations, not something to route around.
 */
export function resolveOrder(models: string[], registry: Map<string, AnyFactory>): string[] {
  const ordered: string[] = [];
  const state = new Map<string, "visiting" | "done">();

  const visit = (model: string, trail: string[]): void => {
    if (state.get(model) === "done") return;
    if (state.get(model) === "visiting") {
      throw new Error(`Factory dependency cycle: ${[...trail, model].join(" → ")}`);
    }
    const factory = registry.get(model);
    // A need with no factory is structural configuration, not volume data: it is
    // resolved by looking up existing rows, so it takes no place in the order.
    if (!factory) {
      if (trail.length) return;
      throw new Error(`No factory for model "${model}"`);
    }
    state.set(model, "visiting");
    for (const need of factory.needs ?? []) visit(need, [...trail, model]);
    state.set(model, "done");
    ordered.push(model);
  };

  for (const model of models) visit(model, []);
  return ordered;
}

/** Split a count into chunk sizes, so a large run never holds every row at once. */
export function chunksOf(total: number, size: number): number[] {
  const chunks: number[] = [];
  for (let remaining = total; remaining > 0; remaining -= size) {
    chunks.push(Math.min(size, remaining));
  }
  return chunks;
}

/**
 * A realistic length distribution: most values short, a long tail of long ones.
 * Uniform lengths make every query plan look alike and hide the cost of the rows
 * that actually hurt in production.
 */
export function tailedLength(context: FactoryContext, short: number, long: number): number {
  return context.faker.datatype.boolean({ probability: 0.85 })
    ? context.faker.number.int({ min: short, max: short * 2 })
    : context.faker.number.int({ min: long, max: long * 3 });
}
