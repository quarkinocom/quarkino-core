import type { FastifyReply, FastifyRequest } from "fastify";
import { logger } from "../lib/logger.js";
import { RateLimitedError } from "../utils/app-error.js";
import {
  activeBlocks,
  isBlocked,
  noteAbuseFailure,
  type ActiveBlock,
} from "../services/security/ip-block.service.js";
import { addressHashKey } from "../services/security/address-key.js";
import { ALL_ACTIONS, sensitiveActionPolicy } from "../services/security/sensitive-actions.js";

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
 * A session that has already proved itself is never refused by an ADDRESS-wide
 * block (T47.3b AC5). This is the rule that prevents a self-inflicted outage:
 * an office behind one address where one person mistypes their password must
 * not lose the building. The block still applies to everyone unauthenticated
 * behind that address, which is where the attack is.
 *
 * "Proved itself" means an access token whose signature verifies (F-002). It
 * used to mean a cookie NAMED `access_token`, or any `Bearer` text, on the
 * argument that a forged one only buys a trip to the auth guard: but sign-in,
 * reset and forms have no auth guard, so one made-up cookie lifted the block on
 * exactly the doors it exists for. The signature is checked only for a request
 * the block set already matches, so an address nobody blocked pays nothing for
 * it, and an HMAC is not the query this hook exists to avoid.
 *
 * Two doors take a credential the signature cannot speak for, and keep the
 * exception on that credential's presence alone: the session renewal (its
 * refresh token is opaque, and an office whose access tokens expire must not
 * be signed out by a colleague's typo) and the routes of a service client (its
 * key is looked up by its own guard). Neither is a door a block exists for.
 *
 * ## Blocks on one action
 *
 * A block can cover one sensitive action rather than everything (F-001). The
 * gate cannot know a route's action before routing, but it runs after it: a
 * route names the actions it performs in `config.abuseActions`, and a block on
 * any of them refuses it here, with the same answer as a `*` block. Such a
 * block refuses a signed-in caller too, on that route only: it says "this
 * address abuses this one thing", and the one thing is what stops, not the
 * building.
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

declare module "fastify" {
  interface FastifyContextConfig {
    /**
     * The sensitive actions this route performs (`sensitive-actions.ts`): a block
     * on any of them refuses it at the gate (F-001). Checked at boot.
     */
    abuseActions?: readonly string[];
    /**
     * This route renews a session from a refresh token, which the gate cannot
     * verify: its presence keeps the authenticated exception (F-002).
     */
    abuseSessionRenewal?: boolean;
    /**
     * The statuses that count as a FAILURE of this route's `abuseActions`
     * (F-260): a refusal an attacker earns, such as a code request for an
     * identifier that is not one, or a reset with a token that is not one. A
     * route whose failures are counted by its own service (sign-in, the code
     * check) names none, or they would be counted twice.
     */
    abuseFailureStatuses?: readonly number[];
  }
}

/** The token a request presents, the way `@fastify/jwt` would find it. */
function presentedAccessToken(request: FastifyRequest): string | undefined {
  const auth = request.headers.authorization;
  if (typeof auth === "string") {
    const match = /^Bearer +(\S+)$/i.exec(auth.trim());
    if (match) return match[1];
  }
  const cookie = request.headers.cookie;
  if (!cookie) return undefined;
  const match = /(?:^|;\s*)access_token=([^;]+)/.exec(cookie);
  return match?.[1];
}

/** Whether this request carries an access token whose signature verifies. */
function provesSession(request: FastifyRequest): boolean {
  const token = presentedAccessToken(request);
  if (!token) return false;
  try {
    request.server.jwt.verify(token);
    return true;
  } catch {
    return false;
  }
}

/** Whether the route takes a credential the gate cannot verify, and one is presented. */
function presentsUncheckableCredential(request: FastifyRequest): boolean {
  const config = request.routeOptions.config;
  if (config?.abuseSessionRenewal) {
    const cookie = request.headers.cookie ?? "";
    if (/(^|;\s*)refresh_token=/.test(cookie)) return true;
    if (request.headers["x-session-transport"] === "token") return true;
  }
  const schema = request.routeOptions.schema as Record<string, unknown> | undefined;
  if (schema?.["x-client-scope"] !== undefined) {
    return typeof request.headers.authorization === "string";
  }
  return false;
}

/** Refuse at boot a route that names an action nobody declared. */
export function assertAbuseActionsDeclared(
  url: string,
  config:
    { abuseActions?: readonly string[]; abuseFailureStatuses?: readonly number[] } | undefined,
): void {
  for (const action of config?.abuseActions ?? []) {
    if (!sensitiveActionPolicy(action)) {
      throw new Error(`Route ${url} names an undeclared sensitive action "${action}".`);
    }
  }
  if (config?.abuseFailureStatuses?.length && !config.abuseActions?.length) {
    throw new Error(`Route ${url} counts failures of no sensitive action.`);
  }
}

/** Requests the gate itself refused: a refusal of a block is not a new failure. */
const refusedAtGate = new WeakSet<FastifyRequest>();

/**
 * Count a route's refusals against its sensitive actions (F-260).
 *
 * The threshold of an action trips only if something counts its failures, and
 * until this ran only the sign-in record and the reaction controller did: six
 * of the eight actions showed an operator a threshold that could not be
 * reached. A route says which of its statuses are failures
 * (`abuseFailureStatuses`); this records each one after the answer has gone,
 * so it adds nothing to the response time and cannot turn it into a 500.
 */
export function buildAbuseFailureCounter() {
  return async function countAbuseFailure(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const config = request.routeOptions.config;
    const statuses = config?.abuseFailureStatuses;
    if (!statuses?.includes(reply.statusCode)) return;
    if (refusedAtGate.has(request) || !request.ip) return;
    for (const action of config?.abuseActions ?? []) {
      await noteAbuseFailure(request.ip, action, request.log);
    }
  };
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

    const address = request.ip;
    if (!address) return;

    // The address key is loaded with the snapshot, so this costs no query. If
    // it could not be read, ranges still match (#1277).
    const key = await addressHashKey().catch(() => null);

    // A block on an action this route performs refuses it whoever asks: see
    // "Blocks on one action" above (F-001).
    const actions = request.routeOptions.config?.abuseActions ?? [];
    const actionBlocked = actions.some((action) => isBlocked(blocks, address, action, key));

    if (!actionBlocked) {
      // Otherwise only the `*` blocks are enforced here, the ones that say
      // "this address is hostile"; and a session that has proved itself is never
      // refused by one, see the note above. The signature is checked only now,
      // for an address the block set matches.
      if (!isBlocked(blocks, address, ALL_ACTIONS, key)) return;
      if (presentsUncheckableCredential(request) || provesSession(request)) return;
    }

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
    refusedAtGate.add(request);
    throw new RateLimitedError();
  };
}
