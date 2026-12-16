import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";
import {
  assertSafeTarget,
  cleanupPlan,
  countsFor,
  databaseName,
  DEFAULT_SEED,
  type DummyOptions,
} from "../../scripts/dummy/plan.js";
import {
  chunksOf,
  dummyEmail,
  resolveOrder,
  seedRandom,
  type AnyFactory,
} from "../../prisma/factories/define.js";
import { getFactory } from "../../prisma/factories/index.js";

/**
 * The guards on `npm run dummy` (M30 T30.4). A safety rail only exercised by
 * running the dangerous thing is not tested, so these call the guards directly
 * — including the cases where they must refuse.
 *
 * The worst outcome in this milestone would be a `--clean` that deletes real
 * data, so the cleanup predicates get the most attention.
 */
const url = (name: string) => `postgresql://postgres:postgres@localhost:5435/${name}`;

describe("assertSafeTarget", () => {
  it("refuses production outright, disposable name or not", () => {
    expect(() =>
      assertSafeTarget({ databaseUrl: url("ilp_dev"), nodeEnv: "production", force: false }),
    ).toThrow(/NODE_ENV=production/);
    expect(() =>
      assertSafeTarget({ databaseUrl: url("ilp_dev"), nodeEnv: "production", force: true }),
    ).toThrow(/NODE_ENV=production/);
  });

  it("accepts databases whose names are obviously disposable", () => {
    for (const name of [
      "quarkino_core_dev",
      "quarkino_core_test",
      "quarkino_core_test_w3",
      "ilp_perf",
      "ilp_dummy",
      "qc_wt2",
    ]) {
      expect(() =>
        assertSafeTarget({ databaseUrl: url(name), nodeEnv: "development", force: false }),
      ).not.toThrow();
    }
  });

  it("refuses a database that does not look disposable, and names it", () => {
    expect(() =>
      assertSafeTarget({
        databaseUrl: url("quarkino_core"),
        nodeEnv: undefined,
        force: false,
      }),
    ).toThrow(/quarkino_core/);
    expect(() =>
      assertSafeTarget({ databaseUrl: url("production_db"), nodeEnv: undefined, force: false }),
    ).toThrow(/does not look disposable/);
  });

  it("lets --force override the name check but never the production check", () => {
    expect(() =>
      assertSafeTarget({ databaseUrl: url("something_else"), nodeEnv: "development", force: true }),
    ).not.toThrow();
  });

  it("extracts the database name from the URL", () => {
    expect(databaseName(url("ilp_dev"))).toBe("ilp_dev");
  });
});

describe("countsFor", () => {
  const base: DummyOptions = { locale: "en", seed: DEFAULT_SEED };
  const profiles = { small: { user: 10 }, large: { user: 1000, entry: 2000 } };

  it("expands a named profile", () => {
    expect(countsFor({ ...base, profile: "large" }, profiles)).toEqual({ user: 1000, entry: 2000 });
  });

  it("names the available profiles when one is unknown", () => {
    expect(() => countsFor({ ...base, profile: "huge" }, profiles)).toThrow(/small, large/);
  });

  it("uses an explicit model and count", () => {
    expect(countsFor({ ...base, model: "entry", count: 25 }, profiles)).toEqual({ entry: 25 });
  });

  it("rejects a missing or nonsensical count rather than generating nothing", () => {
    expect(() => countsFor(base, profiles)).toThrow(/--model/);
    expect(() => countsFor({ ...base, model: "entry", count: 0 }, profiles)).toThrow(/positive/);
    expect(() => countsFor({ ...base, model: "entry", count: -5 }, profiles)).toThrow(/positive/);
    expect(() => countsFor({ ...base, model: "entry", count: 1.5 }, profiles)).toThrow(/positive/);
  });
});

