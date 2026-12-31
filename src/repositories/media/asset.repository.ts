import type { AssetScanStatus } from "../../generated/prisma/enums.js";
import { prisma } from "../../database/prisma.js";
import { whereForOrg } from "../../services/authz/scope.js";
import type { Asset, Prisma } from "../../generated/prisma/client.js";
import type { AssetKind } from "../../generated/prisma/enums.js";
import { stateAssetChanged } from "../../services/media/asset-changed.js";

/**
 * Asset repository — persistence for uploaded media records. Bytes live in
 * object storage; these rows are the canonical metadata + variant map. Assets
 * are content-addressed, so callers dedupe by `checksum` before uploading.
 */

export interface CreateAssetInput {
  /**
   * The organisation this asset belongs to (#755, the remainder of #707).
   *
   * Required, not optional, and the column's `@default("org_root")` is exactly
   * why: a create that omits the field compiles, runs, and writes root — the
   * same defect the constant here used to be, spelled as an absence. Only the
   * type keeps it out.
   *
   * Every door has a source. An administrator's upload takes their acting
   * organisation; a case document, a UGC attachment and a form file each take
   * the organisation of the parent the caller has already loaded in order to
   * check the upload is allowed at all.
   */
  organizationId: string;
  kind: AssetKind;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  originalName: string;
  checksum: string;
  width?: number | null;
  height?: number | null;
  durationSec?: number | null;
  variants?: Prisma.InputJsonValue;
  createdById?: string | null;
  /**
   * What this upload was accepted FOR (#910). Empty string = declares none,
   * and empty is a value rather than an absence — it is part of the row's
   * uniqueness, where a NULL would stop colliding with other NULLs and end the
   * dedupe. Optional here only so the paths that declare no intent need not
   * type it out.
   */
  uploadIntent?: string;
  isPrivate?: boolean;
  /**
   * Which storage target these bytes actually landed in (M60 T60.9). Null is
   * the default target.
   *
   * Declared here rather than left to ride in on a spread, for the reason
   * `organizationId` above is required: a field the type does not know about
   * survives only as long as nobody replaces the spread with an explicit pick,
   * and the day somebody does, every asset silently records the default bucket
   * while its bytes are in another one. The type is the only thing that makes
   * that a compile error rather than a support ticket about missing images.
   */
  storageTarget?: string | null;
  /** The policy this asset was accepted under (M36 T36.1c). */
  uploadPolicyId?: string | null;
  /**
   * The scan verdict this row starts life with (M60 T60.6).
   *
   * Set at CREATION rather than left to the scan job, because between the row
   * being written and the job running there is a window in which the asset is
   * servable — and on an instance with scanning on, closing that window is the
   * whole of AC 2. The column's own default is `SKIPPED`, which is the right
   * answer for every caller that does not scan.
   */
  scanStatus?: AssetScanStatus;
}

export function createAsset(input: CreateAssetInput) {
  const { variants, ...rest } = input;
  return prisma.asset.create({ data: { ...rest, variants: variants ?? {} } });
}

/**
 * Assets still waiting for a scan verdict that were created before `before`,
 * oldest first: the ones whose scan job never ran (the stale-scan sweep).
 */
