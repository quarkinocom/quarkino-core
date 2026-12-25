import type { Introduction } from "../../repositories/user/person-reach.repository.js";
import { addresseeOf, firstNameOf } from "./addressee.js";
import { assertHoldsRequiredIdentifiers } from "../auth/required-identifiers.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import { acceptPassword } from "../auth/password-policy.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { UserRole, UserStatus } from "../../generated/prisma/enums.js";
import {
  createUserByAdmin,
  adminFloorRefusalFor,
  deactivateUserIfAllowed,
  demoteAdminIfAllowed,
  findUserByEmail,
  findUserById,
  findUserDetail,
  listUsers,
  listUsersForExport,
  promoteUserToAdmin,
  setUserEmail,
  setUserStatus,
  softDeleteUserIfAllowed,
  updateUserProfile,
} from "../../repositories/user/user.repository.js";
import { toCsvDocument } from "../../lib/spreadsheet/index.js";
import { revokeAllRefreshTokensForUser } from "../../repositories/auth/refresh-token.repository.js";
import { issueEmailVerification } from "../auth/email-verification.service.js";
import { removeStoredExports, storedExportKeys } from "../privacy/data-export.service.js";
import { notify } from "../notifications/notify.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import type { FastifyBaseLogger } from "fastify";
import {
  deleteAddress,
  findAddressesForUserPage,
  findAddressForUser,
  promoteLatestAddressToDefault,
} from "../../repositories/account/address.repository.js";
import { declaredIdentityProvider } from "../identity/registry.js";
import { toAdminUserDetail, toAdminUserListItem } from "../../models/user/admin-user.mappers.js";
import { toAddressDTO } from "../../models/account/address.mappers.js";
import {
  BadRequestError,
  ConflictError,
  GoneError,
  NotFoundError,
  RateLimitedError,
} from "../../utils/app-error.js";
import type { AdminUserDetail, AdminUserListResult } from "../../models/user/admin-user.types.js";
import type { UpdateProfileBody } from "../../models/account/profile.types.js";
import { provisionAccount } from "../auth/account-points.js";
import { standingChanged, standingChanging } from "../account/standing.js";
import { pageMeta } from "../../utils/pagination.js";
import { userListContract } from "../../models/user/admin-user.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { addressListContract } from "../../models/account/address.schemas.js";
import { resolveProfileMetadata } from "./profile-fields/values.js";
import { isUniqueViolation, isUniqueViolationOn } from "../../database/unique-violation.js";
import { prisma } from "../../database/prisma.js";
import { countAndCheck } from "../security/degradable-counter.js";
import { assertOutranksEveryRoleOf } from "../authz/guards.js";
import { profileValueCollision } from "./profile-fields/values.js";
import { profileKeyOfUniqueViolation } from "./profile-fields/unique-index.js";
import { assertEnabledLocale, getDefaultLocale } from "../i18n/locale-settings.js";
import { liveGrantFilter } from "../authz/grant-expiry.js";
import { SYSTEM_ACTOR_ID } from "../history/constants.js";
import { summariesForList, type SummaryReader } from "./person-summary.js";
import { listDateContext } from "../settings/report-settings.js";

export interface ListUsersQuery extends ListQueryInput {
  q?: string;
  role?: UserRole;
  status?: UserStatus;
}

