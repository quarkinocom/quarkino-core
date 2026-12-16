import { describe, expect, it } from "vitest";
import type { Measurement } from "../../scripts/deps/measure.js";
import { judge, tighten, type Ratchet } from "../../scripts/deps/ratchet.js";
import { renderBoundaries } from "../../scripts/deps/render.js";

/**
 * The ratchet (M76 T76.1): by member, only ever down, and never loosened by
 * hand. `deps:check` is these functions around the real graph.
 *
 * A kernel → module import is outside it (M76 T76.8): forbidden whatever the
 * ratchet says, with no list to hold one.
 */

const KERNEL_EDGE =
  "src/services/settings/commerce-settings.ts -> src/services/commerce/sale-rules/resolve.ts";
const OTHER_EDGE = "src/services/i18n/translatable-entry.ts -> src/models/content/field.types.ts";
const MODULE_EDGE = "src/services/order/a.ts -> src/services/content/b.ts";
const OTHER_MODULE_EDGE = "src/services/ugc/x.ts -> src/services/order/y.ts";
const REACHER = "src/recipes/first-party.ts";
const TABLE_READ = "src/services/order/export.ts -> NewsletterSubscriber";
const OTHER_TABLE_READ = "src/services/privacy/bundle.ts -> Order";
const UNDECLARED =
  "content does not depend on commerce: src/services/menu/menu.service.ts -> src/modules/commerce/public/index.ts";
const OTHER_UNDECLARED =
  "payments does not depend on commerce: src/services/payments/payment-method.service.ts -> src/modules/commerce/public/index.ts";

const ratchet = (over: Partial<Ratchet> = {}): Ratchet => ({
  runtimeCycles: [["src/a.ts", "src/b.ts", "src/c.ts"]],
  moduleInternals: [MODULE_EDGE],
  rootReach: [REACHER],
  tableReads: [TABLE_READ],
  undeclaredDependencies: [],
  ...over,
});
const measured = (over: Partial<Measurement> = {}): Measurement => ({
  ...ratchet(),
  tableReads: [TABLE_READ],
  undeclaredDependencies: [],
  kernelToModule: [],
  ...over,
});
const CLEAN = { grown: [], stale: [], loosened: [], forbidden: [] };

