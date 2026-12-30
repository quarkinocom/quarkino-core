import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";

/**
 * A module's jobs on the kernel's reminder queue (M76 T76.2).
 *
 * A queue has one worker, and the reminder queue's is the kernel's. Commerce's
 * jobs ride it, so the kernel's worker runs them through the handlers
 * commerce's manifest declares (`jobs`), asked for by the job's name before
 * its own branches, and imports none of commerce to do so. Where commerce is
 * off its handlers are not installed: its job is dropped, and said to be a
 * module's that is off, not a name nobody declares.
 */

const mockQueues = vi.hoisted(() => ({
  notificationReminderQueue: { add: vi.fn(), upsertJobScheduler: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { processNotificationReminder } =
  await import("../../src/lib/queue/workers/notification-reminder.worker.js");
const { installJobHandlers, jobHandlerFor } = await import("../../src/lib/queue/job-handlers.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { logger } = await import("../../src/lib/logger.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");

/** A job as BullMQ hands it to the processor, as far as the processor reads it. */
const jobNamed = (name: string, data: Record<string, unknown> = {}) =>
  ({ id: `${name}-1`, name, data, queueName: "notification-reminder" }) as unknown as Job;

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("the reminder worker runs a unit's own job by its name", () => {
  it("hands the job to the handler its unit declares, before any branch of its own", async () => {
    const run = vi.fn(async () => {});
    installJobHandlers([{ jobs: [{ queue: "notification-reminder", name: "scan", run }] }]);

    // Even a name the kernel handles itself: a declared handler is asked first.
    await processNotificationReminder(jobNamed("scan"));

    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]).toEqual([expect.objectContaining({ name: "scan" })]);
    expect(mockQueues.notificationReminderQueue.add).not.toHaveBeenCalled();
  });

  it("finds commerce's seven jobs in commerce's manifest, none in the kernel's", () => {
    const all = selectModules("all");
    const jobsOf = (id: string) =>
      all.units.find((unit) => unit.id === id)!.jobs.map((job) => `${job.queue}/${job.name}`);
    expect(jobsOf("kernel")).toEqual([]);
    expect(jobsOf("commerce").sort()).toEqual([
      "notification-reminder/campaign-edges",
      "notification-reminder/claim-sla",
      "notification-reminder/invoice-overdue",
      "notification-reminder/price-sample",
      "notification-reminder/product-rankings",
      "notification-reminder/unit-offers",
      "notification-reminder/watchlist-alerts",
    ]);
    installJobHandlers(all.units, all.disabled);
    const commerce = all.units.find((unit) => unit.id === "commerce")!;
    for (const name of [
      "price-sample",
      "product-rankings",
      "watchlist-alerts",
      "claim-sla",
      "invoice-overdue",
    ]) {
      expect(jobHandlerFor("notification-reminder", name), name).toBe(
        commerce.jobs.find((job) => job.name === name),
      );
    }
  });
});

describe("a job nobody here handles is dropped, and says whose it is", () => {
  it("drops commerce's job where commerce is off, as a module's that is off", async () => {
    const withoutCommerce = selectModules(["content", "engagement"]);
    installJobHandlers(withoutCommerce.units, withoutCommerce.disabled);
    const info = vi.spyOn(logger, "info");
    const warn = vi.spyOn(logger, "warn");

    await processNotificationReminder(jobNamed("price-sample"));

    expect(info).toHaveBeenCalledWith(
      { jobId: "price-sample-1", name: "price-sample" },
      "job of a module this instance does not run — dropped",
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns about a name no unit declares, and runs nothing for it", async () => {
    installJobHandlers(selectModules("all").units);
    const warn = vi.spyOn(logger, "warn");

    await processNotificationReminder(jobNamed("ghost", { occurrenceId: "occ-1" }));

    expect(warn).toHaveBeenCalledWith(
      { jobId: "ghost-1", name: "ghost" },
      "job no unit handles — dropped",
    );
  });
});

describe("the claim ageing sweep runs only where commerce does (#1314)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
  });

  /** A claim five hours in `raised`, whose threshold is an hour. */
  async function overdueClaim() {
    await prisma.claimState.update({
      where: { key: "raised" },
      data: { slaThresholdsMinutes: [60] },
    });
    const order = await makeFiscalOrder({
      number: "ORD-1314",
      email: "buyer@x.test",
      lines: [{ title: "P", reference: "P", unitPriceMinor: 100, netMinor: 82, taxMinor: 18 }],
    });
    await prisma.claim.create({
      data: {
        claimNumber: "CLM-1314",
        orderId: order.id,
        email: "buyer@x.test",
        reasonKey: "withdrawal",
        stateKey: "raised",
        stateSince: new Date(Date.now() - 5 * 3_600_000),
      },
    });
  }

  /** The worker process of an instance running `modules`, as `startWorker` sets it up. */
  function asWorkerOf(modules: Parameters<typeof selectModules>[0]) {
    const selection = selectModules(modules);
    installJobHandlers(selection.units, selection.disabled);
    const composition = composeSelection(selection, undefined);
    return <T>(fn: () => Promise<T>) => runInComposition(composition, fn);
  }

  const ageingAlerts = () =>
    notifyMock.notify.mock.calls.filter(([eventKey]) => eventKey === "claim.ageing");

  it("without commerce, the scan enqueues no sweep and a stale one claims nothing; with it back, the alert is sent", async () => {
    await overdueClaim();

    // Before the fix, this run claimed the alert's row and `notify()` dropped
    // an event nobody composed: once commerce was back, the sweep found the
    // alert already known and never sent it (measured, #1314).
    const withoutCommerce = asWorkerOf(["content", "engagement"]);
    await withoutCommerce(() => processNotificationReminder(jobNamed("scan")));
    await withoutCommerce(() => processNotificationReminder(jobNamed("claim-sla")));

    const enqueued = mockQueues.notificationReminderQueue.add.mock.calls.map(([name]) => name);
    expect(enqueued, "the kernel's scan enqueues commerce's sweep").not.toContain("claim-sla");
    expect(await prisma.claimAgeingAlert.count()).toBe(0);
    expect(ageingAlerts()).toEqual([]);

    const withCommerce = asWorkerOf("all");
    await withCommerce(() => processNotificationReminder(jobNamed("claim-sla")));

    expect(await prisma.claimAgeingAlert.count()).toBe(1);
    expect(ageingAlerts()).toHaveLength(1);
    expect(ageingAlerts()[0]![1]).toMatchObject({ claimNumber: "CLM-1314", ageHours: "5" });
  });
});
