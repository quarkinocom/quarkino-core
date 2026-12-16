import { LimitReachedError } from "../../utils/app-error.js";
import { countAndRead } from "../security/degradable-counter.js";
import { assertLimitKey, counterKey } from "./keys.js";

/**
 * A count a module keeps: "fifteen of these a minute for this person" (M81
 * T81.18).
 *
 * ## What kind of count this is
 *
 * A **fixed window**, over the counter the core already runs
 * (`degradable-counter.ts`, D47.2): the window opens at the first hit and ends
 * `windowSeconds` later, whatever came in between. It is one INCR, it costs one
 * key per name, and it has one known weakness: the count starts again at the
 * edge, so a caller who spends a whole allowance at the end of one window and
 * another at the start of the next has done twice the limit in a moment. A
 * sliding window removes that for the price of a second counter and an
 * estimate (Cloudflare measured theirs at 0.003% of requests wrongly judged:
 * https://blog.cloudflare.com/counting-things-a-lot-of-different-things/); a
 * log of timestamps removes it exactly, for the price of one entry per hit.
 * Neither is needed to keep a person from sending a hundred messages a minute,
 * which is what this is for. Where the edge matters, choose a limit that is
 * safe at twice its number.
 *
 * ## What it does when the store is gone
 *
 * The counter's rule. By default each process counts on its own against the
 * limit divided by `EXPECTED_INSTANCES`: less exact, still bounded.
 * `failClosed` refuses instead, for the count that protects something an
 * attacker would multiply by the number of processes.
 */

export interface LimitRule {
  /** How many are allowed in one window. */
  readonly limit: number;
  /** How long a window lasts, from its first hit. */
  readonly windowSeconds: number;
  /** Refuse while the store is unreachable, rather than count in this process alone. */
  readonly failClosed?: boolean;
}

export interface LimitResult {
  readonly allowed: boolean;
  /** How many more the window allows after this one. */
  readonly remaining: number;
  /** Seconds until the window ends, where this one was refused; 0 where it was allowed. */
  readonly retryAfterSeconds: number;
}

const wholeAndPositive = (value: number): boolean => Number.isInteger(value) && value >= 1;

/** How many API processes share a limit: read only while the store is gone (D47.2). */
function expectedInstances(): number {
  const configured = Number(process.env.EXPECTED_INSTANCES);
  return wholeAndPositive(configured) ? configured : 1;
}

/** Count one, and say whether it is within the limit. A refused hit is counted too. */
export async function hit(key: string, rule: LimitRule): Promise<LimitResult> {
  assertLimitKey(key);
  if (!wholeAndPositive(rule.limit) || !wholeAndPositive(rule.windowSeconds)) {
    throw new Error(`The limit "${key}" needs a whole limit and a whole windowSeconds, 1 or more.`);
  }
  const reading = await countAndRead(counterKey(key), {
    limit: rule.limit,
    windowSeconds: rule.windowSeconds,
    expectedInstances: expectedInstances(),
    failClosed: rule.failClosed ?? false,
  });
  return {
    allowed: reading.verdict.allowed,
    remaining: reading.remaining,
    retryAfterSeconds: reading.retryAfterSeconds,
  };
}

/**
 * The 429 for a refused hit, under the module's own key. Thrown from a
 * service or a route; the answer carries `Retry-After`, and the envelope
 * repeats it as `details.retryAfterSeconds`.
 */
export function tooManyRequests(result: LimitResult, messageKey: string): LimitReachedError {
  return new LimitReachedError(result.retryAfterSeconds, { messageKey });
}
