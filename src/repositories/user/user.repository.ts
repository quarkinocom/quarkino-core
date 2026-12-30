import { phoneSearchDigits } from "../../utils/phone.js";
import type { Introduction } from "./person-reach.repository.js";
import { contactAddressOf } from "../../services/notifications/contact-address.js";
import { emit } from "../../services/events/emit.js";
import { USER_REGISTERED } from "../../modules/kernel/public/events.js";
import { UNBOUNDED_GRANT } from "../../services/authz/grant-expiry.js";
import { captureChange } from "../../services/history/capture.js";
import { prisma } from "../../database/prisma.js";
import { eraseUserData, type DeferredErasure } from "../../services/privacy/erasure.service.js";
import type { ErasureSettle } from "../../services/privacy/erasure-steps.js";
import { logger } from "../../lib/logger.js";
import { notify } from "../../services/notifications/notify.js";
import {
  writeRegistrationAcceptances,
  type RegistrationAcceptances,
} from "../../services/documents/terms.service.js";
import {
  administratorFloorTransaction,
  FLOOR_CAPABILITY,
  lockAdministratorFloor,
} from "../../services/authz/guards.js";
import { assertNotLastOrganizationAdmin } from "../../services/organization/last-administrator.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { UserRole, UserStatus } from "../../generated/prisma/enums.js";
import type { NotificationPreference } from "../../generated/prisma/client.js";

export function findUserByEmail(email: string) {
  return prisma.user.findUnique({ where: { email } });
}

/**
 * Batch email → the two things a send needs to know about a recipient: what
 * language to write in (M27 T27.11) and what they have asked not to be sent
 * (M34 T34.6a).
 *
 * One query for both, because they are asked at the same moment about the same
 * addresses — a second lookup would double the cost of every notification to
 * answer half a question. Addresses with no account are simply absent from the
 * map: the notify layer then falls back to the ops/default locale, and somebody
 * who has no account has expressed no preference. Emails are matched
 * case-insensitively (stored + queried lower-cased).
 */
export async function findRecipientProfilesByEmails(emails: string[]): Promise<
  Map<
    string,
    {
      id: string;
      locale: string;
      panelLocale: string | null;
      preferences: unknown;
      notificationPreferences: NotificationPreference[];
      /** M51 T51.4c: excluded from open and click tracking. */
      trackingOptOut: boolean;
    }
  >
> {
  const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()))];
  if (wanted.length === 0) return new Map();
  // An account is found by the address it was written to: its email, or — for
  // one that has none (M80 T80.16) — its phone, which is stored in E.164 and is
  // the only thing here that begins with a plus sign.
  const phones = wanted.filter((address) => address.startsWith("+"));
  const rows = await prisma.user.findMany({
    where: {
      deletedAt: null,
      OR: [{ email: { in: wanted } }, ...(phones.length > 0 ? [{ phone: { in: phones } }] : [])],
    },
    // `id` is here for M41 T41.3a: the inbox addresses a USER, not an address,
    // and this is already the one lookup a send makes about its recipients.
    //
    // The M51 preference rows come with it rather than in a second query. This
    // is the ONE lookup a send makes about its recipients, and it now answers
    // all three questions it has about them: what language to write in, what
    // they asked not to be sent, and — since M51 — per which channel.
    select: {
      id: true,
      email: true,
      phone: true,
      locale: true,
      panelLocale: true,
      preferences: true,
      notificationPreferences: true,
      trackingOptOut: true,
    },
  });
  const asked = new Set(phones);
  return new Map(
    rows.flatMap((r) => {
      const profile = {
        id: r.id,
        locale: r.locale,
        panelLocale: r.panelLocale,
        preferences: r.preferences,
        notificationPreferences: r.notificationPreferences,
        trackingOptOut: r.trackingOptOut,
      };
      // Under every address the send asked about, so whichever one it wrote to
      // finds the same account.
      return [
        ...(r.email ? [[r.email, profile] as const] : []),
        ...(r.phone && asked.has(r.phone) ? [[r.phone, profile] as const] : []),
      ];
    }),
  );
}

/** What a send knows of an account it was told by id: {@link findRecipientProfilesByEmails}'s profile, and where it is reached. */
export interface RecipientAccount {
  id: string;
  email: string | null;
  phone: string | null;
  locale: string;
  panelLocale: string | null;
  preferences: unknown;
  notificationPreferences: NotificationPreference[];
  trackingOptOut: boolean;
}

/**
 * The accounts a send names by id (M81 T81.17), with what
 * {@link findRecipientProfilesByEmails} answers for an address and the two
 * addresses an account may hold. An account with neither an email address nor
 * a phone number (one that started from an outside identity, M81 T81.11) is
 * found here and by no address. A deleted or disabled account is absent: it
 * is not written to.
 */
export async function findRecipientAccountsByIds(
  ids: readonly string[],
): Promise<Map<string, RecipientAccount>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const rows = await prisma.user.findMany({
    where: { id: { in: wanted }, deletedAt: null, status: "ACTIVE" },
    select: {
      id: true,
      email: true,
      phone: true,
      locale: true,
      panelLocale: true,
      preferences: true,
      notificationPreferences: true,
      trackingOptOut: true,
    },
  });
  return new Map(rows.map((row) => [row.id, row]));
}

