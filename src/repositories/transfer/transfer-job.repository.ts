import { prisma } from "../../database/prisma.js";
import type { Prisma, TransferJob } from "../../generated/prisma/client.js";
import { whereForOrg, type OrgScope } from "../../services/authz/scope.js";
import { privateLocation } from "../../lib/storage/s3-storage.js";

/**
 * Persistence for the transfer job (M42 T42.1a) — one table, both directions.
 *
 * Two things here are not plain CRUD and are the reason this file has prose:
 * {@link markTransferRunning} and {@link consumeTransferToken} are both
 * conditional updates, because both are races that a read-then-write would
 * lose.
 */

/**
 * A new job, with the location its file will be written to (#158).
 *
 * Decided at creation and recorded, so the build, the download and the purge
 * all look in one place even if the private location moves in between. A
 * generated export is a copy of somebody's data, so it goes where private
 * files go.
 */
export function createTransferJob(data: Prisma.TransferJobUncheckedCreateInput) {
  return prisma.transferJob.create({ data: { storageTarget: privateLocation(), ...data } });
}

export function findTransferJobById(id: string) {
  return prisma.transferJob.findUnique({ where: { id } });
}

/**
 * The requester's own jobs, newest first — the shape the index serves.
 *
 * It takes the SCOPE INPUTS rather than a ready-made `where`, and that is
 * deliberate: a repository handed a fragment is trusting its caller to have
 * built it, which is the "a parameter is not a control" defect M33 T33.3c added
 * a second rule to catch. The narrowing is applied HERE, through the shared
 * `whereForOrg`, so it cannot be forgotten at one of the call sites.
 *
 * Two narrowings, both required. `requestedById` is the stronger one — a job is
 * the record of what ONE operator took out of the system, and reading somebody
 * else's export history is its own disclosure. The organisation narrowing rides
 * along anyway, so a cross-organisation grant behaves here exactly as it does
 * everywhere else rather than being a special case nobody wrote down.
 */
export function listTransferJobs(
  params: {
    orgScope: OrgScope;
    organizationId: string;
    requestedById: string;
    status?: TransferJob["status"];
  },
  take: number,
  skip: number,
) {
  const where: Prisma.TransferJobWhereInput = {
    requestedById: params.requestedById,
    ...whereForOrg(params.orgScope, params.organizationId),
    ...(params.status ? { status: params.status } : {}),
  };
  return prisma.$transaction([
    prisma.transferJob.findMany({ where, orderBy: { createdAt: "desc" }, take, skip }),
    prisma.transferJob.count({ where }),
  ]);
}

export function updateTransferJob(id: string, data: Prisma.TransferJobUpdateInput) {
  return prisma.transferJob.update({ where: { id }, data });
}

/**
 * Claim a queued job for this run.
 *
 * `status: "QUEUED"` in the WHERE is what makes it a claim rather than an
 * update. BullMQ can deliver a job twice — a worker that dies after taking a
 * job and before acknowledging it leaves the job to be redelivered — and two
 * runners building the same export would both write a file and one would
 * overwrite the other's object key, leaving an orphaned object nothing points
 * at and nothing purges.
 *
 * Returns false when somebody else already has it.
 */
export async function markTransferRunning(id: string, startedAt: Date): Promise<boolean> {
  const claimed = await prisma.transferJob.updateMany({
    where: { id, status: "QUEUED" },
    data: { status: "RUNNING", startedAt, progress: 0 },
  });
  return claimed.count === 1;
}

/** Jobs RUNNING since before the cutoff, oldest first (F-567). */
export function findStalledTransfers(cutoff: Date, take: number) {
  return prisma.transferJob.findMany({
    where: { status: "RUNNING", startedAt: { lt: cutoff } },
    orderBy: { startedAt: "asc" },
    take,
    select: { id: true, startedAt: true },
  });
}

/** End a job left RUNNING; false when it finished in the meantime. */
export async function failStalledTransfer(id: string, at: Date): Promise<boolean> {
  const ended = await prisma.transferJob.updateMany({
    where: { id, status: "RUNNING" },
    data: {
      status: "FAILED",
      finishedAt: at,
      errorKey: "transfer.failed_stalled",
      errorDetail: "stalled",
    },
  });
  return ended.count === 1;
}

/** Write the progress figure. Deliberately not a full update — see T42.1e AC4. */
export function updateTransferProgress(id: string, progress: number) {
  return prisma.transferJob.updateMany({ where: { id }, data: { progress } });
}

/**
 * Ask for a cancellation.
 *
 * Only a job that has not finished can be cancelled, and `updateMany` with the
 * status in the WHERE is what makes that true against a job finishing in the
 * same instant. Returns false when it had already finished.
 */
export async function requestTransferCancel(id: string, at: Date): Promise<boolean> {
  const marked = await prisma.transferJob.updateMany({
    where: { id, status: { in: ["QUEUED", "RUNNING", "PREVIEWED"] } },
    data: { cancelRequestedAt: at },
  });
  return marked.count === 1;
}

/**
 * Ask a running import to stop (#274). Only while it runs: an uploaded or a
 * previewed one has nothing to stop, and a mark left on it would stop its next run.
 */
