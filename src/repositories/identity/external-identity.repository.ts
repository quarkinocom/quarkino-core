import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  GOOGLE_PROVIDER_KEY,
  mirrorGoogleIdentity,
  removeGoogleIdentityMirror,
} from "../auth/google-identity.repository.js";

/**
 * Outside identities (M81 T81.11): who a person is to another system.
 *
 * `(provider, subject)` names one account and an account has one identity per
 * provider. Both are unique indexes, and both are what the writes below lean
 * on: none of them looks before it inserts.
 */

export interface IdentityKey {
  provider: string;
  subject: string;
}

export function findIdentity(key: IdentityKey) {
  return prisma.externalIdentity.findUnique({
    where: { provider_subject: key },
    include: { user: true },
  });
}

export function findIdentityOfUser(userId: string, provider: string) {
  return prisma.externalIdentity.findUnique({ where: { userId_provider: { userId, provider } } });
}

export function listIdentitiesOfUser(userId: string) {
  return prisma.externalIdentity.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
}

/** What the provider said of the person this time, and that it was seen. */
export function touchIdentity(id: string, profile: Prisma.InputJsonValue | undefined) {
  return prisma.externalIdentity.update({
    where: { id },
    data: { lastSeenAt: new Date(), ...(profile !== undefined ? { profile } : {}) },
  });
}

/**
 * Whether the provider can still write to the person (M81 T81.16). The stamp
 * is set once and kept: a second refusal does not move the time the first was
 * learnt. No row is no error: a subject nobody linked has nothing to stamp.
 */
export async function stampIdentityReachability(
  key: IdentityKey,
  reachable: boolean,
): Promise<boolean> {
  const { count } = await prisma.externalIdentity.updateMany({
    where: { ...key, unreachableAt: reachable ? { not: null } : null },
    data: { unreachableAt: reachable ? null : new Date() },
  });
  return count > 0;
}

export interface NewIdentity extends IdentityKey {
  profile?: Prisma.InputJsonValue;
}

export function createIdentity(userId: string, identity: NewIdentity) {
  const now = new Date();
  const data = {
    userId,
    provider: identity.provider,
    subject: identity.subject,
    verifiedAt: now,
    lastSeenAt: now,
    ...(identity.profile !== undefined ? { profile: identity.profile } : {}),
  };
  if (identity.provider !== GOOGLE_PROVIDER_KEY) return prisma.externalIdentity.create({ data });
  // M81 T81.22: a Google link is also written where the release before this
  // one reads it, in the same transaction, so a rollback finds it.
  return prisma.$transaction(async (tx) => {
    const row = await tx.externalIdentity.create({ data });
    await mirrorGoogleIdentity(tx, {
      userId,
      googleSub: identity.subject,
      ...(identity.profile !== undefined ? { profile: identity.profile } : {}),
    });
    return row;
  });
}

/**
 * Which ways of signing in with an email address or a phone number are switched
 * on, which is for the caller to say: a repository reads no settings.
 */
export interface SignInDoors {
  emailCode: boolean;
  phoneCode: boolean;
  emailPassword: boolean;
  phonePassword: boolean;
}

export type UnlinkOutcome = "unlinked" | "not_linked" | "last_identifier";

/**
 * Remove one identity, unless it is the last thing the account can be reached
 * by.
 *
 * The account's row is locked first, so two removals of an account's last two
 * identities are decided one after the other: the second counts what the first
 * left.
 */
export function unlinkIdentityIfNotLast(
  userId: string,
  provider: string,
  doors: SignInDoors,
): Promise<UnlinkOutcome> {
  return prisma.$transaction(async (tx) => {
    const [account] = await tx.$queryRaw<
      { email: string | null; phone: string | null; password_hash: string | null }[]
    >`SELECT "email", "phone", "password_hash" FROM "users" WHERE "id" = ${userId} FOR UPDATE`;
    if (!account) return "not_linked";
    const identities = await tx.externalIdentity.findMany({
      where: { userId },
      select: { id: true, provider: true },
    });
    const identity = identities.find((row) => row.provider === provider);
    if (!identity) return "not_linked";
    // An address or a number is a way in only where the door it opens is on
    // (F-271): counting one whose door is shut let a person disconnect into an
    // account they could not open. A password is a way in only to a person who
    // has one.
    const hasPassword = account.password_hash !== null;
    const byEmail =
      Boolean(account.email) && (doors.emailCode || (hasPassword && doors.emailPassword));
    const byPhone =
      Boolean(account.phone) && (doors.phoneCode || (hasPassword && doors.phonePassword));
    if (!byEmail && !byPhone && identities.length === 1) return "last_identifier";
    await tx.externalIdentity.deleteMany({ where: { id: identity.id } });
    // M81 T81.22: and the copy the release before this one reads, or a
    // rollback would sign the person in through a link they removed.
    if (provider === GOOGLE_PROVIDER_KEY) await removeGoogleIdentityMirror(tx, userId);
    return "unlinked";
  });
}

export function countIdentitiesOfUser(userId: string): Promise<number> {
  return prisma.externalIdentity.count({ where: { userId } });
}
