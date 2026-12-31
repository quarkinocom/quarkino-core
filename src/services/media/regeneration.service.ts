import { availableParallelism } from "node:os";
import { ASSETS_REBUILT } from "../../modules/kernel/public/events.js";
import { emit } from "../events/emit.js";
import type { FastifyBaseLogger } from "fastify";
import type { Asset, Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { findUploadPolicyById } from "../../repositories/media/upload-policy.repository.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { readObjectBytes, type MediaStorage } from "../../lib/storage/media-storage.js";
import {
  focalPointOf,
  processImage,
  type FocalPoint,
  type ImageVariant,
} from "./image-pipeline.js";
import {
  DEFAULT_QUALITY,
  resolvePolicy,
  type RenditionFormat,
  type RenditionSet,
} from "./upload-policy.js";
import { NotFoundError } from "../../utils/app-error.js";
import { bustKernelInput } from "../../lib/cache/content-page-cache.js";
import { notify } from "../notifications/notify.js";

/**
 * Rebuild the renditions of every asset a policy accepted (M36 T36.4b).
 *
 * The reason `Asset.uploadPolicyId` exists: change a policy's rendition set and
 * the existing library can be brought up to it without anybody re-uploading
 * anything.
 *
 * ## Resumability without a progress table
 *
 * An asset whose stored variant NAMES already equal the policy's declared ones
 * is skipped. That makes re-running free rather than merely safe, and it makes
 * an interrupted run resume by construction: the assets that finished are
 * already correct, so the second run walks past them.
 *
 * A progress table would have been the other way, and it would have been a
 * second source of truth about work that the data itself already records — with
 * the failure mode that a crash between "did the work" and "wrote the progress"
 * makes the two disagree forever.
 *
 * ## The original is never touched
 *
 * Variants are re-derived FROM the original and written to their own keys. The
 * original is read and never written, which deserves an explicit assertion
 * because a regeneration that damages originals is unrecoverable — there is
 * nothing left to regenerate from.
 */

export interface RegenerationJobData {
  policyId: string;
  /** Who asked, so the completion notice can reach them. */
  actorId?: string | null;
}

export interface RegenerationCounts {
  processed: number;
  skipped: number;
  failed: number;
}

/** How many assets one job pass pulls at a time. A library is not a page. */
const BATCH_SIZE = 50;

/**
 * How many pictures are rebuilt at once. One picture is a handful of encodes and
 * as many writes to storage, one after the other, so one at a time left a server
 * idle for the hour a shop's 1,300 pictures took. Few, because each holds its
 * original and its decoded pixels in memory; and no more than the processors the
 * process has, for past them it is only the memory: on one, four took as long as
 * one at a time and came close to a small worker's limit.
 */
export function rebuildsAtOnce(processors: number = availableParallelism()): number {
  return Math.max(1, Math.min(4, processors));
}

/** Whose cuts an asset's renditions are (F-413). */
function scopeOf(asset: Asset): { organizationId: string; policyId: string | null } {
  return { organizationId: asset.organizationId, policyId: asset.uploadPolicyId };
}

/** What a cut was encoded at before its quality was recorded: WebP at 80, the others as now. */
const UNRECORDED_QUALITY = { ...DEFAULT_QUALITY, webp: 80 };

/**
 * Does this asset already carry exactly the variants the policy declares?
 *
 * The names AND the sizes (F-428). Comparing names alone said "already right"
 * to a policy whose `thumb` had changed from 200 to 400 pixels, and nothing
 * was rebuilt. A stored cut's width is what the pipeline wrote:
 * `min(declared width, the original's width)`; a cropping rendition's height
 * likewise. `original` is the asset's own size, absent when the row never
 * recorded one (then a cut can only be called wrong when it is larger than
 * the declaration allows).
 */
export function variantsMatch(
  variants: Record<string, unknown>,
  declared: Record<string, unknown>,
  original?: { width: number | null; height: number | null },
): boolean {
  const have = Object.keys(variants).sort();
  const want = Object.keys(declared).sort();
  if (have.length !== want.length || !have.every((name, index) => name === want[index])) {
    return false;
  }
  return want.every((name) => {
    // A rendition kept under its name but encoded otherwise (#145) is not the one declared.
    const made = (variants[name] as { format?: string } | undefined)?.format ?? "webp";
    const asked = (declared[name] as { format?: string } | undefined)?.format ?? "webp";
    if (made !== asked) return false;
    // Nor one compressed otherwise. A cut that says nothing was made at the
    // quality its encoding had then.
    const madeAt = (variants[name] as { quality?: number } | undefined)?.quality;
    const askedAt = (declared[name] as { quality?: number } | undefined)?.quality;
    const format = asked as RenditionFormat;
    if ((madeAt ?? UNRECORDED_QUALITY[format]) !== (askedAt ?? DEFAULT_QUALITY[format])) {
      return false;
    }
    // F-428: nor is one cut to another size.
    const cut = variants[name] as { width?: unknown; height?: unknown } | null;
    const spec = declared[name] as { width?: number; height?: number } | null;
    if (!cut || !spec) return true;
    if (typeof spec.width === "number" && typeof cut.width === "number") {
      const expected = original?.width ? Math.min(spec.width, original.width) : null;
      if (expected !== null ? cut.width !== expected : cut.width > spec.width) return false;
    }
    if (typeof spec.height === "number" && typeof cut.height === "number") {
      const expected = original?.height ? Math.min(spec.height, original.height) : null;
      if (expected !== null ? cut.height !== expected : cut.height > spec.height) return false;
    }
    return true;
  });
}

/**
 * Run one pass of the regeneration for a policy.
 *
 * Returns the counts rather than logging them, so the caller decides what to do
 * with a run that skipped everything — and so a test can assert them.
 */
/** The keys of every size of the other assets with the same bytes. */
async function variantKeysOfTwins(asset: Asset): Promise<Set<string>> {
  const twins = await prisma.asset.findMany({
    where: { checksum: asset.checksum, id: { not: asset.id } },
    select: { variants: true },
  });
  return new Set(
    twins.flatMap(({ variants }) =>
      Object.values((variants ?? {}) as unknown as Record<string, ImageVariant>).map((v) => v.key),
    ),
  );
}

/**
 * Re-derive a named subset of ONE asset's renditions from its stored original.
 *
 * Lives here rather than beside its caller for a reason the serving-rule guard
 * makes concrete: this file is the one that re-derives renditions from an
 * original, and it is exempt from that rule because the bytes go to `sharp` and
 * back to storage with no audience. Putting the read in `media.service.ts`
 * would have meant exempting a large file that has no business reading objects
 * at all — an exemption that would then cover every read anybody added to it
 * later.
 *
 * The original is passed as `stored`, so re-deriving does not re-upload the
 * bytes it just read back (#751).
 */
export async function rebuildRenditions(
  asset: Asset,
  renditions: RenditionSet,
  focal: FocalPoint | null,
  storage: MediaStorage,
): Promise<Record<string, ImageVariant>> {
  const original = await readObjectBytes(storage, asset.storageKey);
  const processed = await processImage(
    {
      body: original,
      contentType: asset.mimeType,
      renditions,
      stored: { storageKey: asset.storageKey, checksum: asset.checksum },
      scope: scopeOf(asset),
      ...(focal ? { focal } : {}),
    },
    storage,
  );
  return processed.variants;
}

export async function regeneratePolicyRenditions(
  policyId: string,
  /**
   * The driver to use for every asset in the pass. Omitted in production, where
   * each asset is read and written through ITS OWN target (M60 T60.9) — a pass
   * over one policy is not a pass over one bucket, because a policy repointed
   * after some of its assets were accepted leaves them behind in the old one.
   */
  storage?: MediaStorage,
  logger?: FastifyBaseLogger,
): Promise<RegenerationCounts> {
  const row = await findUploadPolicyById(policyId);
  if (!row) throw new NotFoundError({ messageKey: "upload_policy.not_found" });
  const policy = resolvePolicy(row);

  const counts: RegenerationCounts = { processed: 0, skipped: 0, failed: 0 };
  const atOnce = rebuildsAtOnce();
  let cursor: string | undefined;

  for (;;) {
    const batch = await prisma.asset.findMany({
      // Only images have renditions. A video or a document is not a failure
      // here, and counting it as a skip would drown the count that matters.
      where: { uploadPolicyId: policyId, kind: "IMAGE" },
      orderBy: { id: "asc" },
      take: BATCH_SIZE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (batch.length === 0) break;
    cursor = batch[batch.length - 1]!.id;

    const rebuild = async (asset: Asset): Promise<void> => {
      const existing = (asset.variants ?? {}) as unknown as Record<string, ImageVariant>;
      if (
        variantsMatch(existing, policy.renditionSet, {
          width: asset.width,
          height: asset.height,
        })
      ) {
        counts.skipped += 1;
        return;
      }

      try {
        // Once more where it moved to, if a migration moved it meanwhile.
        let current: Asset = asset;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const driver = storage ?? storageForTarget(current.storageTarget);
          const original = await readObjectBytes(driver, current.storageKey);
          const focal = focalPointOf(current);
          const processed = await processImage(
            {
              body: original,
              contentType: current.mimeType,
              renditions: policy.renditionSet,
              // The original is ALREADY stored — this pass rebuilds the derived
              // renditions and nothing else (#751). Without this the pipeline
              // re-hashes the body and `put`s it back: content-addressing means
              // the bytes land where they already were, so nothing breaks and
              // nothing says anything, and a library-wide pass pays a full
              // re-hash and a full upload per asset for an object it does not
              // change.
              stored: { storageKey: current.storageKey, checksum: current.checksum },
              scope: scopeOf(current),
              // The asset's OWN hotspot (M60 T60.8). A regeneration that dropped
              // it would re-derive every cropping rendition anchored at the
              // centre — silently undoing an editor's decision on a pass whose
              // whole purpose is to make renditions match the policy.
              ...(focal ? { focal } : {}),
            },
            driver,
          );

          // Remove the objects for renditions the policy no longer declares, so
          // "loses removed ones" is true of storage and not only of the row.
          // And a rendition re-encoded keeps its name under another extension: the old object goes too.
          const removed = Object.entries(
            (current.variants ?? {}) as unknown as Record<string, ImageVariant>,
          ).filter(
            ([name, variant]) =>
              !(name in processed.variants) || processed.variants[name]!.key !== variant.key,
          );
          // Before a key named its organisation and policy, twins of one picture shared
          // the object of each size: one that another still names stays.
          const shared = removed.length > 0 ? await variantKeysOfTwins(current) : new Set<string>();
          for (const [, variant] of removed) {
            if (!shared.has(variant.key)) await driver.delete(variant.key);
          }

          // Only where the asset still is (#158 C): a migration that moved it while
          // this pass re-encoded would otherwise be handed renditions it never received.
          const landed = await prisma.asset.updateMany({
            where: { id: current.id, storageTarget: current.storageTarget },
            data: { variants: processed.variants as unknown as Prisma.InputJsonValue },
          });
          if (landed.count === 1) {
            // The pages that show it hold the addresses of the old cuts, whose
            // version is not today's, and a size the policy dropped is gone.
            await bustKernelInput("asset", current.id);
            break;
          }
          const moved = await prisma.asset.findUnique({ where: { id: current.id } });
          if (!moved || attempt === 1)
            throw new Error("the asset moved while its renditions were rebuilt");
          current = moved;
        }
        counts.processed += 1;
      } catch (error) {
        // An asset whose original has gone is skipped and REPORTED, never
        // fatal: one missing object must not stop the other four thousand.
        counts.failed += 1;
        logger?.warn(
          { assetId: asset.id, err: error },
          "rendition regeneration failed for one asset",
        );
      }
    };
    for (let start = 0; start < batch.length; start += atOnce) {
      await Promise.all(batch.slice(start, start + atOnce).map(rebuild));
    }
  }

  return counts;
}

/** Run the pass and tell the operator how it went (AC4). */
export async function runRegenerationJob(
  data: RegenerationJobData,
  /** Passed straight through; omitted in production. See the pass above. */
  storage?: MediaStorage,
  logger?: FastifyBaseLogger,
  /** An attempt before this one stopped half way: what it made is not among this one's counts. */
  { resumed = false }: { resumed?: boolean } = {},
): Promise<RegenerationCounts> {
  const row = await findUploadPolicyById(data.policyId);
  if (!row) throw new NotFoundError({ messageKey: "upload_policy.not_found" });

  const counts = await regeneratePolicyRenditions(data.policyId, storage, logger);
  if (!row.isPrivate && (counts.processed > 0 || resumed)) {
    await prisma.$transaction((tx) => emit(tx, ASSETS_REBUILT, { policyKey: row.key }));
  }
  await notify("media.regeneration_completed", {
    policyKey: row.key,
    policyName: row.name,
    // The render context is a string map; the counts are what the operator
    // reads, so they are formatted here rather than in every template.
    processed: String(counts.processed),
    skipped: String(counts.skipped),
    failed: String(counts.failed),
  });
  return counts;
}