export async function listUsersForAdmin(
  query: ListUsersQuery,
  /** Who is reading, for what the modules say beside each account (#222). */
  reader: SummaryReader,
): Promise<AdminUserListResult> {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = userListContract.resolve(query, dateContext);
  const { rows, total } = await listUsers({
    q: query.q,
    role: query.role,
    status: query.status,
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  const summaries = await summariesForList(
    rows.map((row) => row.id),
    reader,
  );
  return {
    users: rows.map((row) => ({
      ...toAdminUserListItem(row),
      summaries: summaries.get(row.id) ?? {},
    })),
    ...pageMeta(total, page),
  };
}

export async function getUserForAdmin(id: string): Promise<AdminUserDetail> {
  const user = await findUserDetail(id);
  if (!user) throw new NotFoundError({ messageKey: "user.not_found" });
  const detail = toAdminUserDetail(user);
  return {
    ...detail,
    identities: detail.identities.map((identity) => ({
      ...identity,
      label: declaredIdentityProvider(identity.provider)?.label ?? identity.label,
    })),
  };
}

/**
 * `getUserForAdmin` for the read of one account by its id: an account absorbed by
 * a merge answers 410 and names the one it became part of (F-284), so every
 * bookmark, order note and ticket made before the merge can follow it. 410, not
 * 404: the id did exist, and the answer is final. Writes keep the plain 404.
 */
export async function readUserForAdmin(id: string): Promise<AdminUserDetail> {
  try {
    return await getUserForAdmin(id);
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
    const absorbed = await findUserById(id);
    if (absorbed?.mergedIntoId) {
      throw new GoneError({
        messageKey: "user.merged",
        details: { mergedIntoId: absorbed.mergedIntoId },
      });
    }
    throw error;
  }
}

/** Every filter the list takes (F-285); the page and the sort are accepted and ignored. */
export type ExportUsersQuery = ListUsersQuery;

/**
 * The filtered user set as a file: the SAME filters as the list (search, role,
 * status, label and the date ranges, F-285), the whole set rather than a page.
 * Columns are an explicit, safe whitelist: no passwordHash or token material ever
 * appears.
 *
 * Every account in the instance, when unfiltered.
 *
 * Returns the row count beside the document (#814). The count is not
 * decoration: it is the difference between an audit entry that says somebody
 * took an export and one that says how much of the instance went with it, and
 * counting the lines back out of the CSV afterwards would be counting the
 * newlines in customers' own data.
 */
export async function exportUsersCsv(
  query: ExportUsersQuery,
): Promise<{ csv: string; rowCount: number }> {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where } = userListContract.resolve(query, dateContext);
  const rows = await listUsersForExport({
    q: query.q,
    role: query.role,
    status: query.status,
    filter: where,
  });
  const header = [
    "id",
    "email",
    "firstName",
    "lastName",
    "role",
    "status",
    "emailVerified",
    "addresses",
    "submissions",
    "createdAt",
    // Last, so that a reader by position finds every earlier column where it
    // was (#1383): an account may have no email, and two of them are then told
    // apart by this.
    "phone",
  ];
  const body = rows.map((u) => [
    u.id,
    u.email,
    u.firstName ?? "",
    u.lastName ?? "",
    u.role,
    u.status,
    u.emailVerifiedAt ? "true" : "false",
    String(u._count.addresses),
    String(u._count.formSubmissions),
    u.createdAt.toISOString(),
    u.phone ?? "",
  ]);
  return { csv: toCsvDocument([header, ...body]), rowCount: body.length };
}

function asMetadataObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Which unique column a Prisma P2002 tripped on, if we can tell ("email"/"phone"/other). */
function uniqueTarget(error: unknown): string {
  // A unique profile field's index is named after its key, which may be `phone`
  // or `email`: it is neither of the account's columns.
  if (profileKeyOfUniqueViolation(error) !== null) return "other";
  if (isUniqueViolationOn(error, "email")) return "email";
  if (isUniqueViolationOn(error, "phone")) return "phone";
  return "other";
}

/**
 * Admin edit of a user's editable profile fields. `email` is immutable (rejected
 * by the request schema); `metadata` is shallow-merged. A phone already used by
 * another account surfaces as a 409.
 *
 * Changing the PHONE of an account that holds a role takes rank (M81 review
 * A1): a number is a way in wherever sign-in by phone is on, so moving a
 * senior's number to one the actor holds is the email takeover below by
 * another column. A request that leaves the number as it is compares nothing:
 * correcting a senior's name is what `users.edit` is for.
 */
export async function updateUserForAdmin(
  id: string,
  body: UpdateProfileBody,
  actorId: string,
): Promise<AdminUserDetail> {
  const user = await findUserById(id);
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });

  // The person's own edit refuses a language the instance has not enabled; so
  // does this one (F-283). Absent means unchanged.
  if (body.preferredLocale !== undefined) {
    await assertEnabledLocale(body.preferredLocale, "preferredLocale");
  }

  const phoneMoves = body.phone !== undefined && body.phone !== user.phone;
  if (phoneMoves) {
    await assertOutranksUnlessSelf(id, actorId);
    // 🔒 Its own budget, per account (F-068), the self-service change's numbers.
    // The number is a way in wherever sign-in by phone is on, so moving it is
    // the email change by another column, and an operator walking it through
    // numbers is the one pattern a per-request permission cannot see.
    const budget = await countAndCheck(`admin:phone-change:${id}`, {
      limit: ADMIN_PHONE_CHANGES_PER_WINDOW,
      windowSeconds: ADMIN_PHONE_CHANGE_WINDOW_SECONDS,
      expectedInstances: 1,
      failClosed: true,
    });
    if (!budget.allowed) {
      throw new RateLimitedError({ messageKey: "account.phone_changed_too_often" });
    }
  }

  // The same gate the account holder's own edit goes through (M35 T34.5a).
  // One answer to "what may be in metadata", not one per screen.
  const merged: Prisma.InputJsonValue = (await resolveProfileMetadata(
    asMetadataObject(user.metadata) ?? {},
    body.metadata ?? {},
    id,
    "operator",
  )) as Prisma.InputJsonValue;
  // Written only when the caller sent some — but VALIDATED either way. A
  // required question that is only checked when the client happens to mention
  // it is not required at all, and the person who has never answered one would
  // sail past it by editing their name (T34.5b AC4).
  const metadata = body.metadata !== undefined ? merged : undefined;

  // An operator may clear a number, but not leave an account this instance
  // does not allow (M80 T80.16).
  if (body.phone === null && user.phone !== null) {
    await assertHoldsRequiredIdentifiers({
      email: user.email,
      phone: null,
      edit: { userId: id, removing: "phone" },
    });
  }

  try {
    await updateUserProfile(id, {
      firstName: body.firstName,
      lastName: body.lastName,
      // Only a number that MOVES is written, so one repeated back keeps the
      // mark its owner earned by proving it (F-069).
      phone: body.phone !== user.phone ? body.phone : undefined,
      locale: body.preferredLocale,
      marketingConsent: body.marketingConsent,
      metadata,
    });
  } catch (error) {
    // By the index it lost at (F-281): a unique profile field is not a phone.
    const collision = await profileValueCollision(error);
    if (collision) throw collision;
    if (isUniqueViolationOn(error, "users_phone_key") || uniqueTarget(error) === "phone") {
      throw new ConflictError({ messageKey: "account.phone_in_use" });
    }
    throw error;
  }

  if (phoneMoves) {
    // 🔒 The person is told, and the log says from what to what (F-068), as
    // for the email (#816). After the write rather than before it: the notice
    // goes to the EMAIL, which this act does not move, so the owner is still
    // reachable there, and a number refused as taken must not be announced.
    // The audit row first: a notice that fails to send must not lose the record.
    await recordAudit({
      actorId,
      action: AuditAction.UserPhoneChange,
      targetType: AuditTargetType.User,
      targetId: id,
      metadata: { from: user.phone, to: body.phone ?? null },
    });
    await notify(
      "account.phone_changed_by_support",
      {
        firstName: firstNameOf(user),
        newPhone: body.phone ?? "",
        at: new Date().toISOString(),
      },
      { user: contactAddressOf(user), dedupeKey: `phone-moved-${id}-${Date.now()}` },
    );
  }

  return getUserForAdmin(id);
}

