import { reachOf } from "../../recipes/compose.js";
import type { CompositionUnit } from "../../modules/types.js";
import { eventUnit } from "./define.js";

type Unit = Pick<CompositionUnit, "id" | "contributes"> &
  Partial<Pick<CompositionUnit, "dependsOn">>;

/**
 * The handlers `units` contribute, among the units the process knows (M76
 * T76.3): each is keyed for its unit, and reacts to an event a unit it may
 * reach declares. A unit reaches itself, the kernel and what it depends on,
 * directly or not, as a recipe kind's `$ref` does (D76.9): a handler of an
 * event its unit does not depend on would run or not by a switch it never
 * named.
 */
export function assertEventHandlers(units: readonly Unit[], known: readonly Unit[]): void {
  const owners = new Map(
    known.flatMap((unit) =>
      (unit.contributes.domainEvents ?? []).map((event) => [event.key, unit.id] as const),
    ),
  );
  for (const unit of units) {
    const reach = reachOf(unit, known);
    for (const handler of unit.contributes.eventHandlers ?? []) {
      const refused = (why: string) =>
        new Error(`"${unit.id}" contributes the event handler "${handler.key}", which ${why}.`);
      if (eventUnit(handler.key) !== unit.id) {
        throw refused(
          `is keyed for "${eventUnit(handler.key)}": a handler is keyed for the unit that contributes it`,
        );
      }
      const owner = owners.get(handler.event);
      if (owner === undefined) {
        throw refused(`reacts to "${handler.event}", an event no unit known here declares`);
      }
      if (!reach.has(owner)) {
        throw refused(
          `reacts to "${handler.event}", which "${owner}" declares and "${unit.id}" does not depend on`,
        );
      }
    }
  }
}
