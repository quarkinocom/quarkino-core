import { resolveSettingValue } from "../settings/setting-resolution.js";
import {
  assetHoldsStorageKey,
  findStalledConfirmedGrants,
  findSweepableGrants,
  storageKeyIsLive,
  updateUploadGrant,
} from "../../repositories/media/upload-grant.repository.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { grantLocation } from "./upload-grant.service.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import { notify } from "../notifications/notify.js";
import { logger } from "../../lib/logger.js";

/**
 * The abandoned-upload sweep (M60 T60.5, #204).
 *
 * Every grant that is minted and never redeemed leaves an object nobody will
 * ever reference. Direct uploads ship with their cleanup rather than after it,
 * because "we will add the sweep later" is how a bucket acquires a decade of
 * rubbish nobody dares delete.
 *
 * ## 🔴 This is NOT `src/services/media/orphans.ts`, and the difference matters
 *
 * They sound identical and they answer different questions about different
 * populations, with different consequences (D60.5):
 *
 * | | `orphans.ts` | this file |
 * | --- | --- | --- |
 * | population | `Asset` ROWS nothing references | `UploadGrant` rows never confirmed |
 * | question | "is this asset dead weight?" | "was this upload abandoned?" |
 * | acts | **nothing** — it is a report | **deletes objects** |
 * | corpus from | the database, walking six relations | the database, by grant expiry |
 *
 * The case that sits in **both** populations, and is the one to hold in mind: a
 * direct upload that was **confirmed** and then never attached to anything. Its
 * grant is `CONFIRMED`, so this sweep will never touch it — and its asset is
 * referenced by nothing, so the orphan REPORT will list it, correctly, after the
 * grace period. One file, two instruments, two true answers.
 *
 * Neither is built on a bucket listing, and that is deliberate rather than
 * incidental: M42's transfer engine writes objects under `exports/` that are
 * deliberately not assets (D42.5), so anything reasoning from "objects with no
 * asset row" would call those orphans and delete somebody's export (AC 6).
 */

export const UPLOAD_SWEEP_GRACE_HOURS_KEY = "upload_grant_sweep_grace_hours";

/**
 * How long past its expiry a grant is left alone before its object is removed.
 *
 * The grace period exists for the same reason `orphan_asset_grace_days` does:
 * the window between "the grant expired" and "the client finishes confirming"
 * is real. A grant expires fifteen minutes after minting, and a client that
 * uploaded a large file and then confirmed is doing exactly what it should when
 * the sweep arrives.
 *
 * Twenty-four hours is generous on purpose. The cost of waiting is a day of
 * storage for an object nobody wants; the cost of being early is deleting a
 * file somebody uploaded while they were still uploading it.
 */
export const DEFAULT_UPLOAD_SWEEP_GRACE_HOURS = 24;
/** Below an hour the sweep is deleting uploads that are still in progress. */
export const MIN_UPLOAD_SWEEP_GRACE_HOURS = 1;

/** How many grants one pass takes. A bucket is not a page. */
const BATCH_SIZE = 200;

/**
 * Sweeping this many in one run is either a genuine incident or a bug in the
 * sweep, and both are worth an operator's attention while it is happening.
 */
export const UPLOAD_SWEEP_ALERT_THRESHOLD = 100;

export interface UploadSweepResult {
  /** Grants past their expiry that this run considered. */
  candidates: number;
  /** Objects removed and grants marked `SWEPT`. */
  swept: number;
  /** Grants closed WITHOUT deleting, because the key is a live asset's. */
  skippedBecauseReferenced: number;
  /** Grants whose object could not be removed; left `PENDING` to be retried. */
  failed: number;
  /** Confirms that died half-way (F-429): the object removed and the grant closed as rejected. */
  reclaimedStalled: number;
}

export async function getUploadSweepGraceHours(): Promise<number> {
  const row = await resolveSettingValue(UPLOAD_SWEEP_GRACE_HOURS_KEY);
  const configured = typeof row === "number" ? row : Number(row);
  if (!Number.isFinite(configured) || configured <= 0) return DEFAULT_UPLOAD_SWEEP_GRACE_HOURS;
  // Clamped UP to the floor rather than refused: a misconfigured window should
  // make the sweep more cautious, never less.
  return Math.max(MIN_UPLOAD_SWEEP_GRACE_HOURS, Math.floor(configured));
}

/**
 * Remove the objects of grants that expired without ever being confirmed.
 *
 * Idempotent by construction: a swept grant leaves `PENDING`, and the query
 * selects only `PENDING`, so a second run over the same corpus finds nothing
 * (AC 4). Nothing here relies on a run finishing — a pass cut short simply
 * leaves the rest for the next one, oldest first.
 */
