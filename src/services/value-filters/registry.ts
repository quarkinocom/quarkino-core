import { composedDerived } from "../../modules/composed.js";
import type { FilterPoint, ValueFilter } from "./define.js";

/**
 * The value filters composed where this runs, by point (M76 T76.4).
 *
 * The core ships no handler of its own, so with nothing composed there are
 * none, and every point returns what it was given. The points are not held here
 * at all: the unit that declares one passes it to `applyValueFilters` itself,
 * and the composition checks that each handler names a point some unit
 * composed there declares.
 */

const NO_HANDLERS: readonly ValueFilter[] = [];

const BY_POINT = composedDerived<ValueFilter, ReadonlyMap<string, readonly ValueFilter[]>>(
  "valueFilters",
  NO_HANDLERS,
  (entries) => {
    const byPoint = new Map<string, ValueFilter[]>();
    for (const entry of entries) {
      const handlers = byPoint.get(entry.point) ?? [];
      handlers.push(entry);
      byPoint.set(entry.point, handlers);
    }
    return new Map(
      [...byPoint].map(([point, handlers]) => [
        point,
        Object.freeze(handlers.sort((a, b) => a.order - b.order)),
      ]),
    );
  },
);

/** A handler answered with something that is not the point's value. A defect in that handler's module. */
export class ValueFilterContractError extends Error {
  constructor(
    readonly point: string,
    readonly handler: string,
  ) {
    super(
      `The value filter "${handler}" answered ${point} with a value the point does not accept. ` +
        "A handler returns the same type it was handed.",
    );
    this.name = "ValueFilterContractError";
  }
}

/** Freezes plain data in place, all the way down. */
function deepFreeze<V>(value: V): V {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** Whether any handler is composed for `point` here: for an owner that would load data only to hand it to one. */
export function hasValueFilters(point: FilterPoint<unknown, unknown>): boolean {
  return BY_POINT().has(point.id);
}

/**
 * `value`, as the handlers composed for `point` leave it, in their order.
 *
 * With none composed this is one map lookup and returns `value` itself. With
 * some, the value and the context are frozen in place, so the owner builds both
 * for the call, from plain data (strings, numbers, booleans, arrays and plain
 * objects), and a handler that tries to change either throws.
 */
export function applyValueFilters<T, C>(point: FilterPoint<T, C>, value: T, context: C): T {
  const handlers = BY_POINT().get(point.id);
  if (handlers === undefined) return value;
  const frozenContext = deepFreeze(context);
  let current = deepFreeze(value);
  for (const handler of handlers as readonly ValueFilter<T, C>[]) {
    const next = handler.apply(current, frozenContext);
    if (!point.accepts(next, current)) throw new ValueFilterContractError(point.id, handler.key);
    current = deepFreeze(next);
  }
  return current;
}
