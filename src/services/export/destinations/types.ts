import type { Readable } from "node:stream";
import type { ExportDestinationKind } from "../../../generated/prisma/enums.js";

/**
 * The delivery driver contract (M57 T57.10, D57.9).
 *
 * ## One driver today, and the interface is what makes the second cheap
 *
 * S3-compatible object storage is implemented. **SFTP is the declared second
 * driver and is deliberately NOT implemented here** — it needs a dependency
 * this project does not have, and adding one to a milestone whose largest risk
 * is already this task is how a schedule slips. It is named in this comment and
 * in `ExportDestinationKind` so the shape it will take is decided now, while
 * the reasoning is fresh, rather than discovered by whoever adds it.
 *
 * What the interface fixes for that second driver:
 *
 * - It receives a **stream**, never a buffer. A nightly export of a large
 *   catalogue must not be held in memory to be sent, which is the same
 *   constraint `build-file.ts` already works under.
 * - It receives the destination **already resolved** — credentials decrypted,
 *   endpoint validated — so no driver decrypts, and no driver decides whether
 *   an endpoint is allowed. Both of those are single decisions and they live
 *   one layer up.
 * - It returns what actually left: the key and the byte count. A driver that
 *   returned nothing would make "delivered" a claim rather than a measurement.
 */

/** A destination with its credentials decrypted, as a driver receives it. */
export interface ResolvedDestination {
  id: string;
  kind: ExportDestinationKind;
  label: string;
  endpoint: string;
  region: string;
  bucket: string;
  pathPrefix: string;
  credentials: DestinationCredentials;
}

/** What an S3-compatible destination needs. A second driver widens this union. */
export interface DestinationCredentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface DeliveryRequest {
  /** The object key, already prefixed with the destination's `pathPrefix`. */
  key: string;
  body: Readable;
  contentType: string;
  /** Known from the job row; some drivers need it up front. */
  contentLength?: number;
}

export interface DeliveryResult {
  objectKey: string;
  bytes: number;
}

export interface DestinationDriver {
  kind: ExportDestinationKind;
  deliver(destination: ResolvedDestination, request: DeliveryRequest): Promise<DeliveryResult>;
}

/**
 * The key one delivery writes to.
 *
 * Dated and named after the schedule, so a bucket holding a year of nightly
 * files sorts and prunes without anybody parsing a name. The run id is in it
 * because two firings of the same schedule on the same day — a backfill, a
 * manual re-run — must not overwrite each other: a delivery that silently
 * replaced yesterday's file would destroy the evidence of what was sent.
 */
export function deliveryKey(input: {
  pathPrefix: string;
  scheduleName: string;
  runId: string;
  dueAt: Date;
  extension: string;
}): string {
  const day = input.dueAt.toISOString().slice(0, 10);
  const slug =
    input.scheduleName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "export";
  const prefix = input.pathPrefix.replace(/^\/+|\/+$/g, "");
  const name = `${day}-${slug}-${input.runId}.${input.extension}`;
  return prefix ? `${prefix}/${name}` : name;
}
