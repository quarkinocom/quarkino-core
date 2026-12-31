/**
 * Media service — orchestrates uploads, listing, retrieval, and deletion of
 * assets on top of the storage layer (T3.1), the image pipeline (T3.2), and the
 * asset repository. Images run through the WebP pipeline; videos are stored
 * as-is. Uploads dedupe by checksum so re-uploading the same bytes is a no-op.
 *
 * Every upload path here goes through `enforcePolicy` (M36 T36.1c). What each
 * one used to decide for itself — which types, how large, whether to sniff the
 * bytes — is now the named policy the caller's field selected, read from the
 * database by key. The code below chooses the STORAGE treatment for a kind; it
 * no longer decides whether the file is acceptable.
 */
import { Prisma, type Asset } from "../../generated/prisma/client.js";
import type { AssetKind } from "../../generated/prisma/enums.js";
import {
  countOtherAssetsWithChecksum,
  createAsset,
  claimAssetForRescan,
  deleteAsset,
  findAssetForPolicy,
  findStoredObjectByChecksum,
  findAssetById,
  findAssetByIdForOrg,
  listAssetFolders,
  listAssets,
  sumAssetBytes,
  type ListAssetsParams,
  updateAsset,
  updateAssetAt,
  type UpdateAssetInput,
} from "../../repositories/media/asset.repository.js";
import { journalWrite } from "../../repositories/storage/storage-write.repository.js";
import { countUsages, usagesOf, type AssetUsage } from "./attachments/attachment.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { bustKernelInput } from "../../lib/cache/content-page-cache.js";
import { sha256Hex } from "../../lib/storage/keys.js";
import type { ImageVariant } from "./image-pipeline.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import {
  envBaseLocation,
  isPublicLocation,
  locationForWrite,
  storageForTarget,
} from "../../lib/storage/s3-storage.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { escapeLikePattern } from "../../utils/like-pattern.js";
import { getDefaultLocale, getEnabledLocales } from "../i18n/locale-settings.js";
import { processImage } from "./image-pipeline.js";
import { isSvgMime, sanitizeSvg } from "./svg.js";
import { POLICY_KEY } from "./policy-defaults.js";
import { enforcePolicy, type EnforcementResult } from "./policy-enforcement.js";
import { loadPolicyByKey } from "./policy-resolution.js";
import { findUploadPolicyById } from "../../repositories/media/upload-policy.repository.js";
import { resolvePolicy } from "./upload-policy.js";
import { rebuildRenditions } from "./regeneration.service.js";
import { initialScanStatus, isScanningEnabled } from "./scan/scan.service.js";
import { scheduleMediaScan } from "../../lib/queue/queues.js";
import { logger } from "../../lib/logger.js";
import type { ResolvedUploadPolicy } from "./upload-policy.js";
import { mediaListContract } from "../../models/media/media.schemas.js";
import { pageMeta } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";

export interface UploadInput {
  body: Buffer;
  contentType: string;
  originalName: string;
  createdById?: string | null;
  /**
   * The organisation the asset belongs to (#755).
   *
   * Every door has one to give. The media library takes the administrator's
   * acting organisation; a case document, a UGC attachment and a form file each
   * take it from the parent they have already loaded in order to decide the
   * upload is allowed at all — the case, the entry, the form. A public visitor
   * never has to supply it, and never gets to.
   */
  organizationId: string;
  /** Which policy governs this upload. Defaults to the media library's. */
  policyKey?: string;
  /**
   * What this upload is FOR, when the surface declares one (#910).
   *
   * Built by `assetIntent()` and stored verbatim; a later reference to this
   * asset is refused unless it names the same intent. Absent for every path
   * whose assets are not referenced by an untrusted caller — the media
   * library, a case document, an import — which is stored as the empty string
   * and refuses every such reference.
   */
  uploadIntent?: string;
}

/**
 * Store an already-ACCEPTED file and persist its Asset.
 *
 * Everything above this has decided the file may be stored; this decides how.
 * Kept separate from the enforcement so the two cannot be confused: a caller
 * that reaches this has, by construction, been through `enforcePolicy`.
 */
/**
 * `createAsset`, with the identical-bytes race recovered rather than thrown.
 *
 * `storeAccepted` dedupes by reading the checksum and then writing, and a
 * read-then-write is not atomic: two concurrent uploads of the same bytes both
 * miss the lookup, both compute the same content-addressed `storageKey`, and
 * the loser's insert violates `Asset.storageKey`'s unique index. That reached
 * the caller as a 500 (#740) — an error about a race, for a request that did
 * nothing wrong and whose answer already exists.
 *
 * The collision is not a failure to interpret: it MEANS somebody else stored
 * exactly these bytes, so the winner's row is the correct answer and the
 * recovery is a re-read. Doing it here rather than in each branch fixes all
 * five upload paths at once, which is why M60 filed it rather than repairing
 * only its own.
 *
 * Narrow on purpose. Only `storage_key`'s violation is recovered — another
 * unique index colliding means something this function has no theory about —
 * and if the re-read finds nothing the original error is thrown. A recovery
 * that invented an answer would be worse than the 500 it replaces.
 */
