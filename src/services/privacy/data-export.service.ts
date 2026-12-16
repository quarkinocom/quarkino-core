import { contactAddressOf } from "../notifications/contact-address.js";
import type { FastifyBaseLogger } from "fastify";
import { prisma } from "../../database/prisma.js";
import { dataExportQueue } from "../../lib/queue/queues.js";
import { getMediaStorage } from "../../lib/storage/s3-storage.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../utils/crypto.js";
import { ConflictError, RateLimitedError, UnauthorizedError } from "../../utils/app-error.js";
import { isExpired } from "../authz/grant-expiry.js";
import { buildExportBundle } from "./export-bundle.js";
import { DATA_EXPORT_DAILY_LIMIT } from "../../config/constants.js";
import { getDataExportTtlHours } from "../settings/security-settings.js";
import { notify } from "../notifications/notify.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { GoneError, NotFoundError } from "../../utils/app-error.js";

/**
 * Asking for your own data, and the job that answers (#547, T547.3a).
 *
 * ## Why it is a job and not a response
 *
 * A full export reads a dozen tables and, for a busy account, produces a file
 * nobody wants to hold open a request for. It is also the single most valuable
 * thing an attacker with a stolen session could ask for. Both facts point the
 * same way: queue it, throttle it per ACCOUNT, and deliver it somewhere that
 * takes a second proof of identity.
 *
 * ## Two ceilings, and they count different things
 *
 * One request at a time, and a small number per day. The first stops two jobs
 * building the same bundle; the second stops a compromised session from being
 * used to scrape an account repeatedly. Neither is the app-wide limiter, which
 * counts per address and cannot tell one signed-in person from another behind
 * the same office router.
 *
 * A second request while one is pending is **refused**, not queued behind it and
 * not superseding it. Superseding would let a double-click cancel the export
 * somebody is waiting for.
 *
 * ## The job payload is an id and nothing else
 *
 * Whatever the bundle contains, it must not end up in a queue payload, a log
 * line or an error message. The worker reads the row and builds; the failure it
 * records is a short reason it wrote itself, never a database error verbatim.
 */

export interface DataExportJobData {
  requestId: string;
}

/** The four states a request can be reported in, in the order it moves through them. */
export const DATA_EXPORT_STATES = ["PENDING", "READY", "FAILED", "EXPIRED"] as const;

export interface DataExportStatusView {
  id: string;
  status: (typeof DATA_EXPORT_STATES)[number];
  requestedAt: string;
  completedAt: string | null;
  expiresAt: string | null;
  sizeBytes: number | null;
  error: string | null;
}

function toView(row: {
  id: string;
  status: string;
  createdAt: Date;
  completedAt: Date | null;
  expiresAt: Date | null;
  sizeBytes: number | null;
  error: string | null;
}): DataExportStatusView {
  return {
    id: row.id,
    // Expiry is applied at READ time as well as by the sweep, so a lapsed
    // request stops looking collectable the moment it lapses (#150's rule).
    status:
      row.status === "READY" && row.expiresAt && isExpired(row.expiresAt)
        ? "EXPIRED"
        : // `BUILDING` is an internal claim state and is reported as `PENDING`,
          // which is what it is to the person waiting (#1081). The exposed enum
          // is unchanged, so this repair is not an API change at all.
          row.status === "BUILDING"
          ? "PENDING"
          : (row.status as DataExportStatusView["status"]),
    requestedAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    sizeBytes: row.sizeBytes,
    error: row.error,
  };
}

/** The caller's most recent request, or null. Never anybody else's. */
export async function latestExportRequest(userId: string): Promise<DataExportStatusView | null> {
  const row = await prisma.dataExportRequest.findFirst({
    where: { userId },
    orderBy: { createdAt: "desc" },
  });
  return row ? toView(row) : null;
}

export interface RequestExportParams {
  userId: string;
  ipAddress?: string;
}

