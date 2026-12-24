import type { Redis } from "ioredis";
import { createRedisConnection } from "../../lib/queue/connection.js";

/**
 * The code a step-up by phone sends, held until it is typed back.
 *
 * ## Why Redis and not a row
 *
 * The same reason `challenge-spend.ts` gives: the thing stored is a
 * few-minute secret with no reporting value, and a new model owes every
 * registry an account table owes. The record that matters is written anyway:
 * a wrong code is a failed attempt in the login ledger (`proof-lockout.ts`).
 *
 * It is NOT an `otp_tokens` row on purpose. A sign-in code by challenge
 * (`POST /auth/otp/verify`) is found by its challenge id alone, so a step-up
 * code stored there could be spent as a sign-in, and a sign-in code as a
 * step-up. Keyed here by the account, a code proves one thing only.
 *
 * ## It fails CLOSED
 *
 * With no Redis nothing is stored and nothing can be checked: the send is
 * refused before a message is paid for, and a code is never accepted. The
 * person still has the door: signing in again mints a fresh step-up.
 *
 * ## One code per account, its own tries
 *
 * A second request replaces the first, so there is never more than one live
 * code to guess at. Each code has its own count of tries, made and compared
 * in one script so parallel guesses cannot all read one count, and the last
 * wrong try burns the code, as a sign-in code's does. The code is bound to the
 * number it was sent to: if the account's number moves, the code no longer
 * matches.
 */

const PREFIX = "step-up:phone-code:";

let client: Redis | null | undefined;

function getClient(): Redis | null {
  if (client === undefined) {
    try {
      client = createRedisConnection();
      client.on("error", () => {});
    } catch {
      client = null;
    }
  }
  return client;
}

/** Test seam: drop the memoised connection. */
export function resetStepUpPhoneCodeClient(): void {
  client = undefined;
}

/** Store a code for `userId`, replacing any earlier one. False when there is nowhere to keep it. */
export async function storeStepUpPhoneCode(
  userId: string,
  entry: { codeHash: string; phone: string; ttlSeconds: number },
): Promise<boolean> {
  const redis = getClient();
  if (!redis) return false;
  try {
    const key = `${PREFIX}${userId}`;
    await redis
      .multi()
      .del(key)
      .hset(key, { hash: entry.codeHash, phone: entry.phone, attempts: "0" })
      .expire(key, entry.ttlSeconds)
      .exec();
    return true;
  } catch {
    return false;
  }
}

export type StepUpPhoneCodeTry =
  | { kind: "right" }
  | { kind: "wrong"; attemptsLeft: number }
  | { kind: "none" }
  | { kind: "locked" };

/**
 * One try, counted and compared in one script: `{0}` no live code, `{-1}` its
 * tries were spent, `{1}` right (the code is spent), `{2, left}` wrong. The
 * last wrong try deletes the code.
 */
const TRY_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then return {0, 0} end
local made = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
local max = tonumber(ARGV[2])
if made > max then redis.call('DEL', KEYS[1]) return {-1, 0} end
if redis.call('HGET', KEYS[1], 'hash') == ARGV[1] and redis.call('HGET', KEYS[1], 'phone') == ARGV[3] then
  redis.call('DEL', KEYS[1])
  return {1, 0}
end
if made >= max then redis.call('DEL', KEYS[1]) end
return {2, max - made}
`;

/**
 * Try a code. `none` covers a code never sent, expired, spent, and a store
 * that cannot be reached: in every case there is nothing to compare against.
 */
export async function tryStepUpPhoneCode(
  userId: string,
  attempt: { codeHash: string; phone: string; maxAttempts: number },
): Promise<StepUpPhoneCodeTry> {
  const redis = getClient();
  if (!redis) return { kind: "none" };
  let result: unknown;
  try {
    result = await redis.eval(
      TRY_SCRIPT,
      1,
      `${PREFIX}${userId}`,
      attempt.codeHash,
      String(attempt.maxAttempts),
      attempt.phone,
    );
  } catch {
    return { kind: "none" };
  }
  const [outcome, left] = Array.isArray(result) ? result.map(Number) : [0, 0];
  if (outcome === 1) return { kind: "right" };
  if (outcome === 2) return { kind: "wrong", attemptsLeft: left ?? 0 };
  if (outcome === -1) return { kind: "locked" };
  return { kind: "none" };
}
