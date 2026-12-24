import {
  countAssets,
  listAssetFilesNewestFirst,
  listUnstampedPlaceholders,
} from "../../repositories/media/asset.repository.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { loadStorageRuntime } from "../storage/storage-runtime.service.js";
import type { ImageVariant } from "./image-pipeline.js";

/**
 * The media records whose files are not in storage (#192), for `quarkino
 * doctor`. It asks storage whether each object is there and reads no bytes.
 *
 * Bounded, because a deploy waits on the doctor: the newest records, and
 * before them the placeholder rows an older install wrote with no file at all,
 * which are the likeliest to be missing and among the oldest.
 */

/** How many of the newest records are looked up. */
export const MISSING_MEDIA_SCAN = 200;
const AT_ONCE = 10;

export interface MissingMediaReport {
  /** Every media record. */
  total: number;
  /** How many of them were looked up. */
  examined: number;
  /** Those with at least one file missing: the original, or a rendition. */
  missing: { id: string; name: string }[];
}

/**
 * Throws when storage cannot be asked: "could not ask" is never "missing", so
 * an outage is not reported as a library of lost files.
 */
export async function findMissingMediaFiles(
  limit = MISSING_MEDIA_SCAN,
): Promise<MissingMediaReport> {
  // The command line has not loaded the panel's storage settings yet.
  await loadStorageRuntime();
  const [total, placeholders, newest] = await Promise.all([
    countAssets(),
    listUnstampedPlaceholders(),
    listAssetFilesNewestFirst(limit),
  ]);
  const assets = [
    ...new Map([...placeholders, ...newest].map((asset) => [asset.id, asset])).values(),
  ];

  const missing: MissingMediaReport["missing"] = [];
  for (let start = 0; start < assets.length; start += AT_ONCE) {
    const batch = assets.slice(start, start + AT_ONCE);
    const lost = await Promise.all(batch.map(lacksAFile));
    batch.forEach((asset, index) => {
      if (lost[index]) missing.push({ id: asset.id, name: asset.originalName });
    });
  }
  return { total, examined: assets.length, missing };
}

async function lacksAFile(asset: {
  storageKey: string;
  storageTarget: string | null;
  variants: unknown;
}): Promise<boolean> {
  const storage = storageForTarget(asset.storageTarget);
  const cuts = Object.values((asset.variants ?? {}) as Record<string, ImageVariant>);
  for (const key of [asset.storageKey, ...cuts.map((cut) => cut.key)]) {
    if (key && (await storage.headObject(key)) === null) return true;
  }
  return false;
}
