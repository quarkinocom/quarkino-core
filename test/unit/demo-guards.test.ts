import { describe, expect, it } from "vitest";
import {
  assertDemoTarget,
  assertEmptyForDemo,
  assertSafeTarget,
  DEMO_ENV_FLAG,
  isReservedEmail,
} from "../../scripts/dummy/plan.js";

/**
 * The demo seeder's guards (M62b T62.6 AC2, AC4).
 *
 * These are the whole risk of the task: everything else in it is convenience,
 * and a demo seeder that can run against a real database is a data-loss tool
 * rather than a demo. They are pure functions for exactly this reason — a
 * safety rail only exercised by running the dangerous thing is not tested.
 */

const DEMO_DB = "postgresql://postgres:postgres@localhost:5435/qc_demo";
const REAL_DB = "postgresql://postgres:postgres@db.example.com:5432/shop_live";

const EMPTY = { orders: 0, authoredEntries: 0, realUsers: 0 };

describe("the demo seeder refuses the wrong database (AC2)", () => {
  it("runs when both switches say so", () => {
    expect(() =>
      assertDemoTarget({
        databaseUrl: DEMO_DB,
        nodeEnv: "development",
        force: false,
        demoFlag: "1",
      }),
    ).not.toThrow();
  });

  it("refuses NODE_ENV=production, flag or no flag", () => {
    expect(() =>
      assertDemoTarget({ databaseUrl: DEMO_DB, nodeEnv: "production", force: true, demoFlag: "1" }),
    ).toThrow(/production/);
  });

  it("refuses a database whose name does not look disposable", () => {
    expect(() =>
      assertDemoTarget({
        databaseUrl: REAL_DB,
        nodeEnv: "development",
        force: false,
        demoFlag: "1",
      }),
    ).toThrow(/does not look disposable/);
  });

  it("🔒 refuses without the environment flag, and --force does NOT waive it", () => {
    // The point of a second switch. `--force` exists to override the NAME
    // heuristic on a database somebody knows about; if it also waived this,
    // there would again be one argument between a real database and an
    // invented shop.
    expect(() =>
      assertDemoTarget({ databaseUrl: DEMO_DB, nodeEnv: "development", force: true }),
    ).toThrow(new RegExp(DEMO_ENV_FLAG));
    expect(() =>
      assertDemoTarget({
        databaseUrl: REAL_DB,
        nodeEnv: "development",
        force: true,
        demoFlag: undefined,
      }),
    ).toThrow();
  });

  it("accepts only an explicit truthy flag", () => {
    for (const flag of ["1", "true"]) {
      expect(() =>
        assertDemoTarget({ databaseUrl: DEMO_DB, nodeEnv: "test", force: false, demoFlag: flag }),
      ).not.toThrow();
    }
    for (const flag of ["", "0", "false", "yes", "no", "TRUE "]) {
      expect(
        () =>
          assertDemoTarget({ databaseUrl: DEMO_DB, nodeEnv: "test", force: false, demoFlag: flag }),
        flag,
      ).toThrow();
    }
  });

  it("is strictly stricter than the volume generator's own check", () => {
    // Anything `assertSafeTarget` refuses, the demo refuses too — asserted
    // rather than assumed, because the demo composes it rather than repeating
    // its rules and a future edit could reorder that.
    const cases = [
      { databaseUrl: REAL_DB, nodeEnv: "development", force: false },
      { databaseUrl: DEMO_DB, nodeEnv: "production", force: true },
    ];
    for (const target of cases) {
      expect(() => assertSafeTarget(target)).toThrow();
      expect(() => assertDemoTarget({ ...target, demoFlag: "1" })).toThrow();
    }
  });
});

describe("the demo seeder refuses a database in use (AC2)", () => {
  it("accepts an empty instance", () => {
    expect(() => assertEmptyForDemo(EMPTY)).not.toThrow();
  });

  it("refuses on an order, an authored entry, or a real person", () => {
    expect(() => assertEmptyForDemo({ ...EMPTY, orders: 1 })).toThrow(/1 orders/);
    expect(() => assertEmptyForDemo({ ...EMPTY, authoredEntries: 12 })).toThrow(
      /12 authoredEntries/,
    );
    expect(() => assertEmptyForDemo({ ...EMPTY, realUsers: 3 })).toThrow(/3 realUsers/);
  });

  it("names everything it found, not the first thing", () => {
    // An operator who removes one obstacle and re-runs should not discover the
    // next one at the next attempt.
    const message = (() => {
      try {
        assertEmptyForDemo({ orders: 2, authoredEntries: 5, realUsers: 1 });
        return "";
      } catch (error) {
        return (error as Error).message;
      }
    })();
    expect(message).toMatch(/2 orders/);
    expect(message).toMatch(/5 authoredEntries/);
    expect(message).toMatch(/1 realUsers/);
  });
});

describe("🔒 no generated address can reach a person (AC4)", () => {
  it("recognises the RFC-reserved domains", () => {
    for (const email of [
      "dummy-1@dummy.test",
      "demo.admin@demo.test",
      "someone@anything.invalid",
      "a@b.example",
      "c@example.com",
      "d@localhost",
    ]) {
      expect(isReservedEmail(email), email).toBe(true);
    }
  });

  it("rejects addresses that could belong to somebody", () => {
    // The failure this exists to prevent is a demo box with a real SMTP
    // provider behind it emailing a stranger whose address a generator invented.
    for (const email of [
      "firstname.lastname@gmail.com",
      "sales@shop.co.uk",
      "person@dummy.test.example.org.uk",
      "x@testing.com",
    ]) {
      expect(isReservedEmail(email), email).toBe(false);
    }
  });
});

describe("the demo composes the existing factories (AC5)", () => {
  it("declares volume only for models the registry knows", async () => {
    // A second set of fixture builders is the failure mode the AC names, and it
    // is a slow one: two builders for one model drift, and the demo starts
    // showing a shape the product no longer has.
    const { factories } = await import("../../prisma/factories/index.js");
    const { DEMO_VOLUME } = await import("../../scripts/dummy/demo.js");
    for (const model of Object.keys(DEMO_VOLUME)) {
      expect(factories.has(model), `no factory for "${model}"`).toBe(true);
    }
    expect(Object.keys(DEMO_VOLUME).length).toBeGreaterThan(0);
    // The first import of the factory index compiles every factory. Alone it
    // takes a second; beside an image build on the runner it passed 15 s
    // (pipeline 8221).
  }, 60_000);

  it("defines no factory of its own", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (const file of ["demo.ts", "demo-content.ts"]) {
      const src = readFileSync(join(process.cwd(), "scripts", "dummy", file), "utf8");
      expect(src, file).not.toMatch(/defineFactory/);
    }
    // …and the volume half reaches for the registry rather than building rows.
    const demo = readFileSync(join(process.cwd(), "scripts", "dummy", "demo.ts"), "utf8");
    expect(demo).toMatch(/from "\.\.\/\.\.\/prisma\/factories\/index\.js"/);
  });
});