export async function findStalePendingScanAssetIds(before: Date, take: number): Promise<string[]> {
  const rows = await prisma.asset.findMany({
    where: { scanStatus: "PENDING", createdAt: { lt: before } },
    orderBy: { createdAt: "asc" },
    take,
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/**
 * Put an asset back to waiting for a verdict, only from a state with none: of
 * two asked at once, or a verdict landing meanwhile, one wins. False otherwise.
 */
export async function claimAssetForRescan(id: string): Promise<boolean> {
  const { count } = await prisma.asset.updateMany({
    where: { id, scanStatus: { in: ["FAILED", "SKIPPED"] } },
    data: { scanStatus: "PENDING", scannedAt: null, scanDetail: null },
  });
  return count > 0;
}

export function findAssetById(id: string) {
  return prisma.asset.findUnique({ where: { id } });
}

/**
 * One asset with what a private link decides by (#158 E): the policy it was
 * accepted under and how many case documents and comment attachments own it.
 * Unscoped: the caller compares the organisation against the operator's reach.
 */
export function findAssetForPrivateLink(id: string) {
  return prisma.asset.findUnique({
    where: { id },
    include: {
      uploadPolicy: { select: { key: true } },
      _count: { select: { caseDocuments: true, ugcAttachments: true } },
    },
  });
}

/**
 * Who holds the person-owned records that use an asset (#178): the posts it is
 * attached to and the profiles it is the avatar of, each with its person.
 */
export async function personalRecordsUsingAsset(id: string) {
  const row = await prisma.asset.findUnique({
    where: { id },
    select: {
      ugcAttachments: { select: { id: true, userId: true } },
      profileAvatars: { select: { id: true, userId: true } },
    },
  });
  return {
    ugcPosts: new Map((row?.ugcAttachments ?? []).map((post) => [post.id, post.userId])),
    profiles: new Map((row?.profileAvatars ?? []).map((profile) => [profile.id, profile.userId])),
  };
}

/**
 * One asset, and only if the named organisation owns it (#1093).
 *
 * `findAssetById` above is unscoped by design — it is by-id hydration behind a
 * list that IS narrowed, and its callers are pinned in the scope registry. This
 * is the sibling for a caller that has an organisation to narrow by and must,
 * written as its own function rather than as a `where` clause somebody remembers
 * to add: `findFormByIdForOrg` exists for exactly the same reason, and the
 * reason is that a lookup which silently drops the tenancy clause is
 * indistinguishable from one that never had it.
 */
export function findAssetByIdForOrg(id: string, organizationId: string) {
  return prisma.asset.findFirst({ where: { id, ...whereForOrg("own_org", organizationId) } });
}

/**
 * Spend the upload intents of the assets a record has just referenced (#910).
 *
 * A conditional update rather than a blind one: `uploadIntentUsedAt: null`
 * narrows it to intents that are still unspent, so a second caller racing the
 * first updates nothing instead of overwriting the moment the first spent it.
 * The count it returns is how many were actually spent, which is what makes the
 * race observable to a test rather than only to production.
 */
export async function markAssetIntentsUsed(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const { count } = await prisma.asset.updateMany({
    where: { id: { in: ids }, uploadIntentUsedAt: null },
    data: { uploadIntentUsedAt: new Date() },
  });
  return count;
}

/** Full asset rows for a set of ids (public read resolution). */
export function findAssetsByIds(ids: string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.asset.findMany({ where: { id: { in: ids } } });
}

/** The columns a picture's addresses are made of (`PicturedAsset`). */
export const PICTURE_SELECT = {
  id: true,
  kind: true,
  isPrivate: true,
  variants: true,
  originalName: true,
  title: true,
  width: true,
  height: true,
  focalX: true,
  focalY: true,
} as const;

/** Of these assets, what a picture's addresses are made of (`PicturedAsset`): a card shows no more. */
export function findPicturesByIds(ids: string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.asset.findMany({
    where: { id: { in: ids } },
    select: PICTURE_SELECT,
  });
}

/** Full asset rows for a set of ids, those the named organisation owns (F-222). */
export function findAssetsByIdsForOrg(ids: string[], organizationId: string) {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.asset.findMany({
    where: { id: { in: ids }, ...whereForOrg("own_org", organizationId) },
  });
}

/**
 * Batch-resolves asset ids to their kind — the write-time validator's asset
 * existence/typing check (mirrors `findEntryTypeKeys` for references). Ids that
 * don't exist are simply absent from the map.
 */
export async function findAssetKinds(
  ids: string[],
  organizationId: string,
): Promise<Map<string, AssetKind>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.asset.findMany({
    where: { id: { in: ids }, ...whereForOrg("own_org", organizationId) },
    select: { id: true, kind: true },
  });
  return new Map(rows.map((row) => [row.id, row.kind]));
}

/**
 * Dedupe lookup, bounded by the POLICY the bytes are being accepted under
 * (#739).
 *
 * Unbounded, this was a privacy defect rather than an untidiness: the same
 * bytes uploaded once publicly and once under a private policy returned the
 * FIRST asset, carrying the first upload's `isPrivate` — and `isPrivate` is
 * what the media proxy reads to decide whether anybody holding the id receives
 * the object. Public-then-private hands the private caller a public asset;
 * private-then-public merely 404s. Reachable by ordinary use: one person
 * attaching the same logo, scanned form or template PDF publicly and to a
 * private case.
 *
 * Two rows may now point at one stored object, so the reuse question is "these
 * bytes, under THIS policy" and nothing wider. The policy also decides the
 * rendition set, so sharing a row across two policies was wrong in a second
 * way that nobody had hit yet.
 *
 * And nothing wider includes the TENANT (#755). This read is the pre-check for
 * the unique key, so the two must agree on every column or the pre-check misses
 * and the insert throws — or worse, matches and hands the caller a row from an
 * organisation they cannot see. It is narrowed for the same reason the key was
 * widened, and the two changes are one change.
 */
export function findAssetForPolicy(
  checksum: string,
  uploadPolicyId: string | null,
  organizationId: string,
  /**
   * The fourth member of the key since #910. REQUIRED rather than defaulted:
   * this read exists to return the row the unique index would have collided
   * with, and a caller that forgot the intent would be handed somebody else's
   * upload of the same bytes — which is the class of defect the column exists
   * to close.
   */
  uploadIntent: string,
) {
  return prisma.asset.findFirst({
    where: { checksum, uploadPolicyId, uploadIntent, ...whereForOrg("own_org", organizationId) },
  });
}

/**
 * Any asset holding these bytes IN THIS TARGET, for its `storageKey` alone.
 *
 * The object is content-addressed and already stored, so a second asset under
 * a different policy points at the SAME key rather than uploading it again.
 * This is the read that makes one object serve many rows.
 *
 * ## Why the target narrows it (M60 T60.9)
 *
 * A key is content-addressed, not location-addressed: `media/<sha256>.<ext>`
 * says what the bytes are and nothing about which bucket holds them. Before
 * per-policy targets there was one bucket and the distinction did not exist.
 * Now it does, and an unnarrowed read would hand a policy writing to `docs` a
 * key whose object is in the default bucket — the row would be created, the
 * upload would report success, and every later read of it would 404 from a
 * bucket that never held it.
 *
 * Null narrows to null, so an instance with no targets configured runs exactly
 * the query it ran before.
 */
export function findStoredObjectByChecksum(checksum: string, storageTarget: string | null) {
  return prisma.asset.findFirst({
    where: { checksum, storageTarget },
    select: { storageKey: true, mimeType: true },
  });
}

export interface ListAssetsParams {
  kind?: AssetKind;
  skip?: number;
  take?: number;
  /** The list contract's date-range predicate (#544 T544.3). */
  filter?: Prisma.AssetWhereInput;
  /** The contract's resolved sort. Absent means newest-first. */
  orderBy?: Prisma.AssetOrderByWithRelationInput[];
  /** The acting organisation (M33 T33.5b). */
  organizationId: string;
}

/**
 * The folders of an organisation's library, each with the assets filed in it.
 * A folder is a label on the asset and has no row of its own, so this is read
 * off the assets: a folder with nothing in it does not exist.
 */
export async function listAssetFolders(organizationId: string) {
  const groups = await prisma.asset.groupBy({
    by: ["folder"],
    where: { folder: { not: null }, ...whereForOrg("own_org", organizationId) },
    _count: { _all: true },
    orderBy: { folder: "asc" },
  });
  return groups.map((group) => ({ name: group.folder as string, count: group._count._all }));
}

/** The size of every asset the list matches, in bytes: the originals, not their sizes made for the web. */
export async function sumAssetBytes({
  kind,
  filter,
  organizationId,
}: Pick<ListAssetsParams, "kind" | "filter" | "organizationId">): Promise<number> {
  const { _sum } = await prisma.asset.aggregate({
    where: {
      ...(filter ?? {}),
      ...(kind ? { kind } : {}),
      ...whereForOrg("own_org", organizationId),
    },
    _sum: { sizeBytes: true },
  });
  return Number(_sum.sizeBytes ?? 0);
}

/** Newest-first page of assets (optionally filtered by kind) plus a total. */
export function listAssets({
  kind,
  filter,
  orderBy,
  skip = 0,
  take = 20,
  organizationId,
}: ListAssetsParams) {
  // One fragment, both queries — a page narrowed and a total that is not is the
  // leak #531 fixed for settings.
  const where = {
    ...(filter ?? {}),
    ...(kind ? { kind } : {}),
    ...whereForOrg("own_org", organizationId),
  };
  return prisma.$transaction([
    prisma.asset.findMany({
      where,
      // From the list contract (#544 T544.3); its default is newest-first.
      orderBy: orderBy ?? { createdAt: "desc" },
      skip,
      take,
    }),
    prisma.asset.count({ where }),
  ]);
}

/**
 * Change an asset's own columns — never its bytes (M60 T60.8).
 *
 * Deliberately narrow. `storageKey`, `checksum` and `sizeBytes` describe the
 * stored object and are not editable through here: a row that disagreed with
 * its object is the one failure the content-addressed design exists to make
 * impossible.
 */
export interface UpdateAssetInput {
  /** What an operator wrote (#1470 D3): maps of locale to text, and a folder label. */
  altText?: Prisma.InputJsonValue;
  title?: Prisma.InputJsonValue;
  caption?: Prisma.InputJsonValue;
  folder?: string | null;
  focalX?: number | null;
  focalY?: number | null;
  variants?: Prisma.InputJsonValue;
  /** A video's poster (#1129). The database refuses one that does not match the video. */
  posterAssetId?: string | null;
}

/** The folder is the library's own shelf: moving a file there changes no page. */
function showsOnPages(data: UpdateAssetInput): boolean {
  return Object.entries(data).some(([field, value]) => field !== "folder" && value !== undefined);
}

export function updateAsset(id: string, data: UpdateAssetInput): Promise<Asset> {
  return prisma.$transaction(async (tx) => {
    const asset = await tx.asset.update({ where: { id }, data });
    if (showsOnPages(data)) await stateAssetChanged(tx, asset, "updated");
    return asset;
  });
}

/**
 * Update an asset only where it still is (#158 C): null when a migration moved
 * it since `storageTarget` was read, so the caller redoes its work there.
 */
export async function updateAssetAt(
  id: string,
  storageTarget: string | null,
  data: UpdateAssetInput,
): Promise<Asset | null> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.asset.updateMany({ where: { id, storageTarget }, data });
    if (count !== 1) return null;
    const asset = await tx.asset.findUniqueOrThrow({ where: { id } });
    if (showsOnPages(data)) await stateAssetChanged(tx, asset, "updated");
    return asset;
  });
}

