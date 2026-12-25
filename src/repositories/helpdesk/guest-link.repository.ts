import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";

/**
 * A guest's links to their conversation (#182 C6). Only the token's SHA-256 is
 * stored; the token itself never reaches this file.
 */

export interface GuestLinkData {
  organizationId: string;
  conversationId: string;
  tokenHash: string;
  email: string;
  expiresAt: Date;
}

/**
 * Revoke every live link of the conversation and insert the new one, in one
 * transaction: a re-sent link ends the old one, so a guest has one way in.
 */
export function replaceGuestLink(data: GuestLinkData, now: Date) {
  return prisma.$transaction(async (tx) => {
    await tx.helpdeskGuestLink.updateMany({
      where: {
        organizationId: data.organizationId,
        conversationId: data.conversationId,
        revokedAt: null,
      },
      data: { revokedAt: now },
    });
    return tx.helpdeskGuestLink.create({ data, select: { id: true, expiresAt: true } });
  });
}

/**
 * Insert a link and revoke nothing: the first half of the two-step form a
 * reply email uses (#182 C10). The email is sent between the halves, and
 * {@link revokeOlderGuestLinks} or {@link revokeGuestLink} settles it.
 */
export function insertGuestLink(data: GuestLinkData) {
  return prisma.helpdeskGuestLink.create({ data, select: { id: true, expiresAt: true } });
}

/**
 * Revoke the conversation's live links OLDER than `keepId`, once its email was
 * delivered. The number revoked.
 *
 * Only older ones (#182 C11's finding): two sends can overlap, as an
 * operator's re-send racing a reply's or an auto-solve's email. Each settles
 * after its own send; had each revoked every link but its own, the second to
 * settle would end the first's, and with the first settling last, the guest
 * would hold no live link at all. Revoking only what was minted before leaves
 * the newest delivered link standing whatever order they settle in. Two
 * minted in the same millisecond both stay: both were delivered.
 */
export async function revokeOlderGuestLinks(
  organizationId: string,
  conversationId: string,
  keepId: string,
  now: Date,
): Promise<number> {
  const kept = await prisma.helpdeskGuestLink.findFirst({
    where: { id: keepId, conversationId, ...whereForOrg("own_org", organizationId) },
    select: { createdAt: true },
  });
  if (!kept) return 0;
  const { count } = await prisma.helpdeskGuestLink.updateMany({
    where: {
      ...whereForOrg("own_org", organizationId),
      conversationId,
      revokedAt: null,
      id: { not: keepId },
      createdAt: { lt: kept.createdAt },
    },
    data: { revokedAt: now },
  });
  return count;
}

/** Revoke one link of the conversation, if it is still live. */
export async function revokeGuestLink(
  organizationId: string,
  conversationId: string,
  id: string,
  now: Date,
): Promise<void> {
  await prisma.helpdeskGuestLink.updateMany({
    where: { id, organizationId, conversationId, revokedAt: null },
    data: { revokedAt: now },
  });
}

/**
 * The link this digest names, if it still opens its conversation: not
 * revoked, not expired. Deliberately unscoped: the token is the guest's whole
 * authority, and the conversation it names carries its organisation.
 */
export function findLiveGuestLink(tokenHash: string, now: Date) {
  return prisma.helpdeskGuestLink.findFirst({
    where: { tokenHash, revokedAt: null, expiresAt: { gt: now } },
    select: {
      id: true,
      organizationId: true,
      conversationId: true,
      lastUsedAt: true,
    },
  });
}

/** Stamp a link's use, at most once per `every` ms, so a reading guest is not a write per request. */
export async function touchGuestLink(id: string, now: Date, every: number): Promise<void> {
  await prisma.helpdeskGuestLink.updateMany({
    where: {
      id,
      OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(now.getTime() - every) } }],
    },
    data: { lastUsedAt: now },
  });
}

/** Revoke the conversation's live links. The number revoked. */
export async function revokeConversationGuestLinks(
  organizationId: string,
  conversationId: string,
  now: Date,
): Promise<number> {
  const { count } = await prisma.helpdeskGuestLink.updateMany({
    where: { organizationId, conversationId, revokedAt: null },
    data: { revokedAt: now },
  });
  return count;
}

/**
 * Revoke every live link sent to this address, in every organisation: what a
 * guest's erasure owes them (#182 C12). Deliberately unscoped: a person's
 * address is theirs wherever it was given. The number revoked.
 */
export async function revokeGuestLinksOfAddress(email: string, now: Date): Promise<number> {
  const { count } = await prisma.helpdeskGuestLink.updateMany({
    where: { email: { equals: email, mode: "insensitive" }, revokedAt: null },
    data: { revokedAt: now },
  });
  return count;
}

/** A link by its id, if it is still live: what a file link minted through it asks again. */
export function findLiveGuestLinkById(id: string, now: Date) {
  return prisma.helpdeskGuestLink.findFirst({
    where: { id, revokedAt: null, expiresAt: { gt: now } },
    select: { id: true, organizationId: true, conversationId: true },
  });
}
