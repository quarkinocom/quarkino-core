import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../authz/scope.js";
import { BadRequestError, ConflictError, GoneError, NotFoundError } from "../../utils/app-error.js";
import { notify } from "../notifications/notify.js";
import { invalidateUser } from "../authz/capability-resolver.js";
import { pageMeta } from "../../utils/pagination.js";
import { invitationListContract } from "../../models/admin/organization.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import {
  actorAuthorityIn,
  assertMayHandOutRole,
  assertOutranks,
  type OrganizationActor,
} from "../authz/guards.js";
import { listDateContext } from "../settings/report-settings.js";
import {
  acceptanceOpensDoor,
  auditReachGranted,
  openDoorInAcceptance,
} from "./admin-reach.service.js";

/**
 * Invitations to join an organisation (M33 T33.4c).
 *
 * An invitation is a credential, and the risk register says so in one line: it
 * must be signed, expiring, bound, and never guessable. Each of those is a
 * separate mechanism here rather than one "is this valid" function, because a
 * single predicate is a single place to get it subtly wrong.
 *
 * **Never guessable** — 32 bytes from `randomBytes`, base64url. Not a cuid, not
 * a uuid: both are structured, and one of them is time-ordered.
 *
 * **Never stored** — only the SHA-256 hash goes in the table, so the raw token
 * exists exactly twice: in the email, and in the request that redeems it. A
 * database dump contains no usable invitation. Hashing also makes lookup a
 * unique-index hit rather than a scan over decryptable rows.
 *
 * **Bound** — to the organisation and to the invited ADDRESS. The address bind
 * is the one that matters: without it, a token leaked from any invitation lets
 * its holder join as themselves.
 *
 * **Single-use** — `acceptedAt` is flipped by a conditional `updateMany`, so two
 * concurrent redemptions cannot both succeed. Checking-then-writing would let
 * both pass the check before either wrote.
 *
 * **Expiring** — `expiresAt`, asserted at redemption rather than swept, so a
 * missed cron job can never silently extend a credential's life.
 */

/** How long an invitation stands. Long enough to be found in a mailbox, short enough to matter. */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** The token as the invitee receives it, and the hash we keep. */
function mintToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Addresses are compared case-insensitively, so `Ada@x.com` and `ada@x.com` are one person. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Constant-time address comparison at redemption.
 *
 * The addresses are not secret, so this is not hiding a value — it removes a
 * timing signal that would let a holder of a valid token probe which address it
 * was bound to, one character at a time, without ever redeeming it.
 */
