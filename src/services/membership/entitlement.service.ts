import { prisma } from "../../database/prisma.js";
import {
  bustEntitlements,
  getCachedEntitlements,
  setCachedEntitlements,
  type CachedSubscriptionRow,
} from "../../lib/cache/entitlement-cache.js";
import { isEntitlementKey } from "./entitlement-registry.js";
import { defaultGraceDays, isInGrace } from "./subscription.service.js";

/**
 * Is this person entitled to this? (M48 T48.2a)
 *
 * #114's argument stated exactly: a gate checked in four places is a gate with
 * four bugs. One service answers the question, every read path composes it, and
 * nothing re-implements it.
 *
 * ## It COMPOSES with permissions; it does not duplicate them
 *
 * A permission is what an OPERATOR may do (`services/authz/`). An entitlement
 * is what a CUSTOMER has bought. They are different questions with different
 * subjects, and the seam is deliberately absolute: nothing here reads a
 * capability, and holding `content:manage` grants no entitlement (AC5). An
 * operator who needs to see gated content sees it through the admin surface,
 * which is gated on the capability — not by the storefront quietly treating
 * them as a member.
 *
 * ## Grace gives REDUCED access (D48.2)
 *
 * The entitlement itself still resolves TRUE during grace. What narrows is
 * WHICH CONTENT it reaches, and that is decided at the gate rather than here:
 * content published before the expiry stays reachable, content published after
 * it does not. Resolving false during grace would make grace an outage; making
 * it a content-date comparison at the gate needs no per-item bookkeeping and is
 * explainable to a customer in one sentence.
 *
 * {@link resolveEntitlements} therefore returns the grace boundary alongside
 * the keys, so a gate can apply D48.2 without a second query.
 */

/** What a person holds, and the date any of it is bounded by. */
export interface ResolvedEntitlements {
  /** The declared keys their active subscriptions confer. */
  keys: ReadonlySet<string>;
  /**
   * The earliest expiry among subscriptions currently in GRACE, or null when
   * none is. Content published after this is out of reach (D48.2).
   *
   * The EARLIEST rather than the latest, because it is a bound on what a
   * lapsing membership may still reach and the safe direction is the tighter
   * one. A member holding two memberships, one lapsed and one current, is not
   * narrowed at all — `graceBoundary` is null unless every source of a key is
   * in grace, which {@link entitlementBoundary} decides.
   */
  graceBoundary: Date | null;
  /** True when at least one active subscription is inside its grace period. */
  inGrace: boolean;
}

const NONE: ResolvedEntitlements = { keys: new Set(), graceBoundary: null, inGrace: false };

/**
 * Everything this person holds right now.
 *
 * A guest holds nothing — and says so without a query, because the storefront's
 * commonest reader is anonymous and a database round trip per gated block would
 * be the whole cost of gating.
 */
export interface EntitlementQuery {
  at?: Date;
  /**
   * The organisation the read is happening in. **Every gate must pass this.**
   *
   * 🔒 Without it, a membership bought from organisation B grants access to
   * organisation A's members-only content — the exact gated-content leak T48.2b
   * exists to prevent, and it looks entirely ordinary from the outside: one
   * customer, one active subscription, access granted. No error, no empty
   * result, nothing to notice.
   *
   * The shape is an INSTANCE-scoped parent (`User` — an account belongs to the
   * instance) with an ORGANISATION-scoped child (`Subscription`, through its
   * plan). "An account belongs to the instance" is TRUE, and it is exactly the
   * sentence that stops somebody thinking about organisations right before they
   * aggregate something that is not the instance's.
   *
   * It is optional only because the ACCOUNT surface legitimately shows a person
   * everything they hold across every organisation they have bought from. That
   * read is the person's own data; a gate's read is a tenant's content, and the
   * two want different answers.
   */
  organizationId?: string;
}

export async function resolveEntitlements(
  userId: string | null | undefined,
  query: EntitlementQuery = {},
): Promise<ResolvedEntitlements> {
  if (!userId) return NONE;
  const at = query.at ?? new Date();
  const rows = await subscriptionRowsOf(userId, query.organizationId);
  return entitlementsFrom(await withDerivedGrace(rows, at), at);
}

/** What one reader holds, by the organisation that sold it. */
export type HeldEntitlements = ReadonlyMap<string, ResolvedEntitlements>;

/**
 * What this person holds, per organisation: {@link resolveEntitlements} narrowed
 * to each organisation they have bought from, in one resolution.
 *
 * For a list whose rows may belong to several organisations (#336). A list
 * cannot name ONE organisation to narrow by, and the un-narrowed answer opens
 * one shop's members-only rows to another shop's members, which the row's own
 * page refuses them.
 *
 * Organisations that confer nothing right now are left out; a guest's map is empty.
 */
