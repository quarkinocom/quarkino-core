import type { Redis } from "ioredis";
import { createBoundedRedisConnection } from "../../lib/queue/connection.js";
import { decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";

/**
 * The reuse interval of refresh-token rotation (`auth_refresh_reuse_seconds`,
 * D-014).
 *
 * Rotation reads the replay of a rotated token as theft and ends its session.
 * That is right for a token somebody else kept, and wrong for the client that
 * refreshed, lost the answer to a dropped connection, and asks again a second
 * later. Inside the interval such a replay is answered with the successor the
 * rotation already issued. Not with a new one: a second successor would be a
 * second living chain, and a thief's could live beside the owner's unnoticed.
 * With one, the two hold the same token, and the first to present it after the
 * other has moved on, outside the window, ends the session for both.
 *
 * ## What is kept, and where
 *
 * Only the successor's hash is in the database, so the successor itself is
 * kept here, in the secret box, for exactly the window, under the rotated
 * row's id. With the window off nothing is written. With no Redis, or no entry,
 * the replay is read as theft: the failure is closed. The connection is a
 * bounded one, because a refresh waits for it.
 */

const PREFIX = "refresh:successor:";

let client: Redis | null | undefined;

function getClient(): Redis | null {
  if (client === undefined) {
    try {
      client = createBoundedRedisConnection();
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
