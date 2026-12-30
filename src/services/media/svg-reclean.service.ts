import { createHash } from "node:crypto";
import { isUniqueViolation } from "../../database/unique-violation.js";
import {
  countStorageMigrationsInFlight,
  listStoredSvgs,
  updateAssetsAtKey,
} from "../../repositories/media/svg-asset.repository.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { readObjectBytes } from "../../lib/storage/media-storage.js";
import { loadStorageRuntime } from "../storage/storage-runtime.service.js";
import { sanitizeSvg } from "./svg.js";

/**
 * Clean the SVGs already stored with the sanitizer of today
 * (`quarkino media clean-svg`).
 *
 * An upload is cleaned once, when it is stored, so a file accepted by an older
 * cleaner keeps what that one missed. The clean bytes replace the object under
 * ITS OWN key rather than a new one: the old address may be a bucket's or a
 * CDN's, printed in pages, and it is the one that must stop serving the old
 * file. Safe to run again: a clean file is not written.
 */

const BATCH = 100;

export interface SvgRecleanReport {
  /** Stored objects read, one per asset. */
  checked: number;
  /** Asset ids whose object was written again (or would be, in a dry run). */
  cleaned: string[];
  /** Assets the sanitizer refuses, or whose object cannot be read. Left as they are. */
  failed: { assetId: string; reason: string }[];
}

/** While a storage migration copies objects, writing one under it could leave the old bytes at the target. */
export class StorageMovingError extends Error {}

export async function recleanStoredSvgs(options: { dryRun: boolean }): Promise<SvgRecleanReport> {
  await loadStorageRuntime();
  if (!options.dryRun && (await countStorageMigrationsInFlight()) > 0) {
    throw new StorageMovingError("a storage migration is queued or running");
  }
  const report: SvgRecleanReport = { checked: 0, cleaned: [], failed: [] };
  let after: string | undefined;
  for (;;) {
    const page = await listStoredSvgs(after, BATCH);
    if (page.length === 0) return report;
    after = page.at(-1)!.id;
    for (const asset of page) {
      report.checked += 1;
      try {
        const storage = storageForTarget(asset.storageTarget);
        const stored = await readObjectBytes(storage, asset.storageKey);
        const clean = Buffer.from(sanitizeSvg(stored), "utf8");
        if (clean.equals(stored)) continue;
        if (!options.dryRun) {
          await storage.put({
            key: asset.storageKey,
            body: clean,
            contentType: "image/svg+xml",
          });
          await recordBytes(asset, clean);
        }
        report.cleaned.push(asset.id);
      } catch (error) {
        report.failed.push({
          assetId: asset.id,
          reason: error instanceof Error ? error.message : "unknown",
        });
      }
    }
  }
}

async function recordBytes(
  asset: { storageKey: string; storageTarget: string | null },
  bytes: Buffer,
): Promise<void> {
  const sizeBytes = bytes.length;
  const checksum = createHash("sha256").update(bytes).digest("hex");
  try {
    await updateAssetsAtKey(asset, { sizeBytes, checksum });
  } catch (error) {
    // Another asset of the same policy already is this clean file. The checksum
    // only finds duplicates, so the old one, which no upload gives again, stays.
    if (!isUniqueViolation(error)) throw error;
    await updateAssetsAtKey(asset, { sizeBytes });
  }
}