describe("judge: the tree against the ratchet", () => {
  it("passes a tree that holds exactly the ratchet", () => {
    expect(judge(measured(), ratchet())).toEqual(CLEAN);
  });

  it("forbids every kernel → module import, naming each (T76.8 AC1)", () => {
    const verdict = judge(measured({ kernelToModule: [KERNEL_EDGE, OTHER_EDGE] }), ratchet());
    expect(verdict.forbidden).toEqual([
      `the kernel imports a module: ${KERNEL_EDGE}`,
      `the kernel imports a module: ${OTHER_EDGE}`,
    ]);
  });

  it("refuses a baseline of them written into the ratchet file (T76.8 AC1)", () => {
    // What the ratchet used to be: a list the tree could keep. The file may be
    // edited by hand, so a list there excuses nothing, and is refused itself.
    const withBaseline = { ...ratchet(), kernelToModule: [KERNEL_EDGE] } as Ratchet;
    expect(judge(measured({ kernelToModule: [KERNEL_EDGE] }), withBaseline).forbidden).toEqual([
      `the kernel imports a module: ${KERNEL_EDGE}`,
      `the ratchet lists kernel → module imports, and the rule has no baseline: ${KERNEL_EDGE}`,
    ]);
    expect(judge(measured(), withBaseline).forbidden).toHaveLength(1);
  });

  it("accepts the empty list an older ratchet file still carries", () => {
    const older = { ...ratchet(), kernelToModule: [] } as Ratchet;
    expect(judge(measured(), older)).toEqual(CLEAN);
  });

  it("fails a new module-internal import, a file newly in a cycle, and a larger cycle", () => {
    const { grown } = judge(
      measured({
        moduleInternals: [MODULE_EDGE, OTHER_MODULE_EDGE],
        runtimeCycles: [["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]],
      }),
      ratchet(),
    );
    expect(grown).toEqual([
      "a module → module-internal import is new: src/services/ugc/x.ts -> src/services/order/y.ts",
      "a file is newly in a runtime cycle: src/d.ts",
      "the largest runtime cycle grew from 3 to 4 files",
    ]);
  });

  it("calls the ratchet stale when the tree lost an edge or a cycle, so it is written down", () => {
    const { grown, stale } = judge(measured({ moduleInternals: [], runtimeCycles: [] }), ratchet());
    expect(grown).toEqual([]);
    expect(stale).toEqual([
      `a module → module-internal import is gone: ${MODULE_EDGE}`,
      "a file left its runtime cycle: src/a.ts",
      "a file left its runtime cycle: src/b.ts",
      "a file left its runtime cycle: src/c.ts",
    ]);
  });
});

describe("judge: what reaches a composition root (D76.4)", () => {
  it("fails a file newly reaching a root, naming it", () => {
    const { grown } = judge(
      measured({ rootReach: [REACHER, "src/services/reports/registry.ts"] }),
      ratchet(),
    );
    expect(grown).toEqual([
      "a file that reaches a composition root is new: src/services/reports/registry.ts",
    ]);
  });

  it("does not read a base written before the list existed as a list loosened by hand", () => {
    const { rootReach: _dropped, ...before } = ratchet();
    expect(judge(measured(), ratchet(), before as Ratchet).loosened).toEqual([]);
  });

  it("refuses a reacher written into the ratchet by hand since the base", () => {
    const base = ratchet({ rootReach: [] });
    expect(judge(measured(), ratchet(), base).loosened).toEqual([
      `a file that reaches a composition root was added to the ratchet: ${REACHER}`,
    ]);
  });
});

describe("judge: another module's table read through the Prisma client (#1310)", () => {
  const withoutList = (): Ratchet => {
    const { tableReads: _unlisted, ...older } = ratchet();
    return older;
  };

  it("fails a new read, naming the file and the model", () => {
    const verdict = judge(measured({ tableReads: [TABLE_READ, OTHER_TABLE_READ] }), ratchet());
    expect(verdict.grown).toEqual([
      `a read of another module's table through the Prisma client is new: ${OTHER_TABLE_READ}`,
    ]);
  });

  it("calls the ratchet stale when a read is gone, so it is written down", () => {
    expect(judge(measured({ tableReads: [] }), ratchet()).stale).toEqual([
      `a read of another module's table through the Prisma client is gone: ${TABLE_READ}`,
    ]);
  });

  it("fails every read against a ratchet file that holds no list yet", () => {
    expect(judge(measured(), withoutList()).grown).toEqual([
      `a read of another module's table through the Prisma client is new: ${TABLE_READ}`,
    ]);
  });

  it("lets the measurement introduce the list, once, and holds it to the base after", () => {
    expect(tighten(measured(), withoutList()).tableReads).toEqual([TABLE_READ]);
    // The base that introduced it holds one read: a second written by hand is refused.
    const grownByHand = ratchet({ tableReads: [TABLE_READ, OTHER_TABLE_READ] });
    expect(
      judge(measured({ tableReads: [TABLE_READ, OTHER_TABLE_READ] }), grownByHand, ratchet())
        .loosened,
    ).toEqual([
      `a read of another module's table through the Prisma client was added to the ratchet: ${OTHER_TABLE_READ}`,
    ]);
    // And a list deleted from the file is not a way to write it again longer.
    expect(() =>
      tighten(measured({ tableReads: [TABLE_READ, OTHER_TABLE_READ] }), ratchet()),
    ).toThrow(`is new: ${OTHER_TABLE_READ}`);
  });

  it("is on the page, grouped by the reading folder, with what the measure cannot see", () => {
    const page = renderBoundaries(ratchet());
    expect(page).toContain("## Another module's table, read through the Prisma client (1)");
    expect(page).toContain("- `src/services/order/export.ts` → `NewsletterSubscriber`");
    expect(page).toContain("raw SQL, are not seen");
    expect(renderBoundaries(ratchet({ tableReads: [] }))).toContain(
      "None: every table is read by its owner",
    );
  });
});

describe("judge: a public entry imported without the dependency (#1392)", () => {
  const LABEL = "an import of the public entry of a module the importer does not depend on";
  const withoutList = (): Ratchet => {
    const { undeclaredDependencies: _unlisted, ...older } = ratchet();
    return older;
  };

  it("refuses a new one, naming the edge and both modules", () => {
    const verdict = judge(measured({ undeclaredDependencies: [OTHER_UNDECLARED] }), ratchet());
    expect(verdict.grown).toEqual([`${LABEL} is new: ${OTHER_UNDECLARED}`]);
    expect(verdict.grown[0]).toContain("payments does not depend on commerce");
    expect(verdict.grown[0]).toContain(
      "src/services/payments/payment-method.service.ts -> src/modules/commerce/public/index.ts",
    );
  });

  it("refuses it against a ratchet file that holds no list yet", () => {
    expect(
      judge(measured({ undeclaredDependencies: [OTHER_UNDECLARED] }), withoutList()).grown,
    ).toEqual([`${LABEL} is new: ${OTHER_UNDECLARED}`]);
    expect(judge(measured(), withoutList())).toEqual(CLEAN);
  });

  it("holds a listed one by member: gone is stale, another is new, one written by hand is refused", () => {
    const listed = ratchet({ undeclaredDependencies: [UNDECLARED] });
    expect(judge(measured({ undeclaredDependencies: [UNDECLARED] }), listed)).toEqual(CLEAN);
    expect(judge(measured(), listed).stale).toEqual([`${LABEL} is gone: ${UNDECLARED}`]);
    expect(judge(measured({ undeclaredDependencies: [OTHER_UNDECLARED] }), listed).grown).toEqual([
      `${LABEL} is new: ${OTHER_UNDECLARED}`,
    ]);
    const both = [UNDECLARED, OTHER_UNDECLARED];
    expect(
      judge(
        measured({ undeclaredDependencies: both }),
        ratchet({ undeclaredDependencies: both }),
        listed,
      ).loosened,
    ).toEqual([`${LABEL} was added to the ratchet: ${OTHER_UNDECLARED}`]);
    expect(() => tighten(measured({ undeclaredDependencies: both }), listed)).toThrow(
      `is new: ${OTHER_UNDECLARED}`,
    );
  });

  it("is on the page, grouped by the two modules, and the page says so when there is none", () => {
    const page = renderBoundaries(
      ratchet({ undeclaredDependencies: [UNDECLARED, OTHER_UNDECLARED] }),
    );
    expect(page).toContain(
      "## A module importing the public entry of a module it does not depend on (2)",
    );
    expect(page).toContain("### `payments` → `commerce` (1)");
    expect(page).toContain(
      "- `src/services/payments/payment-method.service.ts` → `src/modules/commerce/public/index.ts`",
    );
    expect(renderBoundaries(ratchet())).toContain(
      "None: every import of a public entry follows a declared dependency.",
    );
    expect(renderBoundaries(withoutList())).toContain(
      "None: every import of a public entry follows a declared dependency.",
    );
  });
});

describe("judge: the ratchet against the base's (AC4)", () => {
  it("refuses an entry written into the ratchet by hand since the base", () => {
    const handWritten = ratchet({ moduleInternals: [MODULE_EDGE, OTHER_MODULE_EDGE] });
    const { grown, loosened } = judge(
      measured({ moduleInternals: [MODULE_EDGE, OTHER_MODULE_EDGE] }),
      handWritten,
      ratchet(),
    );
    expect(grown).toEqual([]);
    expect(loosened).toEqual([
      `a module → module-internal import was added to the ratchet: ${OTHER_MODULE_EDGE}`,
    ]);
  });

  it("refuses a cycle widened by hand", () => {
    const widened = ratchet({ runtimeCycles: [["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]] });
    expect(judge(measured(widened), widened, ratchet()).loosened).toEqual([
      "a file was added to the ratchet's runtime cycles: src/d.ts",
      "the ratchet's largest runtime cycle rose from 3 to 4",
    ]);
  });

  it("accepts a ratchet lowered since the base", () => {
    const lowered = ratchet({ moduleInternals: [] });
    expect(judge(measured(lowered), lowered, ratchet())).toEqual(CLEAN);
  });
});

describe("tighten (AC4)", () => {
  it("writes the lower numbers", () => {
    expect(tighten(measured({ moduleInternals: [] }), ratchet()).moduleInternals).toEqual([]);
  });

  it("refuses to write a ratchet up", () => {
    expect(() =>
      tighten(measured({ moduleInternals: [MODULE_EDGE, OTHER_MODULE_EDGE] }), ratchet()),
    ).toThrow(`a module → module-internal import is new: ${OTHER_MODULE_EDGE}`);
  });

  it("writes no kernel → module import down, and no list of them (T76.8 AC1)", () => {
    expect(() => tighten(measured({ kernelToModule: [KERNEL_EDGE] }), ratchet())).toThrow(
      `the kernel imports a module: ${KERNEL_EDGE}`,
    );
    const older = { ...ratchet(), kernelToModule: [] } as Ratchet;
    expect(Object.keys(tighten(measured(), older)).sort()).toEqual([
      "moduleInternals",
      "rootReach",
      "runtimeCycles",
      "tableReads",
      "undeclaredDependencies",
    ]);
  });
});

describe("the page (AC1)", () => {
  it("lists each cycle's files and every edge, grouped by the importing folder", () => {
    const page = renderBoundaries(ratchet({ moduleInternals: [MODULE_EDGE, OTHER_MODULE_EDGE] }));
    expect(page).toContain("## Runtime cycles (1, 3 files)");
    expect(page).toContain("1. 3 files: `src/a.ts`, `src/b.ts`, `src/c.ts`");
    expect(page).toContain("## A module importing another's internals (2)");
    expect(page).toContain("### `services/ugc` (1)");
    expect(page).toContain("- `src/services/ugc/x.ts` → `src/services/order/y.ts`");
  });

  it("states the hard rule in place of a list (T76.8)", () => {
    const page = renderBoundaries(ratchet());
    expect(page).toContain("## The kernel importing a module\n\nNone, and none is allowed");
  });

  it("says so when a list is empty", () => {
    expect(renderBoundaries(ratchet({ moduleInternals: [] }))).toContain(
      "None: every module reaches another through its public entry.",
    );
    expect(renderBoundaries(ratchet({ rootReach: [] }))).toContain(
      "None: only an entry point reaches a composition root.",
    );
  });

  it("lists every file that reaches a composition root (D76.4)", () => {
    const page = renderBoundaries(ratchet());
    expect(page).toContain("## What reaches a composition root (1)");
    expect(page).toContain(`- \`${REACHER}\``);
  });
});