function sameAddress(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export interface InvitationView {
  id: string;
  email: string;
  roleId: string | null;
  roleKey: string | null;
  status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
}

interface InvitationRow {
  id: string;
  email: string;
  roleId: string | null;
  role: { key: string } | null;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

/**
 * The four states, derived rather than stored.
 *
 * A `status` column would be a second source of truth that a missed sweep could
 * leave saying PENDING about a credential that expired last week — and the
 * places that ask are exactly the places that must not be wrong.
 */
export function invitationStatus(row: {
  acceptedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date;
}): InvitationView["status"] {
  if (row.acceptedAt) return "ACCEPTED";
  if (row.revokedAt) return "REVOKED";
  return row.expiresAt.getTime() <= Date.now() ? "EXPIRED" : "PENDING";
}

function toView(row: InvitationRow): InvitationView {
  return {
    id: row.id,
    email: row.email,
    roleId: row.roleId,
    roleKey: row.role?.key ?? null,
    status: invitationStatus(row),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
  };
}

const INVITATION_SELECT = {
  id: true,
  email: true,
  roleId: true,
  role: { select: { key: true } },
  expiresAt: true,
  acceptedAt: true,
  revokedAt: true,
  createdAt: true,
} as const;

export interface InviteParams {
  organizationId: string;
  email: string;
  roleId?: string | null;
  /** Who invites, with what they act with (#302): a role they hand out is judged against it. */
  invitedBy: OrganizationActor;
  /** Where the invitee redeems it. The token is appended as the last path segment. */
  acceptUrlBase?: string;
}

/**
 * Create an invitation and email the token.
 *
 * Returns the VIEW, never the token: the raw value leaves this function only
 * through `notify()`. A route that returned it would put a credential in an
 * access log, a browser history and a screenshot.
 */
export async function inviteToOrganization(
  params: InviteParams,
): Promise<{ invitation: InvitationView }> {
  const email = normalizeEmail(params.email);
  if (!email) throw new BadRequestError({ messageKey: "organization.invitation_email_required" });

  const organization = await prisma.organization.findUnique({
    where: { id: params.organizationId },
    select: { id: true, name: true },
  });
  if (!organization) throw new NotFoundError({ messageKey: "organization.not_found" });

  // Already inside: an invitation would be a live credential for access they
  // have, which is a way in that nobody is watching.
  const existingMember = await prisma.membership.findFirst({
    where: { ...whereForOrg("own_org", organization.id), user: { email } },
    select: { id: true },
  });
  if (existingMember) {
    throw new ConflictError({ messageKey: "organization.already_a_member" });
  }

  if (params.roleId) await assertRoleGrantable(params.roleId, params);

  const { token, tokenHash } = mintToken();
  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      // The partial unique index does not know the date, so a pending
      // invitation that has LAPSED would block a new one until somebody
      // revoked it by hand (F-300). It is a credential nobody can use, so it
      // is closed here, in the same transaction as the insert that replaces it.
      await tx.organizationInvitation.updateMany({
        where: {
          ...whereForOrg("own_org", organization.id),
          email,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { lte: new Date() },
        },
        data: { revokedAt: new Date() },
      });
      return tx.organizationInvitation.create({
        data: {
          organizationId: organization.id,
          email,
          roleId: params.roleId ?? null,
          tokenHash,
          expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
          invitedByUserId: params.invitedBy.id,
        },
        select: INVITATION_SELECT,
      });
    });
  } catch (error) {
    // The partial unique index: one LIVE pending invitation per address per
    // organisation. Revoking first is deliberate friction — several live tokens
    // for one address are several ways in, and only one of them is expected.
    // Only that violation says so: any other failure is not a pending
    // invitation, and answering as if it were hides a fault (F-300).
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "organization.invitation_already_pending" });
    }
    throw error;
  }

  await notify(
    "organization.invitation_sent",
    {
      organizationName: organization.name,
      acceptUrl: params.acceptUrlBase ? `${params.acceptUrlBase}/${token}` : token,
      expiresAt: created.expiresAt.toISOString(),
    },
    { user: email, dedupeKey: `org-invite-${created.id}` },
  );

  return { invitation: toView(created) };
}

/**
 * The invited role must exist AND be one the inviter could have granted (#978).
 *
 * An invitation is a role assignment with a delay on it: whatever `roleId` it
 * carries is written straight onto the membership when the token is redeemed.
 * So this path reached the same write as `changeMemberRole` and carried the
 * same escalation — an organisation admin could invite an address they control,
 * naming `developer`, and hold the install tier a click later. The delay is
 * what made it the harder of the two to see.
 *
 * The rank is checked HERE, at the mint, and deliberately not at acceptance:
 * the actor at acceptance is the invitee, and asking them to outrank the role
 * they are being given is not a question that means anything. The inviter is
 * the one making the grant, and they are present exactly once.
 *
 * `select: { id: true }` was what this read — a query that proves the row
 * exists and returns nothing an authorisation could be decided from. It is the
 * tell, and `role-lookups.test.ts` now fails on it.
 */
async function assertRoleGrantable(roleId: string, params: InviteParams): Promise<void> {
  const role = await prisma.role.findUnique({
    where: { id: roleId },
    select: { id: true, key: true, level: true, capabilities: { select: { capability: true } } },
  });
  if (!role) throw new NotFoundError({ messageKey: "role.not_found" });
  const actor = await actorAuthorityIn(params.invitedBy, params.organizationId);
  assertOutranks(actor, role.level, role.key);
  // And what it carries must be the inviter's to give (F-026, #249).
  assertMayHandOutRole(actor, role);
}

/**
 * An organisation's invitations, newest first.
 *
 * Paginated like any other admin list (#531): the row count grows with every
 * invite ever sent, since accepted and revoked ones are kept as history.
 */
