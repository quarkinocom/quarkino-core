import { describe, expect, it } from "vitest";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { KERNEL_BACK_OFFICE } from "../../src/modules/kernel/back-office.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import {
  KERNEL_WIDGET_CATEGORIES,
  defineWidgetCategory,
  widgetCategories,
  widgetCategoryRank,
  type WidgetCategoryDefinition,
} from "../../src/services/dashboard/widgets/categories.js";
import { defineDashboardWidget } from "../../src/services/dashboard/widgets/define.js";
import { allWidgets, toCatalogItem } from "../../src/services/dashboard/widgets/registry.js";
import {
  WIDGET_CATEGORIES,
  type DashboardWidgetDefinition,
} from "../../src/services/dashboard/widgets/types.js";
import { sampleWidgetCategory } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";

/**
 * The `widgetCategories` slot's contract (M81 T81.19).
 *
 * A tile stands under a heading of the "add widget" picker, and the headings
 * were the kernel's tuple. A unit declares its own; the kernel contributes the
 * fifteen it had. The probe below is a module made here with a category and a
 * tile under it, so what is asserted is where the catalogue puts a heading it
 * has never seen.
 */

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;
const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

const probe = (contributes: Contributions, id = "probe_tiles") =>
  defineModule({
    id,
    label: "Probe tiles",
    description: "Declares a widget category, to be composed or refused.",
    dependsOn: [],
    contributes,
  });
