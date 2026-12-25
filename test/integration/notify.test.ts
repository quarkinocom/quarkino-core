import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = {
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
};
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

async function seedDefaultChannel() {
  return prisma.notificationChannel.create({
    data: {
      name: "SMTP · default",
      type: "EMAIL_SMTP",
      isDefault: true,
      isActive: true,
      config: {
        host: "smtp.test",
        port: 587,
        user: "u",
        password: encryptSecret("p"),
        fromEmail: "no-reply@example.test",
      },
    },
  });
}

describe("notify() core (M10 T10.6)", () => {
  beforeEach(async () => {
    await resetDatabase();
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await syncNotificationEvents(prisma);
  });

  afterAll(async () => {
    await resetDatabase();
  });

  it("enqueues one delivery + a QUEUED row for an enabled user event", async () => {
    await seedDefaultChannel();
    await notify(
      "order.confirmation",
      { orderNumber: "ORD-1", formattedTotal: "€100" },
      {
        user: "vip@example.com",
        dedupeKey: "order-1",
      },
    );

    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    const [, jobData] = mockQueues.notificationDeliveryQueue.add.mock.calls[0]!;
    // The payload carries an ordered ROUTE since M41 T41.2a; a single-channel
    // configuration is a list of one, which is what every pre-M41 route became.
    expect(jobData).toMatchObject({ to: "vip@example.com", channelKind: "email" });
    expect(jobData.route).toEqual([{ channelId: expect.any(String), channelType: "EMAIL_SMTP" }]);
    expect(jobData.rendered.email.subject).toContain("confirmed");
    expect(jobData.rendered.email.html).toContain("ORD-1");
    // the job payload carries no secret
    expect(JSON.stringify(jobData)).not.toContain("smtp.test");

    const delivery = await prisma.notificationDelivery.findFirst({
      where: { eventKey: "order.confirmation" },
    });
    expect(delivery).toMatchObject({ status: "QUEUED", recipient: "vip@example.com" });
    // 9.9 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);

  it("is a no-op for a disabled event", async () => {
    await seedDefaultChannel();
    await prisma.notificationEvent.update({
      where: { key: "order.confirmation" },
      data: { isEnabled: false },
    });
    await notify(
      "order.confirmation",
      { orderNumber: "X", formattedTotal: "€1" },
      { user: "a@b.co" },
    );

    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    expect(await prisma.notificationDelivery.count()).toBe(0);
  });

  it("records SKIPPED (no enqueue) when no channel config exists", async () => {
    // No channel seeded.
    await notify("order.delivered", { orderNumber: "DEMO-9" }, { user: "a@b.co", dedupeKey: "d9" });

    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    const d = await prisma.notificationDelivery.findFirst({
      where: { eventKey: "order.delivered" },
    });
    expect(d?.status).toBe("SKIPPED");
  });

  it("resolves the ADMIN audience from ops_notification_emails", async () => {
    await seedDefaultChannel();
    await prisma.setting.create({
      data: {
        key: "ops_notification_emails",
        group: "notifications",
        label: "Ops emails",
        type: "TEXT",
        value: "ops@example.test",
      },
    });
    await notify(
      "form.lead_notification",
      {
        formTitle: "Concierge",
        submitterName: "A",
        submitterEmail: "a@b.co",
        submitterPhone: "-",
        fieldsText: "x",
      },
      { dedupeKey: "lead-1" },
    );

    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    const [, jobData] = mockQueues.notificationDeliveryQueue.add.mock.calls[0]!;
    expect(jobData.to).toBe("ops@example.test");
  });

  it("skips an admin event with no ops recipients configured", async () => {
    await seedDefaultChannel();
    await notify(
      "form.lead_notification",
      {
        formTitle: "C",
        submitterName: "A",
        submitterEmail: "a@b.co",
        submitterPhone: "-",
        fieldsText: "x",
      },
      { dedupeKey: "lead-2" },
    );
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    expect(await prisma.notificationDelivery.count()).toBe(0);
  });

  it("does not double-enqueue for a replayed dedupe key (idempotent)", async () => {
    await seedDefaultChannel();
    const args = [
      "order.confirmation",
      { orderNumber: "DEMO-2", formattedTotal: "€2" },
      { user: "a@b.co", dedupeKey: "order-2" },
    ] as const;
    await notify(...args);
    await notify(...args); // replay

    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    // One email. The event's inbox route turns the bare address away (no
    // account), and that skip carries no key, so it is not what this is about.
    expect(await prisma.notificationDelivery.count({ where: { channelKind: "email" } })).toBe(1);
  });

  it("never throws into the caller even if enqueue fails, and says the delivery was not enqueued (#1336)", async () => {
    await seedDefaultChannel();
    mockQueues.notificationDeliveryQueue.add.mockRejectedValueOnce(new Error("redis down"));
    const ask = () =>
      notify(
        "order.confirmation",
        { orderNumber: "DEMO-3", formattedTotal: "€3" },
        { user: "a@b.co", dedupeKey: "order-3" },
      );
    await expect(ask()).resolves.toEqual({
      accepted: 0,
      duplicates: 0,
      // The inbox route has no account to reach behind a bare address.
      skipped: ["no account for the inbox kind"],
      notEnqueued: 1,
      failed: 0,
    });
    // No row waits as QUEUED with no job behind it, and its key is free again.
    expect(
      await prisma.notificationDelivery.findMany({ where: { channelKind: "email" } }),
    ).toMatchObject([
      { status: "FAILED", error: expect.stringMatching(/^not_enqueued/), dedupeKey: null },
    ]);

    // The same fact asked again is a new delivery, not a duplicate of the lost one.
    await expect(ask()).resolves.toMatchObject({ accepted: 1, duplicates: 0, notEnqueued: 0 });
    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(2);
    expect(await prisma.notificationDelivery.count({ where: { status: "QUEUED" } })).toBe(1);
  });

  it("a recipient after the one the queue refused is still enqueued (#1336)", async () => {
    await seedDefaultChannel();
    mockQueues.notificationDeliveryQueue.add.mockRejectedValueOnce(new Error("redis down"));
    await expect(
      notify(
        "order.confirmation",
        { orderNumber: "DEMO-4", formattedTotal: "€4" },
        { user: "first@b.co, second@b.co", dedupeKey: "order-4" },
      ),
    ).resolves.toMatchObject({ accepted: 1, notEnqueued: 1 });
    expect(
      (
        await prisma.notificationDelivery.findMany({
          where: { channelKind: "email" },
          orderBy: { createdAt: "asc" },
        })
      ).map((row) => [row.recipient, row.status]),
    ).toEqual([
      ["first@b.co", "FAILED"],
      ["second@b.co", "QUEUED"],
    ]);
  });

  it("is a no-op for an unregistered event key", async () => {
    await seedDefaultChannel();
    await notify("nope.unknown", {}, { user: "a@b.co" });
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });
});
