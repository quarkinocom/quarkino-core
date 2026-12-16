import type { Redis } from "ioredis";
import { createRedisConnection } from "../../lib/queue/connection.js";

/**
 * A second-factor challenge is spent once (#838).
 *
 * The challenge is a bare JWT with a five-minute life: no `jti`, no row, and
 * `completeTwoFactorLogin` never marked it used. So one challenge could be
 * redeemed as many times as its holder had second factors to present, for the
 * whole window — one login attempt, several sessions, and **two live refresh
 * chains** of which the browser keeps only the last. The other survives,
 * unrevoked, until somebody presses `POST /auth/logout-all`, which nobody has a
 * reason to press.
 *
 * ## Why Redis and not a row
 *
 * A `TwoFactorChallenge` model would also do it and would make the attempt
 * auditable, which is a real advantage. It is not worth what it costs here: a
 * new Prisma model in this repository owes nine registry files and seven
 * declarations — organisation scoping, the leakage matrix, export sections,
 * retention — and the thing being stored is a five-minute marker with no
 * reporting value. The audit that matters already exists: `recordAttempt` writes
 * the redemption, spent or refused, and that is the row an investigation reads.
 *
 * The `SET … NX` shape is the one `report-jobs.ts` already uses for a claim.
 *
 * ## 🔴 It fails OPEN, and that is the decision rather than an oversight
 *
 * `impersonation-cache.ts` next door fails CLOSED and says why: the safe wrong
 * answer to "has this session been stopped" is yes, because an operator who
 * cannot impersonate still has their own access. The safe wrong answer here
 * points the other way.
 *
 * Failing closed would mean that while Redis is unavailable **nobody with a
 * second factor can sign in at all** — every redemption refused, on the login
 * path, for the accounts that took the most care. That is the failure mode #841
 * is about: a security control that locks out the people entitled to get in is
 * one that gets switched off, after which the account is less safe than before
 * the control existed.
 *
 * Failing open costs the reuse window back, and that window was never a bypass:
 * redeeming still requires a valid second factor, so anybody able to spend a
 * challenge twice could already have spent it once. The thing it buys the
 * attacker is a second live refresh chain — worth closing, not worth an outage.
 *
 * So: no Redis, no spend check, sign-in proceeds. The property degrades to what
 * it was before this file existed rather than to a locked door.
 */

const PREFIX = "2fa:challenge:";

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

/** Test seam — drop the memoised connection so a suite can swap it. */
export function resetChallengeSpendClient(): void {
  client = undefined;
}

/**
 * Claim this challenge. `true` means the caller won it and may proceed.
 *
 * `ttlSeconds` is the challenge's own life: a marker that outlived the token
 * would keep refusing a `jti` no longer redeemable anyway, and one that expired
 * first would re-open the window it exists to close.
 */
export async function spendChallenge(jti: string, ttlSeconds: number): Promise<boolean> {
  const redis = getClient();
  if (!redis) return true;
  try {
    const claimed = await redis.set(`${PREFIX}${jti}`, "1", "EX", ttlSeconds, "NX");
    return claimed === "OK";
  } catch {
    return true;
  }
}
