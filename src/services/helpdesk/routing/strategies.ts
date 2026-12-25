import { composedMap } from "../../../modules/composed.js";

/**
 * How a department hands out its queue (#182 C8, D-011 §2,
 * `shared-foundations.md` §9): the entries of the helpdesk's own slot
 * `helpdeskRoutingStrategies`, `{ key, pick(candidates, conversation) }`.
 *
 * A strategy only chooses. The engine (`routing.service.ts`) decides who is a
 * candidate (on the team, holding `helpdesk:work`, declared ONLINE, with a live
 * heartbeat), and makes the assignment through the assignment service, which
 * refuses it if somebody owned the conversation in the meantime. So a strategy
 * cannot assign twice, cannot assign somebody who may not work it, and cannot
 * reach another organisation: it is handed only the candidates of one team.
 *
 * Three are built in: `manual` (nobody: the queue waits for a claim),
 * `round_robin` and `least_loaded`. A module adds one by contributing to the
 * slot; a department names it by its key.
 */

/** An operator routing may hand the conversation to. */
export interface RoutingCandidate {
  readonly userId: string;
  /** When routing last handed them a conversation in this organisation; null: never. */
  readonly lastAssignedAt: Date | null;
  /** How many open conversations of this organisation they own now. */
  readonly load: number;
}

/** The conversation being routed, as much of it as a strategy may read. */
export interface RoutingConversation {
  readonly id: string;
  readonly organizationId: string;
  readonly departmentId: string;
  readonly createdAt: Date;
}

export interface RoutingStrategy {
  /** Lower snake case, unique in the slot: what a department's settings name. */
  readonly key: string;
  /** One line for the extension-point catalogue and the settings' documentation. */
  readonly description: string;
  /**
   * The candidate to hand `conversation` to, by `userId`, or null to leave it
   * in the queue. Pure: called with the candidates of one routing pass, which
   * the engine updates between two conversations of one pass.
   */
  pick(candidates: readonly RoutingCandidate[], conversation: RoutingConversation): string | null;
}

/** The strategy a department with no settings has. */
export const MANUAL_ROUTING = "manual";

const KEY = /^[a-z][a-z0-9_]*$/;

/** Throw naming what is wrong with an entry of `helpdeskRoutingStrategies`. */
export function assertRoutingStrategy(entry: RoutingStrategy): void {
  const name = `Routing strategy "${String(entry?.key)}"`;
  if (typeof entry?.key !== "string" || !KEY.test(entry.key)) {
    throw new Error(`${name}: its key must be lower snake case, as round_robin.`);
  }
  if (typeof entry.description !== "string" || entry.description.trim() === "") {
    throw new Error(`${name} has no description.`);
  }
  if (typeof entry.pick !== "function") {
    throw new Error(`${name} has no \`pick\`.`);
  }
}

/** An entry of `helpdeskRoutingStrategies`, checked. */
export function defineRoutingStrategy(entry: RoutingStrategy): RoutingStrategy {
  assertRoutingStrategy(entry);
  return Object.freeze({ ...entry });
}

/** Never assigned first, then the longest ago; the id breaks a tie so a pass is repeatable. */
function byLastAssigned(a: RoutingCandidate, b: RoutingCandidate): number {
  const at = (c: RoutingCandidate) => c.lastAssignedAt?.getTime() ?? -Infinity;
  return at(a) - at(b) || a.userId.localeCompare(b.userId);
}

export const manualRouting = defineRoutingStrategy({
  key: MANUAL_ROUTING,
  description:
    "Nobody is assigned: the conversation waits in its team's queue until it is claimed.",
  pick: () => null,
});

export const roundRobinRouting = defineRoutingStrategy({
  key: "round_robin",
  description: "The available operator who was handed a conversation longest ago (never, first).",
  pick: (candidates) => [...candidates].sort(byLastAssigned)[0]?.userId ?? null,
});

export const leastLoadedRouting = defineRoutingStrategy({
  key: "least_loaded",
  description:
    "The available operator owning the fewest open conversations; a tie goes to the one handed a conversation longest ago.",
  pick: (candidates) =>
    [...candidates].sort((a, b) => a.load - b.load || byLastAssigned(a, b))[0]?.userId ?? null,
});

/** The three the helpdesk contributes to its own slot. */
export const BUILT_IN_ROUTING_STRATEGIES: readonly RoutingStrategy[] = Object.freeze([
  manualRouting,
  roundRobinRouting,
  leastLoadedRouting,
]);

function buildStrategies(
  entries: readonly RoutingStrategy[],
): ReadonlyMap<string, RoutingStrategy> {
  const out = new Map<string, RoutingStrategy>();
  for (const entry of entries) {
    assertRoutingStrategy(entry);
    out.set(entry.key, entry);
  }
  return out;
}

const STRATEGIES = composedMap<RoutingStrategy>(
  "helpdeskRoutingStrategies",
  BUILT_IN_ROUTING_STRATEGIES,
  buildStrategies,
);

/** The strategy composed under `key`, or undefined: a department naming one nobody composes routes nothing. */
export const routingStrategyFor = (key: string): RoutingStrategy | undefined => STRATEGIES.get(key);

/** Every composed strategy's key, the built-ins first. */
export const routingStrategyKeys = (): readonly string[] => STRATEGIES.keys();
