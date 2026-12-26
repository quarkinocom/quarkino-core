import { prisma } from "../../../database/prisma.js";
import { resolveSettingValue } from "../../settings/setting-resolution.js";
import { storageForTarget } from "../../../lib/storage/s3-storage.js";
import type { MediaStorage } from "../../../lib/storage/media-storage.js";
import { notify } from "../../notifications/notify.js";
import { logger } from "../../../lib/logger.js";
import { clamdScanner, noopScanner, type MediaScanner, type ScanVerdict } from "./scanner.js";
import { scheduleMediaScan } from "../../../lib/queue/queues.js";
import { findStalePendingScanAssetIds } from "../../../repositories/media/asset.repository.js";
import { STALE_SCAN_MIN_AGE_MS, STALE_SCAN_SWEEP_BATCH } from "../../../config/constants.js";

/**
 * Asking a scanner about an asset, and recording what it said (M60 T60.6).
 *
 * ## Off by default, and `SKIPPED` is the honest record of that
 *
 * D60.3: an instance that has not configured a scanner behaves exactly as every
 * instance did before this milestone — the asset is servable immediately. What
 * it does NOT do is record `CLEAN`, because "nobody looked" and "a scanner said
 * it was fine" are different facts and an instance that turns scanning on next
 * year needs to be able to tell which of its assets have actually been
 * examined.
 *
 * The whole design collapses if that distinction is ever lost, which is why the
 * no-op scanner returns `SKIPPED` and why nothing in this file can write
 * `CLEAN` except from a verdict a scanner produced.
 */

export const SCAN_ENABLED_KEY = "media_scan_enabled";
export const SCAN_HOST_KEY = "media_scan_host";
export const SCAN_PORT_KEY = "media_scan_port";

export const DEFAULT_SCAN_HOST = "127.0.0.1";
export const DEFAULT_SCAN_PORT = 3310;
export const SCAN_TIMEOUT_MS = 30_000;

/**
 * How many FAILED verdicts in a row before an operator is told.
 *
 * A single failure is a network blip and alerting on it trains people to ignore
 * the alert. A run of them means the scanner is down — and because `FAILED` is
 * not servable, a scanner that is down is quietly making every new upload
 * unreachable. That is the thing worth interrupting somebody for.
 */
export const SCAN_FAILURE_ALERT_STREAK = 5;

export async function isScanningEnabled(): Promise<boolean> {
  const row = await resolveSettingValue(SCAN_ENABLED_KEY);
  // Explicitly ON only. Anything else — absent, malformed, "maybe" — is off,
  // because the failure mode of guessing "on" is an instance whose library
  // stops resolving the moment somebody mistypes a hostname.
  return row === true || row === "true";
}

/** The scanner this instance has, or the one that answers `SKIPPED`. */
export async function resolveScanner(): Promise<MediaScanner> {
  if (!(await isScanningEnabled())) return noopScanner;
  const [host, port] = await Promise.all([
    resolveSettingValue(SCAN_HOST_KEY),
    resolveSettingValue(SCAN_PORT_KEY),
  ]);
  const parsedPort = Number(port);
  return clamdScanner({
    host: typeof host === "string" && host ? host : DEFAULT_SCAN_HOST,
    port: Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : DEFAULT_SCAN_PORT,
    timeoutMs: SCAN_TIMEOUT_MS,
  });
}

/**
 * The status an asset is created with.
 *
 * `PENDING` when a scanner will be asked, `SKIPPED` when none will. Decided at
 * creation rather than left to the job, because between the row being written
 * and the job running there is a window in which the asset is servable — and on
 * an instance with scanning ON that window is the whole of AC 2.
 */
export async function initialScanStatus(): Promise<"PENDING" | "SKIPPED"> {
  return (await isScanningEnabled()) ? "PENDING" : "SKIPPED";
}