async function createAssetDeduped(input: Parameters<typeof createAsset>[0]): Promise<Asset> {
  if (betweenStoreAndRecord) await betweenStoreAndRecord(input);
  try {
    return await createAsset(input);
  } catch (error) {
    // `code`, and nothing more specific, for a measured reason. The documented
    // `meta.target` is ABSENT here: under Prisma 7's driver adapter the column
    // arrives at
    // `meta.driverAdapterError.cause.constraint.fields = ["storage_key"]`,
    // which is an adapter-specific shape this module should not be reading. A
    // check against `meta.target` was written first and silently never matched
    // — it failed OPEN, back to the 500 it exists to remove.
    //
    // What bounds the recovery instead is the model: `[checksum,
    // uploadPolicyId, organizationId, uploadIntent]` is the only uniqueness
    // `Asset` declares besides its primary key (#739 moved it there from
    // `storageKey`; #755 added the organisation; #910 added the intent, so that
    // two uploads of identical bytes FOR DIFFERENT THINGS stay two rows), so a
    // P2002 here can only be that collision — and
    // the row already holding it is, by definition, the answer this call was
    // computing. The organisation is part of the key precisely so that answer
    // is never another tenant's row.
    // `asset-unique-columns.test.ts` fails if that stops being true, because
    // this reasoning is what makes the broad check safe rather than lucky.
    //
    // Read as a property rather than through `instanceof`, the way
    // `coupon.repository.ts` does.
    if (!isUniqueViolation(error)) throw error;
    const winner = await findAssetForPolicy(
      input.checksum,
      input.uploadPolicyId ?? null,
      input.organizationId,
      input.uploadIntent ?? "",
    );
    if (!winner) throw error;
    return winner;
  }
}

/** A hook a test uses to act after an upload's bytes are stored and before its row is (a rendezvous). */
type BetweenStoreAndRecord = (input: Parameters<typeof createAsset>[0]) => Promise<void>;
let betweenStoreAndRecord: BetweenStoreAndRecord | null = null;
export function setBetweenStoreAndRecordForTests(hook: BetweenStoreAndRecord | null): void {
  betweenStoreAndRecord = hook;
}

/**
 * Reuse an object another row already stored at this location (#739), safely
 * against a deleter (#178).
 *
 * No bytes are written, so the storage's own journal is not reached: the reuse
 * is journaled here, under the pair's lock, and the object is looked at after.
 * A deleter that held the lock first may have removed it (the row this lookup
 * found moved away, and nothing else named the key), and then it is written
 * again from the bytes in hand. Either way the row about to be written names an
 * object that exists.
 */
async function keepStored(
  storage: MediaStorage,
  location: string,
  key: string,
  body: Buffer,
  contentType: string,
): Promise<void> {
  await journalWrite(location, key);
  if ((await storage.headObject(key)) === null) await storage.put({ body, key, contentType });
}

async function storeAccepted(
  input: UploadInput,
  verdict: EnforcementResult,
  policy: ResolvedUploadPolicy,
  storage: MediaStorage,
  location: string,
): Promise<Asset> {
  // 🔒 The second line of the private-on-public guard (#158, finding 4). The
  // policy write refuses the pair first; this catches what changed since —
  // the active location moved, or a bucket was declared public afterwards —
  // and it covers the default bucket, which the policy check used to skip
  // whenever a policy named no target.
  if (verdict.isPrivate && isPublicLocation(location)) {
    throw new ConflictError({
      messageKey: "media.private_on_public_location",
      params: { location },
    });
  }
  return queueScanFor(await persistAccepted(input, verdict, policy, storage, location));
}

/**
 * Queue the scan for an asset that is waiting on one (M60 T60.6).
 *
 * Gated on `PENDING`, which does two things at once and both matter. A dedupe
 * hit returns an EXISTING asset, whose verdict was reached when its bytes first
 * arrived — re-scanning it would spend a scan to learn what is already
 * recorded. And an instance with no scanner creates rows as `SKIPPED`, so the
 * queue stays empty rather than filling with jobs a no-op will answer.
 *
 * Best-effort: a queue that is unreachable must not fail an upload that has
 * already been accepted and stored. The asset stays `PENDING` and therefore
 * unservable, which is the safe direction — and the honest one, since nothing
 * has looked at it.
 */
async function queueScanFor(asset: Asset): Promise<Asset> {
  if (asset.scanStatus !== "PENDING") return asset;
  try {
    await scheduleMediaScan(asset.id);
  } catch (error) {
    logger.error(
      { assetId: asset.id, err: error },
      "media scan could not be queued; the asset stays unscanned and unservable",
    );
  }
  return asset;
}