/** Exclude, or re-include, one account from open and click tracking (M51 T51.4c). */
export async function setUserTrackingOptOut(userId: string, optOut: boolean): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { trackingOptOut: optOut } });
}

/**
 * Writes the whole preferences bag for one account (M34 T34.6a).
 *
 * Its own function rather than a field on `updateUserProfile`, and the reason
 * is a bug this repository has already produced once: that function writes only
 * the fields its whitelist names, so a caller passing something it does not
 * know about succeeds and changes nothing. `passwordChangedAt` was lost that
 * way in T34.4c. The service merges and validates; this writes what it is
 * given, and there is no path where a preference is silently dropped.
 */
export function updateUserPreferences(userId: string, preferences: Prisma.InputJsonValue) {
  return prisma.user.update({ where: { id: userId }, data: { preferences } });
}

// --- admin user management (M4) --------------------------------------------

export interface ListUsersParams {
  q?: string;
  role?: UserRole;
  status?: UserStatus;
  /** A customer group's id: its members only (#349). */
  group?: string;
  /** Include soft-deleted tombstones (default false). */
  includeDeleted?: boolean;
  /** The list contract's date-range predicate (#544 T544.3). */
  filter?: Prisma.UserWhereInput;
  /** The contract's resolved sort. Absent means this list's historical order. */
  orderBy?: Prisma.UserOrderByWithRelationInput[];
  skip?: number;
  take?: number;
}

/**
 * The `q`/`role`/`status` half of the admin user list's predicate.
 *
 * Exported since M55 T55.4e: a coupon audience decides membership with the SAME
 * predicate the grid shows, and a second implementation of "who is a wholesale
 * customer" would eventually disagree with the list an operator built the
 * audience by looking at.
 */
export function usersWhereFor(p: ListUsersParams): Prisma.UserWhereInput {
  return toUsersWhere(p);
}

/** The fewest digits a phone is searched by: fewer would match most of the table. */
export const PHONE_SEARCH_MIN_DIGITS = 4;

/**
 * How an operator's `q` matches a phone number (M81 T81.19).
 *
 * Only a query that is a number as somebody writes one (`phoneSearchDigits`):
 * digits, a Persian or Arabic keyboard's included, with the spaces, dashes, brackets and leading `+` people put around them. Anything
 * else is a name or an address, and is not asked of this column. The digits
 * are compared with the END of the stored number, because that is the part a
 * person reads out and the part two formats of one number share: the stored
 * form is international, and what an operator is given is usually national.
 * For the same reason a national trunk `0` is also tried without itself, so
 * `0912 345 6789` finds `+98 912 345 6789`.
 *
 * Fewer than four digits match nothing here. Shared by the user list and the
 * back office's search, so the two cannot disagree about who a number finds.
 */
export function phoneSuffixMatches(q: string): Prisma.UserWhereInput[] {
  return phoneSearchDigits(q)
    .filter((digits) => digits.length >= PHONE_SEARCH_MIN_DIGITS)
    .map((digits) => ({ phone: { endsWith: digits } }));
}

function toUsersWhere(p: ListUsersParams): Prisma.UserWhereInput {
  const q = p.q?.trim();
  return {
    ...(p.includeDeleted ? {} : { deletedAt: null }),
    ...(p.role ? { role: p.role } : {}),
    ...(p.status ? { status: p.status } : {}),
    ...(p.group ? { customerGroups: { some: { groupId: p.group } } } : {}),
    ...(q
      ? {
          OR: [
            { email: { contains: q, mode: "insensitive" } },
            { firstName: { contains: q, mode: "insensitive" } },
            { lastName: { contains: q, mode: "insensitive" } },
            // A messenger's id for a person is looked up whole (M81 T81.11):
            // an exact match the unique index serves, never a fragment.
            { externalIdentities: { some: { subject: q } } },
            // A phone number, by its last digits (M81 T81.19).
            ...phoneSuffixMatches(q),
          ],
        }
      : {}),
  };
}

/** Paginated, searchable, filterable user list for the admin panel + a total. */
export async function listUsers(
  p: ListUsersParams = {},
): Promise<{ rows: Awaited<ReturnType<typeof prisma.user.findMany>>; total: number }> {
  // AND, not a spread (#694). The two fragments are disjoint TODAY — the
  // contract writes `id`, `createdAt` and `updatedAt`; the rule below writes
  // `deletedAt`, `role`, `status` and `OR` — but that is a coincidence between
  // two files that know nothing about each other, and the one that would go
  // missing is `deletedAt: null`, which is what keeps tombstones out of an
  // operator's grid. Under `AND` neither fragment can silence the other.
  const where = { AND: [p.filter ?? {}, toUsersWhere(p)] };
  const [rows, total] = await prisma.$transaction([
    prisma.user.findMany({
      where,
      // From the list contract (#544 T544.3); its default is this list's
      // historical `createdAt desc, id desc`.
      orderBy: p.orderBy ?? [{ createdAt: "desc" }, { id: "desc" }],
      skip: p.skip ?? 0,
      take: p.take ?? 20,
    }),
    prisma.user.count({ where }),
  ]);
  return { rows, total };
}

/** Every non-deleted user's id — for a wallet backfill sweep (M29 T29.17f). */
export function listAllUserIds(): Promise<{ id: string }[]> {
  return prisma.user.findMany({ where: { deletedAt: null }, select: { id: true } });
}

