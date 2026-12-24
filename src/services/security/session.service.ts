import { firstNameOf } from "../user/addressee.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import {
  findRefreshTokenForUser,
  listActiveRefreshTokensForUserPage,
  revokeAllRefreshTokensForUser,
  revokeOtherRefreshTokensForUser,
  revokeRefreshTokenForUser,
} from "../../repositories/auth/refresh-token.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { defaultListContract, type ListQueryInput } from "../../utils/list-query.js";
import { prisma } from "../../database/prisma.js";
import { AuditAction } from "../audit/audit.service.js";
import { assertOutranksEveryRoleOf } from "../authz/guards.js";
import { actorFromUser, resolveAdminActors, unknownActor, type ActorRef } from "../actor/actor.js";
import { isImpersonationLive } from "../../lib/cache/impersonation-cache.js";
import { notify } from "../notifications/notify.js";
import { IMPERSONATION_TOKEN_TTL } from "../../config/constants.js";
import { parseDurationToMs } from "../../utils/duration.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Self-service session (device) management (M20 T20.8). Every operation is
 * scoped to the acting user, and the raw refresh token is only ever hashed —
 * never stored or returned — so a listing can flag the "current" session
 * without exposing any token material.
 */

export interface SessionDTO {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  /** How the session's tokens travel (M80 T80.11). Null for a support visit. */
  transport: "cookie" | "token" | null;
  /** What the client called its device (`X-Device-Id`), when it said. */
  deviceId: string | null;
  createdAt: string;
  current: boolean;
  /**
   * What kind of session this is (M34 T34.2a). ALWAYS present, including on an
   * ordinary one: a client that inferred "not support" from a missing field
   * would render a support visit as somebody's phone the day the field slipped.
   */
  kind: "device" | "support";
  /**
   * The operator, when this is a support visit. Null otherwise.
   *
   * The owner decided (2026-08-26) that a support session APPEARS in the
   * customer's own directory. Hiding it is what most products do and it
   * contradicts this milestone's thesis — the fact is meant to be unmistakable,
   * and the directory is the first place a worried customer looks.
   */
  supportOperator: ActorRef | null;
  /** When a support visit ends on its own. Null for a device session. */
  expiresAt: string | null;
}

/**
 * A support visit, reconstructed from the audit trail.
 *
 * There is no row to list: an impersonation token IS the session (T34.1a), so
 * nothing was written to `RefreshToken` and nothing here can be joined. The
 * trail is what remains — `impersonation.start` records the operator, the
 * moment and the expiry — and reading it back is honest rather than clever: it
 * shows exactly what the audit log would show an investigator.
 *
 * Bounded by the token's own lifetime, so the query only ever looks at the last
 * few minutes, and then filtered by the same live-check every request makes.
 */
async function liveSupportSessions(userId: string): Promise<SessionDTO[]> {
  const since = new Date(Date.now() - parseDurationToMs(IMPERSONATION_TOKEN_TTL));
  const starts = await prisma.auditLog.findMany({
    where: { action: AuditAction.ImpersonationStart, targetId: userId, createdAt: { gte: since } },
    orderBy: { createdAt: "desc" },
    select: { id: true, actorId: true, createdAt: true, metadata: true },
  });
  if (starts.length === 0) return [];

  const operators = await resolveAdminActors(starts.map((row) => row.actorId));
  const out: SessionDTO[] = [];
  for (const row of starts) {
    if (!row.actorId) continue;
    const expiresAt = expiryOf(row.metadata);
    if (!expiresAt || expiresAt.getTime() <= Date.now()) continue;
    // The same question every request of that session asks. A visit the
    // operator stopped is not a visit the customer should still be warned about.
    const iat = Math.floor(row.createdAt.getTime() / 1000);
    if (!(await isImpersonationLive(row.actorId, iat))) continue;

    out.push({
      id: row.id,
      ipAddress: null,
      userAgent: null,
      transport: null,
      deviceId: null,
      createdAt: row.createdAt.toISOString(),
      current: false,
      kind: "support",
      supportOperator: operators.get(row.actorId) ?? unknownActor(row.actorId),
      expiresAt: expiresAt.toISOString(),
    });
  }
  return out;
}

function expiryOf(metadata: unknown): Date | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const raw = (metadata as { expiresAt?: unknown }).expiresAt;
  if (typeof raw !== "string") return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * The user's active sessions. `current` is flagged only when the caller's own
 * refresh cookie resolves to one of the rows; when it can't be resolved the flag
 * is simply `false` for all (we never guess).
 *
 * Support visits are listed FIRST and counted in the total. They are the thing
 * somebody opening this screen is most likely to be looking for, and burying
 * them below three phones on page two would be hiding them by layout.
 */