async function persistAccepted(
  input: UploadInput,
  verdict: EnforcementResult,
  policy: ResolvedUploadPolicy,
  storage: MediaStorage,
  location: string,
): Promise<Asset> {
  const { body, originalName, createdById, organizationId } = input;
  const common = {
    organizationId,
    originalName,
    createdById,
    isPrivate: verdict.isPrivate,
    uploadPolicyId: verdict.policyId,
    // Where these bytes actually go (M60 T60.9). Recorded on the ROW rather
    // than read back off the policy later: a policy can be repointed at another
    // bucket after this asset was accepted, and the delete path that trusted
    // the policy would then look in a bucket the object was never in — find
    // nothing, report success, and leave the bytes behind for ever.
    //
    // The CONCRETE location since #158, never null: a policy with no target
    // writes to the active location, and the row has to say which one that was
    // — the active location moves when a migration completes.
    storageTarget: location,
    // The scan verdict the row starts with (M60 T60.6). `PENDING` when this
    // instance has a scanner and will ask it, `SKIPPED` when it has none —
    // never `CLEAN`, which only a scanner's answer may write.
    //
    // Decided HERE rather than in the scan job, because the row is servable
    // from the moment it exists and the job runs later. On an instance with
    // scanning on, that gap is exactly the window AC 2 forbids.
    scanStatus: await initialScanStatus(),
    // What this upload was for (#910). Empty unless the surface declared one.
    uploadIntent: input.uploadIntent ?? "",
  };

  // SVG is sanitized before storage; dedupe on the *sanitized* bytes so two
  // uploads that clean to the same document share one asset.
  if (isSvgMime(verdict.mimeType)) {
    const sanitized = Buffer.from(sanitizeSvg(body), "utf8");
    const svgChecksum = sha256Hex(sanitized);
    const existingSvg = await findAssetForPolicy(
      svgChecksum,
      verdict.policyId,
      input.organizationId,
      input.uploadIntent ?? "",
    );
    if (existingSvg) return existingSvg;
    // Another policy may already hold these exact bytes. The key is
    // content-addressed, so the object is reused rather than written again
    // (#739) — a second row over one object, with its own privacy.
    const storedSvg = await findStoredObjectByChecksum(svgChecksum, location);
    if (storedSvg) {
      await keepStored(storage, location, storedSvg.storageKey, sanitized, "image/svg+xml");
    }
    const storageKey =
      storedSvg?.storageKey ??
      (await storage.put({ body: sanitized, contentType: "image/svg+xml" }));
    return createAssetDeduped({
      ...common,
      kind: "SVG",
      storageKey,
      mimeType: "image/svg+xml",
      sizeBytes: sanitized.length,
      checksum: svgChecksum,
    });
  }

  // Dedupe: identical bytes FOR THE SAME INTENT reuse the existing asset (and
  // its stored objects). The intent is part of the key since #910 — two people
  // uploading the same file for two different form fields get two rows, because
  // one row cannot be stamped for both and re-uploading could never clear it.
  const checksum = sha256Hex(body);
  const existing = await findAssetForPolicy(
    checksum,
    verdict.policyId,
    input.organizationId,
    input.uploadIntent ?? "",
  );
  if (existing) return existing;
  // Not this policy's copy, but possibly somebody's: the object is
  // content-addressed, so a row under another policy already put these bytes
  // where this one would (#739). Reusing the key is what lets two policies
  // hold the same file without a second upload — and without sharing the row
  // that decides who may read it.
  const stored = await findStoredObjectByChecksum(checksum, location);
  if (stored) await keepStored(storage, location, stored.storageKey, body, verdict.mimeType);

  if (verdict.kind === "IMAGE") {
    const processed = await processImage(
      {
        body,
        contentType: verdict.mimeType,
        renditions: policy.renditionSet,
        // The renditions are still DERIVED — this policy's set may differ from
        // the one that first stored these bytes — but the original is not
        // hashed or written again (#739, and the parameter #751 added).
        ...(stored ? { stored: { storageKey: stored.storageKey, checksum } } : {}),
        scope: { organizationId: input.organizationId, policyId: verdict.policyId ?? null },
      },
      storage,
    );
    return createAssetDeduped({
      ...common,
      kind: "IMAGE",
      storageKey: processed.storageKey,
      mimeType: processed.mimeType,
      sizeBytes: processed.sizeBytes,
      width: processed.width,
      height: processed.height,
      checksum: processed.checksum,
      variants: processed.variants as unknown as Prisma.InputJsonValue,
    });
  }

  // VIDEO and RAW are stored untouched. A RAW asset is served
  // forced-attachment (see streamAsset), so an arbitrary type can never
  // execute in our origin.
  const storageKey =
    stored?.storageKey ?? (await storage.put({ body, contentType: verdict.mimeType }));
  return createAssetDeduped({
    ...common,
    kind: verdict.kind,
    storageKey,
    mimeType: verdict.mimeType,
    sizeBytes: body.length,
    checksum,
  });
}

/**
 * Accept an upload against its named policy, then store it.
 *
 * The single entry point every upload path in this codebase reaches — the media
 * library, the editor, a form FILE field, a UGC attachment and a case document.
 * `policy-enforcement.meta.test.ts` fails naming any path that writes an Asset
 * without coming through here.
 */