export async function requestDataExport(
  params: RequestExportParams,
): Promise<DataExportStatusView> {
  const user = await prisma.user.findUnique({ where: { id: params.userId } });
  if (!user || user.deletedAt) throw new UnauthorizedError({ messageKey: "auth.user_gone" });

  // Both unfinished states, not just the queued one: a request being built is
  // exactly as much "already pending" to the person asking (#1081), and naming
  // only `PENDING` here would let a second request past while the first was mid
  // build — which is the duplicate this rule exists to refuse.
  const pending = await prisma.dataExportRequest.findFirst({
    where: { userId: params.userId, status: { in: ["PENDING", "BUILDING"] } },
  });
  if (pending) {
    throw new ConflictError({ messageKey: "account.export_already_pending" });
  }

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const recent = await prisma.dataExportRequest.count({
    where: { userId: params.userId, createdAt: { gte: since } },
  });
  if (recent >= DATA_EXPORT_DAILY_LIMIT) {
    throw new RateLimitedError({ messageKey: "account.export_rate_limited" });
  }

  const request = await prisma.dataExportRequest.create({
    data: { userId: params.userId, requestedIp: params.ipAddress ?? null },
  });

  // An id, and nothing else. The worker reads the row.
  await dataExportQueue.add("build", { requestId: request.id } satisfies DataExportJobData, {
    jobId: request.id,
  });

  return toView(request);
}

/** A short, self-written reason. Never a driver's message, which can quote a row. */
function failureReason(error: unknown): string {
  const name = error instanceof Error ? error.constructor.name : "UnknownError";
  return `The export could not be built (${name}).`;
}

/**
 * Build one export and store it.
 *
 * Exported for direct testing with an in-memory storage — a `MediaStorage` is
 * an interface precisely so a job like this never needs a bucket to be
 * exercised.
 */
export async function runDataExport(
  requestId: string,
  storage: MediaStorage = getMediaStorage(),
  logger?: FastifyBaseLogger,
  baseUrl = "",
): Promise<void> {
  // 🔴 The build is CLAIMED, not checked (#1081). `status !== "PENDING"` was a
  // read, so two workers handed the same job both passed it and both built the
  // export — and the second's `objectKey` overwrote the first's, leaving an
  // orphaned object in storage containing one person's complete personal data,
  // referenced by nothing and swept by nothing.
  //
  // `runDocumentRender` in `invoice/render.service.ts` is the reference: claim
  // the row into its running state, and let a caller that claimed nothing return.
  const claimed = await prisma.dataExportRequest.updateMany({
    where: { id: requestId, status: "PENDING" },
    data: { status: "BUILDING" },
  });
  if (claimed.count === 0) return; // already built, being built, or gone
  const request = await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: requestId } });

  try {
    const bundle = await buildExportBundle(request.userId);
    const body = Buffer.from(JSON.stringify(bundle, null, 2), "utf8");

    const rawToken = generateOpaqueToken();
    const objectKey = `data-exports/${request.id}.json`;
    await storage.put({
      body,
      contentType: "application/json",
      key: objectKey,
      // Never cached: this object is one person's whole account, and a cache is
      // one more copy in one more place.
      cacheControl: "no-store",
    });

    const ttlHours = await getDataExportTtlHours();
    const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
    await prisma.dataExportRequest.update({
      where: { id: request.id },
      data: {
        status: "READY",
        objectKey,
        sizeBytes: body.byteLength,
        tokenHash: hashOpaqueToken(rawToken),
        expiresAt,
        completedAt: new Date(),
      },
    });

    // The address the account uses NOW. A pending email change must not divert
    // it — that is exactly the state a takeover leaves behind, and the notice
    // is one of the things that would expose it.
    const subject = await prisma.user.findUniqueOrThrow({
      where: { id: request.userId },
      select: { email: true, phone: true, firstName: true },
    });
    await notify(
      "account.data_export_ready",
      {
        firstName: subject.firstName ?? "there",
        downloadUrl: `${baseUrl}/me/data-export/${rawToken}/download`,
        expiresAt: expiresAt.toISOString(),
      },
      { user: contactAddressOf(subject), dedupeKey: `data-export-${request.id}` },
    );
  } catch (error) {
    // A recorded failure, because "pending forever" is indistinguishable from a
    // job that died and leaves somebody watching a spinner for a legal request.
    await prisma.dataExportRequest.update({
      where: { id: request.id },
      data: { status: "FAILED", error: failureReason(error), completedAt: new Date() },
    });
    // The error object goes to the operator's log, never the bundle.
    logger?.error({ err: error, requestId: request.id }, "data export failed");
    throw error;
  }
}

