import type { SlotSpec } from "./compose-registry.js";
import type { SlotInfo } from "./contributions.js";

/**
 * An extension point a unit declares for itself (M76 T76.2, D76.8).
 *
 * The kernel declares its own slots in `SLOT_SPECS` and `SLOT_CATALOGUE`. A
 * module declares the slots of its own domain here, contributed as `slots`:
 * how an entry is keyed and checked, and its row in the catalogue. It adds the
 * entry's type to `Contributions` by module augmentation in the same file, as
 * a Fastify plugin adds its decorators' types, so the kernel names no module's
 * entry type. A declared slot is composed after every kernel slot, where its
 * unit is composed; where its unit is known and not composed it holds nothing.
 */
export interface DeclaredSlot<T = unknown> extends SlotSpec<T> {
  /** Its row in the catalogue (`docs/extension-points.md`); a declared slot is open. */
  readonly info: Omit<SlotInfo, "slot" | "status">;
}

/** One camelCase word, as every `contributes` key is. */
const SLOT_NAME = /^[a-z][a-zA-Z0-9]*$/;

/** Validate and freeze one declared slot. */
export function declareSlot<T>(slot: DeclaredSlot<T>): DeclaredSlot {
  if (!SLOT_NAME.test(slot.slot)) {
    throw new Error(`A declared slot's name is one camelCase word: "${slot.slot}".`);
  }
  const { definedIn, entry, task, contractTest } = slot.info;
  if (!definedIn.trim() || !entry.trim() || !task.trim()) {
    throw new Error(
      `The slot "${slot.slot}" needs the file that defines an entry, its type and its task.`,
    );
  }
  // Open by construction, so held to its contract from the start.
  if (!contractTest?.trim()) {
    throw new Error(`The slot "${slot.slot}" names no contract test.`);
  }
  return Object.freeze({ ...slot, info: Object.freeze({ ...slot.info }) });
}