/** An operator's phone changes to one account, per hour (F-068): the self-service numbers. */
const ADMIN_PHONE_CHANGES_PER_WINDOW = 6;
const ADMIN_PHONE_CHANGE_WINDOW_SECONDS = 60 * 60;

export interface CreateUserBody {
  /** Absent on an instance that does not require one (M80 T80.16). */
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  locale?: string;
  marketingConsent?: boolean;
  /** Admin ticked "email already verified" → skip the verification email. */
  emailVerified?: boolean;
}

/**
 * Admin creates a new CUSTOMER account. Always sends a welcome email. If the
 * admin did NOT vouch that the email is already verified, also issues a
 * verification link so the customer can confirm ownership. Admins are minted
 * separately (role management, T4.14), never here.
 */
export async function createUserForAdmin(
  body: CreateUserBody,
  baseUrl: string,
  /** Set for an operator of one organisation, who then sees whom they entered. */
  introduction?: Introduction,
): Promise<AdminUserDetail> {
  const email = body.email ? body.email.trim().toLowerCase() : null;
  // The whole account is in this request, so it is held to the whole rule.
  await assertHoldsRequiredIdentifiers({ email, phone: body.phone ?? null });
  if (email && (await findUserByEmail(email))) {
    throw new ConflictError({ messageKey: "account.email_in_use" });
  }

  if (body.locale !== undefined) await assertEnabledLocale(body.locale, "locale");
  const locale = body.locale ?? (await getDefaultLocale());

  let user;
  try {
    user = await createUserByAdmin({
      email,
      firstName: body.firstName ?? null,
      lastName: body.lastName ?? null,
      phone: body.phone ?? null,
      locale,
      marketingConsent: body.marketingConsent,
      emailVerified: body.emailVerified,
      ...(introduction ? { introduction } : {}),
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({
        messageKey:
          uniqueTarget(error) === "phone" ? "account.phone_in_use" : "account.email_in_use",
      });
    }
    throw error;
  }

  // Provision an admin-created account as a self-registered one is: commerce's
  // wallets (M29 T29.17), through the kernel's point (M76 T76.2).
  await provisionAccount({ userId: user.id });

  // A brand-new account always gets a welcome; deduped per user so a retry
  // can't double-send.
  await notify(
    "account.welcome",
    { firstName: firstNameOf(user) },
    { user: contactAddressOf(user), dedupeKey: `welcome-${user.id}` },
  );

  if (!body.emailVerified && user.email) {
    await issueEmailVerification({
      userId: user.id,
      email: user.email,
      firstName: firstNameOf(user),
      baseUrl,
    });
  }

  return getUserForAdmin(user.id);
}

export interface ChangeUserEmailBody {
  /** Null removes the address, where the account is still allowed without it (M80 T80.16). */
  email: string | null;
  /** Admin ticked "email already verified" → mark verified now, skip the email. */
  markVerified?: boolean;
}

/**
 * Admin changes a user's email. Enforces uniqueness (409 on conflict). When the
 * admin marks it verified, stamps emailVerifiedAt immediately; otherwise leaves
 * it unverified and emails a verification link to the NEW address. Sessions stay
 * valid — the account identity (id) is unchanged.
 *
 * ## The act is now visible from both ends (#816)
 *
 * Moving the address moves the ACCOUNT: whoever holds the new address can ask
 * for a sign-in code and arrive as this customer, with their name attached. That
 * is what `users:manage` means and it is not the defect — an operator has to be
 * able to correct a mistyped address. The defect was that it happened in
 * silence, and that the log could not say where the account went.
 *
 * So two things are added, and both are a few lines:
 *
 * 1. **The OLD address is told, before the column is replaced.** It is the last
 *    moment at which the real owner can be reached there. `DELETE
 *    /admin/users/{id}/sessions/{sessionId}` has always done this for a far
 *    smaller act, on the grounds that being signed out by somebody else looks
 *    exactly like a compromise; moving the whole account told nobody.
 * 2. **The audit row carries `{ from, to }`.** It recorded neither address, so
 *    the destination — the one fact an investigation needs — could only be read
 *    off the current row, which the same actor can change again.
 *
 * The audit is written HERE rather than in the controller, because this is the
 * only place that still knows the address being left behind.
 *
 * What is deliberately NOT added is a pending state (§9.7 of the wave document).
 * It would not close the takeover — `markVerified` is the operator vouching, and
 * an operator who wanted the account would simply pass it — while it would break
 * the case `markVerified` exists for. Sessions are not revoked either: the
 * identity is unchanged, and signing a customer out of their own account because
 * somebody fixed their typo is a worse trade than it looks.
 */
export async function changeUserEmailForAdmin(
  id: string,
  body: ChangeUserEmailBody,
  baseUrl: string,
  actor: { id: string; log?: FastifyBaseLogger },
): Promise<AdminUserDetail> {
  const user = await findUserById(id);
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });

  const email = body.email === null ? null : body.email.trim().toLowerCase();
  if (email === user.email && (email === null || body.markVerified !== true)) {
    // No-op change with no verify request — nothing to do, return current state.
    return getUserForAdmin(id);
  }

  // M81 review A1. Everything above this function's name says the act moves
  // the ACCOUNT, and for an operator's account that is the panel: a support
  // operator set the owner's address to their own with `markVerified`, asked
  // for a sign-in code and arrived as the owner. Telling the old address and
  // writing the audit row (#816) made that visible; it did not refuse it.
  // Before the notice, so a refused request tells nobody anything.
  await assertOutranksUnlessSelf(id, actor.id);

  if (email === null) {
    // Removed only while what is left is still an account this instance allows.
    await assertHoldsRequiredIdentifiers({
      email: null,
      phone: user.phone,
      edit: { userId: id, removing: "email" },
    });
  } else {
    const clash = await findUserByEmail(email);
    if (clash && clash.id !== id) {
      throw new ConflictError({ messageKey: "account.email_in_use" });
    }
  }

  // Nobody can vouch for an address that is not there.
  const verified = email !== null && body.markVerified === true;

  // The address being left, captured before the write: `user` is the row as it
  // was, and the notice goes after the write has succeeded (F-282) so that a
  // request that loses the race for the new address, and changes nothing, tells
  // nobody anything.
  const leftBehind = contactAddressOf(user);

  try {
    await setUserEmail(id, { email, verified });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "account.email_in_use" });
    }
    throw error;
  }

  // Both addresses, because one of them is the answer to "where did the account
  // go" and the other is the only way to recognise the account afterwards.
  // `markVerified` rides along: "the operator vouched for this address" and "a
  // verification mail was sent to it" are different acts with different weight.
  await recordAudit(
    {
      actorId: actor.id,
      action: AuditAction.UserEmailChange,
      targetType: AuditTargetType.User,
      targetId: id,
      metadata: { from: user.email, to: email, markVerified: verified },
    },
    actor.log,
  );

  // The OLD address is the last place the real owner can be reached, and it is
  // told now that the account has moved: after the write and after the record
  // of it, so a notice that fails to queue loses neither.
  const { firstName, locale } = addresseeOf(user);
  await notify(
    "account.email_changed_by_support",
    {
      firstName,
      newEmail: email ?? "",
      at: new Date().toISOString(),
    },
    // The address left behind is no account's any more, so the language is said (#214).
    { user: leftBehind, dedupeKey: `email-moved-${id}-${Date.now()}`, locale },
  );

  if (!verified && email !== null) {
    await issueEmailVerification({ userId: id, email, firstName, baseUrl });
  }

  return getUserForAdmin(id);
}