const userExportInclude = {
  _count: { select: { addresses: true, formSubmissions: true } },
} satisfies Prisma.UserInclude;

export type UserForExport = Prisma.UserGetPayload<{ include: typeof userExportInclude }>;

/**
 * The full filtered user set (no pagination) with address/submission counts,
 * for the admin CSV export. Same filters as `listUsers`; stable newest-first
 * order.
 */
export function listUsersForExport(p: ListUsersParams = {}): Promise<UserForExport[]> {
  return prisma.user.findMany({
    // AND, as the list does (#694): the contract's fragment and the rule's cannot
    // silence one another (F-285).
    where: { AND: [p.filter ?? {}, toUsersWhere(p)] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: userExportInclude,
  });
}

const userDetailInclude = {
  addresses: { orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }] },
  // Who the person is to other systems (M81 T81.11): at most one per provider.
  externalIdentities: { orderBy: { createdAt: "asc" } },
  _count: { select: { addresses: true, formSubmissions: true } },
} satisfies Prisma.UserInclude;

export type UserWithDetail = Prisma.UserGetPayload<{ include: typeof userDetailInclude }>;

/** Full admin view of one user (profile + address book + activity counts). */
export function findUserDetail(id: string): Promise<UserWithDetail | null> {
  return prisma.user.findFirst({ where: { id, deletedAt: null }, include: userDetailInclude });
}

/**
 * An account write that records what it changed (M37 T37.1b).
 *
 * One helper rather than a transaction opened at each call site: the "before"
 * has to be read inside the same transaction as the write, or it is whatever
 * the row looked like a moment earlier rather than what this write replaced.
 * Getting that wrong produces a history that is subtly, unfalsifiably wrong
 * under concurrency, so it is written once here.
 *
 * Only the write paths that can change a TRACKED column go through this. A
 * write that touches nothing tracked would capture nothing anyway, and paying
 * for a transaction and an extra read on, say, the login timestamp — written on
 * every single sign-in — would be a real cost for a guaranteed no-op.
 */
function writeUserTracked(id: string, data: Prisma.UserUpdateInput) {
  return prisma.$transaction(async (tx) => {
    const before = await tx.user.findUnique({ where: { id } });
    const after = await tx.user.update({ where: { id }, data });
    await captureChange(tx, "user", { before, after });
    return after;
  });
}

export function setUserStatus(id: string, status: UserStatus) {
  return writeUserTracked(id, { status });
}

export type AdminGuardOutcome = "ok" | "not_found" | "last_admin" | "last_instance_admin";
export type DeactivateOutcome = AdminGuardOutcome;

/** A floor holder: a live administrator with an UNBOUNDED `instance:manage` grant (#150). */
const FLOOR_GRANT = {
  ...UNBOUNDED_GRANT,
  role: { capabilities: { some: { capability: FLOOR_CAPABILITY } } },
} satisfies Prisma.RoleAssignmentWhereInput;

/** A live administrator: the population both halves of the floor are counted over. */
const LIVE_ADMIN = { role: "ADMIN", status: "ACTIVE", deletedAt: null } as const;

/**
 * Would removing this administrator leave the instance without one?
 *
 * Returns the refusal, or `null` when the removal is safe. Two questions, in
 * the order an operator would ask them: is anybody else still an admin, and —
 * if this account is the last holder of `instance:manage` — is anybody else
 * still able to administer the instance.
 *
 * ## Why it is one function and not three copies (#1078)
 *
 * It was written out three times, identically, in `deactivateUserIfAllowed`,
 * `softDeleteUserIfAllowed` and `demoteAdminIfAllowed` — forty lines, comments
 * included. Three copies of one rule is three places to remember when the rule
 * changes, and the repair this issue needs has to be in **all** of them or the
 * invariant still fails: the three are three different doors into the same
 * room, and a caller only has to find one of them.
 *
 * 🔴 Callers must already be inside a transaction that has taken
 * `lockAdministratorFloor`. This function only asks the question; it does not
 * serialise anything by itself, and a count never can. The three callers below
 * take it as their first statement.
 */
async function administratorFloorRefusal(
  tx: Prisma.TransactionClient,
  user: { id: string; role: UserRole; status: UserStatus },
): Promise<"last_admin" | "last_instance_admin" | null> {
  if (user.role !== "ADMIN" || user.status !== "ACTIVE") return null;

  const activeAdmins = await tx.user.count({ where: LIVE_ADMIN });
  if (activeAdmins <= 1) return "last_admin";

  // …and never the last account able to administer the instance (#537). The
  // role path has guarded this since T33.1d; these three are the other doors to
  // the same room, and they were open — disabling the only holder of
  // `instance:manage` locks the instance out of itself just as surely as
  // revoking the grant would have.
  const holdsFloor = await tx.roleAssignment.count({
    where: { userId: user.id, ...FLOOR_GRANT },
  });
  if (holdsFloor === 0) return null;

  const others = await tx.user.count({
    where: { id: { not: user.id }, ...LIVE_ADMIN, roleAssignments: { some: FLOOR_GRANT } },
  });
  return others === 0 ? "last_instance_admin" : null;
}

/**
 * What a deactivation or an erasure of this account would be refused for, read
 * and not written (F-296). It takes the administrators' lock like the real call,
 * so the answer is the one that call would compute at this moment; it writes
 * nothing, and by the time the real call runs another request may have changed it.
 */
