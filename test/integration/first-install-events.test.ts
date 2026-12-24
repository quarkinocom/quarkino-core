import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * What a first install states, run the way an operator runs it (`quarkino install --profile dev`,
 * then `quarkino data:sync`), in a process that composes nothing of its own.
 *
 * ## Why this file exists
 *
 * Settings, menus, taxonomies, terms, collections, entries, reviews, campaigns and prices state
 * a domain event in the transaction of their write, and the event catalogue is the modules'. A
 * command that writes one of them outside its composition crashes with `NothingComposedError`,
 * after the operator was told nothing useful. The CLI composes each command for itself; this file
 * holds it to that, by composing nothing: the test process is as bare as a fresh shell.
 *
 * It also holds the volume. An install writes hundreds of rows; each that states an event leaves
 * an outbox row, which the dispatcher fans out to the enabled subscriptions to that event only.
 * A fresh instance has none, so an install leaves no delivery behind, however many facts it
 * stated.
 */
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as ReturnType<typeof makeQueueMocks>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { cli } = await import("../helpers/cli.js");
const { inFirstParty } = await import("../helpers/composition.js");
const { setFeature } = await import("../helpers/features.js");
const { dispatchAll } = await import("../../src/services/events/dispatch.js");

const { useLocalMedia } = await import("../helpers/local-media.js");

const OWNER = "first.install@example.test";

// The recipes store their placeholder images; the test environment's bucket does not exist.
useLocalMedia();

/** The outbox, counted by event. */
async function stated(): Promise<Record<string, number>> {
  const rows = await prisma.domainEventOutbox.groupBy({
    by: ["eventKey"],
    _count: { _all: true },
    orderBy: { eventKey: "asc" },
  });
  return Object.fromEntries(rows.map((row) => [row.eventKey, row._count._all]));
}

describe("a first install, in a process that composes nothing", () => {
  const counts: { install?: Record<string, number>; sync?: Record<string, number> } = {};

  beforeAll(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("installs the dev profile, its recipes' menus, taxonomies, entries and settings included", async () => {
    const run = await cli(["install", "--owner-email", OWNER, "--profile", "dev"], {
      env: {},
      client: prisma,
    });
    expect(run.code, run.lines.join("\n")).toBe(0);
    counts.install = await stated();
    console.info("outbox after install:", JSON.stringify(counts.install));
  }, 240_000);

  it("syncs the reference data again without crashing", async () => {
    const run = await cli(["data:sync"], { client: prisma });
    expect(run.code, run.lines.join("\n")).toBe(0);
    counts.sync = await stated();
    console.info("outbox after sync:", JSON.stringify(counts.sync));
  }, 240_000);

  it("leaves no webhook delivery behind, webhooks on: a fresh instance subscribes nothing", async () => {
    expect(await prisma.webhookSubscription.count()).toBe(0);
    await setFeature("webhooks", true);
    // The worker's pass over the outbox, in the composition the worker installs.
    const report = await inFirstParty(() => dispatchAll());
    const outbox = await prisma.domainEventOutbox.count();
    console.info("dispatched:", JSON.stringify(report), "outbox rows:", outbox);
    expect(report.claimed).toBe(outbox);
    expect(await prisma.domainEventOutbox.count({ where: { dispatchedAt: null } })).toBe(0);
    expect(await prisma.webhookDelivery.count()).toBe(0);
    expect(queues.webhookQueue.add).not.toHaveBeenCalled();
  });
});