export interface ChangeUserRoleBody {
  role: UserRole;
  /** Required when promoting CUSTOMER → ADMIN (admins log in with a password). */
  password?: string;
}

export interface RoleChangeResult {
  user: AdminUserDetail;
  /** The role grants the account holds AFTER the change (#817). */
  roleKeys: string[];
  /** False when the account already had the role asked for: nothing was written (F-293). */
  changed: boolean;
  /** The grants it held BEFORE the change. */
  previousRoleKeys: string[];
}

/**
 * Promote a customer to ADMIN or demote an admin to CUSTOMER.
 *  - Promotion **requires a password** (argon2id-hashed) since admin login is
 *    password-based; a customer has none.
 *  - Demotion is guarded: you cannot demote yourself, nor the last active admin
 *    (transactional count), so the back-office can't be locked out.
 * Same-role requests are a no-op.
 *
 * ## The grants survive, and now the answer says so (#817)
 *
 * Demotion clears the password and leaves the `RoleAssignment` rows. While the
 * account is a CUSTOMER they reach nothing — `authenticateAdmin` gates on
 * `role === "ADMIN"` — so this was never exploitable. The defect was that two
 * things an operator thinks of as one act are two, and only one of them happens:
 * "demote" reads as *take away their access* and takes away their ability to
 * sign in; "promote" reads as *give them a blank admin* and gives them back
 * whatever they held. An operator supplying a brand-new password and granting no
 * roles believes they created a blank administrator; they restored the previous
 * one.
 *
 * Both directions now return `roleKeys` — what the account holds afterwards —
 * and the audit row carries it. §9.8 records why the grants are KEPT rather than
 * dropped, and the short version is that dropping them would make this coarse
 * flip a grant-stripping path with no rank guard, doing silently what
 * `PUT /admin/users/{id}/roles` refuses outright.
 *
 * ## And the flip now outranks, like the fine-grained surface does
 *
 * `setUserRoles` guards BOTH directions — granting a role above the actor is the
 * obvious escalation, and STRIPPING one is the quiet one, because a level-40
 * operator must not be able to remove a super-admin's role and then be the most
 * powerful account left standing. Demotion reached the same outcome by another
 * verb: it does not remove the rows, but it ends the person's ability to use
 * them, which is the same thing from the instance's point of view. It is guarded
 * here on the same rule.
 */