export function adminFloorRefusalFor(
  id: string,
): Promise<"not_found" | "last_admin" | "last_instance_admin" | null> {
  return administratorFloorTransaction(async (tx) => {
    await lockAdministratorFloor(tx);
    const user = await tx.user.findFirst({ where: { id, deletedAt: null } });
    if (!user) return "not_found";
    const refusal = await administratorFloorRefusal(tx, user);
    // Thrown, as the real call throws it: it names the organisations.
    if (!refusal) await assertNotLastOrganizationAdmin(tx, id);
    return refusal;
  });
}

/**
 * Transactionally deactivate a user, refusing to disable the **last active
 * admin** (the count + update run in one transaction so two concurrent
 * deactivations can't both slip through). Returns an outcome the service maps
 * to an HTTP status. Token revocation is done by the caller.
 */
export function deactivateUserIfAllowed(id: string): Promise<DeactivateOutcome> {
  return administratorFloorTransaction(async (tx) => {
    // Before the read, so the answer this transaction computes is still true
    // when it writes (#1078). A count cannot serialise itself.
    await lockAdministratorFloor(tx);
    const user = await tx.user.findFirst({ where: { id, deletedAt: null } });
    if (!user) return "not_found";
    const refusal = await administratorFloorRefusal(tx, user);
    if (refusal) return refusal;
    await assertNotLastOrganizationAdmin(tx, id);
    const after = await tx.user.update({ where: { id }, data: { status: "DISABLED" } });
    // `status` is tracked WITH its values (#756). The before-state is `user`,
    // read at the top of this same transaction — which is the point: a read
    // taken outside it would be whatever the row looked like a moment earlier
    // rather than what this write replaced.
    await captureChange(tx, "user", { before: user, after });
    return "ok";
  });
}

/**
 * GDPR erasure: soft-delete a user and **scrub their PII in the same
 * transaction**. The tombstone email is derived from the (immutable) id so it's
 * unique and non-routable. Identity/contact records are deleted; retained
 * business records (submissions, authored entries, uploaded assets) are
 * detached (their user link nulled). Refuses to erase the last active admin.
 */
export async function softDeleteUserIfAllowed(id: string): Promise<AdminGuardOutcome> {
  // What a legal obligation kept, carried OUT of the transaction so the subject
  // can be told after it commits (M40, GDPR Art. 12/17). An email cannot be
  // rolled back, so it must not be sent from inside a transaction that might not
  // commit — and a silent partial erasure is the failure mode this exists to
  // prevent: the person believes they are gone, and they are not.
  let deferred: DeferredErasure[] = [];
  let subjectAddress: string | undefined;
  // What the units' erasure steps left for after the commit (#182 C12): stored
  // files and realtime events, which a refused erasure must not have touched.
  let settle: ErasureSettle[] = [];

  const outcome = await administratorFloorTransaction(async (tx) => {
    // Before the read, so the answer this transaction computes is still true
    // when it writes (#1078). A count cannot serialise itself.
    await lockAdministratorFloor(tx);
    const user = await tx.user.findFirst({ where: { id, deletedAt: null } });
    if (!user) return "not_found";
    const refusal = await administratorFloorRefusal(tx, user);
    if (refusal) return refusal;
    await assertNotLastOrganizationAdmin(tx, id);

    // Everything personal, from the map (#548). What used to stand here was a
    // hand-written list of nine models and a fixed column set — correct when it
    // was written, and quietly wrong from the next migration onwards.
    const report = await eraseUserData(tx, {
      id,
      email: user.email,
      verifiedEmail: user.emailVerifiedAt ? user.email : null,
      phone: user.phone,
      verifiedPhone: user.phoneVerifiedAt ? user.phone : null,
    });
    deferred = report.deferred;
    settle = report.settle;
    subjectAddress = contactAddressOf(user);

    // The tombstone itself is not a privacy decision, so it is not in the map:
    // it is what marks the account gone. The scrub of its personal columns
    // happened above.
    const after = await tx.user.update({
      where: { id },
      data: { deletedAt: new Date(), status: "DISABLED" },
    });
    // An erasure IS a change to the account, and `ChangeRecord` declares
    // `erase: "retain"` — so this row is meant to outlive the person, and it is
    // safe to write because almost every tracked column on a `User` is recorded
    // WITHOUT its values. The pair here spans the scrub above: `email` and the
    // rest report that they changed and nothing more, while `status` — which
    // identifies nobody — keeps its values (#756).
    await captureChange(tx, "user", { before: user, after });

    return "ok";
  });

  // Once, after the commit. A settle that fails is logged and the erasure
  // stands: what it owed is a file left over or a screen not told, never the
  // person's data still named.
  if (outcome === "ok") {
    for (const after of settle) {
      try {
        await after();
      } catch (error) {
        logger.error({ err: error, userId: id }, "an erasure's settle failed after its commit");
      }
    }
  }

  // Art. 12/17: the person is TOLD what was erased, what is retained under a
  // legal obligation, and the date that obligation expires. Deduped per
  // subject, and sent only when something was actually withheld — an erasure
  // that kept nothing needs no such message.
  if (outcome === "ok" && deferred.length > 0) {
    const soonest = deferred.reduce((earliest, entry) =>
      entry.executableAt < earliest.executableAt ? entry : earliest,
    );
    await notify(
      "privacy.erasure_deferred",
      {
        documentCount: String(deferred.length),
        documentNumbers: deferred.map((entry) => entry.documentNumber).join(", "),
        retainedUntil: soonest.executableAt.toISOString().slice(0, 10),
      },
      { user: subjectAddress, dedupeKey: `privacy.erasure_deferred-${id}` },
    );
  }

  return outcome;
}