/** Record a verdict, and tell somebody when it is one they need to know about. */
export async function recordVerdict(assetId: string, verdict: ScanVerdict): Promise<void> {
  const asset = await prisma.asset.findUnique({
    where: { id: assetId },
    select: { id: true, mimeType: true, sizeBytes: true },
  });
  // The asset was deleted between the scan being queued and the verdict
  // arriving. Nothing to record and nothing wrong.
  if (!asset) return;

  await prisma.asset.update({
    where: { id: assetId },
    data: {
      scanStatus: verdict.status,
      scannedAt: new Date(),
      scanDetail: "detail" in verdict ? verdict.detail : null,
    },
  });

  if (verdict.status === "INFECTED") {
    // 🔒 The row SURVIVES (AC 5). Removing it would leave no record that
    // anything was found, and "an upload disappeared" is not a thing an
    // operator can investigate. The bytes are a separate, explicit step.
    logger.warn(
      { assetId, detail: verdict.detail },
      "media scan: infected asset withheld from every serving path",
    );
    await notify(
      "media.scan.infected",
      {
        assetId,
        // Never the file's name (#331): it may be a person's private file, and this
        // message outlives its redaction and their erasure.
        mimeType: asset.mimeType,
        sizeBytes: String(asset.sizeBytes),
        detail: verdict.detail,
      },
      // Per ASSET, not per day: two infected uploads are two things to look at,
      // and collapsing them would hide the second.
      { dedupeKey: `media-scan-infected:${assetId}` },
    );
    return;
  }

  if (verdict.status === "FAILED") {
    logger.error({ assetId, detail: verdict.detail }, "media scan: no verdict; asset unresolvable");
    await alertOnSustainedFailure();
  }
}

/**
 * Tell an operator when the scanner has stopped answering.
 *
 * Counted from the ROWS — the most recent verdicts — rather than from a counter
 * in memory, because a worker restart would reset a counter and the streak that
 * matters is the one in the data. Alerts once per streak-crossing rather than
 * per failure, deduped per day.
 */
async function alertOnSustainedFailure(): Promise<void> {
  const recent = await prisma.asset.findMany({
    where: { scanStatus: { in: ["FAILED", "CLEAN", "INFECTED"] }, scannedAt: { not: null } },
    orderBy: { scannedAt: "desc" },
    take: SCAN_FAILURE_ALERT_STREAK,
    select: { scanStatus: true },
  });
  if (recent.length < SCAN_FAILURE_ALERT_STREAK) return;
  if (!recent.every((row) => row.scanStatus === "FAILED")) return;

  await notify(
    "ops.media_scan.failing",
    { streak: String(SCAN_FAILURE_ALERT_STREAK) },
    { dedupeKey: `media-scan-failing:${new Date().toISOString().slice(0, 10)}` },
  );
}

/**
 * Scan one asset's stored bytes and record the answer.
 *
 * Streams the object into the scanner rather than buffering it: this runs in a
 * worker beside every other job, and a scanner is precisely where a large file
 * would otherwise be held twice.
 */
export async function scanAsset(
  assetId: string,
  /** Omitted in production: resolved from the ASSET's own target (M60 T60.9). */
  storage?: MediaStorage,
): Promise<ScanVerdict> {
  const asset = await prisma.asset.findUnique({
    where: { id: assetId },
    // `storageTarget` is selected for the same reason `storageKey` is: the key
    // says what the bytes are, the target says which bucket holds them, and a
    // scanner reaching into the wrong one records FAILED for a file that is
    // perfectly fine — an instance with two targets would quarantine half its
    // library (AC 5).
    select: { storageKey: true, storageTarget: true },
  });
  if (!asset) return { status: "SKIPPED" };

  const scanner = await resolveScanner();
  let verdict: ScanVerdict;
  try {
    const object = await (storage ?? storageForTarget(asset.storageTarget)).getObject(
      asset.storageKey,
    );
    verdict = await scanner.scan(object.body);
  } catch {
    // The object could not be fetched. FAILED rather than SKIPPED: something
    // was supposed to look and could not, and the asset stays unresolvable.
    verdict = { status: "FAILED", detail: "the object could not be read for scanning" };
  }

  await recordVerdict(assetId, verdict);
  return verdict;
}

/**
 * Queue again the scan of every asset that has waited too long for a verdict
 * (F-198).
 *
 * An upload is confirmed, stored as `PENDING` and its scan queued best-effort:
 * when that enqueue fails, the asset is withheld and nothing ever asks for its
 * scan again. This pass is that second ask. It does nothing while scanning is
 * off, so an instance that turned scanning off keeps withholding what it never
 * scanned rather than publishing it unexamined. Queuing an asset whose scan is
 * still waiting is harmless: the job id is the asset's, so BullMQ keeps one.
 */
export async function requeueStalePendingScans(now: Date = new Date()): Promise<number> {
  if (!(await isScanningEnabled())) return 0;
  const before = new Date(now.getTime() - STALE_SCAN_MIN_AGE_MS);
  const ids = await findStalePendingScanAssetIds(before, STALE_SCAN_SWEEP_BATCH);
  let queued = 0;
  for (const assetId of ids) {
    try {
      await scheduleMediaScan(assetId);
      queued += 1;
    } catch (error) {
      logger.error({ assetId, err: error }, "media scan could not be queued again");
    }
  }
  if (queued > 0) logger.info({ queued }, "media scan: queued again the scans of waiting assets");
  return queued;
}
