import type { AnyCall, Decorator } from "./define.js";

/**
 * A decorator's contract test (M76 T76.6 AC3): it calls what it wraps.
 *
 * For a module's own tests. The decorator wraps a stand-in for the owner's
 * implementation that records being called and answers `returns`; the
 * decorated call is made with `args`, and this throws unless the stand-in was
 * called. A decorator that answers without calling it has replaced the call,
 * which no declared decoratable allows.
 */
export async function assertDecoratorCallsInner<F extends AnyCall>(
  decorator: Decorator<F>,
  call: { args: Parameters<F>; returns: Awaited<ReturnType<F>> },
): Promise<void> {
  let called = 0;
  const inner = ((..._args: Parameters<F>) => {
    called += 1;
    return call.returns;
  }) as F;
  await decorator.decorate(inner)(...call.args);
  if (called === 0) {
    throw new Error(
      `The decorator "${decorator.key}" on ${decorator.target} answered without calling the ` +
        "implementation it wraps. A decorator adds to the call; replacing it is not allowed.",
    );
  }
}
