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
const { everyNotificationEvent } =
  await import("../../src/services/notifications/events/registry.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A paying member who never subscribed to the newsletter still hears about their
 * own contract (#671).
 *
 * `membership.expiring` and `membership.allowance_low` were declared
 * `transactional: false`, which routes them through `consent.ts`'s marketing
 * gate. The result was silent and precisely inverted: the member most deliberate
 * about their inbox — the one who did not tick the newsletter box — was the one
 * never told their membership was ending.
 *
 * The flag is now correct. This file is what stops it drifting back, because a
 * flag flip is invisible in a diff review and has no other symptom until
 * somebody's membership lapses.
 */

const MEMBER = "member-no-newsletter@example.com";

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

describe("membership reminders reach a member with no marketing consent (#671)", () => {
  beforeEach(async () => {
    await resetDatabase();
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await syncNotificationEvents(prisma);
    await seedDefaultChannel();
  });

  afterAll(async () => {
    await resetDatabase();
  });

  it("has no NewsletterSubscriber row for the member — the precondition", async () => {
    // Asserted rather than assumed. If a fixture ever seeds consent for this
    // address, every assertion below would pass for the wrong reason and the
    // guard would be worthless while looking green.
    expect(await prisma.newsletterSubscriber.count({ where: { email: MEMBER } })).toBe(0);
  });

  for (const eventKey of ["membership.expiring", "membership.allowance_low"] as const) {
    it(`delivers ${eventKey} rather than skipping it for no consent`, async () => {
      await notify(
        eventKey,
        {
          firstName: "Ada",
          planName: "Gold",
          endsAt: "2026-10-01",
          remaining: "3",
          unit: "consultations",
        },
        { user: MEMBER, dedupeKey: `${eventKey}-671` },
      );

      // The specific rows this send would touch, never a global count: the
      // suppression writes a SKIPPED delivery rather than nothing at all, so
      // "did it send" and "did it exist" are different questions.
      const deliveries = await prisma.notificationDelivery.findMany({
        where: { eventKey, recipient: MEMBER },
        select: { status: true, error: true },
      });

      expect(deliveries).toHaveLength(1);
      expect(
        deliveries[0]!.error,
        "the member was refused for want of a consent this message never needed",
      ).toBeNull();
      expect(deliveries[0]!.status).toBe("QUEUED");
      expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    });
  }

  it("declares both as transactional, which is what the send path reads", async () => {
    // The behavioural assertions above are what matter; this one names the
    // cause, so a failure says which flag moved rather than only that a member
    // stopped hearing from us.
    for (const key of ["membership.expiring", "membership.allowance_low"]) {
      const definition = everyNotificationEvent().find((event) => event.key === key);
      expect(definition?.transactional, `${key} must be transactional (#671)`).toBe(true);
    }
  });

  it("leaves genuine marketing gated — the fix is not 'everything is transactional'", async () => {
    // The counter-assertion. Without it this file would pass just as well
    // against a change that removed the consent gate altogether, which is the
    // opposite defect and a lawful-basis problem rather than a product one.
    await notify(
      "cart.abandoned_reminder",
      { firstName: "Ada", cartUrl: "https://example.test/cart" },
      { user: MEMBER, dedupeKey: "cart-671" },
    );

    const deliveries = await prisma.notificationDelivery.findMany({
      where: { eventKey: "cart.abandoned_reminder", recipient: MEMBER },
      select: { status: true, error: true },
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.status).toBe("SKIPPED");
    expect(deliveries[0]!.error).toMatch(/marketing consent/);
  });
});
