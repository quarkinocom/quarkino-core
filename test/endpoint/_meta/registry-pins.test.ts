import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { registryModules, registryPins, testFiles, type RegistryPin } from "./registry-pins.js";

/**
 * No test pins a composed registry's size (M72 T72.8 AC3).
 *
 * `toHaveLength(120)` on the notification events broke every time a module
 * added one, and passed when one was swapped for another. What a registry
 * holds is stated as members: the kernel's by key, and every module's from its
 * manifest (`expectRegistry`, `test/helpers/registry-expect.ts`). This rule
 * finds the count wherever it comes back, in `test/` and in the colocated
 * `src/**\/*.test.ts`.
 */

/** A pin kept on purpose, keyed `file:line`, with the reason. */
const DELIBERATE: Readonly<Record<string, string>> = {};

const PROBE = "test/unit/probe.test.ts";
const pinsIn = (text: string): RegistryPin[] => registryPins(PROBE, text, registryModules());

describe("a composed registry is asserted by its members, never by its size (M72 T72.8)", () => {
  it("finds the registries: the composed ones, their lists, the data unions and the manifests", () => {
    const modules = registryModules();
    expect([...modules]).toEqual(
      expect.arrayContaining([
        "src/services/notifications/events/registry.ts",
        "src/services/fields/registry.ts",
        "src/services/reports/registry.ts",
        "src/i18n/locales.ts",
        "src/services/authz/scoped-tables.ts",
        "src/services/retention/policy.ts",
        "src/modules/kernel/module.ts",
        "src/modules/commerce/domain.ts",
        "src/data/models/known.ts",
        "test/helpers/first-party-models.ts",
      ]),
    );
    // Each composed read contributes its file; the slots alone are thirty.
    expect(modules.size).toBeGreaterThan(60);
  });

  it("recognises a pin in every shape one is written", () => {
    const pins = pinsIn(`
      import { allFieldTypes } from "../../src/services/fields/registry.js";
      const { everyNotificationEvent } = await import("../../src/services/notifications/events/registry.js");
      import * as scope from "../../src/services/authz/scoped-tables.js";
      expect(allFieldTypes()).toHaveLength(19);
      expect(
        allFieldTypes(),
      ).toHaveLength(19);
      const events = everyNotificationEvent();
      expect(events.length).toBe(120);
      expect(Object.keys(scope.tableScope()).length).toEqual(219);
      expect.soft(allFieldTypes().filter((type) => type.key !== "x")).toHaveLength(18);
    `);
    expect(pins.map((pin) => pin.count)).toEqual([19, 19, 120, 219, 18]);
    expect(pins[2]!.names).toBe("events ⇐ everyNotificationEvent");
  });

  it("leaves members, floors, comments and other imports alone", () => {
    expect(
      pinsIn(`
        import { allReports, buildRegistryForTests } from "../../src/services/reports/registry.js";
        import { listOrders } from "../../src/repositories/order/order.repository.js";
        // expect(allReports()).toHaveLength(18);
        expect(allReports().filter((report) => report.key === "k")).toHaveLength(1);
        expect(allReports().filter((report) => report.key === "none")).toHaveLength(0);
        expect(allReports().length).toBeGreaterThan(10);
        expect(await listOrders()).toHaveLength(3);
        expect("allReports").toHaveLength(10);
        const built = buildRegistryForTests([one, two]);
        expect(built.values()).toHaveLength(2);
      `),
    ).toEqual([]);
  });

  // Every test file read and matched: about 2 s here, and 15.4 s on the runner
  // while two pipelines shared it (7785), past the 15 s default. A scan of the
  // tree cannot hang, so the budget only has to cover the slowest runner.
  it("finds no pin on a composed registry anywhere in the tests", () => {
    const modules = registryModules();
    const files = testFiles();
    // The population is every test file, not a sample of them.
    expect(files.length).toBeGreaterThan(1000);
    const found = files.flatMap((file) => registryPins(file, readFileSync(file, "utf8"), modules));
    const offenders = found
      .filter((pin) => !(pin.where in DELIBERATE))
      .map((pin) => `${pin.where}: ${pin.subject} → ${pin.count} (${pin.names})`);
    expect(
      offenders,
      "these pin a registry's size, which a module's next entry breaks and a swapped entry passes. " +
        "Assert its members with `expectRegistry` (test/helpers/registry-expect.ts):\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
    const stale = Object.keys(DELIBERATE).filter(
      (where) => !found.some((pin) => pin.where === where),
    );
    expect(stale, "exempted, and no longer a pin").toEqual([]);
  }, 60_000);
});
