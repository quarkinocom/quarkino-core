import {
  findProfileByUserId,
  findPublicProfileByHandle,
  upsertProfile,
} from "../../repositories/ugc/public-profile.repository.js";
import {
  countApprovedByUser,
  listApprovedByUser,
} from "../../repositories/ugc/ugc-post.repository.js";
import { findAssetById } from "../../repositories/media/asset.repository.js";
import { mediaPath } from "../../lib/storage/keys.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import type { AssetKind } from "../../generated/prisma/enums.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/**
 * Opt-in, moderated public profiles (M24 T24.7). A user chooses a unique handle
 * and a public face (display name / bio / avatar); any free-text change re-enters
 * moderation (`PENDING`). The public page (`/profiles/:handle`) is served only for
 * an APPROVED + public profile and exposes display fields + the user's APPROVED
 * UGC — never an email, a user id, or any private field.
 */

const HANDLE_RE = /^[a-z0-9](?:[a-z0-9_-]{1,28})[a-z0-9]$/; // 3..30, lowercase, no edge separators

/** Handles the platform keeps for itself (routes, roles, generic terms). */
const RESERVED_HANDLES = new Set([
  "admin",
  "administrator",
  "api",
  "me",
  "profile",
  "profiles",
  "user",
  "users",
  "support",
  "system",
  "root",
  "moderator",
  "official",
  "null",
  "undefined",
]);

export interface PublicProfileInput {
  handle: string;
  displayName?: string | null;
  bio?: string | null;
  avatarAssetId?: string | null;
  isPublic?: boolean;
}

function toOwnProfileDTO(p: NonNullable<Awaited<ReturnType<typeof findProfileByUserId>>>) {
  return {
    handle: p.handle,
    displayName: p.displayName,
    bio: p.bio,
    avatarAssetId: p.avatarAssetId,
    avatarUrl: p.avatarAssetId ? mediaPath(p.avatarAssetId) : null,
    isPublic: p.isPublic,
    profileStatus: p.profileStatus,
  };
}

/** The caller's own profile (null when they haven't opted in yet). */
export async function getMyProfile(userId: string) {
  const p = await findProfileByUserId(userId);
  return p ? toOwnProfileDTO(p) : null;
}

/**
 * May this member use this asset as their avatar? (#1092)
 *
 * The checks used to be existence plus `kind === "IMAGE"`, and neither is a
 * permission: **any** image in the instance became anybody's avatar, including a
 * private one — a case document, an export, another member's upload. Nothing was
 * disclosed, because the `/media` proxy refuses to serve a private asset, so what
 * was wrong is the association the profile row records rather than a leak. It is
 * still a row this system wrote saying a person's face is somebody else's file.
 *
 * ## The rule, and the two it is not
 *
 * A member may use an asset they uploaded, or one that is **not private**. Not
 * the `asset-intent` rule (#910, #898): that one asks "was this uploaded FOR
 * this reference", which is right for a form field and wrong here, because an
 * avatar is chosen from a library the member browses rather than uploaded at the
 * moment it is used. And not "own assets only", which would break that ordinary
 * case for the sake of a stricter-sounding sentence.
 *
 * `isPrivate` is decided by the upload policy the bytes were accepted under, so
 * "public" here means a deliberate configuration rather than a default nobody
 * chose — and it is the same column the media proxy already refuses on, which
 * keeps the profile row and what the proxy will serve in agreement.
 *
 * ## One message for every reason
 *
 * Missing, wrong kind and not-yours all answer identically, on the form-field
 * precedent (`asset-intent.ts`): a refusal that distinguishes them is an oracle
 * for which asset ids exist in the instance.
 */
function mayBeAnAvatar(
  asset: { kind: AssetKind; isPrivate: boolean; createdById: string | null } | null,
  userId: string,
): boolean {
  if (!asset || asset.kind !== "IMAGE") return false;
  return asset.createdById === userId || !asset.isPrivate;
}

/**
 * Create or update the caller's public profile. The handle is lowercased and
 * validated (format + reserved + uniqueness); the avatar must be an IMAGE the
 * caller uploaded or one that is not private (#1092). Re-submitting re-enters
 * moderation (the repo resets to PENDING).
 */
export async function putMyProfile(userId: string, input: PublicProfileInput) {
  const handle = (input.handle ?? "").trim().toLowerCase();
  if (!HANDLE_RE.test(handle)) {
    throw new BadRequestError({ messageKey: "ugc.handle_must_be_3_30_lowercase" });
  }
  if (RESERVED_HANDLES.has(handle))
    throw new ConflictError({ messageKey: "ugc.that_handle_is_reserved" });

  if (input.avatarAssetId) {
    const asset = await findAssetById(input.avatarAssetId);
    if (!mayBeAnAvatar(asset, userId)) {
      throw new ValidationError(
        { avatarAssetId: "ugc.avatar_must_be_your_own_or_a_public_image" },
        { messageKey: "ugc.avatar_must_be_your_own_or_a_public_image" },
      );
    }
  }

  try {
    const saved = await upsertProfile({
      userId,
      handle,
      displayName: input.displayName ?? null,
      bio: input.bio ?? null,
      avatarAssetId: input.avatarAssetId ?? null,
      ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
    });
    return toOwnProfileDTO(saved);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new ConflictError({ messageKey: "ugc.that_handle_is_already_taken" });
    }
    throw err;
  }
}

export interface PublicProfileView {
  total: number;
  page: number;
  pageSize: number;
  handle: string;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  posts: {
    id: string;
    kind: string;
    rating: number | null;
    title: string | null;
    bodyHtml: string;
    entryTitle: string | null;
    createdAt: string;
  }[];
}

/**
 * The public profile page: an APPROVED + public profile + a page of the user's
 * APPROVED UGC. Pending / private / unknown all read as 404. No email or internal
 * id ever appears.
 */
export async function getPublicProfile(
  handle: string,
  opts: { page?: number; pageSize?: number } = {},
): Promise<PublicProfileView> {
  const profile = await findPublicProfileByHandle(handle.trim().toLowerCase());
  if (!profile) throw new NotFoundError({ messageKey: "ugc.profile_not_found" });

  const page = Math.max(opts.page ?? 1, 1);
  const take = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
  // 🔴 The page was taken from the query and never reported back (#531 AC9):
  // a visitor on page one of a prolific member's profile had no way to know a
  // page two existed. Invisible while this root was open.
  const [posts, total] = await Promise.all([
    listApprovedByUser(profile.userId, (page - 1) * take, take),
    countApprovedByUser(profile.userId),
  ]);

  return {
    total,
    page,
    pageSize: take,
    handle: profile.handle,
    displayName: profile.displayName,
    bio: profile.bio,
    avatarUrl: profile.avatarAssetId ? mediaPath(profile.avatarAssetId) : null,
    posts: posts.map((p) => ({
      id: p.id,
      kind: p.kind,
      rating: p.rating,
      title: p.title,
      bodyHtml: p.bodyHtml,
      entryTitle: p.entry?.title ?? null,
      createdAt: p.createdAt.toISOString(),
    })),
  };
}
