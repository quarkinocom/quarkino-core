import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import { SCHEMA_DIR } from "../../src/data/models/schema-source.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * A scheduled run stops while the feature it serves is off (M72 T72.9 AC1, AC4).
 *
 * Every schedule in a manifest names the feature it serves, or says why it runs
 * whatever the switches say. This holds each one that names a feature to what
 * that promises: with the feature off, a run returns before a single query of
 * its own (the switch's read is the only one), and with it back on, the next
 * run does the work that waited.
 *
 * BullMQ's `Worker` is a stand-in that keeps each processor, so a run here is
 * the processor called with the job the scheduler would have made, and no job
 * is consumed from Redis.
 */

type Processor = (job: Job) => Promise<unknown>;
const fakes = vi.hoisted(() => ({ processors: new Map<string, Processor>() }));

vi.mock("bullmq", async (importOriginal) => {
  const original = await importOriginal<typeof import("bullmq")>();
  class Worker {
    constructor(
      readonly name: string,
      processor: Processor,
      options?: { connection?: { disconnect?: () => void } },
    ) {
      options?.connection?.disconnect?.();
      fakes.processors.set(name, processor);
    }
    on() {
      return this;
    }
    async close() {}
  }
  return { ...original, Worker };
});

vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { MODULES } = await import("../../src/modules/index.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { ORDER_CLOSE_AFTER_DAYS_KEY } =
  await import("../../src/services/commerce/commerce-settings.js");
const { setFeature } = await import("../helpers/features.js");
const { logger } = await import("../../src/lib/logger.js");
const { modelsInSchema } = await import("../../src/services/authz/scoped-tables.js");
const { installJobHandlers } = await import("../../src/lib/queue/job-handlers.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/** The order-close window: without one, the sweep has nothing to select. */
const closeFinishedOrdersAfter = (days: number) =>
  prisma.setting.upsert({
    where: { key: ORDER_CLOSE_AFTER_DAYS_KEY },
    update: { value: days },
    create: {
      key: ORDER_CLOSE_AFTER_DAYS_KEY,
      group: "commerce",
      label: "Close finished orders after (days)",
      type: "NUMBER",
      value: days,
    },
  });

/** The job the scheduler would enqueue for a schedule. */
const scheduled = (schedule: { key: string; queue: string }, name = schedule.key) =>
  ({ repeatJobKey: schedule.key, queueName: schedule.queue, name, data: {} }) as unknown as Job;

const OPERATIONS = [
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
  "count",
  "aggregate",
  "groupBy",
  "create",
  "createMany",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
] as const;

/** Spy on every model's every operation, and the raw ones: the queries a run makes. */
function spyOnQueries(except: ReadonlySet<string>) {
  const client = prisma as unknown as Record<string, Record<string, unknown>>;
  const spies: { model: string; spy: ReturnType<typeof vi.spyOn> }[] = [];
  for (const model of modelsInSchema(SCHEMA_DIR)) {
    const delegate = client[model[0]!.toLowerCase() + model.slice(1)];
    if (!delegate || except.has(model)) continue;
    for (const operation of OPERATIONS) {
      if (typeof delegate[operation] !== "function") continue;
      spies.push({ model, spy: vi.spyOn(delegate as never, operation as never) });
    }
  }
  for (const raw of ["$queryRaw", "$queryRawUnsafe", "$executeRaw", "$executeRawUnsafe"]) {
    spies.push({ model: raw, spy: vi.spyOn(prisma as never, raw as never) });
  }
  return () => spies.filter(({ spy }) => spy.mock.calls.length > 0).map(({ model }) => model);
}

const schedules = MODULES.units.flatMap((unit) => unit.schedules);
const gated = schedules.filter((schedule) => schedule.feature);

beforeAll(() => {
  for (const unit of MODULES.units) for (const worker of unit.workers) worker.start();
  // As `startWorker` does: commerce's jobs on the kernel's reminder queue run
  // through the handlers its manifest declares (M76 T76.2).
  installJobHandlers(MODULES.units);
});
beforeEach(async () => resetDatabase());
afterEach(() => vi.restoreAllMocks());

describe("every schedule answers whether a switch stops it", () => {
  it("declares the feature it serves, or why it always runs", () => {
    expect(schedules.length).toBeGreaterThan(15);
    for (const schedule of schedules) {
      expect
        .soft(Boolean(schedule.feature) !== Boolean(schedule.alwaysRuns), schedule.key)
        .toBe(true);
    }
    expect(gated.map((schedule) => schedule.key).sort()).toEqual([
      "campaign-edges",
      "commerce-ops-alert",
      "order-auto-transition",
      "order-close-sweep",
      "price-sample",
      "product-rankings",
      "unit-offers",
      "waitlist-sweep",
      "watchlist-alerts",
      // #1246: outbound webhooks' sweep of deliveries due and not tried.
      "webhook-sweep",
    ]);
  });
});

describe("a run returns before any query while its feature is off (AC1)", () => {
  it.each(gated.map((schedule) => [schedule.key, schedule] as const))(
    "%s",
    async (_key, schedule) => {
      await setFeature(schedule.feature!, false);
      const info = vi.spyOn(logger, "info");
      const queried = spyOnQueries(new Set(["FeatureFlag"]));
      const processor = fakes.processors.get(schedule.queue);
      expect(processor, `no worker consumes ${schedule.queue}`).toBeDefined();

      // The reminder queue dispatches by job name, which is the schedule's key,
      // to the handler of the unit that declares it (M76 T76.2).
      await processor!(scheduled(schedule));

      expect(queried(), `${schedule.key} queried with ${schedule.feature} off`).toEqual([]);
      // Logged, so a switch that is off is told apart from a sweep with nothing due.
      expect(info).toHaveBeenCalledWith(
        { schedule: schedule.key, feature: schedule.feature },
        "scheduled run skipped: the feature it serves is off",
      );
    },
  );

  it("makes no order query from the sweeps AC1 names, with checkout off", async () => {
    // Commerce's ops alerts serve the catalogue, which is still on: they run,
    // and read rates and tax, never an order. The close sweep is given work,
    // or it would stop at its unset window and prove nothing about the switch.
    await closeFinishedOrdersAfter(30);
    await setFeature("checkout", false);
    const named = ["order-close-sweep", "reservation-release", "commerce-ops-alert"].map((key) =>
      schedules.find((schedule) => schedule.key === key)!,
    );
    const queried = spyOnQueries(new Set(["FeatureFlag"]));
    for (const schedule of named) await fakes.processors.get(schedule.queue)!(scheduled(schedule));
    const models = queried();
    expect(models.filter((model) => model.startsWith("Order"))).toEqual([]);
    // Not silence: the stock sweep and the alerts did run.
    expect(models).toEqual(expect.arrayContaining(["Reservation", "Setting"]));
  });

  it("releases held stock with checkout off, and leaves the draft orders for later", async () => {
    await setFeature("checkout", false);
    const release = schedules.find((schedule) => schedule.key === "reservation-release")!;
    expect(release.alwaysRuns).toMatch(/stock/);
    const queried = spyOnQueries(new Set(["FeatureFlag"]));
    await fakes.processors.get(release.queue)!(scheduled(release));
    const models = queried();
    expect(models).not.toContain("Order");
    // Still running: the holds are read, on their own clock.
    expect(models).toContain("Reservation");
  });

  it("gates a scheduled run only, not a one-off job on the same queue", async () => {
    await setFeature("catalog", false);
    const { skipWhenFeatureOff } = await import("../../src/services/features/scheduled-runs.js");
    const sample = gated.find((schedule) => schedule.key === "price-sample")!;
    expect(await skipWhenFeatureOff(scheduled(sample))).toBe(true);
    expect(await skipWhenFeatureOff({ queueName: sample.queue } as Job)).toBe(false);
    // A scheduler id is read on its own queue: the same id elsewhere is not it.
    expect(await skipWhenFeatureOff({ ...scheduled(sample), queueName: "other" } as Job)).toBe(
      false,
    );
  });
});

describe("the next run after the feature is back does the work (AC4)", () => {
  it("closes the order that became due while checkout was off", async () => {
    await seedOrderWorkflowForTest();
    await closeFinishedOrdersAfter(30);
    const order = await createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: null,
      email: "buyer@example.com",
      subtotalCents: 10000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [{ productEntryId: null, title: "Bag", reference: "S-1", unitPriceCents: 10000 }],
    });
    const finished = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", message: "Finished.", createdAt: finished },
    });
    await prisma.$executeRaw`UPDATE "orders" SET "state_key" = 'delivered', "updated_at" = ${finished} WHERE "id" = ${order.id}`;
    const closedAt = async () =>
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).closedAt;

    const sweep = gated.find((schedule) => schedule.key === "order-close-sweep")!;
    const run = fakes.processors.get(sweep.queue)!;

    await setFeature("checkout", false);
    await run(scheduled(sweep, "run"));
    expect(await closedAt()).toBeNull();

    // Nothing waited in a queue: the order was due, and the next run finds it.
    await setFeature("checkout", true);
    await run(scheduled(sweep, "run"));
    expect(await closedAt()).not.toBeNull();
  });
});
