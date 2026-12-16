import { assertLifecycle, type PointLifecycle } from "../../modules/extension-point.js";
/**
 * Declared decoration (M76 T76.6): a module wrapping a call its owner has said
 * may be wrapped. The fourth rung of the override ladder, below a strategy and
 * above replacement: a decorator receives the implementation and calls it,
 * adding to the call (a synonym, a log line, a re-ranking) without taking its
 * place. Replacement stays forbidden; no call is declared replaceable yet.
 *
 * A **decoratable** is declared by the unit that owns the call and contributed
 * through `contributes.decoratables`, so a decorator naming a call nobody
 * declared stops the boot. A **decorator** is contributed through
 * `contributes.decorators` with an explicit `order`, unique per call: the lower
 * order is the outer wrapper, whose code runs first on the way in and last on
 * the way out. That a decorator calls what it wraps is its module's contract
 * test (`assertDecoratorCallsInner`); a decorator that does not is a
 * replacement by another name.
 */

/** Any function: `never` parameters accept every signature. */
export type AnyCall = (...args: never[]) => unknown;

export interface Decoratable<F extends AnyCall> extends PointLifecycle {
  /** `<unit>.<subject>.<act>`: the unit is the one that owns the call. */
  readonly id: string;
  readonly since: string;
  readonly description: string;
  /** Carries the call's type to `defineDecorator`; never set. */
  readonly __call?: F;
}

/** A contributed decorator, as the slot holds it. */
export interface Decorator<F = AnyCall> {
  /** Unique across every unit: `<unit>.<name>`. */
  readonly key: string;
  /** The decoratable's id. */
  readonly target: string;
  /** Lower is outer; unique on its target. */
  readonly order: number;
  decorate(inner: F): F;
}

const TARGET_ID = /^[a-z][a-z0-9_]*(?:\.[a-z][A-Za-z0-9]*){2,}$/;
const KEY = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_-]*)+$/;
const SINCE = /^\d+\.\d+\.\d+$/;

/** The unit a decoratable's id names as its owner. */
export const targetUnit = (id: string): string => id.slice(0, id.indexOf("."));

export function assertDecoratable(target: Decoratable<AnyCall>): void {
  const name = `Decoratable "${String(target?.id)}"`;
  if (typeof target?.id !== "string" || !TARGET_ID.test(target.id)) {
    throw new Error(`${name}: its id must be <unit>.<subject>.<act>, as content.search.run.`);
  }
  if (typeof target.since !== "string" || !SINCE.test(target.since)) {
    throw new Error(`${name}: \`since\` must be the version it was opened in, as 1.0.0.`);
  }
  if (typeof target.description !== "string" || target.description.trim() === "") {
    throw new Error(`${name} has no description.`);
  }
  assertLifecycle(name, target);
}

export function defineDecoratable<F extends AnyCall>(
  target: PointLifecycle & {
    id: string;
    since: string;
    description: string;
  },
): Decoratable<F> {
  assertDecoratable(target);
  return Object.freeze({ ...target });
}

export function assertDecorator(decorator: Decorator): void {
  const name = `Decorator "${String(decorator?.key)}"`;
  if (typeof decorator?.key !== "string" || !KEY.test(decorator.key)) {
    throw new Error(`${name}: its key must be <unit>.<name>, in lower case.`);
  }
  if (typeof decorator.target !== "string" || !TARGET_ID.test(decorator.target)) {
    throw new Error(`${name} names no decoratable call.`);
  }
  if (!Number.isSafeInteger(decorator.order)) {
    throw new Error(`${name}: \`order\` must be an integer, which decides how it wraps.`);
  }
  if (typeof decorator.decorate !== "function") {
    throw new Error(`${name} does not implement \`decorate\`.`);
  }
}

/** A decorator for `target`, typed by it. */
export function defineDecorator<F extends AnyCall>(
  target: Decoratable<F>,
  decorator: { key: string; order: number; decorate: (inner: F) => F },
): Decorator<F> {
  const defined = Object.freeze({ ...decorator, target: target.id });
  assertDecorator(defined);
  return defined;
}