export async function listSessions(
  userId: string,
  currentSessionId?: string,
  query: ListQueryInput = {},
) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = defaultListContract.resolve(query, dateContext);
  const [{ rows, total }, support] = await Promise.all([
    listActiveRefreshTokensForUserPage(userId, {
      filter: where,
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    liveSupportSessions(userId),
  ]);
  const devices: SessionDTO[] = rows.map((row) => ({
    id: row.id,
    ipAddress: row.ipAddress,
    userAgent: row.userAgent,
    transport: row.transport === "token" ? "token" : "cookie",
    deviceId: row.deviceId,
    createdAt: row.createdAt.toISOString(),
    current: currentSessionId !== undefined && row.id === currentSessionId,
    kind: "device",
    supportOperator: null,
    expiresAt: null,
  }));
  return {
    // Only on the first page: a support visit is not a row in the paged query,
    // so repeating it on every page would make three phones look like six.
    sessions: page.skip === 0 ? [...support, ...devices] : devices,
    ...pageMeta(total + support.length, page),
  };
}

/**
 * Revoke one of the user's own sessions; 404 if the id isn't theirs.
 *
 * ## It follows the CHAIN, and that is the whole of AC5
 *
 * Revoking the row by id alone has a race with an ordinary refresh, and the
 * race is silent. An operator lists the sessions and sees row X. Between the
 * listing and the click, the customer's browser rotates X into Y — which
 * revokes X as part of rotation. The operator then revokes X, gets a row count
 * of zero or one, and believes the session is dead; Y is live, and nothing
 * anywhere says so.
 *
 * So revocation walks FORWARD along `replacedByTokenId` and kills every
 * descendant. A 404 is reserved for an id that is not this user's at all, not
 * for one that rotation happened to revoke a moment ago — otherwise the fix
 * would turn the race into a confusing error instead of a closed session.
 *
 * The walk is bounded: a chain is finite, and the visited set means a corrupted
 * cycle cannot spin.
 */
export async function revokeSession(userId: string, sessionId: string): Promise<void> {
  const head = await findRefreshTokenForUser(sessionId, userId);
  if (!head) throw new NotFoundError({ messageKey: "security.session_not_found" });

  const seen = new Set<string>();
  let current: { id: string; replacedByTokenId: string | null } | null = head;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    await revokeRefreshTokenForUser(current.id, userId);
    current = current.replacedByTokenId
      ? await findRefreshTokenForUser(current.replacedByTokenId, userId)
      : null;
  }
}

/**
 * Revoke every other active session, keeping the caller's current one. Without
 * a current session this revokes them all (a safe "log out everywhere").
 *
 * The current session is named by its ID, which the access token carries
 * (`sid`, #864), and never by the refresh token (#1298). That cookie is set
 * with `Path=/auth`, so a browser sends it to no endpoint that asks this
 * question: read from it, "the current one" was nobody, and the acting session
 * ended with the rest.
 */
export async function revokeOtherSessions(
  userId: string,
  currentSessionId?: string,
): Promise<number> {
  const { count } = await revokeOtherRefreshTokensForUser(userId, currentSessionId ?? null);
  return count;
}

/**
 * The same directory, read by an operator (M34 T34.2a).
 *
 * Not a second implementation: it calls the customer's own listing with no
 * current-session token, because an operator has no session of the person they
 * are looking at. A parallel query here would be a second definition of "what
 * counts as a live session", and the two would disagree the first time one of
 * them changed.
 *
 * The subject is named with the closed actor shape (#545) — this is a surface
 * ABOUT a person, and a bare id would send the panel back for a second request.
 */
export async function listSessionsForAdmin(userId: string, query: ListQueryInput = {}) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, firstName: true, lastName: true, email: true, deletedAt: true },
  });
  if (!user) throw new NotFoundError({ messageKey: "user.not_found" });
  return { user: actorFromUser(user), ...(await listSessions(userId, undefined, query)) };
}

/**
 * An operator ending somebody else's session (M34 T34.2b).
 *
 * Reuses the customer's own revocation, chain-walk and all — a second
 * implementation would be a second answer to "is this session dead", and the
 * one that disagreed would be the one nobody tested.
 *
 * The customer is TOLD. Somebody else ending your session is the kind of thing
 * that looks exactly like a compromise from the inside, and an unexplained
 * sign-out is how a support action becomes a support ticket.
 *
 * Under the rank rule of `revokeAllSessionsForAdmin` below (M81 review A1):
 * ending them one at a time is ending them all.
 */
export async function revokeSessionForAdmin(
  userId: string,
  sessionId: string,
  actorId: string,
): Promise<ActorRef> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      deletedAt: true,
    },
  });
  if (!user) throw new NotFoundError({ messageKey: "user.not_found" });
  if (userId !== actorId) await assertOutranksEveryRoleOf(userId, actorId);

  await revokeSession(userId, sessionId);

  if (!user.deletedAt) {
    await notify(
      "account.session_revoked",
      { firstName: firstNameOf(user), at: new Date().toISOString() },
      { user: contactAddressOf(user), dedupeKey: `session-revoked-${sessionId}` },
    );
  }
  return actorFromUser(user);
}

/**
 * An operator ending EVERY session an account has (M34 T34.2b).
 *
 * No session is kept: the operator has none of the customer's to keep, so
 * "revoke others" has no meaning here and pretending otherwise would leave one
 * alive with nobody able to say which.
 *
 * An account that holds a role is signed out only by an operator who outranks
 * every role it holds (M81 review A1). `users.edit` is what a support operator
 * holds to sign a customer out of a lost phone, and it signed the owner of the
 * instance out of the panel just as well, as often as the junior cared to
 * repeat it: deactivation without the status change, which has taken rank
 * since T81.20. An operator ending their own sessions is refused nothing, as
 * before: nobody outranks themselves, and it is their own access they end.
 */
export async function revokeAllSessionsForAdmin(
  userId: string,
  actorId: string,
): Promise<{ user: ActorRef; revoked: number }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      deletedAt: true,
    },
  });
  if (!user) throw new NotFoundError({ messageKey: "user.not_found" });
  if (userId !== actorId) await assertOutranksEveryRoleOf(userId, actorId);

  const { count } = await revokeAllRefreshTokensForUser(userId);
  if (count > 0 && !user.deletedAt) {
    await notify(
      "account.session_revoked",
      { firstName: firstNameOf(user), at: new Date().toISOString() },
      { user: contactAddressOf(user), dedupeKey: `sessions-revoked-all-${userId}-${Date.now()}` },
    );
  }
  return { user: actorFromUser(user), revoked: count };
}
