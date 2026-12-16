import type { Composition } from "./composed.js";
import { slotCatalogue } from "./composition.js";
import {
  stabilityOf,
  type ExtensionPointInfo,
  type PointKind,
  type PointLifecycle,
} from "./extension-point.js";
import type { CompositionUnit } from "./types.js";
import type { AnyCall, Decoratable } from "../services/decoration/define.js";
import type { DomainEvent } from "../services/events/define.js";
import type { StrategySlot } from "../services/strategies/define.js";
import type { FilterPoint } from "../services/value-filters/define.js";

/**
 * The catalogue of extension points (M76 T76.7): every place a module may
 * add to or change the core, of every kind, as one list. A slot is a point; so
 * is each event, filter point, strategy slot and decoratable call a unit
 * declares, since a module depends on each by name.
 *
 * Read from the units the composition knows, enabled or not: what an instance
 * could offer is what a module may be written against.
 */

/** The version every point opened before the first release is given. */
export const FIRST_RELEASE = "1.0.0";

/** A slot's id: the unit that declares it, then its key in `contributes`. */
export const slotPointId = (declaredBy: string, slot: string): string => `${declaredBy}.${slot}`;

const info = (
  id: string,
  kind: PointKind,
  owner: string,
  since: string,
  point: PointLifecycle,
): ExtensionPointInfo => ({
  id,
  kind,
  owner,
  stability: stabilityOf(point),
  since,
  ...(point.deprecatedIn !== undefined ? { deprecatedIn: point.deprecatedIn } : {}),
  ...(point.replacement !== undefined ? { replacement: point.replacement } : {}),
  ...(point.contractTest !== undefined ? { contractTest: point.contractTest } : {}),
});

export function extensionPointCatalogue(composition: Composition): readonly ExtensionPointInfo[] {
  const known = composition.known ?? composition;
  const slots = slotCatalogue(composition)
    .filter((row) => row.status === "open")
    .map((row) => {
      const declaredBy = (slot: string) =>
        slotCatalogue(composition).find((other) => other.slot === slot)?.declaredBy ?? "kernel";
      return info(
        slotPointId(row.declaredBy, row.slot),
        "slot",
        row.declaredBy,
        row.since ?? FIRST_RELEASE,
        {
          ...row,
          // A slot names its replacement by its key in `contributes`; the catalogue by id.
          ...(row.replacement !== undefined
            ? { replacement: slotPointId(declaredBy(row.replacement), row.replacement) }
            : {}),
        },
      );
    });
  const declared = <T extends PointLifecycle & { since: string }>(
    slot: "domainEvents" | "filterPoints" | "strategySlots" | "decoratables",
    kind: PointKind,
    idOf: (entry: T) => string,
  ) =>
    known
      .slot<T>(slot)
      .owned.map(({ owner, entry }) => info(idOf(entry), kind, owner, entry.since, entry));
  return Object.freeze([
    ...slots,
    ...declared<DomainEvent>("domainEvents", "event", (event) => event.key),
    ...declared<FilterPoint<unknown, unknown>>("filterPoints", "filter", (point) => point.id),
    ...declared<StrategySlot<unknown>>("strategySlots", "strategy", (slot) => slot.id),
    ...declared<Decoratable<AnyCall>>("decoratables", "decoratable", (target) => target.id),
  ]);
}

/** A deprecated point something still contributes to. */
export interface DeprecatedUse {
  readonly id: string;
  readonly kind: PointKind;
  readonly deprecatedIn: string;
  readonly replacement: string | null;
  /** How many entries name it, from units other than its owner. */
  readonly uses: number;
  /** The units that contribute them. */
  readonly by: readonly string[];
}

type Lists = Readonly<Record<string, readonly unknown[] | undefined>>;

/** For each kind but `slot`: the slot its contributions sit in, and the field that names the point. */
const NAMED_BY: Readonly<
  Record<Exclude<PointKind, "slot">, readonly [slot: string, field: string]>
> = {
  event: ["eventHandlers", "event"],
  filter: ["valueFilters", "point"],
  strategy: ["strategies", "slot"],
  decoratable: ["decorators", "target"],
};

/**
 * What the enabled `units` still contribute to the deprecated points of
 * `composition` (M76 T76.7 AC2), read from their manifests as they were
 * written, before anything was routed. The owner's own entries are not a use:
 * the owner is the one moving. Empty where nothing is deprecated, or nothing
 * uses what is.
 */
export function deprecatedUses(
  composition: Composition,
  units: readonly Pick<CompositionUnit, "id" | "contributes">[],
): readonly DeprecatedUse[] {
  const uses: DeprecatedUse[] = [];
  for (const point of extensionPointCatalogue(composition)) {
    if (point.stability !== "deprecated") continue;
    const by: string[] = [];
    let count = 0;
    for (const unit of units) {
      if (unit.id === point.owner) continue;
      const lists = unit.contributes as Lists;
      const mine =
        point.kind === "slot"
          ? (lists[point.id.slice(point.owner.length + 1)] ?? [])
          : (lists[NAMED_BY[point.kind][0]] ?? []).filter(
              (entry) =>
                (entry as Record<string, unknown>)[NAMED_BY[point.kind as "event"][1]] === point.id,
            );
      if (mine.length === 0) continue;
      count += mine.length;
      by.push(unit.id);
    }
    if (count === 0) continue;
    uses.push({
      id: point.id,
      kind: point.kind,
      deprecatedIn: point.deprecatedIn ?? FIRST_RELEASE,
      replacement: point.replacement ?? null,
      uses: count,
      by,
    });
  }
  return Object.freeze(uses);
}

/** One line per deprecated point in use, for the boot's log. */
export function deprecationWarnings(uses: readonly DeprecatedUse[]): readonly string[] {
  return uses.map(
    (use) =>
      `The ${use.kind} "${use.id}" is deprecated since ${use.deprecatedIn}, and ` +
      `${use.by.join(", ")} still contribute${use.by.length === 1 ? "s" : ""} to it ` +
      `(${use.uses} ${use.uses === 1 ? "entry" : "entries"}). ` +
      (use.replacement
        ? `They are handed to "${use.replacement}"; move them there.`
        : "It names no replacement: see its upgrade note."),
  );
}

/**
 * Say each deprecated point still in use, once: what a boot does after it
 * composes, the app's and the worker's alike.
 */
export function warnDeprecatedUses(
  composition: Composition,
  units: readonly Pick<CompositionUnit, "id" | "contributes">[],
  warn: (message: string) => void,
): void {
  for (const warning of deprecationWarnings(deprecatedUses(composition, units))) warn(warning);
}
