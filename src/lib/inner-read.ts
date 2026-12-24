import { AsyncLocalStorage } from "node:async_hooks";

/**
 * A read this process makes of itself while it answers a request (#222): the
 * list a count is taken from, called as the caller.
 *
 * The rate limiter counts what an operator asked for, and they asked once, so
 * it does not count these (`rateLimit.plugin.ts`). The mark is the async scope
 * of the call, never a header or a parameter: nothing a caller sends can set it.
 */
const innerRead = new AsyncLocalStorage<true>();

/** Run one read of the process's own, marked as such to its end. */
export function asInnerRead<T>(read: () => PromiseLike<T>): Promise<T> {
  // Awaited inside: `app.inject` starts when it is awaited, not when it is called.
  return innerRead.run(true, async () => await read());
}

export function isInnerRead(): boolean {
  return innerRead.getStore() === true;
}
