import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { selectModules } from "../../src/modules/selection.js";
import { purgeJobs, runPurgeJob } from "../../src/services/retention/registry.js";
import { retentionOf } from "../../src/services/retention/policy.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * The two tables outbound webhooks stand on (#1246 T1): what the schema
 * itself holds to, before any code writes a row.
 */

const DAY = 24 * 60 * 60 * 1000;
const COMPOSITION = composeUnits(selectModules(["content", "commerce", "engagement"]).units);
const here = <T>(fn: () => T): T => runInComposition(COMPOSITION, fn);

async function subscription(url = "https://receiver.example/hooks") {
  return prisma.webhookSubscription.create({
    data: {
      url,
      events: ["commerce.order.placed"],
      secret: "sealed",
      createdById: "operator-1",
    },
  });
}

const delivery = (subscriptionId: string, eventId: string, createdAt = new Date()) => ({
  subscriptionId,
  eventId,
  eventKey: "commerce.order.placed",
  payload: { orderId: "o1", organizationId: "org_root" },
  occurredAt: createdAt,
  createdAt,
});

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("webhook subscriptions and deliveries (#1246 T1)", () => {
  it("a subscription starts on, with no secret before a rotation and no reason to be off", async () => {
    const row = await subscription();
    expect(row).toMatchObject({
      enabled: true,
      previousSecret: null,
      previousSecretExpiresAt: null,
      disabledReason: null,
      failingSince: null,
    });
  });

  it("one event is one delivery to a subscription: a second row for the pair is refused", async () => {
    const sub = await subscription();
    const row = await prisma.webhookDelivery.create({ data: delivery(sub.id, "evt-1") });
    expect(row).toMatchObject({ status: "PENDING", attempts: 0, resends: 0, deliveredAt: null });
    await expect(
      prisma.webhookDelivery.create({ data: delivery(sub.id, "evt-1") }),
    ).rejects.toMatchObject({ code: "P2002" });
    // The same event to another subscription is another delivery.
    const other = await subscription("https://other.example/hooks");
    await expect(
      prisma.webhookDelivery.create({ data: delivery(other.id, "evt-1") }),
    ).resolves.toBeTruthy();
  });

  it("deleting a subscription deletes its deliveries, and no other's", async () => {
    const gone = await subscription();
    const kept = await subscription("https://other.example/hooks");
    await prisma.webhookDelivery.createMany({
      data: [delivery(gone.id, "evt-1"), delivery(gone.id, "evt-2"), delivery(kept.id, "evt-1")],
    });
    await prisma.webhookSubscription.delete({ where: { id: gone.id } });
    const left = await prisma.webhookDelivery.findMany({ select: { subscriptionId: true } });
    expect(left).toEqual([{ subscriptionId: kept.id }]);
  });

  it("the log is purged by the retention sweep a month after a delivery was made, and the subscription never", async () => {
    expect(here(() => retentionOf("WebhookSubscription"))).toMatchObject({ class: "retained" });
    expect(here(() => retentionOf("WebhookDelivery"))).toMatchObject({ class: "purgeable" });
    const job = here(() => purgeJobs().find((entry) => entry.model === "WebhookDelivery"));
    expect(job).toMatchObject({ key: "webhook_deliveries", column: "createdAt" });

    const sub = await subscription();
    await prisma.webhookDelivery.createMany({
      data: [
        delivery(sub.id, "evt-old", new Date(Date.now() - 31 * DAY)),
        delivery(sub.id, "evt-recent", new Date(Date.now() - 29 * DAY)),
      ],
    });
    const result = await here(() => runPurgeJob(job!));
    expect(result).toMatchObject({ windowDays: 30, deleted: 1 });
    const left = await prisma.webhookDelivery.findMany({ select: { eventId: true } });
    expect(left).toEqual([{ eventId: "evt-recent" }]);
    expect(await prisma.webhookSubscription.count()).toBe(1);
  });
});
