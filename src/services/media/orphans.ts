import { prisma } from "../../database/prisma.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { whereForOrg } from "../authz/scope.js";
import type { OrgScope } from "../authz/scope.js";
import { pageMeta, type PageRequest, resolvePage } from "../../utils/pagination.js";

/**
 * Assets nothing points at (M56 T56.4, #212).
 *
 * ## "No attachment" is not "orphan", and that is the whole difficulty
 *
 * `Attachment` is one of SEVEN inbound references to `Asset`, and the other six
 * are ordinary foreign keys: a case document, a menu item's icon, a taxonomy
 * term's image, a UGC post's file, a public profile's avatar and a video's
 * poster (#1129). A report built
 * on the attachment join alone would call every menu icon in the instance dead
 * weight. `test/unit/asset-references.test.ts` derives the set from
 * `schema.prisma` and fails if a seventh appears, because only the schema is
 * entitled to make a claim about the schema.
 *
 * ## And a SEVENTH reference is not a foreign key at all
 *
 * Content entries and blocks embed asset ids inside their JSON `data`. M36's
 * mirror keeps `Attachment` rows in step with the media FIELDS of an entry, but
 * `countAssetReferences` — the guard that refuses a delete — scans the JSON of
 * both tables regardless, because a media field the mirror does not know about
 * still holds an id. This report reads the SAME rule: a candidate that survives
 * the relational check is then put through the content scan, so the report and
 * the delete guard cannot disagree about what "referenced" means.
 *
 * The scan is second and not first on purpose. It is a `LIKE` over two JSON
 * columns, so it is run over a bounded set of candidates rather than over every
 * asset — and the relational check, which is indexed, is what makes that set
 * small.
 *
 * ## Which orphan this is
 *
 * An `Asset` ROW that nothing references. **Not** a storage object with no
 * `Asset` row: M42's transfer engine writes export files under `exports/` that
 * are deliberately not assets (D42.5), so a bucket listing would report them as
 * orphans and be wrong. That is a different instrument and a different report;
 * this one says which it is, in the response.
 *
 * ## And it reports. It does not delete.
 *
 * There is no delete action on this surface and no job acts on its output. An
 * asset with no reference is *either* dead weight *or* a bug, and the numbers
 * from a real instance are what tell you which — GitLab's cleanup tasks default
 * to `DRY_RUN=true` for the same reason. A button comes after somebody has read
 * the report, if at all.
 */

/**
 * Every relation on `Asset` that means "something is using this".
 *
 * Hand-written HERE and checked against `schema.prisma` by
 * `test/unit/asset-references.test.ts`, rather than derived at run time: the
 * query needs Prisma's relation filters by name, and a runtime derivation would
 * have to build them from metadata anyway. The test is what makes the list a
 * reading of the schema rather than a claim about it.
 */
export const ASSET_REFERENCE_RELATIONS = [
  "attachments",
  "caseDocuments",
  "menuItemIcons",
  "termImages",
  "ugcAttachments",
  "profileAvatars",
  // A video's poster (#1129). The only reference that is itself an asset.
  "videoPosters",
] as const;

/**
 * Relations that record where an asset CAME FROM, not what uses it (M60 T60.2).
 *
 * ## The distinction, because it is new and it is the whole point
 *
 * Every entry in {@link ASSET_REFERENCE_RELATIONS} answers "something is using
 * this asset", and `unreferencedWhere` turns each into `{ none: {} }`. Until
 * M60 that was true of every back-relation `Asset` declared, so the two ideas
 * — *a relation exists* and *the asset is in use* — never had to be told apart.
 *
 * `UploadGrant` is the first that is a record of ORIGIN. An asset created by a
 * direct upload has a grant pointing at it for the rest of that grant's short
 * life, and that says nothing at all about whether anybody is using the asset.
 * **An asset whose only inbound link is its own grant IS an orphan, and the
 * report must say so.** Listing it beside the six would have made the orphan
 * report permanently blind to every asset the direct-upload path creates —
 * while passing, because the guard that checks the list would have been
 * satisfied by it being on a list.
 *
 * So the question a later relation has to answer is not "is this on the list"
 * but **is this a usage, or a record of origin?** A provenance relation belongs
 * here, with its reason, and must never enter `unreferencedWhere`.
 *
 * `test/unit/asset-references.test.ts` fails if a relation is in neither list,
 * separately if an entry here is in the query, and separately again if it names
 * a relation the schema no longer has — which is what stops this becoming the
 * other list's junk drawer.
 */
