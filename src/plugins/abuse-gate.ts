import type { FastifyReply, FastifyRequest } from "fastify";
import { logger } from "../lib/logger.js";
import { RateLimitedError } from "../utils/app-error.js";
import {
  activeBlocks,
  isBlocked,
  type ActiveBlock,
} from "../services/security/ip-block.service.js";
import { addressHashKey } from "../services/security/address-key.js";
import { ALL_ACTIONS } from "../services/security/sensitive-actions.js";

/**
 * Refusing a blocked address, early and cheaply (M47 T47.3c).
 *
 * ## Where it runs, and why that is the whole task
 *
 * The earliest `onRequest` hook, before authentication and before any database
 * query. A blocked request must cost almost nothing, or the block becomes the
 * attack's amplifier: an attacker who can make us do work by being refused has
 * found a better attack than the one they were blocked for.
 *
 * That is why the block set is a CACHED SNAPSHOT rather than a query. A query
 * per request would mean a blocked flood is a database flood, which is the
 * failure this hook exists to prevent.
 *
 * ## What the response says: nothing
 *
 * No reason and no expiry (AC4). A message naming the threshold tells an
 * attacker exactly how to stay under it, and one naming the expiry tells them
 * when to come back. What it DOES carry is the way out — an operator contact,
 * because false positives here are certain rather than possible: corporate NAT
 * and mobile carriers share addresses, so real people will meet this.
 *
 * ## The authenticated exception
 *
 * A session that has already proved itself is never refused by an ADDRESS rule
 * (T47.3b AC5). This is the rule that prevents a self-inflicted outage: an
 * office behind one address where one person mistypes their password must not
 * lose the building. The block still applies to everyone unauthenticated behind
 * that address, which is where the attack is.
 *
 * It is checked by the presence of a session COOKIE rather than by verifying
 * it, deliberately: verifying is the cryptographic work this hook exists to
 * avoid doing for a blocked request, and a forged cookie buys an attacker
 * nothing but a trip to the auth guard that will refuse it a moment later.
 */

/**
 * How long the snapshot may be stale.
 *
 * Ten seconds is the number that makes a false positive survivable: a lift
 * takes effect within it (T47.3d AC2), which is fast enough that an operator
 * on the phone to an affected customer can say "try now" and be right. It is
 * also long enough that a flood of blocked requests costs one query per ten
 * seconds rather than one per request.
 */
export const BLOCK_CACHE_TTL_MS = 10_000;

let snapshot: ActiveBlock[] = [];
let loadedAt = 0;
let inFlight: Promise<ActiveBlock[]> | null = null;

/**
 * The block set, refreshed at most every `BLOCK_CACHE_TTL_MS`.
 *
 * Concurrent refreshes share one query (`inFlight`): under the flood this is
 * built for, a naive implementation would start a hundred identical queries the
 * moment the cache expired.
 */
export async function blockSnapshot(): Promise<ActiveBlock[]> {
  const now = Date.now();
  if (now - loadedAt < BLOCK_CACHE_TTL_MS) return snapshot;
  if (inFlight) return inFlight;

  inFlight = activeBlocks()
    .then(async (blocks) => {
      // A block set with anything in it will be matched against the address
      // key: load it now, inside the refresh that already queried, so the
      // refusal itself never does (T47.3c AC1). Nothing blocked, nothing read.
      if (blocks.length > 0) await addressHashKey().catch(() => null);
      snapshot = blocks;
      loadedAt = Date.now();
      return blocks;
    })
    .catch((error: unknown) => {
      // The database is unreachable. Serve the last snapshot rather than
      // failing the request: the alternative is that a database blip takes the
      // whole site down, and a slightly stale block list is a far smaller
      // problem than that.
      logger.warn({ err: error }, "could not refresh the abuse-control block list");
      return snapshot;
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

/** Force the next read to reload — used by a lift, and by the tests. */
export function invalidateBlockSnapshot(): void {
  loadedAt = 0;
}

/** Test seam: drop the snapshot entirely. */
export function resetBlockSnapshotForTests(): void {
  snapshot = [];
  loadedAt = 0;
  inFlight = null;
}

/** Whether this request already carries a session, without verifying one. */
function looksAuthenticated(request: FastifyRequest): boolean {
  const cookie = request.headers.cookie;
  if (cookie && /(^|;\s*)(access_token|refresh_token)=/.test(cookie)) return true;
  const auth = request.headers.authorization;
  return typeof auth === "string" && auth.toLowerCase().startsWith("bearer ");
}

/**
 * What a blocked address is told to wait, in seconds.
 *
 * It matches the limiter's window rather than the block's real expiry, and
 * that is the point: the real expiry is exactly what AC4 forbids disclosing,
 * and a value that differed from the limiter's would be the tell all over
 * again.
 */
const RETRY_AFTER_SECONDS = 60;

export function buildAbuseGate() {
  return async function abuseGate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    // Nothing is blocked: the overwhelmingly common case, and it costs one
    // array-length check.
    const blocks = await blockSnapshot();
    if (blocks.length === 0) return;

    // A session that has already proved itself is never refused by an address
    // rule — see the note above.
    if (looksAuthenticated(request)) return;

    const address = request.ip;
    if (!address) return;

    // The gate cannot know which sensitive action a route belongs to before
    // routing, so it enforces the `*` blocks — the ones that say "this address
    // is hostile" rather than "this address is abusing one endpoint".
    // Per-action blocks are enforced where the action happens, which is the
    // only place that knows what it is.
    // The address key is loaded with the snapshot, so this costs no query. If
    // it could not be read, ranges still match (#1277).
    const key = await addressHashKey().catch(() => null);
    if (!isBlocked(blocks, address, ALL_ACTIONS, key)) return;

    // Deliberately says nothing about why or for how long (AC4) — the appeal
    // path is documented for everyone in `docs/production-checklist.md` rather
    // than hinted at here.
    //
    // 🔒 And it is byte-identical to an ordinary rate limit: same status, same
    // code, same message, same headers. Knowing WHICH refusal you face tells
    // you what to do about it — rate-limited means wait and retry, blocked
    // means change address — so a single response must not give it away. That
    // is why this THROWS the same `RateLimitedError` the limiter's
    // `errorResponseBuilder` returns — one construction, rendered by the one
    // error handler — rather than replying with a literal that happens to
    // match. `Retry-After` is set here because the limiter sets it, and its
    // absence would be the tell.
    //
    // ⚠️ The claim this comment makes is exactly "cannot tell from a SINGLE
    // response", and no more. A blocked address is refused on every request
    // regardless of rate, so waiting out the window and retrying does reveal
    // the difference. That timing oracle is inherent to blocking and no
    // response can close it; what is closed here is the class that is instant
    // and free.
    //
    // This paragraph used to claim the codes already matched. They did not,
    // from the day this gate shipped until #683 — so the claim now has a
    // checker rather than a reader:
    // `test/integration/rate-limit-indistinguishability.test.ts` compares the
    // two responses field by field.
    reply.header("retry-after", String(RETRY_AFTER_SECONDS));
    throw new RateLimitedError();
  };
}
