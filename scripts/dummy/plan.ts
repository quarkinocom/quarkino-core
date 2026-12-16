import { DUMMY_ORDER_PREFIX, DUMMY_TAG } from "../../prisma/factories/define.js";

/**
 * The decisions `npm run dummy` makes before it touches a database (M30 T30.4):
 * whether this target may be written to at all, how many rows of what, and
 * exactly which rows a `--clean` may remove.
 *
 * Kept pure and separate from the runner so the guards can be unit-tested by
 * calling them — a safety rail that is only exercised by running the dangerous
 * thing is not tested.
 */

export const DEFAULT_SEED = 42;

export interface DummyOptions {
  model?: string;
  count?: number;
  profile?: string;
  locale: "en" | "fa";
  seed: number;
}

/**
 * Databases this tool may write to. A generator that can be pointed at anything
 * is one typo away from filling a customer's database with `dummy-1@dummy.test`.
 */
// `_demo` joined the list with M62b T62.6: a demo box is disposable by
// definition, and a demo seeder that could not name its own database would
// have people reaching for --force, which is the argument this rule exists to
// make unnecessary.
const DISPOSABLE_NAME = /(_dev|_test|_perf|_dummy|_demo)(_w\d+)?$|^qc_wt\d+/;

export interface TargetCheck {
  databaseUrl: string;
  nodeEnv?: string;
  force: boolean;
}

/**
 * Refuse anything that is not obviously disposable. Throws — the caller is
 * expected to let it propagate, before a client is opened.
 */
export function assertSafeTarget({ databaseUrl, nodeEnv, force }: TargetCheck): void {
  if (nodeEnv === "production") {
    throw new Error("Refusing to generate dummy data with NODE_ENV=production.");
  }
  const name = databaseName(databaseUrl);
  if (!DISPOSABLE_NAME.test(name) && !force) {
    throw new Error(
      `Refusing to write dummy data to database "${name}": the name does not look disposable ` +
        `(expected a *_dev, *_test, *_perf, *_dummy or qc_wt* database). ` +
        `Pass --force if you are certain.`,
    );
  }
}

export function databaseName(databaseUrl: string): string {
  return new URL(databaseUrl).pathname.replace(/^\//, "");
}

/** Resolve `--model/--count` or `--profile` into a per-model row count. */
export function countsFor(
  options: DummyOptions,
  profiles: Record<string, Record<string, number>>,
): Record<string, number> {
  if (options.profile) {
    const profile = profiles[options.profile];
    if (!profile) {
      throw new Error(
        `Unknown profile "${options.profile}". Available: ${Object.keys(profiles).join(", ")}`,
      );
    }
    return { ...profile };
  }
  if (!options.model) throw new Error("Pass --model <name> --count <n>, or --profile <name>.");
  const count = options.count ?? 0;
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error(`--count must be a positive integer (got ${String(options.count)}).`);
  }
  return { [options.model]: count };
}

export interface CleanupStep {
  model: string;
  where: Record<string, unknown>;
}

/**
 * What `--clean` deletes, and nothing else. Each predicate matches the marker
 * the corresponding factory writes, so a row the generator did not create
 * cannot be selected — the reason the factories tag rows in the first place.
 *
 * Ordered dependents-first so foreign keys never block a delete.
 */
export function cleanupPlan(model?: string, dummyEntryIds: string[] = []): CleanupStep[] {
  const steps: CleanupStep[] = [];

  // Translations carry no tag of their own — they are identified by the entry
  // they describe, so the runner looks those ids up first and passes them in.
  // Without ids there is nothing provably-dummy to delete, so nothing is.
  if (dummyEntryIds.length) {
    steps.push({
      model: "translation",
      where: { entityType: "entry", entityId: { in: dummyEntryIds } },
    });
  }
  steps.push(
    { model: "order", where: { orderNumber: { startsWith: DUMMY_ORDER_PREFIX } } },
    { model: "entry", where: { slug: { startsWith: `${DUMMY_TAG}-entry-` } } },
    { model: "user", where: { email: { endsWith: "@dummy.test" } } },
  );

  return model ? steps.filter((step) => step.model === model) : steps;
}