export function findUserById(id: string) {
  return prisma.user.findUnique({ where: { id } });
}

/**
 * Promote a user to ADMIN, giving them the password-hash admins log in with.
 * Non-transactional: promoting never risks locking anyone out, so no guard.
 *
 * The password is the promoter's choice, not the holder's, so it signs in once
 * and must then be changed (IDEA-71.1, ASVS 5.0 6.4.1).
 */
export function promoteUserToAdmin(id: string, passwordHash: string) {
  // The date rides with the hash, as it does in `updateAdminCredentials`.
  return writeUserTracked(id, {
    role: "ADMIN",
    passwordHash,
    passwordChangedAt: new Date(),
    passwordChangeRequired: true,
    // An operator's promotion is theirs, not reach's (#181 B2): no membership
    // ending may undo it.
    adminReachSince: null,
  });
}

/**
 * An operator at the server gives an administrator a password (#190): theirs to
 * use once, as a promoter's is, and any reset link still open is spent with it.
 * Names the role and status in the write, so an account that stopped being an
 * active administrator since it was read is not given one.
 */
export async function giveAdminInitialPassword(id: string, passwordHash: string): Promise<boolean> {
  const { count } = await prisma.user.updateMany({
    where: { id, role: "ADMIN", status: "ACTIVE", deletedAt: null },
    data: {
      passwordHash,
      passwordChangedAt: new Date(),
      passwordChangeRequired: true,
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      passwordResetRequestedAt: null,
    },
  });
  return count === 1;
}

/**
 * Transactionally demote an ADMIN to CUSTOMER, refusing to demote the **last
 * active admin** (count + update in one transaction, mirroring
 * deactivate/delete). Clears the now-meaningless password hash. Returns an
 * outcome the service maps to an HTTP status.
 */
export function demoteAdminIfAllowed(id: string): Promise<AdminGuardOutcome> {
  return administratorFloorTransaction(async (tx) => {
    // Before the read, so the answer this transaction computes is still true
    // when it writes (#1078). A count cannot serialise itself.
    await lockAdministratorFloor(tx);
    const user = await tx.user.findFirst({ where: { id, deletedAt: null } });
    if (!user) return "not_found";
    const refusal = await administratorFloorRefusal(tx, user);
    if (refusal) return refusal;
    await assertNotLastOrganizationAdmin(tx, id);
    const after = await tx.user.update({
      where: { id },
      // The marker goes too (#181 B2): a later promotion by hand must not
      // inherit a door that reach opened and an operator closed.
      data: { role: "CUSTOMER", passwordHash: null, adminReachSince: null },
    });
    // A privilege change, which is the sharpest thing an account history has to
    // answer for (#756). `passwordHash` is excluded by the registry and never
    // reaches a history row; `role` is recorded with its values.
    await captureChange(tx, "user", { before: user, after });
    return "ok";
  });
}

/**
 * Creates a passwordless CUSTOMER on first OTP/Google sign-in. `locale` captures
 * the language the request was negotiated in (M27 T27.10) as the new user's
 * `preferredLocale`; omitting it keeps the schema default ("en").
 */
/**
 * A customer account created at a sign-in door, and the fact of it (M76 T76.3):
 * `kernel.user.registered` commits with the row, so the caller that loses the
 * race for a brand-new email states nothing.
 *
 * `acceptances` is required (#1377): the documents a new account must accept
 * were asked about before it was made, and what it accepted commits with it.
 */
export function createUser(email: string, acceptances: RegistrationAcceptances, locale?: string) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({ data: { email, ...(locale ? { locale } : {}) } });
    await writeRegistrationAcceptances(tx, user.id, acceptances);
    await emit(tx, USER_REGISTERED, { userId: user.id });
    return user;
  });
}

/**
 * The account a first sign-in by PHONE makes (M80 T80.9): the number, proved a
 * moment ago by the code that was sent to it, and no email.
 */
export function createUserByPhone(
  phone: string,
  acceptances: RegistrationAcceptances,
  locale?: string,
) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: { phone, phoneVerifiedAt: new Date(), ...(locale ? { locale } : {}) },
    });
    await writeRegistrationAcceptances(tx, user.id, acceptances);
    await emit(tx, USER_REGISTERED, { userId: user.id });
    return user;
  });
}

/**
 * An account that starts from an identity: the user, the identity and the fact
 * of the registration, in one transaction.
 *
 * 🔴 The identity's insert is what decides a race. Two first sign-ins for one
 * subject both find nothing and both come here; the second insert waits on the
 * unique index and fails `P2002` when the first commits, and the transaction
 * takes its user and its event back with it. The caller reads the winner's
 * row. A check before the insert would see nothing in both and leave two
 * accounts for one person.
 */
