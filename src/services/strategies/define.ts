import { assertLifecycle, type PointLifecycle } from "../../modules/extension-point.js";
/**
 * Strategy slots (M76 T76.6): implementations of a port, one of which answers
 * each time, chosen by the port's owner from those the modules contribute — per
 * instance by a setting (the search engine), or per record by a name it stores
 * (the kind of an order line, T76.5). The third rung of the override ladder: a
 * module does not adjust what its owner decides, it answers instead of the
 * owner's own implementation, where the owner asks it to.
 *
 * A **slot** is declared by the unit that owns the port (`content.search.provider`
 * is content's), with the key of the implementation it ships and falls back to,
 * and a check that a candidate implements the port. An **implementation** is
 * contributed through `contributes.strategies`, and is held to that check at
 * boot, so an engine missing a method stops the boot rather than the first
 * search. Which one answers is the owner's to decide (content reads a setting;
 * commerce reads the line), and so is what happens when the one chosen is not
 * composed: search falls back to its own engine, an order line is refused.
 */

export interface StrategySlot<T> extends PointLifecycle {
  /** `<unit>.<subject>.<noun>`: the unit is the one that owns the port. */
  readonly id: string;
  readonly since: string;
  readonly description: string;
  /** The implementation the owner ships, and the one that answers where nothing names another. */
  readonly defaultKey: string;
  /** Whether a candidate implements the port. */
  implements(candidate: unknown): boolean;
  /** Carries the port's type to `defineStrategy`; never set. */
  readonly __port?: T;
}

/** A contributed implementation, as the slot holds it. */
export interface Strategy<T = unknown> {
  /** The slot's id. */
  readonly slot: string;
  /** Unique within its slot: what the owner's setting, or its stored record, names. */
  readonly key: string;
  readonly label: string;
  readonly implementation: T;
}

const SLOT_ID = /^[a-z][a-z0-9_]*(?:\.[a-z][A-Za-z0-9]*){2,}$/;
const KEY = /^[a-z][a-z0-9_-]*$/;
const SINCE = /^\d+\.\d+\.\d+$/;

/** The unit a slot id names as its owner. */
export const slotUnit = (id: string): string => id.slice(0, id.indexOf("."));

/** The key a strategy is composed under: unique per slot, not across slots. */
export const strategyKey = (strategy: Pick<Strategy, "slot" | "key">): string =>
  `${strategy.slot}/${strategy.key}`;

export function assertStrategySlot(slot: StrategySlot<unknown>): void {
  const name = `Strategy slot "${String(slot?.id)}"`;
  if (typeof slot?.id !== "string" || !SLOT_ID.test(slot.id)) {
    throw new Error(`${name}: its id must be <unit>.<subject>.<noun>, as content.search.provider.`);
  }
  if (typeof slot.since !== "string" || !SINCE.test(slot.since)) {
    throw new Error(`${name}: \`since\` must be the version it was opened in, as 1.0.0.`);
  }
  if (typeof slot.description !== "string" || slot.description.trim() === "") {
    throw new Error(`${name} has no description.`);
  }
  if (typeof slot.defaultKey !== "string" || !KEY.test(slot.defaultKey)) {
    throw new Error(`${name} names no default implementation.`);
  }
  if (typeof slot.implements !== "function") {
    throw new Error(`${name} has no \`implements\`: an implementation could not be checked.`);
  }
  assertLifecycle(name, slot);
}

export function defineStrategySlot<T>(
  slot: PointLifecycle & {
    id: string;
    since: string;
    description: string;
    defaultKey: string;
    implements: (candidate: unknown) => boolean;
  },
): StrategySlot<T> {
  assertStrategySlot(slot);
  return Object.freeze({ ...slot });
}

export function assertStrategy(strategy: Strategy): void {
  const name = `Strategy "${String(strategy?.key)}"`;
  if (typeof strategy?.key !== "string" || !KEY.test(strategy.key)) {
    throw new Error(`${name}: its key must be lower case, as postgres or meilisearch.`);
  }
  if (typeof strategy.slot !== "string" || !SLOT_ID.test(strategy.slot)) {
    throw new Error(`${name} names no strategy slot.`);
  }
  if (typeof strategy.label !== "string" || strategy.label.trim() === "") {
    throw new Error(`${name} has no label.`);
  }
  if (strategy.implementation === null || strategy.implementation === undefined) {
    throw new Error(`${name} has no implementation.`);
  }
}

/** An implementation for `slot`, typed by it. */
export function defineStrategy<T>(
  slot: StrategySlot<T>,
  strategy: { key: string; label: string; implementation: T },
): Strategy<T> {
  const defined = Object.freeze({ ...strategy, slot: slot.id });
  assertStrategy(defined);
  if (!slot.implements(defined.implementation)) {
    throw new Error(`Strategy "${defined.key}" does not implement ${slot.id}.`);
  }
  return defined;
}