/** `onNoPage`: nothing used the file, so no storefront keeps a page that shows it. */
export function deleteAsset(
  id: string,
  { onNoPage = false }: { onNoPage?: boolean } = {},
): Promise<Asset> {
  return prisma.$transaction(async (tx) => {
    const asset = await tx.asset.delete({ where: { id } });
    if (!onNoPage) await stateAssetChanged(tx, asset, "deleted");
    return asset;
  });
}

/**
 * How many content records reference this asset — the delete guard. Assets are
 * embedded by id inside entry / block `data` (jsonb); a conservative text scan
 * finds any usage regardless of which field holds it. The id is a cuid, so the
 * parameterized `LIKE` cannot be spoofed and substring collisions are
 * negligible. (T3.4 adds first-class media fields; this guard already covers
 * them.)
 */
/**
 * Where an asset is referenced by a DECLARED relation — the orphan report's own
 * question, asked where the delete guard and the usages read can both see it
 * (#935).
 *
 * 🔴 Two modules each knew half the fact. `orphans.ts` has always counted a menu
 * icon, a term image, an avatar, a case document and a UGC attachment as uses —
 * that list is checked against the schema by `test/unit/asset-references.test.ts`
 * — while the delete guard counted `Attachment` rows plus a text scan of entry
 * JSON. A menu icon is neither, so the report said an asset was in use and the
 * delete said it was free, about the same asset on the same instance.
 *
 * Returned as USAGES rather than as a count, deliberately. The refusal's number
 * and the `/usages` list are read from one place, which is the property
 * `media-library.test.ts` states in its own words: _two counts from two queries
 * drifting apart is how "it says it is used but shows nothing" happens_. A count
 * added beside the list would have been exactly that.
 */
