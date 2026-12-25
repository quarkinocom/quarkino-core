import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { ConflictError } from "../../utils/app-error.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { deleteMedia } from "./media.service.js";
import { orphanGraceDays, unreferencedWhere } from "./orphans.js";

/**
 * The scheduled orphan purge (#158 G): opt-in, off by default.
 *
 * `orphans.ts` reports and never deletes, and says why: an unreferenced asset
 * is either dead weight or a bug, and only an operator who has read the report
 * can tell which. This is the step after that reading. An operator who has
 * read it and trusts it turns `media_orphan_purge_enabled` on, and from then
 * on the orphans past the grace period go, a bounded batch a day.
 *
 * ## Narrower than the report, on purpose
 *
 * The report's failure mode is "said too little"; a purge's would be "deleted a
 * live file", which nobody can undo. So a candidate must pass more than the
 * report asks:
 *
 * - **Public files only.** A private file (a form's upload, a case document, a
 *   receipt) is often referenced by a value inside a record rather than by a
 *   relation, and losing one is a loss of evidence, not of a picture.
 * - **Not a seeded placeholder** (`seed-` checksum): those are the install's own.
 * - **Not named by any plain-string column** the schema does not declare as a
 *   relation: a payment's receipt, a payment method's logo, a shipping method's
 *   picture, a sold file's download grant.
 * - **Not named in any setting's value**, instance or organisation (the site's
 *   logo is a setting), nor in any form submission's answers.
 * - **Not named in any entry's or block's text**, in any organisation and in
 *   the trash too: restoring a page must not find its pictures gone.
 *
 * And then every deletion goes through `deleteMedia`, which runs the delete
 * guard again and writes the audit row (with `reason: "orphan_purge"`). A
 * refusal there is a kept file, counted, never forced.
 *
 * ## Bounded
 *
 * The text scans are `LIKE`s, so one run looks at {@link ORPHAN_PURGE_SCAN}
 * candidates, oldest first, and deletes at most {@link ORPHAN_PURGE_BATCH}. A
 * large backlog is cleared over days, which is the speed a deletion nobody can
 * undo should go at.
 */
export const ORPHAN_PURGE_ENABLED_KEY = "media_orphan_purge_enabled";
export const ORPHAN_PURGE_SCAN = 500;
export const ORPHAN_PURGE_BATCH = 100;
export const ORPHAN_PURGE_REASON = "orphan_purge";
const SEED_CHECKSUM_PREFIX = "seed-";

export interface OrphanPurgeReport {
  enabled: boolean;
  /** Unreferenced past the grace period, public, not seeded: before the string checks. */
  candidates: number;
  /** Deleted, each with its audit row. */
  purged: number;
  /** Named somewhere the relations do not reach, or refused by the delete guard. */
  kept: number;
  /** A deletion that threw something other than the guard's refusal. */
  failed: number;
}

export async function orphanPurgeEnabled(): Promise<boolean> {
  return (await resolveSettingValue(ORPHAN_PURGE_ENABLED_KEY)) === true;
}

/**
 * Which of these ids something names by value rather than by relation.
 *
 * Instance-wide, like `orphans.ts`'s content scan, and for the same reason: a
 * false "still in use" keeps a file, a false "unused" deletes one.
 */
async function namedByValue(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT candidate.id
    FROM unnest(${ids}::text[]) AS candidate(id)
    WHERE EXISTS (SELECT 1 FROM "payment_transactions" WHERE "receipt_asset_id" = candidate.id)
       OR EXISTS (SELECT 1 FROM "payment_methods" WHERE "logo_asset_id" = candidate.id)
       OR EXISTS (SELECT 1 FROM "shipping_methods" WHERE "media_asset_id" = candidate.id)
       OR EXISTS (SELECT 1 FROM "download_grants" WHERE "asset_id" = candidate.id)
       OR EXISTS (SELECT 1 FROM "settings" WHERE "value"::text LIKE '%' || candidate.id || '%')
       OR EXISTS (SELECT 1 FROM "organization_settings" WHERE "value"::text LIKE '%' || candidate.id || '%')
       OR EXISTS (SELECT 1 FROM "form_submissions" WHERE "values_json"::text LIKE '%' || candidate.id || '%')
       OR EXISTS (SELECT 1 FROM "entries" WHERE "data"::text LIKE '%' || candidate.id || '%')
       OR EXISTS (SELECT 1 FROM "entry_blocks" WHERE "data"::text LIKE '%' || candidate.id || '%')`;
  return new Set(rows.map((row) => row.id));
}

export async function runOrphanPurge(now: Date = new Date()): Promise<OrphanPurgeReport> {
  const report: OrphanPurgeReport = {
    enabled: false,
    candidates: 0,
    purged: 0,
    kept: 0,
    failed: 0,
  };
  if (!(await orphanPurgeEnabled())) return report;
  report.enabled = true;

  const graceDays = await orphanGraceDays();
  const cutoff = new Date(now.getTime() - graceDays * 24 * 60 * 60 * 1000);
  const candidates = await prisma.asset.findMany({
    where: {
      ...unreferencedWhere(cutoff),
      isPrivate: false,
      NOT: { checksum: { startsWith: SEED_CHECKSUM_PREFIX } },
    },
    orderBy: { createdAt: "asc" },
    take: ORPHAN_PURGE_SCAN,
    select: { id: true },
  });
  report.candidates = candidates.length;

  const named = await namedByValue(candidates.map((asset) => asset.id));
  report.kept += named.size;
  const doomed = candidates.filter((asset) => !named.has(asset.id)).slice(0, ORPHAN_PURGE_BATCH);

  for (const asset of doomed) {
    try {
      await deleteMedia(asset.id, undefined, {
        actorId: null,
        reason: ORPHAN_PURGE_REASON,
        cause: "purge",
      });
      report.purged += 1;
    } catch (err) {
      if (err instanceof ConflictError) {
        report.kept += 1;
        continue;
      }
      report.failed += 1;
      logger.error(
        { assetId: asset.id, error: err instanceof Error ? err.message : String(err) },
        "orphan purge could not delete an asset",
      );
    }
  }

  if (report.purged > 0 || report.failed > 0) {
    logger.info({ ...report }, "orphan purge ran");
  }
  return report;
}