export async function acceptUpload(input: UploadInput, storage?: MediaStorage): Promise<Asset> {
  const policy = await loadPolicyByKey(input.policyKey ?? POLICY_KEY.Default);
  return acceptUploadWithPolicy(input, policy, storage);
}

/**
 * The same acceptance, for a caller that already holds the policy ROW (M60
 * T60.4).
 *
 * Direct uploads confirm against the policy recorded on the grant, not against
 * a key in the request — a confirm that resolved a key the caller sent would
 * let them choose which limits their own upload is judged by. That is a
 * different way of NAMING the policy and it must not become a different way of
 * applying it, so this is the same `enforcePolicy` and the same
 * `storeAccepted`, and `acceptUpload` is now a thin wrapper over it.
 *
 * This is what T60.4 AC 9 asks for structurally: identical bytes confirmed
 * through either path produce an `Asset` equal on every column, because there
 * is only one piece of code that fills them.
 */
export function acceptUploadWithPolicy(
  input: UploadInput,
  policy: ResolvedUploadPolicy,
  /**
   * The driver to write through. Omitted in production, where it is resolved
   * from the POLICY's target (M60 T60.9) — which is why it is optional rather
   * than defaulted to the default-bucket accessor in the signature: a default parameter
   * is evaluated before the policy is in hand, so it could only ever name the
   * default bucket. A caller that passes one still wins, which is what keeps
   * every test's in-memory fake working.
   */
  storage?: MediaStorage,
  /**
   * Where the bytes go, when the caller already knows: a confirmed grant's
   * object is in the location the grant was minted against. Otherwise the
   * policy's target, or the active location — resolved ONCE, here, and used
   * for the driver, the dedupe and the row alike (#158).
   */
  location: string = locationForWrite(policy.storageTarget, policy.isPrivate),
): Promise<Asset> {
  const verdict = enforcePolicy(policy, {
    declaredMime: input.contentType,
    bytes: input.body,
    originalName: input.originalName,
  });
  return storeAccepted(input, verdict, policy, storage ?? storageForTarget(location), location);
}

/** Process (image) or store (video/document) a media-library upload. */
export function uploadMedia(input: UploadInput, storage?: MediaStorage): Promise<Asset> {
  return acceptUpload({ ...input, policyKey: input.policyKey ?? POLICY_KEY.Default }, storage);
}

/**
 * Upload a file submitted through a form FILE field.
 *
 * The types and the cap are the `form_file` policy's, unless the field names
 * another — they used to be a `FORM_FILE_MIME` set and a `MAX_FORM_FILE_BYTES`
 * constant in this file, which no operator could see or change.
 *
 * The second half of that sentence described nothing until #821: no caller ever
 * passed a `policyKey`, so every per-field rule an operator wrote was decorative
 * and the default below answered every request. `uploadFormFieldFile` now
 * resolves the field's key, and the default here is what a caller that has no
 * field in hand still gets.
 */
export function uploadFormFile(input: UploadInput, storage?: MediaStorage): Promise<Asset> {
  return acceptUpload({ ...input, policyKey: input.policyKey ?? POLICY_KEY.FormFile }, storage);
}

/** The families a library can be narrowed to: the type before the slash of a MIME type. */
export const MIME_FAMILIES = ["image", "video", "audio", "application", "text", "font"] as const;
export type MimeFamily = (typeof MIME_FAMILIES)[number];

export interface ListMediaParams extends ListQueryInput {
  kind?: AssetKind;
  /** Words in the file name, the folder, or any alt text, title or caption. */
  q?: string;
  folder?: string;
  /** Only assets in no folder. Not meaningful with `folder`. */
  unfiled?: boolean;
  mimeFamily?: MimeFamily;
  /** Also answer the size of everything the filters match. */
  withSize?: boolean;
  /** Only pictures nobody has described in the instance's default language. */
  missingAltText?: boolean;
  page?: number;
  pageSize?: number;
  /** The acting organisation (M33 T33.5b). */
  organizationId: string;
}

/**
 * A picture with no alt text in the default language: the one every reader falls
 * back to, so without it somebody hears nothing whatever other text there is.
 * A video or a document takes none.
 */
async function withoutAltText(): Promise<Prisma.AssetWhereInput> {
  const path = [await getDefaultLocale()];
  return {
    kind: { in: ["IMAGE", "SVG"] },
    // No key for the language, or an empty text under it.
    OR: [{ altText: { path, equals: Prisma.DbNull } }, { altText: { path, equals: "" } }],
  };
}

