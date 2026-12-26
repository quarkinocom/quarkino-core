import { prisma } from "../../database/prisma.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { getLogRetentionDays } from "../settings/security-settings.js";
import { actorFromUser, resolveAdminActors, type ActorRef } from "../actor/actor.js";
import { NotFoundError } from "../../utils/app-error.js";
import { resolvePage, pageMeta } from "../../utils/pagination.js";
import { defaultListContract, type ListQueryInput } from "../../utils/list-query.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * What happened to this account, told to the person it happened to
 * (M34 T34.3a).
 *
 * The 2026-08-26 review found half of this already shipped: `LoginAttempt` has
 * recorded every sign-in and every failure since M20, and
 * `GET /me/security/login-history` already serves it. What was missing is the
 * other half — the account CHANGES, which live in the audit log — and the two
 * read as one story only when they are one list.
 *
 * ## The allow-list is the security property
 *
 * The audit log is the INSTANCE's record. It holds operator-internal acts, other
 * people's ids, and metadata written for investigators rather than for
 * customers. A feed built by excluding what looked sensitive would leak the
 * action nobody thought about, so the direction is reversed: an audit action
 * reaches a customer only by being named here, with the message key that says
 * what it means to them.
 *
 * ## What a customer is never told
 *
 * No email address appears in the feed at all — not even their own. They know
 * their address; printing it adds nothing, and a feed that printed an address
 * would be one refactor away from printing the wrong one. That is the whole of
 * AC6: an attempt recorded against a mistyped address cannot surface in the
 * mistyped account's feed, because the feed is scoped by USER ID and carries no
 * address to leak.
 */

/**
 * The audit actions a customer may see, and what each is called to them.
 *
 * Deliberately narrower than "everything about this user". `user.sessions_read`
 * is left out on purpose: an operator LOOKING is recorded for an investigator,
 * and surfacing every look to the customer would turn a support desk into an
 * anxiety machine without telling them anything they can act on.
 */
export const CUSTOMER_VISIBLE_ACTIONS: Readonly<Record<string, string>> = {
  "account.2fa.enable": "security.activity.two_factor_enabled",
  "account.2fa.disable": "security.activity.two_factor_disabled",
  "account.passkey.add": "security.activity.passkey_added",
  "account.passkey.remove": "security.activity.passkey_removed",
  "account.2fa.recovery_regenerate": "security.activity.recovery_codes_regenerated",
  // #803 — both halves, and the REQUEST especially: "somebody asked to reset
  // your password" is the signal a person can still act on. A feed that carried
  // only the completion would tell them after it was too late.
  "account.password_reset.request": "security.activity.password_reset_requested",
  "account.password_reset.complete": "security.activity.password_reset_completed",
  // M81 T81.14 — a password is a way into the account, so each of the three
  // is something its holder should be able to find here.
  "account.password.set": "security.activity.password_set",
  "account.password.change": "security.activity.password_changed",
  "account.password.remove": "security.activity.password_removed",
  // #205 — the session that ended may be the thief's or theirs. A replay that was
  // answered is not here: it is nearly always their own app asking twice.
  "account.session.reuse_ended": "security.activity.session_ended_by_reuse",
  "impersonation.start": "security.activity.support_access_started",
  "impersonation.stop": "security.activity.support_access_ended",
  "user.session_revoke": "security.activity.session_ended_by_support",
  "user.sessions_revoke_all": "security.activity.all_sessions_ended_by_support",
  "user.second_factor_remove": "security.activity.second_factor_removed_by_support",
  "user.email_change": "security.activity.email_changed",
  // #252 (F-068): a number support asked for, or removed, and one it put in force.
  "user.phone_change": "security.activity.phone_changed_by_support",
  "user.phone_override": "security.activity.phone_put_in_force_by_support",
  "user.activate": "security.activity.account_reactivated",
  "user.deactivate": "security.activity.account_deactivated",
};

export interface ActivityItem {
  id: string;
  at: string;
  /** A stable code the client may switch on; the label is for reading. */
  type: string;
  label: string;
  ipAddress: string | null;
  userAgent: string | null;
  /**
   * Somebody OTHER than the account holder did this — an operator. Null when
   * the person did it themselves, which is most of the feed.
   */
  performedBy: ActorRef | null;
}

/** The label key for a sign-in row: success, or the reason it failed. */
function loginKey(success: boolean, failureReason: string | null): string {
  if (success) return "security.activity.sign_in";
  return failureReason
    ? `security.activity.sign_in_failed.${failureReason}`
    : "security.activity.sign_in_failed";
}

