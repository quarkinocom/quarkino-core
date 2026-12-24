import type { Redis } from "ioredis";
import { createRedisConnection } from "../../lib/queue/connection.js";
import { decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";

/**
 * The reuse interval of refresh-token rotation (`auth_refresh_reuse_seconds`).
 *
 * Rotation refuses a rotated token and reads its replay as theft, revoking
 * every session of the account. That is right for a token an attacker kept,
 * and wrong for the client that refreshed, lost the answer to a dropped
 * connection or a closed tab, and sends the same token again a second later:
 * its owner is signed out everywhere for a flaky network.
 *
 * Auth0 answers this with a "reuse interval" (its rotation overlap period, the
 * `leeway` of the Management API: off by default; inside it a reuse of the
 * previous token is not a breach; after it the family is revoked). Auth0
 * issues a NEW rotating token inside the window. This answers with the
 * successor the rotation already issued instead, so the client ends holding
 * the one live token of its session and no second chain ever exists: the
 * replay changes nothing. After the window, or for any older token, it is
 * theft as before.
 *
 * ## What is kept, and where
 *
 * Only the successor's hash is in the database, so the successor itself is
 * kept here, in the secret box, for exactly the window, under the rotated
 * row's id. With the window off nothing is written. With no Redis, or no entry,
 * the replay is read as theft, which is what it was before this existed: the
 * failure is closed.
 */

const PREFIX = "refresh:successor:";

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
export function resetRefreshReuseClient(): void {
  client = undefined;
}

export interface KeptSuccessor {
  refreshToken: string;
  refreshTokenId: string;
}

/** Keep the successor of `rotatedId` for `seconds`. A store that fails keeps nothing. */
export async function keepSuccessor(
  rotatedId: string,
  successor: KeptSuccessor,
  seconds: number,
): Promise<void> {
  const redis = getClient();
  if (!redis || seconds <= 0) return;
  try {
    await redis.set(
      `${PREFIX}${rotatedId}`,
      encryptSecret(JSON.stringify(successor)),
      "EX",
      seconds,
    );
  } catch {
    // Nothing kept: a replay is then read as theft, as before.
  }
}

/** The successor kept for `rotatedId`, or null. */
export async function keptSuccessorOf(rotatedId: string): Promise<KeptSuccessor | null> {
  const redis = getClient();
  if (!redis) return null;
  try {
    const blob = await redis.get(`${PREFIX}${rotatedId}`);
    if (!blob) return null;
    const parsed = JSON.parse(decryptSecret(blob)) as Partial<KeptSuccessor>;
    return typeof parsed.refreshToken === "string" && typeof parsed.refreshTokenId === "string"
      ? { refreshToken: parsed.refreshToken, refreshTokenId: parsed.refreshTokenId }
      : null;
  } catch {
    return null;
  }
}