export async function changeUserRoleForAdmin(
  id: string,
  body: ChangeUserRoleBody,
  actorId: string,
): Promise<RoleChangeResult> {
  const user = await findUserById(id);
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });

  const previousRoleKeys = await liveRoleKeys(id);
  if (body.role === user.role) {
    // Idempotent: nothing to change, and nothing for the audit log to say (F-293).
    return { ...(await withRoleKeys(id)), changed: false, previousRoleKeys };
  }

  if (body.role === "ADMIN") {
    if (!body.password) {
      throw new BadRequestError({ messageKey: "user.password_required_promote" });
    }
    // F-025: a promotion gives back every grant the account kept (see above),
    // and with it a password the actor chose. So it outranks as a demotion
    // does: an operator may not revive an account that holds more than they do.
    await assertOutranksEveryRoleOf(id, actorId);
    // The same policy an admin's own change goes through. A password set FOR
    // somebody is not a lesser password.
    await promoteUserToAdmin(id, await acceptPassword(body.password, id));
    return { ...(await withRoleKeys(id)), changed: true, previousRoleKeys };
  }

  // Demotion (ADMIN → CUSTOMER).
  if (id === actorId) {
    throw new ConflictError({ messageKey: "user.no_self_demote" });
  }
  await assertOutranksEveryRoleOf(id, actorId);
  const outcome = await demoteAdminIfAllowed(id);
  if (outcome === "not_found") throw new NotFoundError({ messageKey: "user.not_found" });
  if (outcome === "last_admin") throw new ConflictError({ messageKey: "user.last_admin" });
  if (outcome === "last_instance_admin") {
    throw new ConflictError({ messageKey: "user.last_instance_admin" });
  }
  return { ...(await withRoleKeys(id)), changed: true, previousRoleKeys };
}

