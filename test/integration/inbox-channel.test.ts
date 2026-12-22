import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Job } from "bullmq";
import { prisma, resetDatabase } from "../helpers/db.js";
import { syncNotificationEvents } from "../../src/services/notifications/events/sync.js";
import {
  notify,
  type NotificationDeliveryJobData,
} from "../../src/services/notifications/notify.js";
import { notificationDeliveryQueue } from "../../src/lib/queue/queues.js";
import { processNotificationDelivery } from "../../src/lib/queue/workers/notification-delivery.worker.js";
import { inboxProvider } from "../../src/services/notifications/providers/inbox.provider.js";
import { composeFirstParty } from "../helpers/composition.js";

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The inbox as a CHANNEL (M41 T41.3a, T41.3b).
 *
 * Nothing is mocked here — not the queue, not the provider. The dedupe
 * guarantee lives in the queue's job id, so a test that mocked it would prove
 * the one property it was checking cannot be checked (the same reason
 * `notify-real-queue.test.ts` exists).
 */
describe("the inbox is a channel like any other", () => {
  async function inboxChannel() {
    return prisma.notificationChannel.create({
      data: { name: "In-app inbox", type: "INBOX", isDefault: true, isActive: true, config: {} },
    });
  }

  /** Drain the queue through the real worker function. */
  async function drain(): Promise<number> {
    const jobs = await notificationDeliveryQueue.getJobs(["waiting", "delayed", "prioritized"]);
    for (const job of jobs) {
      await processNotificationDelivery(job as Job<NotificationDeliveryJobData>);
    }
    return jobs.length;
  }

  beforeEach(async () => {
    await resetDatabase();
    await notificationDeliveryQueue.obliterate({ force: true });
    await syncNotificationEvents(prisma);
  });

  afterAll(async () => {
    await notificationDeliveryQueue.obliterate({ force: true });
    await resetDatabase();
  });

  it("writes the row, the delivery, and the link between them (AC1, AC2, AC6)", async () => {
    const channel = await inboxChannel();
    const user = await prisma.user.create({ data: { email: "buyer@example.test", locale: "en" } });

    await notify(
      "case.status_changed",
      {
        caseLabel: "visa case",
        trackingCode: "CASE-9",
        status: "approved",
        caseId: "case_9",
        note: "",
      },
      { user: user.email!, dedupeKey: "case-9-approved" },
    );
    expect(await drain()).toBe(1);

    const delivery = await prisma.notificationDelivery.findFirstOrThrow({
      where: { channelKind: "inbox" },
    });
    // Recorded exactly as an email would be — kind, channel, locale, status.
    expect(delivery).toMatchObject({
      eventKey: "case.status_changed",
      channelType: "INBOX",
      channelKind: "inbox",
      channelId: channel.id,
      locale: "en",
      status: "SENT",
      // The recipient of an inbox message is a USER, not an address.
      recipient: user.id,
    });

    const row = await prisma.userNotification.findFirstOrThrow({ where: { userId: user.id } });
    // The copy is the INBOX copy (`defaultsByKind`), not the email's subject.
    expect(row.title).toBe("Case status updated");
    expect(row.body).toBe("Your visa case (CASE-9) is now “approved”.");
    // The event key IS the kind — the shape the case feature already used.
    expect(row.kind).toBe("case.status_changed");
    // Support can follow the row back to what sent it.
    expect(row.deliveryId).toBe(delivery.id);
  });

  it("carries ids and flags in `data`, and nothing else (AC5)", async () => {
    await inboxChannel();
    const user = await prisma.user.create({ data: { email: "b2@example.test" } });

    await notify(
      "case.status_changed",
      {
        caseLabel: "visa case",
        trackingCode: "CASE-10",
        status: "rejected",
        caseId: "case_10",
        // The event does not declare this, so it must not reach the row even
        // though the producer put it in the context.
        applicantHomeAddress: "12 Sensitive Street",
      },
      { user: user.email!, dedupeKey: "case-10-rejected" },
    );
    await drain();

    const row = await prisma.userNotification.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.data).toEqual({ caseId: "case_10", status: "rejected", trackingCode: "CASE-10" });
    expect(JSON.stringify(row.data)).not.toContain("Sensitive Street");
  });

  it("the PROVIDER's own allow-list is the guard for an event that declares none", async () => {
    // The test above proves `inboxData` narrows the context. This proves the
    // fallback underneath it, which is what protects every event that never
    // thought about the inbox — and it is the one that matters, because an
    // event's context is composed for a message BODY and may legitimately hold
    // a customer's name.
    const user = await prisma.user.create({ data: { email: "b9@example.test" } });
    await inboxProvider.send(
      {},
      {
        shape: "inbox",
        to: user.id,
        title: "T",
        body: "B",
        data: {
          orderId: "ord_1",
          trackingCode: "TRK-1",
          isGift: true,
          itemCount: 3,
          customerName: "Jane Aurelia Bianchi",
          shippingAddress: "12 Sensitive Street",
          // An id-shaped NAME holding a sentence is still not an identifier.
          noteType: "x".repeat(200),
        },
      },
    );

    const row = await prisma.userNotification.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.data).toEqual({
      orderId: "ord_1",
      trackingCode: "TRK-1",
      isGift: true,
      itemCount: 3,
    });
    expect(JSON.stringify(row.data)).not.toContain("Bianchi");
    expect(JSON.stringify(row.data)).not.toContain("Sensitive Street");
  });

  it("a replayed producer writes exactly ONE inbox row (AC3)", async () => {
    await inboxChannel();
    const user = await prisma.user.create({ data: { email: "b3@example.test" } });
    const fire = () =>
      notify(
        "case.status_changed",
        {
          caseLabel: "case",
          trackingCode: "CASE-11",
          status: "approved",
          caseId: "case_11",
          note: "",
        },
        { user: user.email!, dedupeKey: "case-11-approved" },
      );

    await fire();
    await fire();
    await fire();
    await drain();

    // The dedupe lives in the delivery row's unique key and the queue's job id,
    // and it holds for this kind exactly as it does for email.
    expect(await prisma.notificationDelivery.count({ where: { channelKind: "inbox" } })).toBe(1);
    expect(await prisma.userNotification.count({ where: { userId: user.id } })).toBe(1);
  });

  it("skips a recipient with no account, with the reason recorded (AC4)", async () => {
    await inboxChannel();

    await notify(
      "case.status_changed",
      { caseLabel: "case", trackingCode: "CASE-12", status: "approved", caseId: "case_12" },
      { user: "nobody@example.test", dedupeKey: "case-12" },
    );

    // Not an error: somebody with no account has no inbox. The delivery says so.
    const delivery = await prisma.notificationDelivery.findFirstOrThrow({
      where: { channelKind: "inbox" },
    });
    expect(delivery.status).toBe("SKIPPED");
    expect(delivery.error).toContain("no account");
    expect(await prisma.userNotification.count()).toBe(0);
  });

  it("keeps the email and the inbox as TWO deliveries of one event (T41.1d AC1)", async () => {
    await inboxChannel();
    await prisma.notificationChannel.create({
      data: {
        name: "SMTP",
        type: "EMAIL_SMTP",
        isDefault: true,
        isActive: true,
        config: { host: "h", port: 587, user: "u", password: "x", fromEmail: "a@b.co" },
      },
    });
    const user = await prisma.user.create({ data: { email: "b4@example.test" } });

    await notify(
      "case.status_changed",
      { caseLabel: "case", trackingCode: "CASE-13", status: "approved", caseId: "case_13" },
      { user: user.email!, dedupeKey: "case-13" },
    );

    const deliveries = await prisma.notificationDelivery.findMany({
      where: { eventKey: "case.status_changed" },
    });
    expect(deliveries).toHaveLength(2);
    expect(deliveries.map((d) => d.channelKind).sort()).toEqual(["email", "inbox"]);
  });

  it("`onlyKinds` narrows a send without touching the other routes (T41.3b)", async () => {
    await inboxChannel();
    await prisma.notificationChannel.create({
      data: {
        name: "SMTP",
        type: "EMAIL_SMTP",
        isDefault: true,
        isActive: true,
        config: { host: "h", port: 587, user: "u", password: "x", fromEmail: "a@b.co" },
      },
    });
    const user = await prisma.user.create({ data: { email: "b5@example.test" } });

    // The bulk path: do not send a hundred emails, but still tell them.
    await notify(
      "case.status_changed",
      { caseLabel: "case", trackingCode: "CASE-14", status: "approved", caseId: "case_14" },
      { user: user.email!, dedupeKey: "case-14", onlyKinds: ["inbox"] },
    );

    const deliveries = await prisma.notificationDelivery.findMany();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.channelKind).toBe("inbox");
  });
});
