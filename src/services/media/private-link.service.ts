import { createHmac, timingSafeEqual } from "node:crypto";
import type { AdminIdentity } from "../../plugins/auth.plugin.js";
import {
  findAssetForPrivateLink,
  personalRecordsUsingAsset,
} from "../../repositories/media/asset.repository.js";
import { permissionGranted } from "../authz/catalog.js";
import { orgScopeFor } from "../authz/scope.js";
import { ensureDbSecret } from "../settings/ensure-secret.js";
import { PROVISIONED_SECRETS } from "../settings/secret-settings.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { usagesOf } from "./attachments/attachment.service.js";
import type { ImageVariant } from "./image-pipeline.js";
import { POLICY_KEY } from "./policy-defaults.js";
import { isAwaitingVerdict, isServableToAuthorised } from "./scan/resolution.js";
import { moduleDoorOf } from "./private-file-doors.js";

/**
 * A signed, short-lived link to one private file (#158 E, ADR D-010).
 *
 * A private file is never served by `GET /media/:id`. Before this, the only
 * way to it was the surface that owns it (a form's file, a payment receipt, a
 * case document), and a private file a surface does not serve — a claim's
 * photograph, a comment's attachment waiting for moderation, a file under an
 * operator's own private policy — had no way out at all.
 *
 * ## The token
 *
 * `<payload>.<signature>`, both base64url. The payload names the asset, the
 * variant (`original` included, so a link to the original is not a link to
 * every cut), the expiry and the operator who minted it. The signature is an
 * HMAC-SHA256 under the instance's own `media_link_key`, over a purpose label
 * and the payload, so a MAC made for anything else never verifies here.
 *
 * It is not single-use. A case document's flow is (one use, the minter only,
 * #894), and that flow stays: a case document is refused here so a reusable
 * link can never stand in for it. What bounds this one is its lifetime, a few
 * minutes, and the audit row each download writes in the minter's name.
 *
 * ## Who may mint
 *
 * `private_links.create`, and the permission of the content the file belongs
 * to, in the organisation the file belongs to: a claim's evidence asks for
 * `claims.list`, a comment's attachment for `ugc.view`, anything else for
 * `media.view`. Holding the link capability alone opens nothing.
 *
 * A file whose record has a door of its own, stricter than a permission and an
 * organisation, is refused and sent there: a case document (single use, the
 * minter only), a submission's file (`openSubmissionFile`) and a payment
 * receipt (the payable kind's own reviewers). A generic link would be a way
 * around each.
 *
 * ## A person's own files (#178)
 *
 * A signed-in person mints the same link for a private file they own, through
 * `POST /me/media/{id}/private-link`: an identity card they uploaded to
 * complete a profile, a CV attached to an application. The rule for "own" is
 * {@link ownsPrivateFile}: the uploader, through an upload door, while every
 * record that uses the file is theirs. A link they mint carries `s: 1`, and its
 * downloads are not audited (decision 3): a person reading their own file is
 * not an operator reading somebody's. The same three doors stay closed to it.
 */

export const PRIVATE_LINK_KEY = "media_link_key";
export const PRIVATE_LINK_TTL_KEY = "media_private_link_ttl_seconds";
export const PRIVATE_LINK_TTL_DEFAULT = 120;
export const PRIVATE_LINK_TTL_MIN = 30;
export const PRIVATE_LINK_TTL_MAX = 600;
export const PRIVATE_LINK_PATH = "/media/private/";

const PURPOSE = "media-private-link:v1:";
const VERSION = 1;

/** The permission a file's own content asks for, by the policy it was accepted under. */
const CONTENT_PERMISSION: Readonly<Record<string, string>> = {
  [POLICY_KEY.FormFile]: "submissions.view",
  [POLICY_KEY.PaymentReceipt]: "payments.list",
  [POLICY_KEY.ClaimEvidence]: "claims.list",
  [POLICY_KEY.UgcAttachment]: "ugc.view",
};
const LIBRARY_PERMISSION = "media.view";

/** Policies whose files are opened only through their own record's door. */
const OWN_DOOR: ReadonlySet<string> = new Set([POLICY_KEY.FormFile, POLICY_KEY.PaymentReceipt]);

function hasItsOwnDoor(asset: Linkable): boolean {
  return (
    asset._count.caseDocuments > 0 ||
    OWN_DOOR.has(asset.uploadPolicy?.key ?? "") ||
    moduleDoorOf(asset) !== undefined
  );
}