export function createUserFromIdentity(
  identity: { provider: string; subject: string; profile?: Prisma.InputJsonValue },
  acceptances: RegistrationAcceptances,
  locale?: string,
) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({ data: { ...(locale ? { locale } : {}) } });
    const now = new Date();
    await tx.externalIdentity.create({
      data: {
        userId: user.id,
        provider: identity.provider,
        subject: identity.subject,
        verifiedAt: now,
        lastSeenAt: now,
        ...(identity.profile !== undefined ? { profile: identity.profile } : {}),
      },
    });
    await writeRegistrationAcceptances(tx, user.id, acceptances);
    await emit(tx, USER_REGISTERED, { userId: user.id });
    return user;
  });
}

export interface CreateUserByAdminInput {
  email: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  locale?: string;
  marketingConsent?: boolean;
  /** True → stamp emailVerifiedAt now (admin vouches for it); false → leave unverified. */
  emailVerified?: boolean;
  /** The organisation whose operator enters them, where one does (`PersonIntroduction`). */
  introduction?: Introduction;
}

/** Creates a CUSTOMER account on behalf of an admin (back-office user creation). */
export function createUserByAdmin(input: CreateUserByAdminInput) {
  return prisma.$transaction(async (tx) => {
    const after = await tx.user.create({
      data: {
        email: input.email,
        firstName: input.firstName ?? null,
        lastName: input.lastName ?? null,
        phone: input.phone ?? null,
        locale: input.locale ?? "en",
        ...(input.marketingConsent !== undefined
          ? { marketingConsent: input.marketingConsent, marketingConsentUpdatedAt: new Date() }
          : {}),
        ...(input.emailVerified ? { emailVerifiedAt: new Date() } : {}),
      },
    });
    // In the create's own transaction: only an account this made is recorded.
    if (input.introduction) {
      await tx.personIntroduction.create({
        data: { userId: after.id, email: after.email, phone: after.phone, ...input.introduction },
      });
    }
    await captureChange(tx, "user", { before: null, after });
    return after;
  });
}

/**
 * Applies an admin email change. `verified` true stamps emailVerifiedAt now and
 * clears any pending verification token; false marks it unverified (the caller
 * then issues a verification link). The unique constraint on User.email surfaces
 * as a Prisma P2002 the service maps to a 409.
 */
export function setUserEmail(id: string, params: { email: string | null; verified: boolean }) {
  return writeUserTracked(id, {
    email: params.email,
    emailVerifiedAt: params.verified ? new Date() : null,
    // A link mailed to an address the account no longer has must not verify it.
    ...(params.verified || params.email === null
      ? { emailVerificationTokenHash: null, emailVerificationExpiresAt: null }
      : {}),
  });
}

/** Stores a freshly-issued (hashed) email-verification token + its expiry. */
export function setEmailVerificationToken(id: string, tokenHash: string, expiresAt: Date) {
  return prisma.user.update({
    where: { id },
    data: { emailVerificationTokenHash: tokenHash, emailVerificationExpiresAt: expiresAt },
  });
}

export function findUserByEmailVerificationToken(tokenHash: string) {
  return prisma.user.findUnique({ where: { emailVerificationTokenHash: tokenHash } });
}

/**
 * Records a requested email change, replacing any request already open
 * (M34 T34.6b).
 *
 * One statement, so a second request SUPERSEDES the first with no window in
 * which both tokens are live: the old hash is overwritten in the same write
 * that stores the new one.
 */
export function setPendingEmailChange(
  id: string,
  params: { email: string; tokenHash: string; expiresAt: Date },
) {
  return writeUserTracked(id, {
    pendingEmail: params.email,
    pendingEmailTokenHash: params.tokenHash,
    pendingEmailExpiresAt: params.expiresAt,
  });
}

/** Drops a pending change — cancelled, superseded by a swap, or expired. */
export function clearPendingEmailChange(id: string) {
  return writeUserTracked(id, {
    pendingEmail: null,
    pendingEmailTokenHash: null,
    pendingEmailExpiresAt: null,
  });
}

export function findUserByPendingEmailToken(tokenHash: string) {
  return prisma.user.findUnique({ where: { pendingEmailTokenHash: tokenHash } });
}

/** Opens (or replaces) a pending phone change (#1086). */
export function setPendingPhoneChange(
  id: string,
  params: { phone: string; codeHash: string; expiresAt: Date },
) {
  return writeUserTracked(id, {
    pendingPhone: params.phone,
    pendingPhoneCodeHash: params.codeHash,
    pendingPhoneExpiresAt: params.expiresAt,
  });
}

/** Drops a pending phone change — cancelled, superseded, expired, or spent. */
export function clearPendingPhoneChange(id: string) {
  return writeUserTracked(id, {
    pendingPhone: null,
    pendingPhoneCodeHash: null,
    pendingPhoneExpiresAt: null,
  });
}

/**
 * This person's account, when the hash is the code of their own open change.
 * Scoped to the person because the hash is not unique across accounts (F-286).
 */
export function findUserByPendingPhoneCode(userId: string, codeHash: string) {
  return prisma.user.findFirst({ where: { id: userId, pendingPhoneCodeHash: codeHash } });
}

/** Does any account hold this number as its sign-in identifier? */
export function findUserByPhone(phone: string) {
  return prisma.user.findUnique({ where: { phone } });
}

/**
 * Commits a proved number, in ONE statement (#1086).
 *
 * `phoneVerifiedAt` is set HERE and nowhere else, which is the whole point of
 * the issue: the column existed, the note on `UserPhone` called it the thing
 * that governs the login identifier, and no flow in the tree ever wrote it.
 *
 * The pending state is cleared in the same write, so there is no window in
 * which the code still opens a change that has already happened.
 */
