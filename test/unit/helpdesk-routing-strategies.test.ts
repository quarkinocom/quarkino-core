import { describe, expect, it } from "vitest";
import {
  leastLoadedRouting,
  manualRouting,
  roundRobinRouting,
  type RoutingCandidate,
} from "../../src/services/helpdesk/routing/strategies.js";

/**
 * The three built-in picks (#182 C8, `shared-foundations.md` §9), pure: who
 * each hands a conversation to, and how a tie is broken so that one pass over
 * the same candidates always picks the same person.
 */

const conversation = { id: "c", organizationId: "o", departmentId: "d", createdAt: new Date(0) };
const at = (s: number) => new Date(s * 1000);
const c = (userId: string, lastAssignedAt: Date | null, load = 0): RoutingCandidate => ({
  userId,
  lastAssignedAt,
  load,
});

describe("routing strategies", () => {
  it("manual hands nothing out, whoever is available", () => {
    expect(manualRouting.pick([c("a", null)], conversation)).toBeNull();
  });

  it.each([
    ["never handed one comes first", [c("b", at(5)), c("a", null)], "a"],
    ["then the longest ago", [c("a", at(9)), c("b", at(3)), c("c", at(7))], "b"],
    ["a tie goes to the id that sorts first", [c("z", at(3)), c("m", at(3))], "m"],
    ["load is not its business", [c("a", at(1), 50), c("b", at(2), 0)], "a"],
  ])("round_robin: %s", (_what, candidates, expected) => {
    expect(roundRobinRouting.pick(candidates, conversation)).toBe(expected);
  });

  it.each([
    ["the fewest open first", [c("a", null, 3), c("b", at(9), 1)], "b"],
    ["a tie in load goes to the longest ago", [c("a", at(9), 1), c("b", at(2), 1)], "b"],
    ["then to the id that sorts first", [c("z", null, 0), c("m", null, 0)], "m"],
  ])("least_loaded: %s", (_what, candidates, expected) => {
    expect(leastLoadedRouting.pick(candidates, conversation)).toBe(expected);
  });

  it("nobody available: every strategy leaves it in the queue", () => {
    for (const strategy of [manualRouting, roundRobinRouting, leastLoadedRouting]) {
      expect(strategy.pick([], conversation)).toBeNull();
    }
  });

  it("a pick never reorders what it was handed", () => {
    const candidates = Object.freeze([c("b", at(2)), c("a", at(1))]);
    roundRobinRouting.pick(candidates, conversation);
    leastLoadedRouting.pick(candidates, conversation);
    expect(candidates.map((x) => x.userId)).toEqual(["b", "a"]);
  });
});