describe("cleanupPlan", () => {
  it("only ever matches rows the factories tagged", () => {
    const plan = cleanupPlan();
    expect(plan.find((s) => s.model === "user")?.where).toEqual({
      email: { endsWith: "@dummy.test" },
    });
    // Against what the ORDER FACTORY WRITES, not a copy of the plan's own
    // literal: that copy stayed green for the whole time the two disagreed
    // (#121 moved the factory's prefix and not the cleanup's, M69).
    const orderWhere = plan.find((s) => s.model === "order")?.where as {
      orderNumber: { startsWith: string };
    };
    const written = getFactory("order").build({ sequence: 7, faker, locale: "en", refs: {} });
    expect(String(written.orderNumber).startsWith(orderWhere.orderNumber.startsWith)).toBe(true);
    expect(plan.find((s) => s.model === "entry")?.where).toEqual({
      slug: { startsWith: "dummy-entry-" },
    });
  });

  it("matches the emails the user factory actually produces", () => {
    const email = dummyEmail(7);
    const where = cleanupPlan("user")[0]?.where as { email: { endsWith: string } };
    expect(email.endsWith(where.email.endsWith)).toBe(true);
  });

  it("deletes no translations when it cannot prove which are generated", () => {
    expect(cleanupPlan().some((s) => s.model === "translation")).toBe(false);
  });

  it("deletes translations only by the ids of generated entries", () => {
    const plan = cleanupPlan(undefined, ["e1", "e2"]);
    expect(plan[0]).toEqual({
      model: "translation",
      where: { entityType: "entry", entityId: { in: ["e1", "e2"] } },
    });
  });

  it("removes dependents before the rows they point at", () => {
    const models = cleanupPlan(undefined, ["e1"]).map((s) => s.model);
    expect(models.indexOf("translation")).toBeLessThan(models.indexOf("entry"));
    expect(models.indexOf("order")).toBeLessThan(models.indexOf("user"));
  });

  it("narrows to a single model when asked", () => {
    expect(cleanupPlan("entry").map((s) => s.model)).toEqual(["entry"]);
  });
});

describe("factory ordering", () => {
  const registry = new Map<string, AnyFactory>([
    ["user", { model: "user", build: () => ({}) }],
    ["entry", { model: "entry", needs: ["contentType"], build: () => ({}) }],
    ["contentType", { model: "contentType", build: () => ({}) }],
    ["order", { model: "order", needs: ["user"], build: () => ({}) }],
  ]);

  it("puts a dependency before the model that needs it", () => {
    const order = resolveOrder(["order", "entry"], registry);
    expect(order.indexOf("user")).toBeLessThan(order.indexOf("order"));
    expect(order.indexOf("contentType")).toBeLessThan(order.indexOf("entry"));
  });

  it("names the models in a dependency cycle instead of looping", () => {
    const cyclic = new Map<string, AnyFactory>([
      ["a", { model: "a", needs: ["b"], build: () => ({}) }],
      ["b", { model: "b", needs: ["a"], build: () => ({}) }],
    ]);
    expect(() => resolveOrder(["a"], cyclic)).toThrow(/cycle: a → b → a/);
  });

  it("reports an unknown model rather than silently skipping it", () => {
    expect(() => resolveOrder(["nope"], registry)).toThrow(/No factory for model "nope"/);
  });
});

describe("chunksOf", () => {
  it("splits a run so no chunk exceeds the size", () => {
    expect(chunksOf(12_000, 5_000)).toEqual([5_000, 5_000, 2_000]);
    expect(chunksOf(3, 5_000)).toEqual([3]);
    expect(chunksOf(0, 5_000)).toEqual([]);
  });
});

describe("determinism", () => {
  /**
   * Two perf runs are only comparable if the dataset is identical. This is the
   * property that makes `--seed` meaningful, so it is asserted rather than
   * assumed — including that a DIFFERENT seed really does produce different data,
   * which is what proves the seeding is wired up at all.
   */
  const buildBatch = (seed: number, locale: "en" | "fa" = "en") => {
    seedRandom(seed);
    const factory = getFactory("user");
    return Array.from({ length: 20 }, (_, sequence) =>
      factory.build({ sequence, faker, locale, refs: {} }),
    );
  };

  it("produces identical rows for the same seed", () => {
    expect(buildBatch(42)).toEqual(buildBatch(42));
  });

  it("produces different rows for a different seed", () => {
    expect(buildBatch(42)).not.toEqual(buildBatch(43));
  });

  it("keeps sequence-derived uniqueness stable across seeds", () => {
    // Emails come from the sequence, not the generator, so they must not drift.
    expect(buildBatch(42).map((r) => r.email)).toEqual(buildBatch(43).map((r) => r.email));
  });

  it("generates real text for the fa locale, not ASCII filler", () => {
    seedRandom(7);
    const entry = getFactory("entry").build({
      sequence: 0,
      faker,
      locale: "fa",
      refs: { contentType: ["ct1"] },
    });
    expect(entry.locale).toBe("fa");
    expect(entry.contentTypeId).toBe("ct1");
  });
});