export const ASSET_PROVENANCE_RELATIONS: Readonly<Record<string, string>> = {
  uploadGrants:
    "M60 T60.2 — the grant a direct upload was made under. It records how this asset came to " +
    "exist, not that anything uses it, and the retention purge deletes it ninety days later. An " +
    "asset referenced by nothing but its own grant is dead weight and the report must be able " +
    "to say so.",
};

/**
 * How long an asset must have been unreferenced before it counts as one.
 *
 * The false positive this exists for is the upload whose form is still open:
 * an asset is created when the file arrives and referenced when the record
 * saves, and between those two moments it is legitimately unattached. Active
 * Storage has had exactly this bug reported against it for years, and the fix
 * the community settled on is not a better query — it is a grace period.
 */
export const ORPHAN_GRACE_DAYS_KEY = "orphan_asset_grace_days";
export const DEFAULT_ORPHAN_GRACE_DAYS = 7;
/** Below a day the report is reporting uploads in progress. */
export const MIN_ORPHAN_GRACE_DAYS = 1;

/**
 * How many candidates the content scan will look at.
 *
 * The scan is a `LIKE` over two JSON columns per candidate, so it is bounded
 * rather than unbounded — and when it is cut short the response SAYS so, rather
 * than reporting a total that looks measured and is not.
 */
export const CONTENT_SCAN_CAP = 2_000;

export async function orphanGraceDays(): Promise<number> {
  const row = await resolveSettingValue(ORPHAN_GRACE_DAYS_KEY);
  const raw = Number(row);
  const days = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_ORPHAN_GRACE_DAYS;
  return Math.max(MIN_ORPHAN_GRACE_DAYS, Math.floor(days));
}

export interface OrphanAssetRow {
  id: string;
  kind: string;
  sizeBytes: number;
  originalName: string;
  createdAt: string;
  /** Whole days since it was created, so an operator can see the tail. */
  ageDays: number;
}

export interface OrphanAssetReport {
  graceDays: number;
  /** Everything unreferenced and past the grace period, in this caller's reach. */
  total: number;
  /** Bytes those rows hold — the number that makes the report worth reading. */
  totalBytes: number;
  byKind: Record<string, number>;
  /**
   * False when more candidates existed than the content scan would look at, so
   * `total` is an upper bound rather than a measurement. Stated, never implied.
   */
  contentScanComplete: boolean;
  rows: OrphanAssetRow[];
  /** The list contract's metadata, spread — `total` above is the same number. */
  page: number;
  pageSize: number;
}

export interface OrphanReportQuery extends PageRequest {
  organizationId: string;
  orgScope: OrgScope;
}

/**
 * The relational half: `where` matching an asset no foreign key points at.
 *
 * Deliberately NOT the organisation narrowing. That is spread in at the READ,
 * beside the query it narrows, because `organization-scope-reads.test.ts` reads
 * per function — and it is right to: a narrowing built three functions away is
 * a narrowing a later edit can drop without the read looking different.
 */
export function unreferencedWhere(cutoff: Date) {
  return {
    createdAt: { lt: cutoff },
    ...Object.fromEntries(ASSET_REFERENCE_RELATIONS.map((relation) => [relation, { none: {} }])),
  };
}

