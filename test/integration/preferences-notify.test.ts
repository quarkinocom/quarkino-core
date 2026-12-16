import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * What a person has switched off is not sent to them (M34 T34.6a AC2).
 *
 * `notify()` is real here — mocking it would leave the only interesting claim
 * ("the send is skipped, and the log says why") asserted against a mock of the
 * thing under test.
 *
 * The half that matters most is the negative one: an account that opted out of
 * delivery updates still receives its receipt. A preference that quietly
 * widened into "stop emailing me" would be a customer who never learns they
 * were charged.
 */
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

const ORDER_UPDATES = "notifications.order_updates";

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
        pass: encryptSecret("p"),
        fromEmail: "no-reply@example.test",
      },
    },
  });
}

const jobs = () => mockQueues.notificationDeliveryQueue.add.mock.calls.map((c) => c[1]);

const deliveriesFor = (recipient: string) =>
  prisma.notificationDelivery.findMany({ where: { recipient } });

const ORDER_CONTEXT = { orderNumber: "ORD-1", formattedTotal: "€100", trackingCode: "TRK" };

describe("a notification somebody switched off (M34 T34.6a AC2)", () => {
  beforeEach(async () => {
    await resetDatabase();
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await syncNotificationEvents(prisma);
    await seedDefaultChannel();
  });
  afterAll(async () => resetDatabase());

  it("is not sent, and the delivery log says which preference stopped it", async () => {
    await prisma.user.create({
      data: { email: "quiet@example.test", preferences: { [ORDER_UPDATES]: false } },
    });

    await notify("order.shipped", ORDER_CONTEXT, { user: "quiet@example.test", dedupeKey: "s1" });

    expect(jobs()).toHaveLength(0);
    const [delivery] = await deliveriesFor("quiet@example.test");
    expect(delivery?.status).toBe("SKIPPED");
    // "I never got the email" is answerable from the log rather than a guess —
    // and a SKIPPED row with no reason answers nothing.
    expect(delivery?.error).toContain(ORDER_UPDATES);
  });

  it("still reaches somebody who has not switched it off", async () => {
    await prisma.user.create({ data: { email: "loud@example.test" } });

    await notify("order.shipped", ORDER_CONTEXT, { user: "loud@example.test", dedupeKey: "s2" });

    // Without this half, a `notify()` that had simply stopped working would
    // satisfy the assertion above.
    expect(jobs()).toHaveLength(1);
    expect((await deliveriesFor("loud@example.test"))[0]?.status).toBe("QUEUED");
  });

  it("skips only the opted-out recipient of a shared send", async () => {
    await prisma.user.create({
      data: { email: "quiet@example.test", preferences: { [ORDER_UPDATES]: false } },
    });
    await prisma.user.create({ data: { email: "loud@example.test" } });

    await notify("order.shipped", ORDER_CONTEXT, {
      user: ["quiet@example.test", "loud@example.test"],
      dedupeKey: "s3",
    });

    expect(jobs().map((job) => job.to)).toEqual(["loud@example.test"]);
    expect((await deliveriesFor("quiet@example.test"))[0]?.status).toBe("SKIPPED");
  });

  it("still sends the receipt to the same account — the opt-out is not a mute button", async () => {
    await prisma.user.create({
      data: { email: "quiet@example.test", preferences: { [ORDER_UPDATES]: false } },
    });

    await notify("order.confirmation", ORDER_CONTEXT, {
      user: "quiet@example.test",
      dedupeKey: "c1",
    });

    // `order.confirmation` is protected by `silenceable.ts`, so no preference
    // can name it and this send has nothing to consult.
    expect(jobs()).toHaveLength(1);
    expect((await deliveriesFor("quiet@example.test"))[0]?.status).toBe("QUEUED");
  });

  it("and still tells them support signed in as them", async () => {
    await prisma.user.create({
      data: { email: "quiet@example.test", preferences: { [ORDER_UPDATES]: false } },
    });

    await notify(
      "account.support_access",
      { firstName: "Sara", at: "today" },
      { user: "quiet@example.test", dedupeKey: "a1" },
    );

    // The owner's ruling, 2026-08-26: a non-suppressible security notice. An
    // instance may switch the whole event off by policy; a customer may not
    // silently lose it.
    expect(jobs()).toHaveLength(1);
  });

  it("leaves an address with no account alone", async () => {
    await notify("order.shipped", ORDER_CONTEXT, { user: "nobody@example.test", dedupeKey: "s4" });

    // Somebody who has no account has expressed no preference, and a lookup
    // that missed must never read as an opt-out.
    expect(jobs()).toHaveLength(1);
  });

  it("ignores a stored answer to a preference that no longer exists", async () => {
    await prisma.user.create({
      data: {
        email: "quiet@example.test",
        preferences: { "notifications.retired_last_year": false },
      },
    });

    await notify("order.shipped", ORDER_CONTEXT, { user: "quiet@example.test", dedupeKey: "s5" });

    expect(jobs()).toHaveLength(1);
  });
});