const SPEC = PROVISIONED_SECRETS.find((spec) => spec.key === PRIVATE_LINK_KEY)!;
let pending: Promise<string> | null = null;

async function loadKey(): Promise<string> {
  try {
    return (await ensureDbSecret(PRIVATE_LINK_KEY, { label: SPEC.label, group: SPEC.group })).value;
  } catch {
    // Two processes minting it at once: the loser meets the unique key, and
    // the winner's row is the answer.
    return (await ensureDbSecret(PRIVATE_LINK_KEY, { label: SPEC.label, group: SPEC.group })).value;
  }
}

/** The signing key, loaded (or minted) once per process. Never a default. */
function linkKey(): Promise<string> {
  pending ??= loadKey().catch((error: unknown) => {
    pending = null;
    throw error;
  });
  return pending;
}

/** Test seam: forget the key, so the next call reads it again. */
export function resetPrivateLinkKeyForTests(): void {
  pending = null;
}

/** The lifetime of a link, as set, held to a few minutes whatever was stored. */
export async function privateLinkTtlSeconds(): Promise<number> {
  const raw = await resolveSettingValue(PRIVATE_LINK_TTL_KEY);
  const value = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : NaN;
  if (Number.isNaN(value)) return PRIVATE_LINK_TTL_DEFAULT;
  return Math.min(PRIVATE_LINK_TTL_MAX, Math.max(PRIVATE_LINK_TTL_MIN, value));
}

/**
 * Refuse a link the open would refuse (#341): the operator is told why now,
 * rather than sending somebody an address that only ever answers 404.
 */
function assertScanned(asset: Linkable): void {
  if (isServableToAuthorised(asset)) return;
  throw new ConflictError({
    messageKey: isAwaitingVerdict(asset.scanStatus)
      ? "media.private_link_being_checked"
      : "media.private_link_withheld",
  });
}

interface Claims {
  v: number;
  /** Asset id. */
  a: string;
  /** Variant: `original` or a rendition's name. */
  r: string;
  /** Expiry, seconds since the epoch. */
  e: number;
  /** The operator who minted it, or the person, for a link to their own file. */
  m: string;
  /** Present, and 1, when a person minted it for their own file (#178). */
  s?: 1;
  /** Present when a module's door minted it (#182 C6): the policy key of the door. */
  d?: string;
}

function sign(key: string, payload: string): Buffer {
  return createHmac("sha256", key).update(PURPOSE).update(payload).digest();
}

