import type { CompositionUnit } from "./types.js";
import type { SlotName } from "./contributions.js";

/**
 * How one slot's contributions become one registry (M72 T72.1).
 *
 * Every open registry is composed the same way, so a reviewer reads this file
 * once to know how all of them compose:
 *
 * - **Order is declaration order.** The kernel's entries first, then each
 *   enabled module's, in the order the selection lists them: after the modules
 *   each depends on. A registry that answers with a list keeps the core's own
 *   order for the core's entries (`composedDerived`, T72.2), so enabling every
 *   module changes no response; an entry the core does not list follows them,
 *   in this order.
 * - **Each entry is checked by its registry's own `define*`**, again, here. An
 *   entry built by hand, without its `define*`, fails at boot naming the unit,
 *   the slot and the key, not on the first request that reads it. An entry that
 *   needs one in another slot (an importer its exporter) looks it up among the
 *   slots already composed, so a module cannot ship one without the other.
 * - **A rule over the whole list runs here too** (`check`): a nav item key is
 *   unique across every group, whichever unit declared each.
 * - **A key has one owner.** Two units contributing one key fail, naming both.
 *   There is no override by position: Vendure discards a dashboard route that
 *   collides with a built-in one (vendure#5200), and Drupal calls whichever of
 *   two replacements the container built last unreliable. A module that wants
 *   to change a kernel entry asks for an extension point instead.
 * - **The result is frozen.** A registry cannot be appended to after boot.
 */

/** An entry of a slot composed earlier in the same composition, by its key. */
export type ComposedLookup = (slot: SlotName, key: string) => unknown;

/** What a slot needs to know about its entries. */
export interface SlotSpec<T> {
  readonly slot: SlotName;
  /** The entry's key, unique across every unit contributing to the slot. */
  keyOf(entry: T): string;
  /**
   * The registry's own `define*`: throws on an entry it would refuse. `composed`
   * finds an entry of a slot composed before this one, for an entry that needs
   * one; outside a composition it finds nothing.
   */
  validate(entry: T, composed: ComposedLookup): unknown;
  /**
   * The entry as the slot holds it, where that is not the entry as it was
   * contributed: one that names a deprecated point is held naming the point's
   * replacement (M76 T76.7). Called after `validate`, with the same lookup.
   */
  route?(entry: T, composed: ComposedLookup): T;
  /**
   * The registry's rules over the whole composed list: throws on a list it
   * would refuse. `units` are the ones composed, for a rule that reads what
   * else they declare (a sale panel's feature) rather than the process's state.
   * `known` are the units the process knows, the composed ones among them, for
   * a rule over what every unit's tables share whether it runs or not (an
   * exporter's columns against every known model's classification, M76 D76.4).
   * Each carries its `dependsOn` where the composition has it, for a rule over
   * what a unit may reach (a recipe kind's `$ref`s, M76 D76.9).
   */
  check?(
    entries: readonly T[],
    units: readonly (Pick<CompositionUnit, "id" | "contributes" | "features"> &
      Partial<Pick<CompositionUnit, "dependsOn">>)[],
    known: readonly (Pick<CompositionUnit, "id" | "contributes"> &
      Partial<Pick<CompositionUnit, "dependsOn">>)[],
  ): void;
}

const NOTHING_COMPOSED: ComposedLookup = () => undefined;

/** An entry with the unit that contributed it. */
export interface Owned<T> {
  readonly owner: string;
  readonly entry: T;
}

const calls = new Map<SlotName, number>();

/** How many times each slot has been composed in this process (T72.1 AC6). */
export function compositionCalls(): ReadonlyMap<SlotName, number> {
  return calls;
}

export function composeRegistry<T>(
  spec: SlotSpec<T>,
  units: readonly (Pick<CompositionUnit, "id" | "contributes"> &
    Partial<Pick<CompositionUnit, "features">>)[],
  composed: ComposedLookup = NOTHING_COMPOSED,
  known: readonly Pick<CompositionUnit, "id" | "contributes">[] = units,
): readonly Owned<T>[] {
  calls.set(spec.slot, (calls.get(spec.slot) ?? 0) + 1);
  const ownerOf = new Map<string, string>();
  const out: Owned<T>[] = [];
  for (const unit of units) {
    const entries = (unit.contributes[spec.slot] ?? []) as readonly T[];
    for (const entry of entries) {
      let key: string;
      try {
        key = spec.keyOf(entry);
        spec.validate(entry, composed);
      } catch (error) {
        const named = safeKey(spec, entry);
        throw new Error(
          `"${unit.id}" contributes ${named ? `"${named}"` : "an entry"} to ${spec.slot}, which ` +
            `its registry refuses: ${(error as Error).message}`,
          { cause: error },
        );
      }
      const first = ownerOf.get(key);
      if (first !== undefined) {
        throw new Error(
          `"${key}" is contributed to ${spec.slot} twice: by "${first}" and by "${unit.id}". ` +
            "A key has one owner; nothing overrides by position.",
        );
      }
      ownerOf.set(key, unit.id);
      out.push(Object.freeze({ owner: unit.id, entry: spec.route?.(entry, composed) ?? entry }));
    }
  }
  if (spec.check) {
    try {
      spec.check(
        out.map((owned) => owned.entry),
        units.map((unit) => ({ ...unit, features: unit.features ?? [] })),
        known,
      );
    } catch (error) {
      throw new Error(`${spec.slot}, as composed, is refused: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }
  return Object.freeze(out);
}

function safeKey<T>(spec: SlotSpec<T>, entry: T): string | undefined {
  try {
    return spec.keyOf(entry);
  } catch {
    return undefined;
  }
}