export async function requestImportCancel(
  id: string,
  at: Date,
): Promise<"asked" | "asked_before" | "not_running"> {
  const running = { id, direction: "IMPORT", status: "RUNNING" } as const;
  const marked = await prisma.transferJob.updateMany({
    where: { ...running, cancelRequestedAt: null },
    data: { cancelRequestedAt: at },
  });
  if (marked.count === 1) return "asked";
  return (await prisma.transferJob.count({ where: running })) === 1
    ? "asked_before"
    : "not_running";
}

/** Is a cancellation pending? Read between batches by the runner. */
export async function isTransferCancelRequested(id: string): Promise<boolean> {
  const job = await prisma.transferJob.findUnique({
    where: { id },
    select: { cancelRequestedAt: true },
  });
  return job?.cancelRequestedAt !== null && job?.cancelRequestedAt !== undefined;
}

/**
 * Find a job by its download token's hash.
 *
 * By HASH, never by the raw token: the column holds a digest so a leaked row —
 * a database backup, or an export of this very table — cannot fetch anybody's
 * file. The `DataExportRequest` precedent, for the same reason.
 */
export function findTransferJobByTokenHash(tokenHash: string) {
  return prisma.transferJob.findUnique({ where: { tokenHash } });
}

/**
 * The export files that are due to be purged (D42.3).
 *
 * `expiresAt` past, an object still attached, and not already purged. Ordered
 * oldest first so a sweep that is bounded per run always takes the most overdue
 * — a run that took an arbitrary page could leave one file behind forever.
 */
export function findExpiredTransferFiles(now: Date, take: number): Promise<TransferJob[]> {
  return prisma.transferJob.findMany({
    where: { expiresAt: { lt: now }, objectKey: { not: null }, filePurgedAt: null },
    orderBy: { expiresAt: "asc" },
    take,
  });
}

/**
 * Record that the file is gone and the row is not.
 *
 * The object key and the size are cleared and `filePurgedAt` is set. The row
 * survives because that an export happened is an audit fact that outlives the
 * data it produced (D42.3).
 *
 * ## The token hash is deliberately KEPT, and this was a bug once
 *
 * Clearing it looks like the tidier choice and quietly breaks T42.3a AC6: with
 * no hash to match, a week-old link resolves to nothing and is refused with the
 * same answer as a token that never existed. The operator is then told their
 * link is invalid when the truth is that their file expired — a different fact,
 * and the one that tells them to run the export again rather than go looking
 * for a bug.
 *
 * Keeping it discloses nothing. The hash is a digest, the object is already
 * gone, and `filePurgedAt` is checked before anything is served.
 */
export function markTransferFilePurged(id: string, at: Date) {
  return prisma.transferJob.updateMany({
    where: { id, filePurgedAt: null },
    data: { objectKey: null, sizeBytes: null, filePurgedAt: at },
  });
}

/**
 * The completed exports one operator produced inside a window (M56 T56.5, #379).
 *
 * Here rather than in `services/export/quota.ts` for the reason
 * {@link listTransferJobs} above gives, and for a second one the export service
 * enforces mechanically: no file under `services/export/` may reach for a
 * narrowing helper of its own (`gate.test.ts`), because an export that narrows
 * a read itself has stopped honouring whatever the list path does. The quota
 * reads the JOB LEDGER rather than any exported row, so it is not the defect
 * that rule is aimed at — but the rule is valuable BECAUSE it needs no
 * judgement, and the honest way past it is to put the read where the list
 * path's read already lives rather than to argue for an exemption.
 *
 * `READY` only, and measured on `finishedAt`: a cancelled or failed job
 * disclosed nothing, and a run queued on the last day of a window and finished
 * on the first day of the next belongs to the window it completed in.
 */
export function findCompletedExportsSince(params: {
  orgScope: OrgScope;
  organizationId: string;
  requestedById: string;
  since: Date;
}) {
  return prisma.transferJob.findMany({
    where: {
      ...whereForOrg(params.orgScope, params.organizationId),
      requestedById: params.requestedById,
      direction: "EXPORT",
      status: "READY",
      finishedAt: { gte: params.since },
    },
    select: { rowCount: true, definitionKey: true },
  });
}

/**
 * The import uploads that are due to be deleted (F-078, D42.7).
 *
 * The same window as a generated file, measured from the job's terminal state:
 * `finishedAt` is set when it is applied, fails, or is previewed, so an
 * abandoned preview is collected a window after the preview. A job that was
 * uploaded and never previewed has no `finishedAt` and is measured from its
 * creation. A RUNNING apply is never touched: it is reading the file.
 */
export function findExpiredImportInputs(cutoff: Date, take: number): Promise<TransferJob[]> {
  return prisma.transferJob.findMany({
    where: {
      inputObjectKey: { not: null },
      inputPurgedAt: null,
      status: { not: "RUNNING" },
      OR: [{ finishedAt: { lt: cutoff } }, { finishedAt: null, createdAt: { lt: cutoff } }],
    },
    orderBy: { createdAt: "asc" },
    take,
  });
}

/**
 * Record that the upload is gone and the row is not.
 *
 * The key and the size are cleared; the header row and the file name stay,
 * because the failure report is built from the header (it is column names, not
 * data) and the row is the audit fact that an import happened.
 */
export function markImportInputPurged(id: string, at: Date) {
  return prisma.transferJob.updateMany({
    where: { id, inputPurgedAt: null },
    data: { inputObjectKey: null, inputSizeBytes: null, inputPurgedAt: at },
  });
}