/**
 * Which of these ids appear inside a content entry's or block's JSON.
 *
 * One statement rather than one per candidate. The ids are cuids and the
 * pattern is parameterised, so neither a substring collision nor an injected
 * pattern is a concern — the same reasoning `countAssetReferences` records.
 *
 * ## ⚠️ Instance-wide on purpose. Do not narrow this to the organisation.
 *
 * An entry in ANOTHER organisation whose JSON embeds an asset id keeps that
 * asset out of the report. That is a false negative, which is the safe
 * direction here — the report's failure mode must be "said too little", never
 * "called a live asset dead weight".
 *
 * More importantly it is the rule the DELETE GUARD uses:
 * `countAssetReferences` ([asset.repository.ts:121]) scans both tables
 * instance-wide, with no organisation predicate, and refuses a delete on what
 * it finds. Narrowing the scan here would make the report name an asset as
 * unreferenced that the guard would then refuse to delete — an operator acting
 * on the report would meet a refusal the report gave them no way to predict.
 * Report and guard agreeing about what "referenced" means matters more than a
 * tighter scan.
 */
async function referencedInContent(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT candidate.id
    FROM unnest(${ids}::text[]) AS candidate(id)
    WHERE EXISTS (SELECT 1 FROM "entries" WHERE "data"::text LIKE '%' || candidate.id || '%')
       OR EXISTS (SELECT 1 FROM "entry_blocks" WHERE "data"::text LIKE '%' || candidate.id || '%')`;
  return new Set(rows.map((row) => row.id));
}

/**
 * Test seam — the relational predicate, so a test can assert that EVERY
 * declared reference reaches the query.
 *
 * Behavioural cases cover the reference kinds whose fixtures are cheap; this is
 * what covers the rest, and it is tied to the schema by
 * `test/unit/asset-references.test.ts`. A relation named in the list and absent
 * from the query would otherwise be caught by neither.
 */
export { unreferencedWhere as unreferencedWhereForTests };

export async function orphanAssetReport(
  query: OrphanReportQuery,
  now: Date = new Date(),
): Promise<OrphanAssetReport> {
  const graceDays = await orphanGraceDays();
  const cutoff = new Date(now.getTime() - graceDays * 24 * 60 * 60 * 1000);
  // The narrowing is spread in HERE, next to the read it narrows.
  const where = {
    ...unreferencedWhere(cutoff),
    ...whereForOrg(query.orgScope, query.organizationId),
  };

  // Candidates first, bounded. Oldest first, so a truncated scan always looks
  // at the ones that have been unreferenced longest.
  const candidates = await prisma.asset.findMany({
    where,
    orderBy: { createdAt: "asc" },
    take: CONTENT_SCAN_CAP + 1,
    select: { id: true, kind: true, sizeBytes: true, originalName: true, createdAt: true },
  });
  const contentScanComplete = candidates.length <= CONTENT_SCAN_CAP;
  const scanned = candidates.slice(0, CONTENT_SCAN_CAP);

  const stillReferenced = await referencedInContent(scanned.map((asset) => asset.id));
  const orphans = scanned.filter((asset) => !stillReferenced.has(asset.id));

  const byKind: Record<string, number> = {};
  let totalBytes = 0;
  for (const asset of orphans) {
    byKind[asset.kind] = (byKind[asset.kind] ?? 0) + 1;
    totalBytes += asset.sizeBytes;
  }

  const page = resolvePage(query);
  return {
    graceDays,
    totalBytes,
    byKind,
    contentScanComplete,
    // Identifiers and sizes. Never `storageKey` and never a signed URL — a
    // report that counts private files must not become a way to fetch them.
    rows: orphans.slice(page.skip, page.skip + page.take).map((asset) => ({
      id: asset.id,
      kind: asset.kind,
      sizeBytes: asset.sizeBytes,
      originalName: asset.originalName,
      createdAt: asset.createdAt.toISOString(),
      ageDays: Math.floor((now.getTime() - asset.createdAt.getTime()) / (24 * 60 * 60 * 1000)),
    })),
    ...pageMeta(orphans.length, page),
  };
}