export async function resolveHeldEntitlements(
  userId: string | null | undefined,
  at: Date = new Date(),
): Promise<HeldEntitlements> {
  const held = new Map<string, ResolvedEntitlements>();
  if (!userId) return held;
  const rows = await withDerivedGrace(await subscriptionRowsOf(userId), at);
  for (const organizationId of new Set(rows.map((row) => row.plan.organizationId))) {
    const own = entitlementsFrom(
      rows.filter((row) => row.plan.organizationId === organizationId),
      at,
    );
    if (own.keys.size > 0) held.set(organizationId, own);
  }
  return held;
}

/** The person's active subscriptions, at one organisation or at all, from the cache or the database. */
async function subscriptionRowsOf(userId: string, organizationId?: string): Promise<ActiveRow[]> {
  // The cache saves the QUERY; every time-dependent decision is made live.
  // Caching the resolved KEYS instead would make the cached value a function of
  // the clock as well as of the data — a set resolved a minute ago is wrong now
  // if a term ended in between, and a caller asking about a different moment
  // would get the answer for the moment the cache was filled.
  const cached = await getCachedEntitlements(userId);
  const all = cached ? cached.map(fromCache) : await activeRowsFor(userId);
  if (!cached) await setCachedEntitlements(userId, all.map(toCache));

  // The narrowing, applied to the ROWS rather than to the query, so one cache
  // entry per person serves every organisation. A key per (person,
  // organisation) would multiply the entries and, worse, make the un-narrowed
  // read a different key that could go stale separately from the narrowed ones.
  return organizationId ? all.filter((row) => row.plan.organizationId === organizationId) : all;
}

/** What these subscriptions confer at `at`. */
function entitlementsFrom(rows: ActiveRow[], at: Date): ResolvedEntitlements {
  const keys = new Set<string>();
  for (const row of rows) {
    if (!isUsable(row, at)) continue;
    // Filtered against the registry on the way OUT as well as on the way in. A
    // plan written before a key was retired would otherwise keep conferring
    // something no read path checks any more, which is a promise the server
    // silently stopped keeping.
    for (const key of row.plan.entitlements) if (isEntitlementKey(key)) keys.add(key);
  }

  const boundary = keys.size > 0 ? boundaryFrom(rows, at) : null;
  return { keys, graceBoundary: boundary, inGrace: boundary !== null };
}

/** Does this person hold this entitlement? The single question every gate asks. */
export async function hasEntitlement(
  userId: string | null | undefined,
  key: string,
  query: EntitlementQuery = {},
): Promise<boolean> {
  const resolved = await resolveEntitlements(userId, query);
  return resolved.keys.has(key);
}

/**
 * Resolve once for a LIST of anything (AC4).
 *
 * The reason this exists is arithmetic: gating a page of fifty entries by
 * asking per row is fifty resolutions, and the entitlement set does not vary by
 * row. Callers resolve once and test the set per row — which is why
 * {@link ResolvedEntitlements} is returned as a set rather than hidden behind a
 * per-key async call.
 *
 * `entitlement.test.ts` asserts the query COUNT rather than the wall time,
 * because a timing assertion would pass on a fast machine and prove nothing.
 */
export async function resolveEntitlementsForList(
  userId: string | null | undefined,
  query: EntitlementQuery = {},
): Promise<ResolvedEntitlements> {
  return resolveEntitlements(userId, query);
}

/** Invalidate on every subscription state change (AC3). */
export async function invalidateEntitlements(userId: string): Promise<void> {
  await bustEntitlements(userId);
}

/** Invalidate for EVERYBODY — a plan's entitlements changed. */
export async function invalidateAllEntitlements(): Promise<void> {
  await bustEntitlements();
}

type ActiveRow = {
  status: "PENDING" | "ACTIVE" | "EXPIRED" | "CANCELLED" | "SUSPENDED";
  startsAt: Date;
  endsAt: Date | null;
  graceEndsAt: Date | null;
  /**
   * What is left of a metered plan's allowance. Null when the plan has none.
   *
   * Carried into the resolver because DEPLETION ENDS THE ENTITLEMENT (T48.3a
   * AC4), and for a both-limits plan whichever bound is reached first ends it
   * (AC5). Reading it here rather than at each gate is what makes "whichever
   * first" one rule instead of two that can disagree.
   */
  quotaRemaining: number | null;
  plan: {
    entitlements: string[];
    organizationId: string;
    quotaAmount: number | null;
    /** The plan's own grace, in days; null follows the instance's default. */
    graceDays?: number | null;
  };
};

