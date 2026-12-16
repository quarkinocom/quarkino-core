import { composedDerived } from "../../modules/composed.js";
import type { AnyCall, Decoratable, Decorator } from "./define.js";

/**
 * The decorators composed where this runs (M76 T76.6), by the call they wrap,
 * outermost first. The core ships none, so with nothing composed every call is
 * its owner's own.
 */

const NONE: readonly Decorator[] = [];

const BY_TARGET = composedDerived<Decorator, ReadonlyMap<string, readonly Decorator[]>>(
  "decorators",
  NONE,
  (entries) => {
    const byTarget = new Map<string, Decorator[]>();
    for (const entry of entries) {
      const decorators = byTarget.get(entry.target) ?? [];
      decorators.push(entry);
      byTarget.set(entry.target, decorators);
    }
    return new Map(
      [...byTarget].map(([target, decorators]) => [
        target,
        Object.freeze(decorators.sort((a, b) => a.order - b.order)),
      ]),
    );
  },
);

const wrapped = new WeakMap<readonly Decorator[], WeakMap<AnyCall, AnyCall>>();

/**
 * `call`, wrapped by the decorators composed for `target`: the lowest order
 * outermost. With none composed, `call` itself, after one map lookup.
 */
export function decorated<F extends AnyCall>(target: Decoratable<F>, call: F): F {
  const decorators = BY_TARGET().get(target.id);
  if (decorators === undefined) return call;
  let byCall = wrapped.get(decorators);
  if (byCall === undefined) {
    byCall = new WeakMap();
    wrapped.set(decorators, byCall);
  }
  let chain = byCall.get(call) as F | undefined;
  if (chain === undefined) {
    chain = call;
    // Innermost first: the highest order wraps the call, the lowest wraps them all.
    for (const decorator of [...decorators].reverse()) {
      chain = (decorator as Decorator<F>).decorate(chain);
    }
    byCall.set(call, chain);
  }
  return chain;
}
