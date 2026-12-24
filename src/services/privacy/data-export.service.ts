import { firstNameOf } from "../user/addressee.js";
import { contactAddressOf } from "../notifications/contact-address.js";
import type { FastifyBaseLogger } from "fastify";
import { prisma } from "../../database/prisma.js";
import { dataExportQueue } from "../../lib/queue/queues.js";
import { privateLocation, storageForTarget } from "../../lib/storage/s3-storage.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../utils/crypto.js";
import { ConflictError, RateLimitedError, UnauthorizedError } from "../../utils/app-error.js";
import { isExpired } from "../authz/grant-expiry.js";
import { buildExportBundle } from "./export-bundle.js";
import { DATA_EXPORT_DAILY_LIMIT } from "../../config/constants.js";
import { getDataExportTtlHours } from "../settings/security-settings.js";
import { getStorefrontUrl } from "../settings/storefront-url.js";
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
    data: {
      userId: params.userId,
      requestedIp: params.ipAddress ?? null,
      // One person's whole account: where private files go, recorded so the
      // build, the download and every sweep look in one place (#158).
      storageTarget: privateLocation(),
    },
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

/** Where an export's file is stored: one key per request, so it can always be found again. */
function exportObjectKey(requestId: string): string {
  return `data-exports/${requestId}.json`;
}

/** A build that finished after the sweep had given up on it (F-258). */
class AbandonedExportError extends Error {
  constructor() {
    super("the export was abandoned before it finished");
  }
}

/** Delete an object, reporting rather than throwing: a cleanup must not mask the failure it follows. */
async function removeQuietly(
  storage: MediaStorage,
  key: string,
  logger: FastifyBaseLogger | undefined,
  requestId: string,
): Promise<boolean> {
  try {
    await storage.delete(key);
    return true;
  } catch (err) {
    logger?.error({ err, requestId }, "could not remove a failed data export's file");
    return false;
  }
}

/**
 * How long a request may stay queued or building before the sweep calls it
 * failed (F-258). A build reads a dozen tables for one account and takes
 * seconds; an hour is a worker that died, a job that was lost, or a queue that
 * was emptied.
 */
export const DATA_EXPORT_STALE_MS = 60 * 60 * 1000;

/**
 * Build one export and store it.
 *
 * Exported for direct testing with an in-memory storage — a `MediaStorage` is
 * an interface precisely so a job like this never needs a bucket to be
 * exercised.
 */
