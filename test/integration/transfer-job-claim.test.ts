import { beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * `markTransferRunning` — the claim that stops two runners building one export
 * (M42 T42.1a, #662).
 *
 * BullMQ can deliver a job twice: a worker that dies after taking a job and
 * before acknowledging it leaves the job to be redelivered. Two runners on one
 * `TransferJob` would each build a file and each write its object key over the
 * other's, leaving an object nothing points at and nothing purges — a storage
 * leak whose only symptom is the bill.
 *
 * ## Why this races the REPOSITORY CALL and not two `runExport()`s
 *
 * The obvious test is `Promise.all` on two `runExport()` calls, and it is
 * worthless. The first thing each does is await the same connection pool, so
 * the second runs *after* the first, finds the job no longer QUEUED, and
 * returns having never reached the claim at all. The assertion then passes for
 * ANY implementation — including an unconditional update, which is the exact
 * shape the guard exists to refuse. The M48 lane hit this the same day on
 * `T48.3b`: ten tests green against a deliberately restored bug.
 *
 * Racing the smallest unit that carries the property fixes that, and it fixes
 * it in a way that does not depend on the two calls overlapping in time. Both
 * calls reach the conditional update **by construction**; what decides the
 * winner is the `status: "QUEUED"` in the WHERE, evaluated by Postgres against
 * the row as it stands. Serialise them completely and the guard still has to
 * do its job — which is why this test cannot pass on an idle machine for the
 * wrong reason, and why it fails immediately when the condition is removed.
 */
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { markTransferRunning } =
  await import("../../src/repositories/transfer/transfer-job.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let requesterId: string;

beforeAll(async () => {
  await resetDatabase();
});

beforeEach(async () => {
  await resetDatabase();
  const requester = await prisma.user.create({ data: { email: "claimer@example.test" } });
  requesterId = requester.id;
});

/** A QUEUED job, which is the only state a claim may win from. */
async function queuedJob(direction: "EXPORT" | "IMPORT" = "EXPORT") {
  return prisma.transferJob.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      direction,
      format: "CSV",
      definitionKey: "catalog.prices",
      requestedById: requesterId,
    },
  });
}

describe("markTransferRunning — the redelivery claim", () => {
  it("lets exactly ONE of two concurrent claims win", async () => {
    const job = await queuedJob();
    const at = new Date();

    const results = await Promise.all([
      markTransferRunning(job.id, at),
      markTransferRunning(job.id, at),
    ]);

    // Exactly one, asserted as a count rather than by position: which of the
    // two wins is genuinely undefined, and a test that expected `[true, false]`
    // in that order would be asserting an accident of scheduling.
    expect(results.filter(Boolean)).toHaveLength(1);

    const after = await prisma.transferJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.status).toBe("RUNNING");
  });

  it("lets exactly ONE of EIGHT concurrent claims win", async () => {
    // Two callers is the case BullMQ produces; eight is the case that would
    // expose a guard that merely narrows the window instead of closing it.
    const job = await queuedJob();
    const at = new Date();

    const results = await Promise.all(
      Array.from({ length: 8 }, () => markTransferRunning(job.id, at)),
    );

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("refuses a job that is not QUEUED, whatever state it is in", async () => {
    // The claim is the ONLY thing that moves a job out of QUEUED, so every
    // other state means somebody already has it or it is finished. Asserted per
    // state rather than on one representative: a WHERE that had drifted to
    // `NOT IN ("READY")` would pass a single-state check.
    //
    // `PREVIEWED` needs an IMPORT job, and not as a convenience: the CHECK
    // constraint `transfer_jobs_previewed_is_import_only` refuses that state on
    // an export at the database. It refused this test's first draft, which is
    // the constraint from T42.1a demonstrating itself.
    for (const status of ["RUNNING", "PREVIEWED", "READY", "FAILED", "CANCELLED"] as const) {
      const job = await queuedJob(status === "PREVIEWED" ? "IMPORT" : "EXPORT");
      await prisma.transferJob.update({ where: { id: job.id }, data: { status } });

      expect(await markTransferRunning(job.id, new Date()), status).toBe(false);

      // And it did not quietly move the job on the way to returning false.
      const after = await prisma.transferJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(after.status, status).toBe(status);
    }
  });

  it("returns false for a job id that does not exist", async () => {
    // `updateMany` matches nothing and reports zero rather than throwing, so
    // this is a real path a redelivery of a purged job would take.
    expect(await markTransferRunning("00000000-0000-0000-0000-000000000000", new Date())).toBe(
      false,
    );
  });

  it("records the start time and resets progress on the claim that won", async () => {
    const job = await queuedJob();
    await prisma.transferJob.update({ where: { id: job.id }, data: { progress: 71 } });
    const at = new Date("2026-09-01T12:00:00.000Z");

    expect(await markTransferRunning(job.id, at)).toBe(true);

    const after = await prisma.transferJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.startedAt?.toISOString()).toBe(at.toISOString());
    // Zero, not left at 71: a redelivered job restarts its file from the first
    // row, and progress that carried over from the dead run would report a job
    // as most-of-the-way-done the instant it began again.
    expect(after.progress).toBe(0);
  });
});
