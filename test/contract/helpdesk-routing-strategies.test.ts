import { describe, expect, it } from "vitest";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { defineRoutingStrategy } from "../../src/modules/helpdesk/public/index.js";
import type { RoutingStrategy } from "../../src/modules/helpdesk/public/index.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  routingStrategyFor,
  routingStrategyKeys,
} from "../../src/services/helpdesk/routing/strategies.js";

/**
 * The slot `helpdeskRoutingStrategies` of the `helpdesk` module, held to its
 * contract (#182 C8, D-011 §2): the module fills it with `manual`,
 * `round_robin` and `least_loaded`; a module from outside the core, built
 * here, adds one through the public entry, and a department can name it.
 */

const byName = defineRoutingStrategy({
  key: "alphabetical",
  description: "The available operator whose id sorts first.",
  pick: (candidates) => [...candidates].map((c) => c.userId).sort()[0] ?? null,
});

const moduleWith = (id: string, strategies: readonly unknown[], dependsOn = ["helpdesk"]) =>
  defineModule({
    id,
    label: id,
    description: `The fixture ${id}.`,
    dependsOn,
    contributes: { helpdeskRoutingStrategies: strategies as readonly RoutingStrategy[] },
  });

const compose = (...modules: ReturnType<typeof defineModule>[]) =>
  composeUnits(selectModules(["helpdesk", ...modules]).units);

describe("helpdeskRoutingStrategies", () => {
  it("the helpdesk composes its three, in their order", () => {
    runInComposition(compose(), () => {
      expect(routingStrategyKeys()).toEqual(["manual", "round_robin", "least_loaded"]);
      expect(routingStrategyFor("alphabetical")).toBeUndefined();
    });
  });

  it("a module from outside the core adds one, which a department can then name", () => {
    runInComposition(compose(moduleWith("router_fixture", [byName])), () => {
      expect(routingStrategyKeys()).toEqual([
        "manual",
        "round_robin",
        "least_loaded",
        "alphabetical",
      ]);
      const picked = routingStrategyFor("alphabetical")!.pick(
        [
          { userId: "u2", lastAssignedAt: null, load: 0 },
          { userId: "u1", lastAssignedAt: new Date(), load: 9 },
        ],
        { id: "c", organizationId: "o", departmentId: "d", createdAt: new Date() },
      );
      expect(picked).toBe("u1");
    });
  });

  it("one key has one owner: a module reusing a built-in key does not compose", () => {
    expect(() =>
      compose(moduleWith("router_fixture", [{ ...byName, key: "round_robin" }])),
    ).toThrow(/round_robin/);
  });

  it.each([
    [
      "a key that is not lower snake case",
      { key: "RoundRobin", description: "x", pick: () => null },
    ],
    ["no description", { key: "x_y", description: " ", pick: () => null }],
    ["no pick", { key: "x_y", description: "x" }],
  ])("an entry with %s is refused, by define and where it is composed", (_what, entry) => {
    expect(() => defineRoutingStrategy(entry as RoutingStrategy)).toThrow();
    expect(() => compose(moduleWith("router_fixture", [entry]))).toThrow(
      /router_fixture.*helpdeskRoutingStrategies/,
    );
  });

  it("the slot is the module's: where the helpdesk is not composed, a strategy has nowhere to go", () => {
    expect(() =>
      composeUnits(selectModules([moduleWith("orphan_router", [byName], [])]).units),
    ).toThrow(/helpdeskRoutingStrategies/);
  });
});