const refusal = (...modules: ModuleDefinition[]): string | null => {
  try {
    compose(...modules);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
};

const GAUGES = defineWidgetCategory({ key: "probe_tiles.gauges", label: "Gauges" });

const tile = (changes: Partial<DashboardWidgetDefinition> = {}): DashboardWidgetDefinition =>
  defineDashboardWidget({
    key: "probe_tiles.pressure",
    title: "Pressure",
    icon: "gauge",
    category: GAUGES.key,
    capability: null,
    kind: "stat",
    sizes: ["S"],
    configurable: false,
    resolve: () => Promise.resolve({ kind: "stat", value: 1 }),
    ...changes,
  });
const pressure = tile();

describe("what a definition is held to", () => {
  it("accepts a module's category and returns it frozen", () => {
    expect(GAUGES).toEqual({ key: "probe_tiles.gauges", label: "Gauges" });
    expect(Object.isFrozen(GAUGES)).toBe(true);
  });

  it("refuses a key that is neither a lower-case word nor `<unit>.<name>`, and no label", () => {
    for (const key of ["", "Gauges", "probe.gauges.small", "probe-gauges", "9lives"]) {
      expect(() => defineWidgetCategory({ key, label: "x" }), key).toThrow(
        /its key is a lower-case word/,
      );
    }
    expect(() => defineWidgetCategory({ key: "probe.gauges", label: " " })).toThrow(
      /it must have a label/,
    );
  });

  it("a widget still refuses a bare word outside the kernel's, where its file is imported", () => {
    expect(() => tile({ category: "misc" as never })).toThrow(/unknown category: "misc"/);
  });
});

describe("the kernel's fifteen, through the slot", () => {
  it("no existing key changes: the categories are the ones they were, in their order", () => {
    expect([...WIDGET_CATEGORIES]).toEqual([
      "users",
      "security",
      "sales",
      "leads",
      "content",
      "system",
      "activity",
      "media",
      "coupons",
      "newsletter",
      "taxonomy",
      "shipping",
      "specs",
      "cases",
      "ugc",
    ]);
    expect(KERNEL_WIDGET_CATEGORIES.map((category) => category.key)).toEqual([
      ...WIDGET_CATEGORIES,
    ]);
  });

  it("the kernel contributes them, and they compose in its order", () => {
    expect(KERNEL_BACK_OFFICE.widgetCategories).toBe(KERNEL_WIDGET_CATEGORIES);
    const composed = compose().slot<WidgetCategoryDefinition>("widgetCategories");
    expect(composed.owned.map((owned) => [owned.owner, owned.entry.key])).toEqual(
      WIDGET_CATEGORIES.map((key) => ["kernel", key]),
    );
  });

  it("with nothing composed the registry answers with the kernel's, as a script reads it", () => {
    expect(widgetCategories()).toEqual([...KERNEL_WIDGET_CATEGORIES]);
    expect(widgetCategoryRank("users")).toBe(0);
    expect(widgetCategoryRank("ugc")).toBe(14);
    // One nobody declared here stands last.
    expect(widgetCategoryRank(GAUGES.key)).toBe(15);
  });
});

describe("what composes", () => {
  it("composes a unit's category after the kernel's, and its tile stands under it, last", () => {
    const composition = compose(
      probe({ widgetCategories: [GAUGES], dashboardWidgets: [pressure] }),
    );
    runInComposition(composition, () => {
      expect(widgetCategories().at(-1)).toBe(GAUGES);
      expect(widgetCategoryRank(GAUGES.key)).toBe(15);
      const last = allWidgets().at(-1)!;
      expect(last).toBe(pressure);
      expect(toCatalogItem(last, "en").category).toBe("probe_tiles.gauges");
    });
    runInComposition(compose(sampleModule), () => {
      expect(widgetCategories()).toContain(sampleWidgetCategory);
    });
    expect(runInComposition(compose(), () => widgetCategories())).not.toContain(
      sampleWidgetCategory,
    );
  });

  it("a module's tile under a kernel category keeps its place among that category's", () => {
    const users = tile({ key: "probe_tiles.people", category: "users" });
    const composition = compose(
      probe({ widgetCategories: [GAUGES], dashboardWidgets: [pressure, users] }),
    );
    runInComposition(composition, () => {
      const keys = allWidgets().map((widget) => widget.key);
      expect(keys.at(-1)).toBe(pressure.key);
      expect(keys.indexOf(users.key)).toBeLessThan(keys.indexOf("security.recent_logins"));
    });
  });

  it("refuses a tile under a category no composed unit declares", () => {
    expect(refusal(probe({ dashboardWidgets: [pressure] }))).toMatch(
      /stands under the category "probe_tiles\.gauges", which no unit composed here declares/,
    );
  });

  it("AC4: a category two units declare is refused, naming both", () => {
    const shared = { key: "one.shared", label: "Shared" };
    const first = probe({ widgetCategories: [shared] }, "one");
    const second = probe({ widgetCategories: [shared] }, "two");
    expect(refusal(first)).toBeNull();
    const message = refusal(first, second);
    expect(message).toMatch(/"one\.shared" is contributed to widgetCategories twice/);
    expect(message).toMatch(/by "one" and by "two"/);
  });

  it("AC4: a module declaring one of the kernel's keys is refused the same way", () => {
    expect(refusal(probe({ widgetCategories: [{ key: "sales", label: "Sales" }] }))).toMatch(
      /"sales" is contributed to widgetCategories twice: by "kernel" and by "probe_tiles"/,
    );
  });

  it("refuses a module's key in the kernel's shape, or keyed for another unit", () => {
    expect(refusal(probe({ widgetCategories: [{ key: "gauges", label: "Gauges" }] }))).toMatch(
      /"probe_tiles" declares the widget category "gauges", which is not keyed for it/,
    );
    expect(
      refusal(probe({ widgetCategories: [{ key: "commerce.gauges", label: "Gauges" }] })),
    ).toMatch(/declares the widget category "commerce\.gauges", which is not keyed for it/);
  });

  it("refuses an entry that was never held to the definition's rules, naming the unit", () => {
    const message = refusal(probe({ widgetCategories: [{ key: "probe_tiles.x", label: "" }] }));
    expect(message).toMatch(/"probe_tiles" contributes "probe_tiles\.x"/);
    expect(message).toMatch(/it must have a label/);
  });
});