export function applyPendingPhoneChange(id: string, phone: string) {
  return writeUserTracked(id, {
    phone,
    phoneVerifiedAt: new Date(),
    pendingPhone: null,
    pendingPhoneCodeHash: null,
    pendingPhoneExpiresAt: null,
  });
}

/**
 * Stamps the number the account HAS as proved, by a code sent to it. False when
 * the account's number is another one by now: the condition is in the write, so
 * a number replaced in the same moment is never stamped with this proof.
 */
export async function stampPhoneVerified(id: string, phone: string): Promise<boolean> {
  const { count } = await prisma.user.updateMany({
    where: { id, phone, deletedAt: null },
    data: {
      phoneVerifiedAt: new Date(),
      pendingPhone: null,
      pendingPhoneCodeHash: null,
      pendingPhoneExpiresAt: null,
    },
  });
  return count === 1;
}

/**
 * A number an operator puts in force for a person who lost theirs (#252).
 * Unproved: `phoneVerifiedAt` is cleared, and set again the first time a code
 * sent to the number signs the person in, so it counts for no step-up until
 * then. A pending change is dropped: this is the number now. Tracked, as every
 * write of `phone` is, so the step-up cooldown reads it.
 */
export function overrideUserPhone(id: string, phone: string) {
  return writeUserTracked(id, {
    phone,
    phoneVerifiedAt: null,
    pendingPhone: null,
    pendingPhoneCodeHash: null,
    pendingPhoneExpiresAt: null,
  });
}

/**
 * A number an identity provider vouches for (M81 T81.11), on an account that
 * has none or has this one unverified. Tracked, as every write of `phone` is.
 * A pending change is left alone: it is the person's own request for another
 * number, and it still needs its code.
 */
export function attachVerifiedPhoneToUser(id: string, phone: string) {
  return writeUserTracked(id, { phone, phoneVerifiedAt: new Date() });
}

/** Opens (or replaces) an admin's password reset (#803). */
export function setPasswordReset(
  id: string,
  params: { tokenHash: string; expiresAt: Date; requestedAt: Date },
) {
  return prisma.user.update({
    where: { id },
    data: {
      passwordResetTokenHash: params.tokenHash,
      passwordResetExpiresAt: params.expiresAt,
      passwordResetRequestedAt: params.requestedAt,
    },
  });
}

export function findUserByPasswordResetToken(tokenHash: string) {
  return prisma.user.findUnique({ where: { passwordResetTokenHash: tokenHash } });
}

/**
 * Spend the reset: set the new password and burn the token, in ONE statement
 * that only applies if the token is still there (#803 AC3).
 *
 * 🔴 Conditional on purpose. The obvious shape — find the user by token hash,
 * check the expiry, then update by id — is a check-then-act, and this repository
 * has already shipped that bug once (#1081). Two requests carrying the same
 * token both pass the read, and both set a password; the second wins, so the
 * link is single-use in the sense that the person who used it first does not
 * have the account.
 *
 * `updateMany` rather than `update`, because `update` throws when it matches
 * nothing and the caller needs to tell "already spent" from "no such user" by
 * the count.
 *
 * `passwordChangedAt` is stamped here for the same reason it is stamped in
 * `updateAdminCredentials`: the hash and when it was set are one fact, and a
 * path that wrote one without the other would defeat password expiry silently.
 */
export async function consumePasswordReset(
  id: string,
  tokenHash: string,
  passwordHash: string,
): Promise<boolean> {
  const { count } = await prisma.user.updateMany({
    where: { id, passwordResetTokenHash: tokenHash },
    data: {
      passwordHash,
      passwordChangedAt: new Date(),
      // The holder chose it: an initial password is retired (IDEA-71.1).
      passwordChangeRequired: false,
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      passwordResetRequestedAt: null,
    },
  });
  return count === 1;
}

/**
 * The swap: the pending address becomes the account's, verified, and every
 * pending column is cleared — in ONE statement.
 *
 * Atomicity is the whole point. A half-applied change (a new address that is
 * not verified, or a cleared request whose address never moved) is worse than
 * no change at all, and the unique index on `email` is what refuses an address
 * that was taken while the request was open.
 *
 * The OLD address's verification token is burned in the same write. It was
 * issued to confirm an address this account no longer has, and leaving it live
 * would let a stale link mark the NEW address verified on somebody else's say-so.
 */
export function applyPendingEmailChange(id: string, email: string) {
  return writeUserTracked(id, {
    email,
    emailVerifiedAt: new Date(),
    emailVerificationTokenHash: null,
    emailVerificationExpiresAt: null,
    pendingEmail: null,
    pendingEmailTokenHash: null,
    pendingEmailExpiresAt: null,
  });
}

/** Marks the email verified and burns the single-use token. */
export function markEmailVerified(id: string) {
  return prisma.user.update({
    where: { id },
    data: {
      emailVerifiedAt: new Date(),
      emailVerificationTokenHash: null,
      emailVerificationExpiresAt: null,
    },
  });
}

/**
 * Called right after a successful OTP verification. Bundled into a single
 * update instead of two separate calls (lastLoginAt, then emailVerifiedAt)
 * per the "combine data updated together" pattern used across this project.
 */