async function issue(claims: Claims): Promise<string> {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${sign(await linkKey(), payload).toString("base64url")}`;
}

/** The claims of a token whose signature holds, or null. Constant-time on the MAC. */
async function verify(token: string): Promise<Claims | null> {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), "base64url");
  const expected = sign(await linkKey(), payload);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Claims;
    if (
      claims.v !== VERSION ||
      typeof claims.a !== "string" ||
      typeof claims.r !== "string" ||
      typeof claims.e !== "number" ||
      typeof claims.m !== "string" ||
      (claims.s !== undefined && claims.s !== 1) ||
      (claims.d !== undefined && (typeof claims.d !== "string" || claims.s !== undefined))
    ) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

const findLinkable = findAssetForPrivateLink;
type Linkable = NonNullable<Awaited<ReturnType<typeof findLinkable>>>;

/** The permission this file's own content asks of whoever opens it. */
export function contentPermissionFor(asset: Linkable): string {
  if (asset._count.ugcAttachments > 0) return CONTENT_PERMISSION[POLICY_KEY.UgcAttachment]!;
  const key = asset.uploadPolicy?.key;
  return (key && CONTENT_PERMISSION[key]) || LIBRARY_PERMISSION;
}

/** The object key of one variant, or null when the asset has no such cut. */
function keyOf(asset: { storageKey: string; variants: unknown }, variant: string): string | null {
  if (variant === "original") return asset.storageKey;
  const variants = (asset.variants ?? {}) as Record<string, ImageVariant>;
  return Object.hasOwn(variants, variant) ? variants[variant]!.key : null;
}

const NOT_FOUND = () => new NotFoundError({ messageKey: "media.media_not_found" });

export interface MintedLink {
  url: string;
  expiresAt: string;
  expiresInSeconds: number;
  variant: string;
}

/**
 * Mint a link to one private file, for an operator who may open it.
 *
 * Every refusal that would confirm the file exists to somebody who may not see
 * it is the same 404 the public route gives: another organisation's file, a
 * file whose content this operator cannot open. A case document and a public
 * file are 409s, since both are things an operator who may see the file can
 * do something about.
 */
export async function mintPrivateLink(
  admin: AdminIdentity,
  assetId: string,
  variant = "original",
): Promise<MintedLink> {
  const asset = await findLinkable(assetId);
  if (!asset) throw NOT_FOUND();

  const permission = contentPermissionFor(asset);
  if (!permissionGranted(admin.grants, permission)) throw NOT_FOUND();
  if (
    orgScopeFor(admin.grants, permission) !== "all_orgs" &&
    asset.organizationId !== admin.organization.id
  ) {
    throw NOT_FOUND();
  }

  if (asset._count.caseDocuments > 0) {
    throw new ConflictError({ messageKey: "media.private_link_case_document" });
  }
  if (hasItsOwnDoor(asset)) {
    throw new ConflictError({ messageKey: "media.private_link_opened_elsewhere" });
  }
  if (!asset.isPrivate) throw new ConflictError({ messageKey: "media.private_link_public_file" });
  assertScanned(asset);
  if (!keyOf(asset, variant)) {
    throw new NotFoundError({ messageKey: "media.media_variant_not_found" });
  }

  const ttl = await privateLinkTtlSeconds();
  const expiresAt = Math.floor(Date.now() / 1000) + ttl;
  const token = await issue({ v: VERSION, a: asset.id, r: variant, e: expiresAt, m: admin.id });
  return {
    url: `${PRIVATE_LINK_PATH}${token}`,
    expiresAt: new Date(expiresAt * 1000).toISOString(),
    expiresInSeconds: ttl,
    variant,
  };
}

/** The person-owned records the rule knows, and how each names its person. */
const PERSONAL_RECORD = { ugcPost: "ugc_post", profile: "public_profile" } as const;

/**
 * Whether this person owns this file, for a link to it (#178).
 *
 * Three conditions, each closing a way in:
 *
 * 1. **They uploaded it**: `createdById` is theirs. The record a file is
 *    attached to is not enough on its own: the kernel cannot name the person of
 *    every record a module declares, and a rule that guessed would open a
 *    stranger's file.
 * 2. **Through an upload door**, one that takes a person's file for a record
 *    (it carries an upload intent: a form field, a comment's attachment, a
 *    claim's evidence, a receipt, a module's declared intent). A file uploaded
 *    to the media library has no intent: it is the organisation's, whoever
 *    uploaded it, so an operator who loses their role does not keep a way to it.
 * 3. **Every record that uses it is theirs**: the posts it is attached to are
 *    theirs, the profile it is the avatar of is theirs, and nothing else uses
 *    it. A file attached to anybody else's record (an operator's page, a
 *    menu, another person's post) is somebody else's now. A kind of record the
 *    rule does not know counts as somebody else's: it fails closed.
 *
 * Every refusal is the 404 of a file that does not exist.
 */
export async function ownsPrivateFile(
  asset: { id: string; createdById: string | null; uploadIntent: string },
  userId: string,
): Promise<boolean> {
  if (asset.createdById !== userId || asset.uploadIntent === "") return false;
  const [usages, personal] = await Promise.all([
    usagesOf(asset.id),
    personalRecordsUsingAsset(asset.id),
  ]);
  return usages.every((usage) => {
    if (usage.ownerType === PERSONAL_RECORD.ugcPost) {
      return personal.ugcPosts.get(usage.ownerId) === userId;
    }
    if (usage.ownerType === PERSONAL_RECORD.profile) {
      return personal.profiles.get(usage.ownerId) === userId;
    }
    return false;
  });
}

/**
 * Mint a link to one private file for the person who owns it (#178).
 *
 * Ownership is decided first, so every later answer (a door of its own, a
 * public file, an unknown cut) is given only to somebody who owns the file:
 * none of them confirms a stranger's file exists. Not audited (decision 3).
 */
export async function mintOwnPrivateLink(
  userId: string,
  assetId: string,
  variant = "original",
): Promise<MintedLink> {
  const asset = await findLinkable(assetId);
  if (!asset || !(await ownsPrivateFile(asset, userId))) throw NOT_FOUND();
  if (hasItsOwnDoor(asset)) {
    throw new ConflictError({ messageKey: "media.private_link_opened_elsewhere" });
  }
  if (!asset.isPrivate) throw new ConflictError({ messageKey: "media.private_link_public_file" });
  assertScanned(asset);
  if (!keyOf(asset, variant)) {
    throw new NotFoundError({ messageKey: "media.media_variant_not_found" });
  }

  const ttl = await privateLinkTtlSeconds();
  const expiresAt = Math.floor(Date.now() / 1000) + ttl;
  const token = await issue({ v: VERSION, a: asset.id, r: variant, e: expiresAt, m: userId, s: 1 });
  return {
    url: `${PRIVATE_LINK_PATH}${token}`,
    expiresAt: new Date(expiresAt * 1000).toISOString(),
    expiresInSeconds: ttl,
    variant,
  };
}

/**
 * Mint a link to one private file through a module's door (#182 C6): the file
 * is accepted under `policyKey`, the module declared a door for that policy,
 * and the door says this reader may read it.
 *
 * Every refusal is the 404 of a file that does not exist: the door is asked
 * before anything else is said about the file. Its downloads are not audited:
 * a requester reading a reply to them is not an operator reading somebody's
 * data, and the module's own record says who wrote it.
 */
export async function mintDoorLink(
  policyKey: string,
  reader: string,
  assetId: string,
  variant = "original",
): Promise<MintedLink> {
  const asset = await findLinkable(assetId);
  if (!asset || asset.uploadPolicy?.key !== policyKey) throw NOT_FOUND();
  const door = moduleDoorOf(asset);
  if (!door || !(await door.mayRead(reader, asset.id))) throw NOT_FOUND();
  if (!asset.isPrivate || !isServableToAuthorised(asset)) throw NOT_FOUND();
  if (!keyOf(asset, variant)) {
    throw new NotFoundError({ messageKey: "media.media_variant_not_found" });
  }

  const ttl = await privateLinkTtlSeconds();
  const expiresAt = Math.floor(Date.now() / 1000) + ttl;
  const token = await issue({
    v: VERSION,
    a: asset.id,
    r: variant,
    e: expiresAt,
    m: reader,
    d: policyKey,
  });
  return {
    url: `${PRIVATE_LINK_PATH}${token}`,
    expiresAt: new Date(expiresAt * 1000).toISOString(),
    expiresInSeconds: ttl,
    variant,
  };
}

export interface RedeemedLink {
  asset: Linkable;
  key: string;
  variant: string;
  mintedBy: string;
  /** A person's link to their own file: its downloads are not audited (#178). */
  ownFile: boolean;
  /** A module's door minted it (#182 C6): not audited either, and asked again here. */
  throughDoor: boolean;
  /** A person sent it through an upload door, so it is opened on the record or not at all (#356). */
  personal: boolean;
}

/**
 * The file a link names, if the link still holds.
 *
 * One answer for every failure (a forged, altered, expired or malformed token,
 * a file deleted, made public or quarantined since): a 404 naming the link, so
 * the route cannot be asked which of those it was. The file is read again
 * rather than trusted from the token, and the scan verdict is read before
 * anything says the bytes were taken.
 */
export async function redeemPrivateLink(token: string, now = Date.now()): Promise<RedeemedLink> {
  const refused = () => new NotFoundError({ messageKey: "media.private_link_invalid" });
  if (token.length > 1024) throw refused();
  const claims = await verify(token);
  if (!claims || claims.e * 1000 <= now) throw refused();

  const asset = await findLinkable(claims.a);
  if (!asset || !asset.isPrivate) throw refused();
  if (!isServableToAuthorised(asset)) throw refused();
  const key = keyOf(asset, claims.r);
  if (!key) throw refused();
  // The mark an upload door leaves, as `ownsPrivateFile` reads it, or the policy
  // of such a door. A file of the library has neither, whoever uploaded it.
  const personal =
    asset.uploadIntent !== "" || Object.hasOwn(CONTENT_PERMISSION, asset.uploadPolicy?.key ?? "");
  if (claims.d !== undefined) {
    // A door's link opens only its own policy's files, and only while the door
    // still says yes: access withdrawn since the mint closes it.
    const door = asset.uploadPolicy?.key === claims.d ? moduleDoorOf(asset) : undefined;
    if (!door || !(await door.mayRead(claims.m, asset.id))) throw refused();
    return {
      asset,
      key,
      variant: claims.r,
      mintedBy: claims.m,
      ownFile: false,
      throughDoor: true,
      personal,
    };
  }
  if (hasItsOwnDoor(asset)) throw refused();
  // Read again, like the file: attached to somebody else's record since, it is theirs.
  const ownFile = claims.s === 1;
  if (ownFile && !(await ownsPrivateFile(asset, claims.m))) throw refused();
  return {
    asset,
    key,
    variant: claims.r,
    mintedBy: claims.m,
    ownFile,
    throughDoor: false,
    personal,
  };
}
