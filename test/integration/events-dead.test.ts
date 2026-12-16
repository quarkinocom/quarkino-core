import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { cli } from "../helpers/cli.js";

const { domainEventQueue } = await import("../../src/lib/queue/queues.js");
const { QueueName } = await import("../../src/lib/queue/queue-names.js");
const { DELIVER_JOB, DISPATCH_JOB, deliveryIdOf } =
  await import("../../src/services/events/dispatch.js");
const { listDeadDeliveries, retryDeadDeliveries } =
  await import("../../src/services/events/dead.js");

/**
 * The dead deliveries of the domain event queue, read and retried (M76
 * IDEA-76.1), against a real BullMQ queue: what is dead is whatever the queue
 * says failed, and a double would only say what this file told it to.
 */

/** This worker's own Redis, as the queue under test reaches it: nothing here is a double. */
const realRedis = () => new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });

const SECRET = "a-private-sentence-in-the-payload";

/** Put one job on the queue and let a worker fail it for good. */
async function kill(name: string, id: string, data: object, message = "the handler threw") {
  await domainEventQueue.add(name, data, { jobId: id, attempts: 1, removeOnFail: false });
  const worker = new Worker(
    QueueName.DomainEvents,
    async () => {
      throw new Error(`${message}\n    at somewhere (deep/in/a/stack.ts:1:1)`);
    },
    { connection: realRedis() },
  );
  await new Promise<void>((resolve) => worker.on("failed", () => resolve()));
  await worker.close();
}

const delivery = (outboxId: string, handlerKey: string) => ({
  id: deliveryIdOf(outboxId, handlerKey),
  data: {
    outboxId,
    eventKey: "commerce.order.placed",
    handlerKey,
    payload: { orderId: "o1", note: SECRET },
    occurredAt: "2026-10-01T10:00:00.000Z",
  },
});

beforeEach(async () => {
  await domainEventQueue.obliterate({ force: true });
});
afterAll(async () => {
  await domainEventQueue.obliterate({ force: true });
});

describe("the dead deliveries of the domain event queue", () => {
  it("lists a dead delivery by its event, handler and the error's first line, and never its payload", async () => {
    const a = delivery("out1", "engagement.thanks");
    await kill(DELIVER_JOB, a.id, a.data, "SMTP said no");
    // A failed dispatch is retried by its own schedule: it is not a delivery.
    await kill(DISPATCH_JOB, "dispatch-1", {});

    const dead = await listDeadDeliveries(domainEventQueue);
    expect(dead).toEqual([
      {
        deliveryId: a.id,
        eventKey: "commerce.order.placed",
        handlerKey: "engagement.thanks",
        attempts: 1,
        error: "SMTP said no",
        occurredAt: "2026-10-01T10:00:00.000Z",
        failedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      },
    ]);
    expect(JSON.stringify(dead)).not.toContain(SECRET);
  });

  it("narrows to one handler, oldest failure first", async () => {
    const first = delivery("out1", "engagement.thanks");
    const other = delivery("out1", "content.reindex");
    const second = delivery("out2", "engagement.thanks");
    await kill(DELIVER_JOB, first.id, first.data);
    await kill(DELIVER_JOB, other.id, other.data);
    await kill(DELIVER_JOB, second.id, second.data);

    expect((await listDeadDeliveries(domainEventQueue)).map((d) => d.deliveryId)).toEqual([
      first.id,
      other.id,
      second.id,
    ]);
    expect(
      (await listDeadDeliveries(domainEventQueue, { handlerKey: "engagement.thanks" })).map(
        (d) => d.deliveryId,
      ),
    ).toEqual([first.id, second.id]);
  });

  it("retries the ones named, under the same id, and says which were not dead", async () => {
    const a = delivery("out1", "engagement.thanks");
    const b = delivery("out2", "engagement.thanks");
    await kill(DELIVER_JOB, a.id, a.data);
    await kill(DELIVER_JOB, b.id, b.data);
    await kill(DISPATCH_JOB, "dispatch-1", {});

    const report = await retryDeadDeliveries(domainEventQueue, {
      deliveryIds: [a.id, "no-such-delivery", "dispatch-1"],
    });
    expect(report).toEqual({ retried: [a.id], notDead: ["no-such-delivery", "dispatch-1"] });

    // Back on the queue under its own id, which is what a handler keys its effect on.
    expect(await (await domainEventQueue.getJob(a.id))!.getState()).toBe("waiting");
    expect((await listDeadDeliveries(domainEventQueue)).map((d) => d.deliveryId)).toEqual([b.id]);
    // Named twice, the second finds it no longer dead.
    expect(await retryDeadDeliveries(domainEventQueue, { deliveryIds: [a.id] })).toEqual({
      retried: [],
      notDead: [a.id],
    });
  });

  it("retries every dead delivery of one handler and leaves the others dead", async () => {
    const mine = [delivery("out1", "engagement.thanks"), delivery("out2", "engagement.thanks")];
    const other = delivery("out1", "content.reindex");
    for (const each of [...mine, other]) await kill(DELIVER_JOB, each.id, each.data);

    const report = await retryDeadDeliveries(domainEventQueue, {
      all: true,
      handlerKey: "engagement.thanks",
    });
    expect([...report.retried].sort()).toEqual(mine.map((each) => each.id).sort());
    expect((await listDeadDeliveries(domainEventQueue)).map((d) => d.deliveryId)).toEqual([
      other.id,
    ]);
  });

  it("a retried delivery that then succeeds is dead no more", async () => {
    const a = delivery("out1", "engagement.thanks");
    await kill(DELIVER_JOB, a.id, a.data);
    await retryDeadDeliveries(domainEventQueue, { all: true });

    const handled: string[] = [];
    const worker = new Worker(
      QueueName.DomainEvents,
      async (job) => {
        handled.push(String(job.id));
      },
      { connection: realRedis() },
    );
    await new Promise<void>((resolve) => worker.on("completed", () => resolve()));
    await worker.close();

    expect(handled).toEqual([a.id]);
    expect(await listDeadDeliveries(domainEventQueue)).toEqual([]);
  });
});

describe("quarkino events", () => {
  it("`dead --json` is one document listing them, exit 0; `retry` of a wrong id exits 1 having retried the right one", async () => {
    const a = delivery("out1", "engagement.thanks");
    await kill(DELIVER_JOB, a.id, a.data, "SMTP said no");

    const listed = await cli(["events", "dead", "--json"]);
    expect(listed.code, listed.lines.join("\n")).toBe(0);
    expect(listed.json()).toMatchObject({
      command: "events",
      ok: true,
      result: {
        dead: [{ deliveryId: a.id, handlerKey: "engagement.thanks", error: "SMTP said no" }],
      },
    });
    expect(listed.stderr.join("\n")).toContain("1 dead deliveries.");
    expect(listed.lines.join("\n")).not.toContain(SECRET);

    const retried = await cli(["events", "retry", a.id, "no-such-delivery", "--json"]);
    expect(retried.code).toBe(1);
    expect(retried.json()).toMatchObject({
      ok: false,
      result: { retried: [a.id], notDead: ["no-such-delivery"] },
      errors: ["✖ no-such-delivery is not a dead delivery"],
    });

    const none = await cli(["events", "dead"]);
    expect(none.code).toBe(0);
    expect(none.stdout).toEqual(["No dead deliveries."]);
  });
});