/**
 * The grants an account holds now.
 *
 * #150: an EXPIRED assignment is not a role they hold, so it must not be
 * reported as one. An operator reading `roleKeys` is being told what this
 * account can do if it is promoted again, and a lapsed grant is not that.
 */
async function liveRoleKeys(id: string): Promise<string[]> {
  const assignments = await prisma.roleAssignment.findMany({
    where: { userId: id, ...liveGrantFilter() },
    select: { role: { select: { key: true } } },
  });
  return assignments.map((a) => a.role.key).sort();
}

/** The account and the grants it holds, read together so they cannot disagree. */
async function withRoleKeys(id: string): Promise<{ user: AdminUserDetail; roleKeys: string[] }> {
  const [user, roleKeys] = await Promise.all([getUserForAdmin(id), liveRoleKeys(id)]);
  return { user, roleKeys };
}

/**
 * The rank rule for the acts that have no self refusal (M81 review A1): the
 * email, the phone. Nobody outranks themselves, so the rule as it stands would
 * turn an operator correcting their own row into a 403 it never was; what an
 * operator does to their own account takes nobody's access but their own.
 */
async function assertOutranksUnlessSelf(id: string, actorId: string): Promise<void> {
  if (id !== actorId) await assertOutranksEveryRoleOf(id, actorId);
}