/**
 * A sign-in by a code sent to the account's PHONE (M80 T80.9). It proves the
 * number and says nothing about the email, which `recordSuccessfulLogin` would
 * have stamped as verified.
 */
export function recordSuccessfulPhoneLogin(userId: string, alreadyPhoneVerified: boolean) {
  return prisma.user.update({
    where: { id: userId },
    data: {
      lastLoginAt: new Date(),
      ...(alreadyPhoneVerified ? {} : { phoneVerifiedAt: new Date() }),
    },
  });
}

export function recordSuccessfulLogin(userId: string, alreadyEmailVerified: boolean) {
  return prisma.user.update({
    where: { id: userId },
    data: {
      lastLoginAt: new Date(),
      ...(alreadyEmailVerified ? {} : { emailVerifiedAt: new Date() }),
    },
  });
}

export interface RecordGoogleLoginData {
  markEmailVerified: boolean;
  /**
   * Pass a string to backfill a name field that's currently empty, or leave
   * `undefined` to not touch it. Never overwrites a name the user (or an
   * earlier login) already set — see google-auth.service.ts for how the
   * caller decides which of these to pass.
   */
  firstName?: string;
  lastName?: string;
}

export function recordGoogleLogin(userId: string, data: RecordGoogleLoginData) {
  return prisma.user.update({
    where: { id: userId },
    data: {
      lastLoginAt: new Date(),
      ...(data.markEmailVerified ? { emailVerifiedAt: new Date() } : {}),
      ...(data.firstName !== undefined ? { firstName: data.firstName } : {}),
      ...(data.lastName !== undefined ? { lastName: data.lastName } : {}),
    },
  });
}

export interface UpdateUserProfileInput {
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  locale?: string;
  marketingConsent?: boolean;
  /** Already merged by the service; written as-is. */
  metadata?: Prisma.InputJsonValue;
}

/**
 * Applies a self-service profile edit. Only fields actually present are
 * written (undefined = untouched, null = cleared). A marketing-consent change
 * also stamps the consent timestamp.
 */
export function updateUserProfile(userId: string, input: UpdateUserProfileInput) {
  // The account's own columns are traced here. A delivery ADDRESS is a row of
  // its own and is traced by `address.repository.ts` (F-280); this comment used
  // to claim it for the profile, where it was never recorded.
  return writeUserTracked(userId, {
    ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
    ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
    // 🔒 The verified mark belongs to the NUMBER (F-069). A number set or
    // cleared here was proved by nobody, and `identity.service.ts`, the merge
    // and the messenger link all trust the mark; kept, it vouched for a number
    // the account never confirmed. A caller passes `phone` only when it moves.
    ...(input.phone !== undefined ? { phone: input.phone, phoneVerifiedAt: null } : {}),
    ...(input.locale !== undefined ? { locale: input.locale } : {}),
    ...(input.marketingConsent !== undefined
      ? { marketingConsent: input.marketingConsent, marketingConsentUpdatedAt: new Date() }
      : {}),
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
  });
}

export interface UpdateAdminCredentialsInput {
  email?: string;
  passwordHash?: string;
  /** Admin panel language (M27 T27.10). `null` clears it (follow site pref). */
  panelLocale?: string | null;
}

/**
 * Updates an admin's own login credentials (email and/or password) and/or their
 * panel language. Only the fields present are written. The unique constraint on
 * User.email surfaces as a Prisma P2002 the service maps to a friendly
 * "email already in use" error.
 */
export function updateAdminCredentials(userId: string, input: UpdateAdminCredentialsInput) {
  return prisma.user.update({
    where: { id: userId },
    data: {
      ...(input.email !== undefined ? { email: input.email } : {}),
      // The hash and WHEN it was set are one fact (M34 T34.4c). Stamped here
      // rather than by the caller, so expiry cannot be defeated by a future
      // write that sets the password and forgets the date — which is exactly
      // what happened the first time this was written at the call site and
      // silently dropped by this whitelist.
      // The holder's own choice retires an initial password (IDEA-71.1).
      ...(input.passwordHash !== undefined
        ? {
            passwordHash: input.passwordHash,
            passwordChangedAt: new Date(),
            passwordChangeRequired: false,
          }
        : {}),
      ...(input.panelLocale !== undefined ? { panelLocale: input.panelLocale } : {}),
    },
  });
}

/** Records a marketing-consent change (e.g. newsletter opt-in by an existing account). */
export function setMarketingConsent(userId: string, subscribed: boolean) {
  return writeUserTracked(userId, {
    marketingConsent: subscribed,
    marketingConsentUpdatedAt: new Date(),
  });
}

/**
 * Whether this account's login phone number changed (set, moved or removed)
 * since `since`, read from its change history. Every write of `phone` is
 * tracked (`writeUserTracked`), and an account's creation is not an UPDATE,
 * so the number an account was made with is not a change.
 */
export async function phoneChangedSince(userId: string, since: Date): Promise<boolean> {
  const change = await prisma.changeField.findFirst({
    where: {
      field: "phone",
      record: {
        targetType: "user",
        targetId: userId,
        operation: "UPDATE",
        occurredAt: { gte: since },
      },
    },
    select: { id: true },
  });
  return change !== null;
}

/** What each of these accounts calls itself, for a record that holds no name of its own (#349). */
export function findAccountContactsByIds(ids: readonly string[]) {
  return prisma.user.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, email: true, phone: true, firstName: true, lastName: true },
  });
}