export async function runUploadGrantSweep(
  /**
   * Omitted in production: each grant's object is deleted from the bucket its
   * POLICY names (M60 T60.9). There is no asset to ask — a sweepable grant is
   * by definition one that never became an asset.
   *
   * A policy repointed between minting and sweeping leaves the object in the
   * old bucket and this pass looks in the new one. That window is the grant's
   * expiry plus the grace — hours — and the failure is that an abandoned object
   * is not cleaned up, which is the safe direction: `delete` is idempotent on a
   * missing key, so nothing else is touched.
   */
  storage?: MediaStorage,
  now: Date = new Date(),
): Promise<UploadSweepResult> {
  const graceMs = (await getUploadSweepGraceHours()) * 60 * 60 * 1000;
  const cutoff = new Date(now.getTime() - graceMs);
  const grants = await findSweepableGrants(cutoff, BATCH_SIZE);

  const result: UploadSweepResult = {
    candidates: grants.length,
    swept: 0,
    skippedBecauseReferenced: 0,
    failed: 0,
    reclaimedStalled: 0,
  };

  for (const grant of grants) {
    // 🔴 AC 3. The check that stands between this sweep and silent data loss.
    //
    // A key an abandoned grant points at can be a LIVE asset's key. Today's key
    // derivation makes that unreachable — a staging key carries 128 bits of
    // randomness and confirm moves the asset to a content-addressed key — but
    // that is a property of one function, not of this sweep, and the function
    // is the kind that gets changed. Dedupe by content address is the whole
    // reason the milestone document raised it: if a grant's key were ever the
    // content key, two uploads of identical bytes would share it, and deleting
    // the abandoned one's object would strip a live asset of its original.
    //
    // So the check is here, it is asserted against a state constructed
    // directly, and its absence is sabotage-verified. A guard that is only
    // correct because of something elsewhere is a guard that stops being
    // correct without anybody editing it.
    let live: boolean;
    try {
      live = await storageKeyIsLive(grant.storageKey);
    } catch (error) {
      result.failed += 1;
      logger.error(
        { grantId: grant.id, storageKey: grant.storageKey, err: error },
        "upload sweep: could not establish whether the key is live; left alone",
      );
      continue;
    }

    if (live) {
      // The grant is closed — it is genuinely abandoned — and the BYTES stay.
      await updateUploadGrant(grant.id, { status: "SWEPT" });
      result.skippedBecauseReferenced += 1;
      logger.info(
        { grantId: grant.id, storageKey: grant.storageKey },
        "upload sweep: grant closed, object kept because a live asset holds the key",
      );
      continue;
    }

    try {
      await (storage ?? storageForTarget(grantLocation(grant))).delete(
        grant.storageKey,
      );
    } catch (error) {
      // One object's failure never stops the others (AC 5). The grant stays
      // `PENDING` so the next run retries it, which is why this is not simply
      // logged and marked.
      result.failed += 1;
      logger.error(
        { grantId: grant.id, storageKey: grant.storageKey, err: error },
        "upload sweep: the object could not be removed; the grant is left for the next run",
      );
      continue;
    }

    await updateUploadGrant(grant.id, { status: "SWEPT" });
    result.swept += 1;
  }

  // A confirm that claimed its grant and died before writing the file (F-429).
  // The grant says CONFIRMED and names no asset, so later confirms answer 410
  // and the object stays. Past the same grace, and only while the staging
  // object is still there (a finished confirm removes it), the object goes and
  // the grant is closed as rejected, which is what it is.
  for (const grant of await findStalledConfirmedGrants(cutoff, BATCH_SIZE)) {
    try {
      const driver = storage ?? storageForTarget(grantLocation(grant));
      if (await assetHoldsStorageKey(grant.storageKey)) continue;
      if (!(await driver.headObject(grant.storageKey))) continue;
      await driver.delete(grant.storageKey);
      await updateUploadGrant(grant.id, { status: "REJECTED" });
      result.reclaimedStalled += 1;
    } catch (error) {
      result.failed += 1;
      logger.error(
        { grantId: grant.id, err: error },
        "upload sweep: a half-finished confirm could not be reclaimed; left for the next run",
      );
    }
  }

  if (result.swept || result.skippedBecauseReferenced || result.failed || result.reclaimedStalled) {
    logger.info({ ...result }, "upload grant sweep");
  }

  // AC 7. An unusual run raises the alert rather than only appearing in a log
  // nobody reads until they already suspect something.
  if (result.swept >= UPLOAD_SWEEP_ALERT_THRESHOLD) {
    await notify(
      "ops.upload_sweep.large",
      {
        swept: String(result.swept),
        candidates: String(result.candidates),
        failed: String(result.failed),
        kept: String(result.skippedBecauseReferenced),
        threshold: String(UPLOAD_SWEEP_ALERT_THRESHOLD),
      },
      // One message per calendar day, not one per run: a sweep that is
      // genuinely finding hundreds will find them on the next pass too, and an
      // alert delivered every hour during an incident is an alert somebody
      // mutes during the incident.
      { dedupeKey: `upload-sweep-large:${now.toISOString().slice(0, 10)}` },
    );
  }

  return result;
}
