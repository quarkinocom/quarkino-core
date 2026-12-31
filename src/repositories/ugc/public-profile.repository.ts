import { PICTURE_SELECT } from "../media/asset.repository.js";
import { prisma } from "../../database/prisma.js";
import type { UgcStatus } from "../../generated/prisma/enums.js";

/**
 * Persistence for opt-in public profiles (M24). A profile is a moderated public
 * face for a user's approved UGC, addressed by a unique `handle`. Handle
 * uniqueness is a DB constraint; the service maps a collision (P2002) to a 409 so
 * a duplicate never becomes a 500.
 */

export interface UpsertProfileInput {
  userId: string;
  handle: string;
  displayName?: string | null;
  bio?: string | null;
  avatarAssetId?: string | null;
  isPublic?: boolean;
}

/** Create-or-update a user's single profile (re-submitting resets to PENDING). */
/** What the avatar's address is made of. */
const WITH_AVATAR = { avatar: { select: PICTURE_SELECT } } as const;

export function upsertProfile(input: UpsertProfileInput) {
  const shared = {
    handle: input.handle,
    displayName: input.displayName ?? null,
    bio: input.bio ?? null,
    avatarAssetId: input.avatarAssetId ?? null,
    ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
  };
  return prisma.publicProfile.upsert({
    where: { userId: input.userId },
    include: WITH_AVATAR,
    create: { userId: input.userId, ...shared },
    update: { ...shared, profileStatus: "PENDING", moderatedById: null, moderatedAt: null },
  });
}

/**
 * The public read path — only an approved + visible profile of a live account
 * is resolvable. A deactivated or deleted account's page, and the posts it
 * lists, go with the account (F-067): it used to stay up, so an account an
 * operator closed went on speaking in public under its handle.
 */
export function findPublicProfileByHandle(handle: string) {
  return prisma.publicProfile.findFirst({
    where: {
      handle,
      profileStatus: "APPROVED",
      isPublic: true,
      user: { status: "ACTIVE", deletedAt: null },
    },
    include: WITH_AVATAR,
  });
}

export function findProfileByHandle(handle: string) {
  return prisma.publicProfile.findUnique({ where: { handle } });
}

export function findProfileByUserId(userId: string) {
  return prisma.publicProfile.findUnique({ where: { userId }, include: WITH_AVATAR });
}

export function setProfileStatus(
  userId: string,
  status: UgcStatus,
  moderatedById: string,
  moderationNote?: string | null,
) {
  return prisma.publicProfile.update({
    where: { userId },
    data: {
      profileStatus: status,
      moderatedById,
      moderatedAt: new Date(),
      moderationNote: moderationNote ?? null,
    },
  });
}

export interface ProfileModerationFilter {
  status?: UgcStatus;
  skip?: number;
  take?: number;
}

export async function listProfilesForModeration(filter: ProfileModerationFilter) {
  const where = filter.status ? { profileStatus: filter.status } : {};
  const [items, total] = await prisma.$transaction([
    prisma.publicProfile.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: filter.skip ?? 0,
      take: filter.take ?? 20,
    }),
    prisma.publicProfile.count({ where }),
  ]);
  return { items, total };
}
