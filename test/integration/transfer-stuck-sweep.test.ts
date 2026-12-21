import { beforeEach, describe, expect, it } from "vitest";

/**
 * A transfer left RUNNING by a worker that died (F-567).
 *
 * The claim (`markTransferRunning`) accepts only QUEUED, so a redelivered job
 * walks past a RUNNING one and nothing else looked for it: the requester saw
 * "running" for ever. The sweep ends such a job as FAILED once it has been
 * RUNNING past a bound, with a reason the requester can read.
 */
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { failStuckTransfers, TRANSFER_RUNNING_STALE_MS } =
  await import("../../src/services/export/stuck-transfers.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let requesterId: string;

beforeEach(async () => {
  await resetDatabase();
  requesterId = (await prisma.user.create({ data: { email: "stuck@example.test" } })).id;
});

async function running(startedAt: Date, direction: "EXPORT" | "IMPORT" = "EXPORT") {
  return prisma.transferJob.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      direction,
      format: "CSV",
      definitionKey: "catalog.prices",
      requestedById: requesterId,
      status: "RUNNING",
      startedAt,
    },
  });
}

describe("failStuckTransfers", () => {
  it("🔴 F-567: a job left RUNNING past the bound is FAILED with a reason; a fresh one is left alone", async () => {
    const now = new Date("2026-06-01T12:00:00Z");
    const old = await running(new Date(now.getTime() - TRANSFER_RUNNING_STALE_MS - 60_000));
    const oldImport = await running(
      new Date(now.getTime() - TRANSFER_RUNNING_STALE_MS - 60_000),
      "IMPORT",
    );
    const fresh = await running(new Date(now.getTime() - 60_000));

    const result = await failStuckTransfers(now);

    expect(result.failed).toBe(2);
    for (const id of [old.id, oldImport.id]) {
      const row = await prisma.transferJob.findUniqueOrThrow({ where: { id } });
      expect(row.status).toBe("FAILED");
      expect(row.errorKey).toBe("transfer.failed_stalled");
      expect(row.finishedAt?.getTime()).toBe(now.getTime());
    }
    expect((await prisma.transferJob.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe(
      "RUNNING",
    );
    // Run again: nothing more to do.
    expect((await failStuckTransfers(now)).failed).toBe(0);
  });
});