export async function runDataExport(
  requestId: string,
  /** A test's fake; otherwise the location the request recorded (#158). */
  injected?: MediaStorage,
  logger?: FastifyBaseLogger,
  /** The site the link opens on; the storefront's address when not given (F-259). */
  siteUrl?: string,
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
  const storage = injected ?? storageForTarget(request.storageTarget);

  // Known before anything is written, so a failure after the write knows what
  // to remove (F-071).
  const objectKey = exportObjectKey(request.id);
  let stored = false;
  try {
    const bundle = await buildExportBundle(request.userId);
    const body = Buffer.from(JSON.stringify(bundle, null, 2), "utf8");

    const rawToken = generateOpaqueToken();
    stored = true; // from here on an object may exist, even if `put` throws midway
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
    // Only while the claim is still ours: the sweep gives up on a build that
    // ran too long (F-258), and a build that finishes after that must not
    // bring a FAILED row back to READY. Thrown, so the object is removed below.
    const finished = await prisma.dataExportRequest.updateMany({
      where: { id: request.id, status: "BUILDING" },
      data: {
        status: "READY",
        objectKey,
        sizeBytes: body.byteLength,
        tokenHash: hashOpaqueToken(rawToken),
        expiresAt,
        completedAt: new Date(),
      },
    });
    if (finished.count === 0) throw new AbandonedExportError();

    // The address the account uses NOW. A pending email change must not divert
    // it — that is exactly the state a takeover leaves behind, and the notice
    // is one of the things that would expose it.
    const subject = await prisma.user.findUniqueOrThrow({
      where: { id: request.userId },
      select: { email: true, phone: true, firstName: true, lastName: true },
    });
    await notify(
      "account.data_export_ready",
      {
        firstName: firstNameOf(subject),
        // 🔒 A page of the SITE, not the API route behind it (F-259). The API
        // answers only to a bearer of a fifteen-minute access token, which a
        // mail client opening the link does not carry: the person met a 401.
        // The page signs them in (or refreshes their session) and collects the
        // copy through `GET /me/data-export/:token/download` itself.
        downloadUrl: `${siteUrl ?? (await getStorefrontUrl())}/account/data-export/${rawToken}`,
        expiresAt: expiresAt.toISOString(),
      },
      { user: contactAddressOf(subject), dedupeKey: `data-export-${request.id}` },
    );
  } catch (error) {
    // 🔒 The file goes with the failure (F-071). A failure after the object
    // was stored — the row's update, the notice — used to leave one person's
    // whole account in the bucket, pointed at by a FAILED row the expiry sweep
    // never reads. Removed now where it can be; where it cannot, the key stays
    // on the row and `sweepAbandonedExports` tries again.
    const removed = stored ? await removeQuietly(storage, objectKey, logger, request.id) : true;
    // A recorded failure, because "pending forever" is indistinguishable from a
    // job that died and leaves somebody watching a spinner for a legal request.
    // A READY row whose notice failed is failed too: the link exists only in
    // that notice, so the copy could never be collected, and a retry finds no
    // PENDING row to build. Not over a row the sweep already gave up on.
    await prisma.dataExportRequest.updateMany({
      where: { id: request.id, status: { in: ["BUILDING", "READY"] } },
      data: {
        status: "FAILED",
        error: failureReason(error),
        completedAt: new Date(),
        objectKey: removed ? null : objectKey,
        tokenHash: null,
        expiresAt: null,
      },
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
  return removeStoredExports(userId, await storedExportKeys(userId), storage, logger);
}

/**
 * The keys of a person's stored exports, read BEFORE an erasure deletes the rows
 * that name them (F-172): the files are removed only once the erasure has gone
 * through, and by then nothing else remembers where they are.
 */
export async function storedExportKeys(userId: string): Promise<StoredExport[]> {
  const rows = await prisma.dataExportRequest.findMany({
    where: { userId, objectKey: { not: null } },
    select: { objectKey: true, storageTarget: true },
  });
  return rows.map((row) => ({ objectKey: row.objectKey!, storageTarget: row.storageTarget }));
}

/** A stored export's key and the location it is in (#158). */
export interface StoredExport {
  objectKey: string;
  storageTarget: string | null;
}

/** Remove those files, best-effort and bounded, as `purgeStoredExports` says. */
export async function removeStoredExports(
  userId: string,
  keys: readonly StoredExport[],
  storage?: MediaStorage,
  logger?: FastifyBaseLogger,
): Promise<number> {
  // Resolved only when there is something to remove: an erasure for somebody
  // who never asked for an export must not need a bucket to exist.
  if (keys.length === 0) return 0;
  let removed = 0;
  for (const key of keys) {
    try {
      const store = storage ?? storageForTarget(key.storageTarget);
      await withinBudget(store.delete(key.objectKey));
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
  if (!request || request.userId !== userId) {
    throw new NotFoundError({ messageKey: "account.export_not_found" });
  }
  // A spent link stays spent after the sweep has removed the file (F-288), so
  // this is asked before the object is.
  if (!request.objectKey && !request.collectedAt) {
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
  const objectKey = request.objectKey;
  if (!objectKey) throw new NotFoundError({ messageKey: "account.export_not_found" });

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

  const object = await (storage ?? storageForTarget(request.storageTarget)).getObject(objectKey);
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
    select: { id: true, objectKey: true, collectedAt: true, storageTarget: true },
  });
  if (due.length === 0) return { swept: 0 };

  let swept = 0;
  for (const row of due) {
    try {
      if (row.objectKey) {
        await (storage ?? storageForTarget(row.storageTarget)).delete(row.objectKey);
      }
    } catch (error) {
      // Leave the row READY so the next run tries again: marking it expired
      // while the object survived would lose the only pointer to the file.
      logger?.error({ err: error, requestId: row.id }, "could not sweep a stored data export");
      continue;
    }
    await prisma.dataExportRequest.update({
      where: { id: row.id },
      // A copy that WAS collected is not told as one nobody collected, and it
      // keeps its token (F-288): the link is spent, and the second click is a 410
      // "already collected" rather than a 404 as if it never existed.
      data: row.collectedAt
        ? { status: "EXPIRED", objectKey: null }
        : {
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

/**
 * End what will never finish, and remove what a failure left behind.
 *
 * - 🔒 **A request stuck in `PENDING` or `BUILDING`** past
 *   `DATA_EXPORT_STALE_MS` is marked FAILED (F-258). The request refuses a new
 *   one while one is unfinished, so a lost job used to stop the person asking
 *   for their own data for ever. Its file, if the build got that far, is
 *   removed by its key.
 * - 🔒 **A FAILED request that still names a file** — one whose removal failed
 *   when the build did (F-071) — has the file removed, and the row stops
 *   naming it.
 *
 * Idempotent, so overlapping runs are safe.
 */
export async function sweepAbandonedExports(
  storage?: MediaStorage,
  logger?: FastifyBaseLogger,
  now: Date = new Date(),
): Promise<{ failed: number; removed: number }> {
  const stale = await prisma.dataExportRequest.findMany({
    where: {
      status: { in: ["PENDING", "BUILDING"] },
      createdAt: { lte: new Date(now.getTime() - DATA_EXPORT_STALE_MS) },
    },
    select: { id: true },
  });
  // The row is CLAIMED before its file is touched. Deleted first, a build that
  // finished between the delete and the update kept its READY row and mailed a
  // link to a file that was gone. Claimed, such a build finds the row FAILED
  // and removes its own file; a stale row names the key its build may have
  // written, and the pass below removes it.
  let failed = 0;
  for (const row of stale) {
    const marked = await prisma.dataExportRequest.updateMany({
      where: { id: row.id, status: { in: ["PENDING", "BUILDING"] } },
      data: {
        status: "FAILED",
        error: "The export did not finish in time.",
        completedAt: now,
        objectKey: exportObjectKey(row.id),
      },
    });
    failed += marked.count;
  }

  const leftovers = await prisma.dataExportRequest.findMany({
    where: { status: "FAILED", objectKey: { not: null } },
    select: { id: true, objectKey: true, storageTarget: true },
  });
  if (leftovers.length === 0) return { failed, removed: 0 };
  let removed = 0;
  for (const row of leftovers) {
    const store = storage ?? storageForTarget(row.storageTarget);
    if (!(await removeQuietly(store, row.objectKey!, logger, row.id))) continue;
    await prisma.dataExportRequest.update({ where: { id: row.id }, data: { objectKey: null } });
    removed += 1;
  }
  return { failed, removed };
}