/**
 * The grace a row has earned though no sweep has written it yet (F-524).
 *
 * The sweep that sets `graceEndsAt` runs hourly, so for up to an hour after a
 * term ended a member was neither inside it nor in grace: no access at every
 * renewal that had not yet been charged. The plan's own grace (or the
 * instance's default) is derived from the end here, the same sum the sweep
 * makes, so the answer does not depend on when the worker last ran. A written
 * `graceEndsAt` always wins.
 */
async function withDerivedGrace(rows: ActiveRow[], at: Date): Promise<ActiveRow[]> {
  const needs = (row: ActiveRow) =>
    row.endsAt !== null && row.graceEndsAt === null && at > row.endsAt;
  if (!rows.some(needs)) return rows;
  const fallback = await defaultGraceDays();
  return rows.map((row) =>
    needs(row)
      ? {
          ...row,
          graceEndsAt: new Date(
            row.endsAt!.getTime() + (row.plan.graceDays ?? fallback) * 86_400_000,
          ),
        }
      : row,
  );
}

function toCache(row: ActiveRow): CachedSubscriptionRow {
  return {
    status: row.status,
    organizationId: row.plan.organizationId,
    quotaRemaining: row.quotaRemaining,
    quotaAmount: row.plan.quotaAmount,
    graceDays: row.plan.graceDays ?? null,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
    graceEndsAt: row.graceEndsAt?.toISOString() ?? null,
    entitlements: row.plan.entitlements,
  };
}

function fromCache(row: CachedSubscriptionRow): ActiveRow {
  return {
    status: row.status as ActiveRow["status"],
    startsAt: new Date(row.startsAt),
    endsAt: row.endsAt === null ? null : new Date(row.endsAt),
    graceEndsAt: row.graceEndsAt === null ? null : new Date(row.graceEndsAt),
    quotaRemaining: row.quotaRemaining,
    plan: {
      entitlements: row.entitlements,
      organizationId: row.organizationId,
      quotaAmount: row.quotaAmount,
      graceDays: row.graceDays ?? null,
    },
  };
}

async function activeRowsFor(userId: string): Promise<ActiveRow[]> {
  return prisma.subscription.findMany({
    where: { userId, status: "ACTIVE" },
    select: {
      status: true,
      startsAt: true,
      endsAt: true,
      graceEndsAt: true,
      quotaRemaining: true,
      plan: {
        select: { entitlements: true, organizationId: true, quotaAmount: true, graceDays: true },
      },
    },
  });
}

/**
 * Is this subscription entitling anything at `at`?
 *
 * `ACTIVE` is not sufficient on its own: a subscription whose term has ended
 * and whose grace has also ended is still `ACTIVE` in the row until the sweep
 * moves it (T48.3b), and access must stop at the DATE rather than at the moment
 * a worker happens to run. The sweep tidies the row; this decides the answer.
 *
 * That ordering is the control for AC5 — "a member whose subscription expires
 * loses access on the next request" — and it is why the gate cannot simply
 * trust `status`.
 */
function isUsable(row: ActiveRow, at: Date): boolean {
  if (row.status !== "ACTIVE") return false;
  if (at < row.startsAt) return false;

  // WHICHEVER LIMIT IS REACHED FIRST (T48.3a AC5). Both bounds are tested here,
  // in one place, so a both-limits plan cannot end by one rule on one surface
  // and a different rule on another. A metered plan whose allowance is gone
  // stops entitling even though its term has weeks to run; a timed plan stops
  // at its date even with allowance left.
  if (row.plan.quotaAmount !== null && (row.quotaRemaining ?? row.plan.quotaAmount) <= 0) {
    return false;
  }

  if (!row.endsAt) return true; // a pure quota plan; the check above ends it
  if (at <= row.endsAt) return true;
  // Past the end: only grace keeps it alive, and only until grace ends.
  return row.graceEndsAt !== null && at <= row.graceEndsAt;
}

/**
 * The date a lapsing member's reach is bounded by (D48.2), or null.
 *
 * Null whenever ANY usable subscription is still inside its term, because a
 * member who holds a current membership is not lapsing at all — narrowing them
 * because a second, older membership is in grace would take away access they
 * are paying for right now.
 */
function boundaryFrom(rows: ActiveRow[], at: Date): Date | null {
  const usable = rows.filter((row) => isUsable(row, at));
  if (usable.length === 0) return null;
  if (usable.some((row) => !isInGrace(row, at))) return null;
  const ends = usable.map((row) => row.endsAt).filter((d): d is Date => d !== null);
  if (ends.length === 0) return null;
  return ends.reduce((earliest, d) => (d < earliest ? d : earliest));
}
