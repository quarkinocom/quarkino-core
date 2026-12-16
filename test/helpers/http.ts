import type { InjectOptions } from "fastify";

/**
 * The two seams every injecting test needs (#543).
 *
 * ## Why `unknown` was expensive
 *
 * A helper written as `(body: unknown) => app.inject({ …, payload: body })`
 * reads harmlessly and is not. `payload` accepts a specific union, `unknown`
 * satisfies none of it, and once that argument fails to check TypeScript can no
 * longer pick an `inject` overload — so the call's type collapses to the
 * intersection of all three, `void & Promise<Response> & Chain`. Every
 * `.statusCode` and `.json()` written against that result then fails too.
 *
 * That is why the suite's error count looked like hundreds of independent
 * mistakes: sixteen errors in `admin-bulk.test.ts` came from ONE parameter.
 * A local `as any` at each call site would have silenced the symptom and left
 * the seam.
 */

/** Exactly what `app.inject` accepts as a body — no wider, no narrower. */
export type InjectBody = InjectOptions["payload"];

/**
 * A response body, read as the shape the endpoint documents.
 *
 * `res.json()` is `any` in light-my-request's types, which is why so many reads
 * of it type-check by accident and a few type-check into nonsense. Going
 * through here forces the caller to name the shape they are asserting against,
 * which is the thing a reader wants to know anyway.
 */
export function jsonOf<T>(res: { json: () => unknown }): T {
  return res.json() as T;
}