/**
 * Deactivate a user (status → DISABLED) and kill all their sessions. Refuses to
 * deactivate the acting admin themselves, an operator the actor does not
 * outrank, or the last active admin.
 *
 * The rank rule is M81 T81.20. `users.block` is what a support operator holds
 * to close a customer's account, and before this it closed the instance
 * owner's just as well: the last-administrator floor only refuses when nobody
 * else is left, so with two owners a junior could disable one of them and end
 * every session they had. Demotion has refused that since #817 and this is the
 * same end by another verb. It stands BEFORE the write, so a refused request
 * leaves the status and the sessions as they were.
 */
/** The refusal an outcome of the guarded write stands for; `ok` and `null` are none. */
function throwForRefusal(outcome: string | null): void {
  if (outcome === "not_found") throw new NotFoundError({ messageKey: "user.not_found" });
  if (outcome === "last_admin") throw new ConflictError({ messageKey: "user.last_admin" });
  if (outcome === "last_instance_admin") {
    throw new ConflictError({ messageKey: "user.last_instance_admin" });
  }
}

/**
 * Every refusal of deactivating, reactivating or erasing an account that can be
 * decided without writing (F-296): the self guard, the rank rule, a missing
 * account and the last-administrator floor. The floor is read here without the
 * administrators' lock, so a refusal that depends on a request running at the
 * same moment is the real call's to make.
 */
export async function checkUserAccountChange(
  id: string,
  actorId: string,
  change: "deactivate" | "reactivate" | "delete",
): Promise<void> {
  if (change === "deactivate" && id === actorId) {
    throw new ConflictError({ messageKey: "user.no_self_deactivate" });
  }
  if (change === "delete" && id === actorId) {
    throw new ConflictError({ messageKey: "user.no_self_delete" });
  }
  if (change === "reactivate") {
    const user = await findUserById(id);
    if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });
  }
  if (change !== "delete" || actorId !== SYSTEM_ACTOR_ID) {
    await assertOutranksEveryRoleOf(id, actorId);
  }
  if (change !== "reactivate") throwForRefusal(await adminFloorRefusalFor(id));
}

export async function deactivateUserForAdmin(
  id: string,
  actorId: string,
): Promise<AdminUserDetail> {
  if (id === actorId) {
    throw new ConflictError({ messageKey: "user.no_self_deactivate" });
  }
  await assertOutranksEveryRoleOf(id, actorId);
  // Their comments and reviews leave the public pages that showed them (#251).
  const change = { userId: id, change: "deactivated" } as const;
  const after = await standingChanging(change);
  throwForRefusal(await deactivateUserIfAllowed(id));

  // Kill live sessions so a disabled account can't keep acting via its refresh cookie.
  await revokeAllRefreshTokensForUser(id);
  await standingChanged(after, change);
  return getUserForAdmin(id);
}