export async function listMedia({
  kind,
  organizationId,
  q,
  folder,
  unfiled,
  mimeFamily,
  withSize,
  missingAltText,
  ...query
}: ListMediaParams) {
  if (folder !== undefined && unfiled === true) {
    throw new BadRequestError({ messageKey: "media.folder_and_unfiled" });
  }
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = mediaListContract.resolve(query, dateContext);
  const words = q?.trim();
  // `contains` hands the text to LIKE as it is, so a `%` or `_` in it would be a
  // pattern rather than a character: the search for "50%" would find everything.
  const like = words ? escapeLikePattern(words) : undefined;
  // The descriptive text lives in a map per locale, so it is searched under the
  // locales the instance has enabled: a key outside them cannot have been written.
  const locales = words ? await getEnabledLocales() : [];
  const matching = {
    kind,
    filter: {
      // Under one AND: the contract's own conditions and the alt text's are an
      // AND and an OR of their own, which a spread would replace.
      AND: [where, missingAltText === true ? await withoutAltText() : {}],
      ...(folder !== undefined ? { folder } : {}),
      ...(unfiled === true ? { folder: null } : {}),
      ...(mimeFamily ? { mimeType: { startsWith: `${mimeFamily}/` } } : {}),
      ...(words
        ? {
            OR: [
              { originalName: { contains: like, mode: "insensitive" } },
              { folder: { contains: like, mode: "insensitive" } },
              ...(["altText", "title", "caption"] as const).flatMap((field) =>
                locales.map((locale) => ({ [field]: { path: [locale], string_contains: like } })),
              ),
            ],
          }
        : {}),
    },
    organizationId,
  } satisfies ListAssetsParams;
  const [[assets, total], totalBytes] = await Promise.all([
    listAssets({ ...matching, orderBy, skip: page.skip, take: page.take }),
    withSize ? sumAssetBytes(matching) : undefined,
  ]);
  return { assets, ...pageMeta(total, page), ...(totalBytes === undefined ? {} : { totalBytes }) };
}

/** What an operator may change about an asset without touching its bytes (#1470 D3). */
export interface AssetMetadataPatch {
  altText?: Record<string, string>;
  title?: Record<string, string>;
  caption?: Record<string, string>;
  folder?: string | null;
}

const METADATA_MAPS = ["altText", "title", "caption"] as const;

/** A map with its blank entries dropped: a locale cleared is a locale absent. */
function withoutBlanks(map: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(map)
      .map(([locale, text]) => [locale, text.trim()] as const)
      .filter(([, text]) => text.length > 0),
  );
}

/**
 * Change an asset's alt text, title, caption and folder, in the acting
 * organisation. A map that is sent REPLACES the stored one (a locale left out
 * is removed), a field that is not sent is left alone, and a folder of blanks
 * is none. Every locale must be one the instance has enabled, because a text
 * under any other is a text no reader will ever be offered.
 *
 * Returns the asset as it was, so the caller can name what changed.
 */
export async function updateMediaMetadata(
  id: string,
  organizationId: string,
  patch: AssetMetadataPatch,
): Promise<{ before: Asset; after: Asset; changed: string[] }> {
  const before = await getMediaInOrganization(id, organizationId);
  const enabled = await getEnabledLocales();
  const fields: Record<string, string> = {};
  const data: UpdateAssetInput = {};
  for (const field of METADATA_MAPS) {
    const map = patch[field];
    if (map === undefined) continue;
    for (const locale of Object.keys(map)) {
      if (!enabled.includes(locale))
        fields[`${field}.${locale}`] = "media.metadata_locale_not_enabled";
    }
    data[field] = withoutBlanks(map);
  }
  if (Object.keys(fields).length > 0) {
    throw new ValidationError(fields);
  }
  if (patch.folder !== undefined) data.folder = patch.folder?.trim() || null;

  const changed = (Object.keys(data) as (keyof UpdateAssetInput)[]).filter(
    (field) => JSON.stringify(data[field]) !== JSON.stringify(before[field as keyof Asset]),
  );
  if (changed.length === 0) return { before, after: before, changed };
  // Only what differs is written, so a file moved to another folder with its words sent
  // along is not told as a change of what pages show.
  const after = await updateAsset(
    id,
    Object.fromEntries(changed.map((field) => [field, data[field]])),
  );
  // The texts are in the public shape of the asset, so every page and menu that
  // rendered it holds the old ones.
  await bustKernelInput("asset", id);
  return { before, after, changed };
}

/** The folders in use in an organisation's library, with their asset counts. */
export const listMediaFolders = listAssetFolders;

export async function getMedia(id: string): Promise<Asset> {
  const asset = await findAssetById(id);
  if (!asset) throw new NotFoundError({ messageKey: "media.asset_not_found" });
  return asset;
}

/**
 * The asset, if it belongs to the organisation the operator is acting in —
 * else the same 404 an unknown id gives (#1111).
 *
 * `own_org`, as the media list and the orphan report beside it are: an operator
 * sees the assets of the organisation they act in, and a by-id read wider than
 * the list is the list's leak by another route. The by-id admin handlers read
 * {@link getMedia} until #1111, and an operator in one organisation read and
 * re-cropped another's image. Every admin path to an asset by id starts here;
 * `getMedia`, `setFocalPoint` and `deleteMedia` stay by-id for the callers that
 * hold an asset id the system gave them (a customer's own case document, an
 * upload grant).
 */