export async function listInvitations(organizationId: string, query: ListQueryInput) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: bounds, orderBy, page } = invitationListContract.resolve(query, dateContext);
  // One predicate for both the rows and the count (#544 T544.4).
  const where = { ...bounds, ...whereForOrg("own_org", organizationId) };
  const [rows, total] = await Promise.all([
    prisma.organizationInvitation.findMany({
      where,
      select: INVITATION_SELECT,
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.organizationInvitation.count({ where }),
  ]);
  return { invitations: rows.map(toView), ...pageMeta(total, page) };
}

/**
 * Revoke a pending invitation.
 *
 * Idempotent on an already-revoked one and refused on an accepted one: revoking
 * after acceptance would read as "access removed" while the membership stands,
 * which is the kind of false reassurance an audit surface must never give.
 * Removing the MEMBER is the act that removes access.
 */
export async function revokeInvitation(
  organizationId: string,
  invitationId: string,
): Promise<{ invitation: InvitationView }> {
  const row = await prisma.organizationInvitation.findFirst({
    where: { id: invitationId, ...whereForOrg("own_org", organizationId) },
    select: INVITATION_SELECT,
  });
  // The read that STAYS is the organisation bound: an invitation belonging to
  // somebody else is a 404, and that is a question about the address rather than
  // about the row's state.
  if (!row) throw new NotFoundError({ messageKey: "organization.invitation_not_found" });

  // 🔴 The two state pre-checks are GONE, not moved (#1082, and #842's lesson).
  // They were read a statement before the write, so an invitation accepted and
  // revoked at the same moment did BOTH — the accept wrote `acceptedAt` and this
  // wrote `revokedAt` over the top of it, leaving a membership whose invitation
  // says it was withdrawn.
  //
  // Deleting them rather than leaving them in front is what makes the repair
  // testable at all: a pre-check that stays answers every sequential case, so
  // the claim underneath it is never reached and a scenario that looks like a
  // guard for it is testing the read. Measured — the sabotage that removed
  // `acceptedAt` from the WHERE below fired NOTHING while the pre-check stood.
  const revoked = await prisma.organizationInvitation.updateMany({
    where: { id: row.id, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  const current = await prisma.organizationInvitation.findUniqueOrThrow({
    where: { id: row.id },
    select: INVITATION_SELECT,
  });
  if (revoked.count === 0 && current.acceptedAt) {
    // Accepted — whether a moment ago or a week ago, which is the same fact and
    // the same answer.
    throw new ConflictError({ messageKey: "organization.invitation_already_accepted" });
  }
  // Already revoked is a no-op and returns the row as it stands: a second
  // withdrawal of an invitation that is gone is a success, not a 404.
  return { invitation: toView(current) };
}

/**
 * Redeem a token as the signed-in user.
 *
 * Takes the user rather than an address so the caller cannot name who they are.
 * The account must already exist and be signed in — which is not a limitation:
 * OTP sign-in creates an account for an unknown address, so an invitee with no
 * account signs in with the invited address and lands here (AC3). The
 * alternative, a token that itself mints an account, would make the emailed
 * string a full credential rather than a claim to be matched.
 */
export async function acceptInvitation(
  token: string,
  user: { id: string; email: string | null },
): Promise<{ organizationId: string; organizationKey: string; organizationName: string }> {
  const row = await prisma.organizationInvitation.findUnique({
    where: { tokenHash: hashToken(token) },
    select: {
      ...INVITATION_SELECT,
      organizationId: true,
      organization: { select: { id: true, key: true, name: true, status: true } },
      invitedBy: { select: { email: true } },
    },
  });

  // One answer for "no such token" and "not yours", for the reason T33.4b gave:
  // a caller who can tell them apart can probe for live invitations.
  // An invitation is sent to an address. An account with no email (M80
  // T80.16) holds none, so no invitation is its own: the same answer.
  if (!row || !user.email || !sameAddress(normalizeEmail(user.email), row.email)) {
    throw new NotFoundError({ messageKey: "organization.invitation_not_found" });
  }

  const status = invitationStatus(row);
  if (status !== "PENDING") {
    // 410 rather than 404: the caller proved they hold a real token bound to
    // their own address, so telling them it is spent is not a disclosure — and
    // "expired, ask for another" is the difference between a support ticket and
    // a silent dead end. Replaying an accepted one lands here (AC1).
    throw new GoneError({
      messageKey:
        status === "ACCEPTED"
          ? "organization.invitation_already_accepted"
          : status === "REVOKED"
            ? "organization.invitation_revoked"
            : "organization.invitation_expired",
    });
  }

  if (row.organization.status !== "ACTIVE") {
    throw new GoneError({ messageKey: "organization.invitation_organization_inactive" });
  }

  // #181 B2: whether the membership this acceptance leaves opens `/admin`. Read
  // before the transaction; the role is the one the membership ends up with,
  // which for somebody already a member is theirs, not the invitation's.
  const already = await prisma.membership.findUnique({
    where: { userId_organizationId: { userId: user.id, organizationId: row.organizationId } },
    select: { roleId: true },
  });
  let opensDoor = await acceptanceOpensDoor(
    row.organizationId,
    already ? already.roleId : row.roleId,
  );

  // One transaction (F-030): the claim and the membership stand or fall
  // together, so a refusal below leaves the invitation unspent.
  const doorOpened = await prisma.$transaction(async (tx) => {
    // Single-use, atomically: only the call that flips a still-null
    // `acceptedAt` proceeds. Two concurrent redemptions of one token therefore
    // produce one membership and one 410, never two memberships.
    const claimed = await tx.organizationInvitation.updateMany({
      where: { id: row.id, acceptedAt: null, revokedAt: null },
      data: { acceptedAt: new Date(), acceptedByUserId: user.id },
    });
    if (claimed.count !== 1) {
      throw new GoneError({ messageKey: "organization.invitation_already_accepted" });
    }
    // The role as it stands now that the row is this transaction's: a role
    // deleted since the read above moved its open invitations to another (#260).
    const { roleId } = await tx.organizationInvitation.findUniqueOrThrow({
      where: { id: row.id },
      select: { roleId: true },
    });
    if (roleId !== row.roleId && !already) {
      opensDoor = await acceptanceOpensDoor(row.organizationId, roleId);
    }

    const key = { userId_organizationId: { userId: user.id, organizationId: row.organizationId } };
    const existing = await tx.membership.findUnique({ where: key, select: { status: true } });
    // F-030: an invitation sent before a suspension does not undo it. The
    // suspension is the later decision, and an administrator lifts it; accepting
    // an old link must neither reactivate the member nor change their role.
    if (existing?.status === "SUSPENDED") {
      throw new GoneError({ messageKey: "organization.invitation_membership_suspended" });
    }
    // Nor does it change the role of somebody already a member: an invitation
    // cannot be sent to a member, so a membership here was made after it, by
    // somebody else, and its role is the later decision. Changing it is
    // `changeMemberRole`'s act, with its rank. An `INVITED` membership is the
    // one this acceptance completes, so it becomes active, role as it is.
    await tx.membership.upsert({
      where: key,
      update: existing?.status === "INVITED" ? { status: "ACTIVE" } : {},
      create: {
        userId: user.id,
        organizationId: row.organizationId,
        roleId,
        status: "ACTIVE",
      },
    });
    // In the same transaction (#181 B2): a refusal above leaves the door as it was.
    return opensDoor ? openDoorInAcceptance(tx, user.id) : false;
  });
  await invalidateUser(user.id);
  if (doorOpened) {
    await auditReachGranted({
      userId: user.id,
      organizationId: row.organizationId,
      invitationId: row.id,
      cause: "invitation_accepted",
    });
  }

  if (row.invitedBy?.email) {
    await notify(
      "organization.invitation_accepted",
      { organizationName: row.organization.name, email: row.email },
      { user: row.invitedBy.email, dedupeKey: `org-invite-accepted-${row.id}` },
    );
  }

  return {
    organizationId: row.organization.id,
    organizationKey: row.organization.key,
    organizationName: row.organization.name,
  };
}