/**
 * Remove the stored files behind a person's export requests.
 *
 * Called by the erasure, BEFORE it deletes the rows and OUTSIDE its
 * transaction: object storage is a network call and holding a database
 * transaction open across one is how a lock outlives its usefulness. Deleting
 * the rows without this would leave one person's entire account sitting in a
 * bucket that nothing points at any more — the worst possible shape for
 * leftover data, because nothing remains to find it by.
 *
 * Best-effort by design. A storage outage must not stop an erasure, so a
 * failure is logged and the row deletion proceeds; the sweep will find the
 * object again by its key pattern.
 */
export async function purgeStoredExports(
  userId: string,
  storage?: MediaStorage,
  logger?: FastifyBaseLogger,
): Promise<number> {
  const rows = await prisma.dataExportRequest.findMany({
    where: { userId, objectKey: { not: null } },
    select: { objectKey: true },
  });
  // Resolved only when there is something to remove: an erasure for somebody
  // who never asked for an export must not need a bucket to exist.
  if (rows.length === 0) return 0;
  const store = storage ?? getMediaStorage();
  let removed = 0;
  for (const row of rows) {
    try {
      await withinBudget(store.delete(row.objectKey!));
      removed += 1;
    } catch (error) {
      logger?.error({ err: error, userId }, "could not remove a stored data export");
    }
  }
  return removed;
}

/**
 * How long one storage call may hold up an erasure before it is given up on.
 *
 * "Best effort" that blocks for the SDK's full retry budget is not best effort:
 * an erasure with a few stored exports behind an unreachable bucket would take
 * longer than the request that asked for it, and appear to fail. A bounded wait
 * turns a storage outage into a logged miss the sweep picks up later, which is
 * what best effort was supposed to mean.
 */
const STORAGE_CALL_BUDGET_MS = 2_000;

function withinBudget<T>(work: Promise<T>, ms = STORAGE_CALL_BUDGET_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("storage call exceeded its budget")), ms);
    work.then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

export interface CollectedExport {
  body: NodeJS.ReadableStream;
  filename: string;
  sizeBytes: number | null;
}

/**
 * Redeem a collection link, once (#547 T547.3b).
 *
 * Three things have to be true and each is checked separately, because each
 * failure means something different:
 *
 * - the token names a request, and that request belongs to the SIGNED-IN
 *   caller. Possession of the URL is not enough, which is the warning the
 *   research is explicit about: a signed link that works without a session is a
 *   link that works for whoever finds it in a forwarded email;
 * - it has not lapsed;
 * - it has not already been spent.
 *
 * A re-presented link is recorded rather than merely refused. Somebody trying a
 * spent link twice is either a double-click or an attacker with the mail, and an
 * investigator should be able to tell those apart afterwards.
 */