export async function getMediaInOrganization(id: string, organizationId: string): Promise<Asset> {
  const asset = await findAssetByIdForOrg(id, organizationId);
  if (!asset) throw new NotFoundError({ messageKey: "media.asset_not_found" });
  return asset;
}

/**
 * Check a file for malware again: one whose check failed, or that was never
 * checked because scanning was off when it came.
 *
 * It waits as a new upload does, so it is served to nobody until the verdict,
 * a never-checked one included, which was served until now. Refused while
 * scanning is off: the answer would be "not checked", which is served, and a
 * file whose check failed must not become public by asking.
 */
export async function rescanMedia(
  id: string,
  organizationId: string,
): Promise<{ asset: Asset; from: Asset["scanStatus"] }> {
  const before = await getMediaInOrganization(id, organizationId);
  if (!(await isScanningEnabled())) {
    throw new ConflictError({ messageKey: "media.scanning_off" });
  }
  if (!(await claimAssetForRescan(id))) {
    const now = await getMediaInOrganization(id, organizationId);
    throw new ConflictError({
      messageKey: "media.rescan_not_needed",
      details: { status: now.scanStatus },
    });
  }
  // One the queue refuses is picked up by the hourly pass, as an upload's is.
  const asset = await queueScanFor(await getMediaInOrganization(id, organizationId));
  return { asset, from: before.scanStatus };
}

/** Where an asset is used, for an operator about to delete it (M36 T36.2c). */
export function getMediaUsages(id: string): Promise<AssetUsage[]> {
  return usagesOf(id);
}

/**
 * Who, or what, deleted an asset; it decides what the audit entry keeps.
 *
 * - `operator`: somebody chose to delete this file from the media library, by
 *   hand or in a batch. The entry names the file: "who deleted our logo" is
 *   what the entry is for.
 * - `owner`: the person the file belongs to took it back (a customer deleting
 *   their own pending case document).
 * - `redaction`: a moderator took a message back, its files with it.
 * - `purge`: a retention rule or the orphan purge removed it on schedule.
 * - `erasure`: the person, or the organisation, it belongs to was erased.
 *
 * Every cause but `operator` deletes somebody's private file, often because
 * it must be forgotten: a file name such as `passport-sara.jpg` left in the
 * audit log would undo the deletion that wrote it. Those entries keep the
 * asset's id (the target), its type and size, and the cause; never the name.
 */
export type MediaDeleteCause = "operator" | "owner" | "redaction" | "purge" | "erasure";

export interface DeleteMediaOptions {
  /** Proceed despite the usages, and record who chose to. */
  force?: boolean;
  actorId?: string | null;
  /** Why the system, not a person, deleted it: the scheduled orphan purge says so (#158). */
  reason?: string;
  /**
   * Only `operator` writes the file's name into the audit entry. Omitted, the
   * name is not written: forgetting to say who deleted a person's file must
   * not leave its name behind.
   */
  cause?: MediaDeleteCause;
}

/**
 * The refusal of deleting an asset that is in use: attached, referenced by a
 * declared relation, or named in a page's text (F-407). Both a delete and a bulk
 * rehearsal (F-296) run it.
 */
async function assertMediaDeletable(id: string, options: DeleteMediaOptions): Promise<number> {
  // The attachment index answers this now, in one indexed lookup, rather than
  // the `LIKE '%id%'` scan over every entry's JSON that it replaces.
  //
  // …plus every DECLARED relation the orphan report counts (#935). A menu icon
  // is neither an `Attachment` row nor a string inside an entry's JSON, so both
  // existing arms passed over it while `orphans.ts` reported the same asset as
  // in use. The guard and the report ask one question now.
  //
  // …and every page that names the asset only in its text, within the asset's
  // own organisation and outside the trash (F-407): that was a second refusal
  // that named nothing, and the list beside it could be empty.
  const attached = await countUsages(id);
  if (attached > 0 && !options.force) {
    throw new ConflictError({
      messageKey: "attachment.asset_still_attached",
      params: { count: attached },
    });
  }
  return attached;
}

/** Every refusal of deleting an asset, without the write (F-296). */
export async function checkDeleteMedia(id: string, organizationId: string): Promise<void> {
  await getMediaInOrganization(id, organizationId);
  await assertMediaDeletable(id, {});
}

/**
 * Delete an asset — REFUSED while anything is attached to it (D36.2).
 *
 * Not cascaded, for three reasons that agree. It is what content systems do:
 * the pattern across the field is to name the references and ask the operator
 * to unlink first. It is already this repository's answer elsewhere — T35.2c
 * refuses to remove an item field that still holds values, names the count, and
 * audits the forced path. And content-addressed keys make a cascade unsafe:
 * two assets may share bytes, so deleting the object because one of them went
 * is how the other one breaks.
 *
 * `force` proceeds and is audited, in the same shape as
 * `content.item_field_removed`.
 */
