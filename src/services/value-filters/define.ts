import { assertLifecycle, type PointLifecycle } from "../../modules/extension-point.js";
/**
 * Value filters (M76 T76.4): a module adjusting a value where its owner decides
 * it, without editing the owner. The second rung of the override ladder, after
 * an event a module can only react to.
 *
 * A **point** is declared by the unit that decides the value (`commerce.price.adjust`
 * is commerce's) and contributed through `contributes.filterPoints`, so a
 * handler naming a point nobody declares stops the boot instead of never
 * running. A **handler** is contributed through `contributes.valueFilters` with
 * an explicit `order`: handlers run in that order, and two on one point may not
 * share it, so the result never depends on the order the modules were listed
 * in (Medusa's one-handler-per-hook, without its limit of one).
 *
 * A handler is pure: `(value, context) => value`, the same type in and out, no
 * I/O. The value and the context it is handed are frozen, and it is given no
 * database handle; what it returns is held to the point's `accepts` before the
 * next handler sees it. WordPress asks the same of a filter ("should never have
 * side effects"), and Magento forbids an observer from changing event data.
 */

export interface FilterPoint<T, C> extends PointLifecycle {
  /** `<unit>.<subject>.<act>`: the unit is the one that declares the point. */
  readonly id: string;
  /** The core version the point was opened in. */
  readonly since: string;
  readonly description: string;
  /**
   * Whether a handler's answer is still a value of the point's type, given the
   * value the handler was handed. The chain throws, naming the handler, when not.
   */
  accepts(value: unknown, previous: T): boolean;
  /** Carries the context type to `defineValueFilter`; never set. */
  readonly __context?: C;
}

/** A reason a value filter refuses: a catalogue key, localised where it is shown. */
export interface Refusal {
  readonly messageKey: string;
  readonly params?: Readonly<Record<string, string | number>>;
}

/** A contributed handler, as the slot holds it. */
export interface ValueFilter<T = unknown, C = unknown> {
  /** Unique across every unit: `<unit>.<name>`. */
  readonly key: string;
  /** The point's id. */
  readonly point: string;
  /** Lower runs first; unique on its point. */
  readonly order: number;
  apply(value: T, context: Readonly<C>): T;
}

// The first segment is a unit id, as `defineModule` allows one.
const POINT_ID = /^[a-z][a-z0-9_]*(?:\.[a-z][A-Za-z0-9]*){2,}$/;
const HANDLER_KEY = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_-]*)+$/;
const SINCE = /^\d+\.\d+\.\d+$/;
const MESSAGE_KEY = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/;

/** The unit a point id names as its declarer. */
export const pointUnit = (id: string): string => id.slice(0, id.indexOf("."));

/** Holds a point to its shape; `defineFilterPoint` and the composition both call it. */
export function assertFilterPoint(point: FilterPoint<unknown, unknown>): void {
  const name = `Filter point "${String(point?.id)}"`;
  if (typeof point?.id !== "string" || !POINT_ID.test(point.id)) {
    throw new Error(`${name}: its id must be <unit>.<subject>.<act>, as commerce.price.adjust.`);
  }
  if (typeof point.since !== "string" || !SINCE.test(point.since)) {
    throw new Error(`${name}: \`since\` must be the version it was opened in, as 1.0.0.`);
  }
  if (typeof point.description !== "string" || point.description.trim() === "") {
    throw new Error(`${name} has no description.`);
  }
  if (typeof point.accepts !== "function") {
    throw new Error(`${name} has no \`accepts\`: a handler's answer could not be checked.`);
  }
  assertLifecycle(name, point);
}

export function defineFilterPoint<T, C>(
  point: PointLifecycle & {
    id: string;
    since: string;
    description: string;
    accepts: (value: unknown, previous: T) => boolean;
  },
): FilterPoint<T, C> {
  assertFilterPoint(point);
  return Object.freeze({ ...point });
}

function isRefusal(value: unknown): value is Refusal {
  if (typeof value !== "object" || value === null) return false;
  const { messageKey, params } = value as Record<string, unknown>;
  if (typeof messageKey !== "string" || !MESSAGE_KEY.test(messageKey)) return false;
  if (params === undefined) return true;
  return (
    typeof params === "object" &&
    params !== null &&
    Object.values(params).every((v) => typeof v === "string" || typeof v === "number")
  );
}

/**
 * A point whose value is the refusals so far, starting empty. A handler may add
 * its own and may not take away another's: the answer must begin with the list
 * it was handed, so no module can switch off a rule a module before it set.
 */
export function defineRefusalPoint<C>(
  point: PointLifecycle & {
    id: string;
    since: string;
    description: string;
  },
): FilterPoint<readonly Refusal[], C> {
  return defineFilterPoint<readonly Refusal[], C>({
    ...point,
    accepts: (value, previous) =>
      Array.isArray(value) &&
      value.length >= previous.length &&
      previous.every((refusal, index) => value[index] === refusal) &&
      value.every(isRefusal),
  });
}

/** Holds a handler to its shape; `defineValueFilter` and the composition both call it. */
export function assertValueFilter(filter: ValueFilter): void {
  const name = `Value filter "${String(filter?.key)}"`;
  if (typeof filter?.key !== "string" || !HANDLER_KEY.test(filter.key)) {
    throw new Error(`${name}: its key must be <unit>.<name>, in lower case.`);
  }
  if (typeof filter.point !== "string" || !POINT_ID.test(filter.point)) {
    throw new Error(`${name} names no filter point.`);
  }
  if (!Number.isSafeInteger(filter.order)) {
    throw new Error(`${name}: \`order\` must be an integer, which decides when it runs.`);
  }
  if (typeof filter.apply !== "function") {
    throw new Error(`${name} does not implement \`apply\`.`);
  }
}

/** A handler for `point`, typed by it. */
export function defineValueFilter<T, C>(
  point: FilterPoint<T, C>,
  filter: { key: string; order: number; apply: (value: T, context: Readonly<C>) => T },
): ValueFilter<T, C> {
  const defined = Object.freeze({ ...filter, point: point.id });
  assertValueFilter(defined);
  return defined;
}
