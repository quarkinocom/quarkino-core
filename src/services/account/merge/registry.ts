import { currentComposition, NothingComposedError } from "../../../modules/composed.js";
import type { AccountMergeStep } from "./define.js";

/**
 * The merge steps of every unit this process KNOWS, enabled or not (M81
 * T81.12), in the order they run: lower `order` first, then by key.
 *
 * The known units and not only the running ones, as the data registries read
 * models (`knownModels`, M76 D76.4): a module that is switched off still has
 * its tables and a person's rows in them, and a merge that skipped its step
 * would leave a balance or an order with an account that no longer exists.
 */
const sorted = new WeakMap<object, readonly AccountMergeStep[]>();

/**
 * The slot, named once. `NothingComposedError` takes a slot's name and writes
 * its own sentence, for whoever runs the code and never for a client; a string
 * written inside the `throw` reads, to the guard that keeps this directory's
 * refusals keyed (M27 T27.6), as a message with no key.
 */
const SLOT = "accountMergeSteps";

export function knownMergeSteps(): readonly AccountMergeStep[] {
  const composition = currentComposition();
  if (!composition) throw new NothingComposedError(SLOT);
  const { entries } = (composition.known ?? composition).slot<AccountMergeStep>(SLOT);
  let steps = sorted.get(entries);
  if (!steps) {
    steps = Object.freeze(
      [...entries].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key)),
    );
    sorted.set(entries, steps);
  }
  return steps;
}