export async function deleteMedia(
  id: string,
  /** Omitted in production: resolved from the ASSET's own target (M60 T60.9). */
  storage?: MediaStorage,
  options: DeleteMediaOptions = {},
): Promise<void> {
  const asset = await getMedia(id);
  const attached = await assertMediaDeletable(id, options);
  // The bucket this asset's bytes are actually in, not the one its policy names
  // today. A policy repointed after the upload would otherwise send this delete
  // to a bucket that never held the object: it would find nothing, succeed, and
  // leave the bytes behind for ever — a deletion that reports success and
  // deletes nothing is worse than one that fails.
  storage ??= storageForTarget(asset.storageTarget);

  // The ROW first, then the objects (AC4). The other order leaves a row
  // pointing at nothing when the storage call fails, which is a broken asset
  // every reader of it will trip over; this order leaves an unreferenced object
  // instead, which costs money and nothing else.
  const variants = (asset.variants ?? {}) as unknown as Record<string, ImageVariant>;
  await deleteAsset(id, { onNoPage: options.cause === "purge" });

  // Another asset may share these BYTES, and every variant key is derived from
  // the checksum — so deleting this asset's objects would strip that one's
  // renditions. Checked rather than assumed: the upload dedupe makes it rare,
  // and "rare" is not a property to delete somebody's files on.
  // Counted in the asset's OWN location (#158): a twin elsewhere holds its own
  // copies of these bytes and is not touched by deleting these.
  const shared = await countOtherAssetsWithChecksum(
    id,
    asset.checksum,
    asset.storageTarget,
    sameLocationNames(asset.storageTarget),
  );
  if (shared === 0) {
    await storage.delete(asset.storageKey);
    await Promise.all(Object.values(variants).map((variant) => storage.delete(variant.key)));
  }

  // Every page that resolved this asset into a URL now holds a dead link
  // (M46 T46.3b). HARD, not stale: the bytes are already gone, so there is no
  // version of this page that is still correct to serve.
  //
  // …and so does every cached MENU that rendered it as an item's icon (#935).
  // That was the second cache, and missing it was the shape of the issue: one
  // invalidation was remembered and the other was not, by two modules that each
  // knew half the fact. Both are reached by the one bust now: each menu filed
  // the assets it rendered as it assembled, so nothing here asks content's
  // tables which menus did, before the row goes or after (M76 T76.2, #1319).
  await bustKernelInput("asset", id);

  // Every deletion leaves a row (F-406): "who deleted our logo" has an answer.
  // The forced kind keeps its own action so the log can still be filtered for
  // the deletions somebody chose to push through.
  await recordAudit({
    actorId: options.actorId,
    action: attached > 0 ? AuditAction.MediaForceDeleted : AuditAction.MediaDeleted,
    targetType: AuditTargetType.Asset,
    targetId: id,
    metadata: {
      attachments: attached,
      forced: attached > 0,
      ...(options.cause ? { cause: options.cause } : {}),
      // The name only for the operator's own delete from the library; every
      // other entry describes the file without naming it (see `MediaDeleteCause`).
      ...(options.cause === "operator"
        ? { originalName: asset.originalName }
        : { mimeType: asset.mimeType, sizeBytes: asset.sizeBytes }),
      ...(options.reason ? { reason: options.reason } : {}),
    },
  });
}

/**
 * Set or clear an image's focal point, and re-derive what it changes (M60
 * T60.8).
 *
 * ## Only the renditions that CROP are rebuilt
 *
 * A hotspot is spent by `fit: "cover"`, which happens only for a rendition
 * whose spec names a `height`. A width-only rendition preserves the aspect
 * ratio and discards nothing, so the hotspot cannot change a pixel of it — and
 * re-encoding it anyway would rewrite objects for no reason, on a library that
 * may hold four thousand images (AC 4).
 *
 * The ORIGINAL is never touched. It is the canonical bytes and the dedupe key;
 * a focal point is an annotation about it, not an edit of it.
 *
 * ## Why it re-derives here rather than on read
 *
 * A rendition is a stored object with a content-addressed key, and the whole
 * pipeline is built on the key being derivable from the bytes plus the
 * rendition's name. Deriving on read would mean either serving a stale crop or
 * re-encoding on every request.
 */