export async function assetRelationUsages(
  id: string,
): Promise<{ ownerType: string; ownerId: string; group: string; sortOrder: number }[]> {
  const row = await prisma.asset.findUnique({
    where: { id },
    select: {
      organizationId: true,
      menuItemIcons: { select: { id: true } },
      termImages: { select: { id: true } },
      profileAvatars: { select: { id: true } },
      caseDocuments: { select: { id: true } },
      ugcAttachments: { select: { id: true } },
      videoPosters: { select: { id: true } },
    },
  });
  if (!row) return [];
  const textEntries = await entriesNamingAsset(id, row.organizationId);
  const shapes: [keyof typeof row, string, string][] = [
    ["menuItemIcons", "menu_item", "icon"],
    ["termImages", "term", "image"],
    ["profileAvatars", "public_profile", "avatar"],
    ["caseDocuments", "case_document", "document"],
    ["ugcAttachments", "ugc_post", "attachment"],
    // A video showing this image before it plays (#1129).
    ["videoPosters", "asset", "poster"],
  ];
  return [
    ...shapes.flatMap(([relation, ownerType, group]) =>
      (row[relation] as { id: string }[]).map((owner) => ({
        ownerType,
        ownerId: owner.id,
        group,
        sortOrder: 0,
      })),
    ),
    // A page that names the asset only in its text (F-407): the third source,
    // so the refusal and the list beside it cannot disagree.
    ...textEntries.map((entryId) => ({
      ownerType: "entry",
      ownerId: entryId,
      group: "body",
      sortOrder: 0,
    })),
  ];
}

