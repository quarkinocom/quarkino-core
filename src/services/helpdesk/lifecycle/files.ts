import type { Prisma } from "../../../generated/prisma/client.js";
import { storageForTarget } from "../../../lib/storage/s3-storage.js";
import { logger } from "../../../lib/logger.js";
import {
  bytesSharedOutside,
  deleteAssetRows,
  helpdeskFilesOfOrganization,
} from "../../../repositories/helpdesk/lifecycle.repository.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../audit/audit.service.js";
import { ROOT_ORGANIZATION_ID } from "../../organization/constants.js";
import { AppError } from "../../../utils/app-error.js";
import type { ImageVariant } from "../../media/image-pipeline.js";
import {
  deleteMedia,
  sameLocationNames,
  type MediaDeleteCause,
} from "../../media/media.service.js";

/**
 * A conversation's files, when what holds them goes (#182 C12, D-011 §4.8).
 *
 * A message's file is an asset filed under the message by an `Attachment` row,
 * polymorphic and with no foreign key: a conversation's cascade takes the
 * message and never the row, the asset or its stored object, and the orphan
 * report would count such an asset as referenced for ever. So a purge and an
 * erasure take the rows in their own transaction, and then remove each asset
 * here, through the media layer's own delete: the row, then its stored
 * objects, unless another asset holds the same bytes, with the audit entry
 * every deletion leaves.
 */

/**
 * Remove these assets once the rows that filed them are gone. One still in use
 * elsewhere (the media layer refuses it) is kept; one already gone is skipped.
 * Never throws: the purge or the erasure that called it has committed, and an
 * object left behind is a cost, not a person's data still named.
 *
 * `cause` is the caller's (a redaction, a purge, an erasure), never an
 * operator's: the media layer's audit entry for each asset then describes the
 * file by its type and size and does not name it.
 */
export async function removeHelpdeskFiles(
  assetIds: readonly string[],
  reason: string,
  cause: Exclude<MediaDeleteCause, "operator" | "owner">,
): Promise<{ removed: number; kept: number }> {
  let removed = 0;
  let kept = 0;
  for (const id of assetIds) {
    try {
      await deleteMedia(id, undefined, { reason, cause });
      removed += 1;
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 404) continue;
      kept += 1;
      if (!(error instanceof AppError && error.statusCode === 409)) {
        logger.warn({ err: error, assetId: id, reason }, "helpdesk: a file could not be removed");
      }
    }
  }
  return { removed, kept };
}

/**
 * An organisation's helpdesk files, inside the transaction that deletes it
 * (`organizationDeleteSteps`). The asset rows would cascade with the
 * organisation and leave their stored objects with nothing naming them, so the
 * rows are deleted here and the objects with them.
 *
 * The objects go before the transaction commits, because the step has nothing
 * after it: as the deferred erasure's discharge does with a document's pages,
 * a file cannot be rolled back. If the delete is rolled back afterwards, the
 * organisation is still suspended, so nobody reads the missing files, and the
 * next delete takes the rows again. Bytes another asset holds (outside this
 * organisation's helpdesk files) are kept.
 */
export async function removeFilesOfOrganization(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<number> {
  const files = await helpdeskFilesOfOrganization(tx, organizationId);
  if (files.length === 0) return 0;
  const ids = files.map((file) => file.id);
  const unshared = [];
  for (const file of files) {
    const locations = sameLocationNames(file.storageTarget);
    if ((await bytesSharedOutside(tx, file, ids, locations)) === 0) unshared.push(file);
  }
  const count = await deleteAssetRows(tx, ids);
  // One object per stored key: two of these assets may hold the same bytes.
  const byLocation = new Map<string | null, Set<string>>();
  for (const file of unshared) {
    const keys = byLocation.get(file.storageTarget) ?? new Set<string>();
    keys.add(file.storageKey);
    const variants = (file.variants ?? {}) as unknown as Record<string, ImageVariant>;
    for (const variant of Object.values(variants)) keys.add(variant.key);
    byLocation.set(file.storageTarget, keys);
  }
  for (const [target, keys] of byLocation) {
    const storage = storageForTarget(target);
    for (const key of keys) await storage.delete(key);
  }
  // One entry per file, as every other deletion of one leaves (#331), and without
  // its name for the same reason. In the instance's log: the organisation is going.
  for (const file of files) {
    await recordAudit({
      action: AuditAction.MediaDeleted,
      targetType: AuditTargetType.Asset,
      targetId: file.id,
      organizationId: ROOT_ORGANIZATION_ID,
      metadata: {
        cause: "erasure" satisfies MediaDeleteCause,
        reason: "helpdesk: the organisation was deleted",
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      },
    });
  }
  return count;
}