export async function collectDataExport(
  rawToken: string,
  userId: string,
  meta: { ipAddress?: string },
  storage?: MediaStorage,
): Promise<CollectedExport> {
  const request = await prisma.dataExportRequest.findUnique({
    where: { tokenHash: hashOpaqueToken(rawToken) },
  });
  // A token belonging to somebody else answers exactly as an unknown one does:
  // the link is not an oracle for whose export exists.
  if (!request || request.userId !== userId || !request.objectKey) {
    throw new NotFoundError({ messageKey: "account.export_not_found" });
  }

  if (request.collectedAt) {
    await recordAudit({
      actorId: userId,
      action: AuditAction.DataExportReplayed,
      targetType: AuditTargetType.User,
      targetId: userId,
      metadata: { requestId: request.id, ipAddress: meta.ipAddress ?? null },
    });
    throw new GoneError({ messageKey: "account.export_already_collected" });
  }
  if (request.status !== "READY" || (request.expiresAt && isExpired(request.expiresAt))) {
    throw new GoneError({ messageKey: "account.export_expired" });
  }

  // Spent BEFORE the bytes go out. A stream that fails mid-flight is a link the
  // person asks us to reissue; a link left spendable is one somebody else can
  // use while they are reading the email.
  //
  // 🔴 And spent by a WRITE that can refuse (#1081). The `collectedAt` check
  // above is a read, so two requests arriving together both saw `null` and both
  // downloaded the bundle — "download once" is the property this feature is sold
  // on, and it was a property of the timing. The claim is the same statement
  // with its precondition moved into the `WHERE`, and it now happens before the
  // object is fetched as well: a loser should not pull one person's entire
  // account out of storage in order to be told it may not have it.
  const claimed = await prisma.dataExportRequest.updateMany({
    where: { id: request.id, collectedAt: null },
    data: { collectedAt: new Date() },
  });
  if (claimed.count === 0) {
    // Somebody else spent it between the read above and here. The same answer,
    // and the same audit row, a sequential replay gets — because that is what it
    // is.
    await recordAudit({
      actorId: userId,
      action: AuditAction.DataExportReplayed,
      targetType: AuditTargetType.User,
      targetId: userId,
      metadata: { requestId: request.id, ipAddress: meta.ipAddress ?? null },
    });
    throw new GoneError({ messageKey: "account.export_already_collected" });
  }

  const object = await (storage ?? getMediaStorage()).getObject(request.objectKey);
  await recordAudit({
    actorId: userId,
    action: AuditAction.DataExportCollected,
    targetType: AuditTargetType.User,
    targetId: userId,
    metadata: { requestId: request.id, ipAddress: meta.ipAddress ?? null },
  });

  return {
    body: object.body,
    filename: `data-export-${request.id}.json`,
    sizeBytes: request.sizeBytes,
  };
}

/**
 * Remove every export whose window has closed — the object as well as the row's
 * claim on it (#547 T547.3b).
 *
 * The read-time check in `toView` already stops a lapsed export looking
 * collectable, so this is housekeeping rather than enforcement: what it
 * actually buys is that the FILE stops existing. An expired row with a live
 * object would be one person's whole account sitting in a bucket, protected by
 * nothing but a date nobody is checking.
 *
 * Idempotent, so overlapping runs are safe.
 */
export async function sweepExpiredExports(
  storage?: MediaStorage,
  logger?: FastifyBaseLogger,
): Promise<{ swept: number }> {
  const due = await prisma.dataExportRequest.findMany({
    where: { status: "READY", expiresAt: { lte: new Date() } },
    select: { id: true, objectKey: true },
  });
  if (due.length === 0) return { swept: 0 };

  const store = storage ?? getMediaStorage();
  let swept = 0;
  for (const row of due) {
    try {
      if (row.objectKey) await store.delete(row.objectKey);
    } catch (error) {
      // Leave the row READY so the next run tries again: marking it expired
      // while the object survived would lose the only pointer to the file.
      logger?.error({ err: error, requestId: row.id }, "could not sweep a stored data export");
      continue;
    }
    await prisma.dataExportRequest.update({
      where: { id: row.id },
      data: {
        status: "EXPIRED",
        objectKey: null,
        tokenHash: null,
        error: "The export was not collected before it expired.",
      },
    });
    swept += 1;
  }
  return { swept };
}