/**
 * Reactivate a user (status → ACTIVE). Idempotent for an already-active user.
 *
 * Under the rank rule of the deactivation (M81 T81.20), and for its mirror
 * image: a senior who disabled an operator on purpose must not see a junior
 * put them back.
 */
export async function activateUserForAdmin(id: string, actorId: string): Promise<AdminUserDetail> {
  const user = await findUserById(id);
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });
  await assertOutranksEveryRoleOf(id, actorId);
  // …and come back (#251).
  const change = { userId: id, change: "reactivated" } as const;
  const after = await standingChanging(change);
  await setUserStatus(id, "ACTIVE");
  await standingChanged(after, change);
  return getUserForAdmin(id);
}

/**
 * GDPR erasure of a user (soft-delete + PII scrub + session/identity removal).
 * Refuses to delete the acting admin themselves, an operator the actor does
 * not outrank, or the last active admin.
 *
 * The rank rule is #1418 (M81 review A1): erasing an operator ends their
 * access for good, which is deactivation with no way back, and it compared
 * nothing but `users.destroy`. It stands before the stored exports are purged:
 * a refused request must not have destroyed anything on its way to the
 * refusal. The system (a recipe taking back the account it made) is not an
 * operator and holds no rank to compare.
 */
export async function deleteUserForAdmin(id: string, actorId: string): Promise<void> {
  if (id === actorId) {
    throw new ConflictError({ messageKey: "user.no_self_delete" });
  }
  if (actorId !== SYSTEM_ACTOR_ID) await assertOutranksEveryRoleOf(id, actorId);

  // The stored data exports are found FIRST, and removed LAST (#547, F-172).
  // Deleting the rows without the files would leave one person's whole account
  // in a bucket that nothing points at any more — leftover data in the worst
  // possible shape, because nothing remains to find it by — so the keys are
  // read before the erasure deletes the rows that name them. The files go only
  // once the erasure has gone through: removed first, a refused erasure (the
  // last administrator) destroyed the person's copy and left its row READY.
  // Outside the transaction either way, because storage is a network call.
  const keys = await storedExportKeys(id);

  // The erasure deletes their posts, so what showed them is read BEFORE it and
  // refreshed after the commit (#251).
  const change = { userId: id, change: "erased" } as const;
  const after = await standingChanging(change);
  throwForRefusal(await softDeleteUserIfAllowed(id));
  await standingChanged(after, change);

  await removeStoredExports(id, keys);
}

async function assertUserExists(id: string): Promise<void> {
  const user = await findUserById(id);
  if (!user || user.deletedAt) throw new NotFoundError({ messageKey: "user.not_found" });
}

/** List a user's address book (admin view). */
export async function listUserAddressesForAdmin(userId: string, query: ListQueryInput = {}) {
  await assertUserExists(userId);
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = addressListContract.resolve(query, dateContext);
  const { rows, total } = await findAddressesForUserPage(userId, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { addresses: rows.map(toAddressDTO), ...pageMeta(total, page) };
}

/**
 * Delete one of a user's addresses. The delete is scoped to `(addressId,
 * userId)`, so an address belonging to another user is a 404, never a
 * cross-user deletion. Removing the default promotes the next remaining one.
 */
export async function deleteUserAddressForAdmin(userId: string, addressId: string): Promise<void> {
  await assertUserExists(userId);
  const address = await findAddressForUser(addressId, userId);
  if (!address) throw new NotFoundError({ messageKey: "address.not_found" });
  await deleteAddress(addressId);
  if (address.isDefault) {
    await promoteLatestAddressToDefault(userId);
  }
}