/** The predicate that identifies generated entries, shared by cleanup and lookup. */
export const dummyEntryWhere = { slug: { startsWith: `${DUMMY_TAG}-entry-` } };

// ---------------------------------------------------------------------------
// The DEMO instance (M62b T62.6) — its guards, kept here for the reason the
// others are: a safety rail only exercised by running the dangerous thing is
// not tested.
// ---------------------------------------------------------------------------

/**
 * The environment variable that says "this is a demo box".
 *
 * A second, deliberate switch on top of the disposable-name and NODE_ENV
 * checks the volume generator already has. The demo seeder writes an admin
 * account with a known-shaped login and fills the instance with invented
 * customers and orders; the disposable-name rule alone would let it run against
 * a developer's own database on a typo, and a database called `qc_dev` is
 * disposable in the sense that nobody would cry, which is not the same as
 * "please overwrite this".
 */
export const DEMO_ENV_FLAG = "ALLOW_DEMO_SEED";

/**
 * Whether an address is unroutable BY STANDARD (AC4). It moved to
 * `src/recipes/guard.ts` (M71 T71.8), where the demo recipes check it too;
 * re-exported here for the generator and its tests.
 */
export { isReservedEmail } from "../../src/recipes/guard.js";

export interface DemoTargetCheck extends TargetCheck {
  /** The raw `ALLOW_DEMO_SEED` value, as read from the environment. */
  demoFlag?: string;
}

/**
 * Everything the demo seeder checks BEFORE it opens a client (AC2, half one).
 *
 * The ordinary target check first — production, disposable name — and then the
 * flag, which `--force` does NOT satisfy. That is the point of a second switch:
 * `--force` exists to let somebody override the name heuristic on a database
 * they know about, and if it also waived the demo flag there would again be one
 * argument between a real database and an invented shop.
 */
export function assertDemoTarget({ databaseUrl, nodeEnv, force, demoFlag }: DemoTargetCheck): void {
  assertSafeTarget({ databaseUrl, nodeEnv, force });
  if (demoFlag !== "1" && demoFlag !== "true") {
    throw new Error(
      `Refusing to seed a demo instance: ${DEMO_ENV_FLAG} is not set. ` +
        `A demo seeder writes invented customers, orders and an admin login, so it runs only ` +
        `where somebody has said out loud that this box is a demo. --force does not cover it.`,
    );
  }
}

/** What the demo counts as "somebody is already using this database". */
export interface InstanceOccupancy {
  orders: number;
  /** Entries the volume generator did NOT create. */
  authoredEntries: number;
  /** Users whose address is not on a reserved domain — i.e. possibly real people. */
  realUsers: number;
}

/**
 * Refuse a database that already holds real data (AC2, half two).
 *
 * The demo composes the ordinary install, so it expects to start from nothing.
 * The three counts are the ones that distinguish "freshly migrated" from
 * "somebody's shop": an order, an authored entry, or an account belonging to a
 * person who could be emailed. Reference and configuration rows are ignored on
 * purpose — a database that has only been seeded is still empty of anybody's
 * work, and refusing there would make the guard something people route around.
 */
export function assertEmptyForDemo(occupancy: InstanceOccupancy): void {
  const found = Object.entries(occupancy)
    .filter(([, count]) => count > 0)
    .map(([what, count]) => `${count} ${what}`);
  if (found.length === 0) return;
  throw new Error(
    `Refusing to seed a demo instance into a database that is already in use: ` +
      `found ${found.join(", ")}. A demo seeder is a data-loss tool pointed at somebody's shop. ` +
      `Start from an empty database, or drop this one first.`,
  );
}