/**
 * The caller's security activity, newest first.
 *
 * Merged from two tables, which means paging cannot be pushed down to one
 * query. Both halves are read up to `skip + take` and merged — correct, and
 * bounded by the retention window, so "up to" is a few hundred rows on the
 * oldest page rather than a table scan.
 *
 * The querystring's filters — the baseline contract's `sort`, date bounds and
 * id set — are resolved ONCE and pushed into both halves (#1127). A bound
 * applied to one table and not the other would page through one set and count
 * another, and the merge below would hide which.
 */
export async function listSecurityActivity(
  userId: string,
  query: ListQueryInput = {},
  locale = "en",
): Promise<{ items: ActivityItem[]; total: number; page: number; pageSize: number }> {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: listed, orderBy } = defaultListContract.resolve(query, dateContext);
  const direction = orderBy[0]?.createdAt ?? "desc";
  const page = resolvePage(query);
  const days = await getLogRetentionDays();
  // ONE retention rule, applied here as well as by the existing prune worker.
  // The worker deletes login attempts; audit rows outlive them, and a feed that
  // showed a two-year-old account change beside a thirty-day sign-in history
  // would be two policies wearing one name.
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const horizon = page.skip + page.take;

  const actions = Object.keys(CUSTOMER_VISIBLE_ACTIONS);
  // The caller's filters under `AND` beside each half's own predicate, so they
  // narrow this account's feed and can never reach past the retention horizon
  // or into somebody else's rows.
  const auditWhere: Prisma.AuditLogWhereInput = {
    AND: [
      listed,
      {
        createdAt: { gte: since },
        action: { in: actions },
        // Things they did, and things done TO them. An operator's act names the
        // customer as the target; their own names them as the actor. The actor
        // branch is only for the person's own acts (`account.*`): an operator
        // who closes somebody's account is the actor of `user.deactivate`, and
        // reading it in their own feed as done to them is the wrong story
        // (F-267).
        OR: [
          { actorId: userId, action: { startsWith: "account." } },
          { targetType: "user", targetId: userId },
        ],
      },
    ],
  };
  const attemptWhere: Prisma.LoginAttemptWhereInput = {
    AND: [listed, { userId, createdAt: { gte: since } }],
  };

  const [attempts, attemptTotal, audits, auditTotal] = await Promise.all([
    prisma.loginAttempt.findMany({
      where: attemptWhere,
      orderBy: { createdAt: direction },
      take: horizon,
      select: {
        id: true,
        success: true,
        failureReason: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true,
      },
    }),
    prisma.loginAttempt.count({ where: attemptWhere }),
    prisma.auditLog.findMany({
      where: auditWhere,
      orderBy: { createdAt: direction },
      take: horizon,
      select: {
        id: true,
        action: true,
        actorId: true,
        impersonatorId: true,
        createdAt: true,
      },
    }),
    prisma.auditLog.count({ where: auditWhere }),
  ]);

  // Only the rows somebody ELSE performed need a name resolved.
  const others = audits
    .map((row) => row.impersonatorId ?? row.actorId ?? null)
    .filter((id): id is string => typeof id === "string" && id !== userId);
  const actors = await resolveAdminActors(others);

  const items: ActivityItem[] = [
    ...attempts.map((row) => ({
      id: row.id,
      at: row.createdAt.toISOString(),
      type: row.success ? "sign_in" : "sign_in_failed",
      label: resolveMessage(loginKey(row.success, row.failureReason), locale, {
        fallback: row.success ? "Signed in" : "Failed sign-in attempt",
      }),
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      performedBy: null,
    })),
    ...audits.map((row) => {
      const other = row.impersonatorId ?? row.actorId ?? null;
      return {
        id: row.id,
        at: row.createdAt.toISOString(),
        type: row.action,
        label: resolveMessage(CUSTOMER_VISIBLE_ACTIONS[row.action]!, locale, {
          fallback: row.action,
        }),
        ipAddress: null,
        userAgent: null,
        performedBy: other && other !== userId ? (actors.get(other) ?? null) : null,
      };
    }),
  ]
    .sort((a, b) => (direction === "desc" ? b.at.localeCompare(a.at) : a.at.localeCompare(b.at)))
    .slice(page.skip, page.skip + page.take);

  return { items, ...pageMeta(attemptTotal + auditTotal, page) };
}

/**
 * The same feed, read by an operator (M34 T34.3a).
 *
 * Calls the customer's own composition rather than querying again — the same
 * reasoning as the session directory: a parallel query would be a second answer
 * to "what happened to this account", and the one that disagreed would be the
 * one nobody tested. The operator sees exactly what the customer sees, which is
 * also what makes it useful on a support call.
 */
export async function listSecurityActivityForAdmin(
  userId: string,
  query: ListQueryInput = {},
  locale = "en",
) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, firstName: true, lastName: true, email: true, deletedAt: true },
  });
  if (!user) throw new NotFoundError({ messageKey: "user.not_found" });
  return { user: actorFromUser(user), ...(await listSecurityActivity(userId, query, locale)) };
}