export async function setFocalPoint(
  assetId: string,
  focal: { x: number; y: number } | null,
  /** Omitted in production: resolved from the ASSET's own target (M60 T60.9). */
  storage?: MediaStorage,
  options: { actorId?: string | null; movedOnce?: boolean } = {},
): Promise<Asset> {
  const asset = await getMedia(assetId);
  const injected = storage;
  // Re-encoding reads the original and writes the renditions beside it, so both
  // halves must address the bucket the original is in.
  storage ??= storageForTarget(asset.storageTarget);
  if (asset.kind !== "IMAGE") {
    throw new BadRequestError({ messageKey: "media.focal_point_not_an_image" });
  }

  // The asset's OWN policy, because that is the one whose renditions it
  // carries. Falling back to `default` for an asset that predates policies is
  // what `uploadPolicyId` being nullable already means everywhere else.
  const row = asset.uploadPolicyId ? await findUploadPolicyById(asset.uploadPolicyId) : null;
  const policy = row ? resolvePolicy(row) : await loadPolicyByKey(POLICY_KEY.Default);

  const cropping = Object.entries(policy.renditionSet).filter(
    ([, spec]) => spec.height !== undefined,
  );

  // Nothing crops under this policy, so the point is recorded and no object
  // moves. The row still changes: a front end applies it to its OWN crops
  // (AC 5), which is true whether or not this server has a use for it.
  let variants: Record<string, unknown> | undefined;
  if (cropping.length > 0) {
    const rebuilt = await rebuildRenditions(asset, Object.fromEntries(cropping), focal, storage);
    // Merged, not replaced: only the cropping subset was rebuilt. Replacing
    // would delete every width-only rendition from the row while its object sat
    // untouched in storage.
    variants = { ...((asset.variants ?? {}) as Record<string, unknown>), ...rebuilt };
  }

  // One write, so an asset never sits with its new crops and its old point —
  // the pair is what a renderer reads, and half of it is a wrong picture.
  // Only where the asset still is (#158 C). A migration that moved it while the
  // crops were cut would otherwise leave the new crops at the old location; the
  // cut is redone, once, where it is now.
  const updated = await updateAssetAt(asset.id, asset.storageTarget, {
    focalX: focal?.x ?? null,
    focalY: focal?.y ?? null,
    ...(variants ? { variants: variants as unknown as Prisma.InputJsonValue } : {}),
  });
  if (!updated) {
    if (options.movedOnce) {
      throw new ConflictError({ messageKey: "media.asset_moving" });
    }
    return setFocalPoint(assetId, focal, injected, { ...options, movedOnce: true });
  }

  // Every page that rendered this picture holds the old crop (F-412), and the
  // focal point travels in the asset's DTO too.
  await bustKernelInput("asset", asset.id);
  await recordAudit({
    actorId: options.actorId,
    action: AuditAction.MediaFocalPointSet,
    targetType: AuditTargetType.Asset,
    targetId: asset.id,
    // Not the file's name, here or in any entry about a change to a file (#331):
    // the asset may be somebody's private one, and a name written here outlives
    // its erasure. The target id finds the name while the file exists.
    metadata: {
      from: asset.focalX === null ? null : { x: asset.focalX, y: asset.focalY },
      to: focal,
    },
  });
  return updated;
}

/**
 * Set or clear a video's poster (#1129): the image a player shows before the
 * video plays.
 *
 * Both assets are read in the acting organisation, so a poster from another
 * one is the same 404 as an id that names nothing. Neither asset's bytes are
 * touched: a poster is a link.
 *
 * ## The poster has the video's privacy
 *
 * A poster is a representative frame of the video (WHATWG, the `poster`
 * attribute). A public poster on a private video would disclose what the video
 * shows, and a private poster on a public video is a link the public proxy
 * will not serve. So the two must match, and a mismatch is refused rather than
 * repaired. Making the image private instead would change what every other
 * page using it shows. The database holds the same rule in both directions
 * (`assets_poster_matches_video`), so a later change to either asset's privacy
 * cannot break it either.
 *
 * Every page showing the video is invalidated, because the poster travels in
 * the video's DTO.
 */
export async function setPoster(
  videoId: string,
  posterId: string | null,
  organizationId: string,
  options: { actorId?: string | null } = {},
): Promise<Asset> {
  const video = await getMediaInOrganization(videoId, organizationId);
  if (video.kind !== "VIDEO") {
    throw new BadRequestError({ messageKey: "media.poster_not_video" });
  }
  if (posterId !== null) {
    const poster = await findAssetByIdForOrg(posterId, organizationId);
    if (!poster) throw new NotFoundError({ messageKey: "media.poster_not_found" });
    if (poster.kind !== "IMAGE") {
      throw new BadRequestError({ messageKey: "media.poster_not_image" });
    }
    if (poster.isPrivate !== video.isPrivate) {
      throw new BadRequestError({ messageKey: "media.poster_visibility" });
    }
  }
  const updated = await updateAsset(video.id, { posterAssetId: posterId });
  await bustKernelInput("asset", video.id);
  await recordAudit({
    actorId: options.actorId,
    action: AuditAction.MediaPosterSet,
    targetType: AuditTargetType.Asset,
    targetId: video.id,
    // No file name (#331): see `media.focal_point_set`.
    metadata: {
      from: video.posterAssetId,
      to: posterId,
    },
  });
  return updated;
}

/**
 * The names a row can carry for the location `target` resolves to: itself,
 * plus null when it is the place an unstamped row (older than #158) resolves to.
 */
export function sameLocationNames(target: string | null): (string | null)[] {
  const resolved = target ?? envBaseLocation();
  return resolved === envBaseLocation() ? [resolved, null] : [resolved];
}