/**
 * The entries whose body or blocks name this asset in their text (F-407).
 *
 * Scoped to the ASSET's own organisation and to entries that are not in the
 * trash: the scan used to read every organisation's entries and every trashed
 * one, so the refusal could be caused by a page in another organisation, or by
 * a page nobody can see, while naming nothing. Returned as ids, so the usages
 * list and the refusal read the same rows.
 */
export async function entriesNamingAsset(
  assetId: string,
  organizationId: string,
): Promise<string[]> {
  const pattern = `%${assetId}%`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "entries"
      WHERE "organization_id" = ${organizationId}
        AND "deleted_at" IS NULL
        AND "data"::text LIKE ${pattern}
    UNION
    SELECT e."id" FROM "entry_blocks" b
      JOIN "entries" e ON e."id" = b."parent_entry_id"
      WHERE e."organization_id" = ${organizationId}
        AND e."deleted_at" IS NULL
        AND b."data"::text LIKE ${pattern}`;
  return rows.map((row) => row.id);
}

/**
 * Does any OTHER asset share these bytes?
 *
 * Keyed on the CHECKSUM rather than on the storage key, and the difference
 * matters (M36 T36.2c). `storage_key` is UNIQUE, so two rows can never claim
 * one object and a check on it would be unreachable code. `checksum` is not:
 * it is only indexed, and every VARIANT key is derived from it
 * (`media/<checksum>/<name>.webp`). Two assets with the same bytes and
 * different extensions would therefore have distinct originals and IDENTICAL
 * variants, and deleting one asset would strip the other's renditions.
 *
 * The upload dedupe makes that rare rather than impossible — it returns the
 * existing asset for known bytes — and "rare" is not a property to delete
 * somebody's files on.
 */
export function countOtherAssetsWithChecksum(
  assetId: string,
  checksum: string,
  /**
   * The location the objects are in (#158, finding 6). Only an asset in the
   * SAME location shares them: a twin in another bucket holds its own copies,
   * and counting it used to leave this asset's bytes behind for ever. Null —
   * a row older than #158 — matches the rows resolved to the same place.
   */
  storageTarget: string | null,
  sameLocation: readonly (string | null)[] = [storageTarget],
) {
  return prisma.asset.count({
    where: {
      checksum,
      id: { not: assetId },
      OR: sameLocation.map((target) => ({ storageTarget: target })),
    },
  });
}

/** What a file check needs of a media record: where its original and its renditions are. */
const ASSET_FILES = {
  id: true,
  originalName: true,
  storageKey: true,
  storageTarget: true,
  variants: true,
} as const;

/** Every media record of the instance. */
export function countAssets(): Promise<number> {
  return prisma.asset.count();
}

/** The newest media records of the instance, with where their files are (#192). */
export function listAssetFilesNewestFirst(take: number) {
  return prisma.asset.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
    select: ASSET_FILES,
  });
}

/** The placeholder rows an install before #192 wrote, which name no location: they had no files. */
export function listUnstampedPlaceholders() {
  return prisma.asset.findMany({
    where: { checksum: { startsWith: "seed-" }, storageTarget: null },
    orderBy: { id: "asc" },
    select: ASSET_FILES,
  });
}
