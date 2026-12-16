import { composedDerived } from "../../modules/composed.js";
import { strategyKey, type Strategy, type StrategySlot } from "./define.js";

/**
 * The strategies composed where this runs (M76 T76.6), by slot and key.
 *
 * The core holds no list of its own: an owner answers with the implementation
 * it ships without asking here, so a script or a test with nothing composed
 * still has it, and asks here only for one a module contributes.
 */

const NONE: readonly Strategy[] = [];

const BY_KEY = composedDerived<Strategy, ReadonlyMap<string, Strategy>>(
  "strategies",
  NONE,
  (entries) => new Map(entries.map((entry) => [strategyKey(entry), entry])),
);

/** The implementation composed for `slot` under `key`, or undefined when no enabled unit contributes it. */
export function strategyFor<T>(slot: StrategySlot<T>, key: string): T | undefined {
  return BY_KEY().get(strategyKey({ slot: slot.id, key }))?.implementation as T | undefined;
}

/** Every implementation composed for `slot`, in composition order. */
export function strategiesOf<T>(slot: StrategySlot<T>): readonly Strategy<T>[] {
  return [...BY_KEY().values()].filter((entry) => entry.slot === slot.id) as Strategy<T>[];
}
