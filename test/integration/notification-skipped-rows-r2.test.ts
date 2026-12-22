import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * Round 2: F-548. A skipped delivery names the account it was for and the
 * transport of the kind it would have used.
 */
const mockQueues = {
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
};
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");

await composeFirstParty();
afterAll(() => undefined);

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await setFeature("sms_notifications", true);
  await syncNotificationEvents(prisma);
});

describe("notify() — F-548 the rows of a skipped send", () => {
  it("🔴 F-548: a skipped sms row carries the account and an sms transport, not EMAIL_SMTP", async () => {
    const user = await prisma.user.create({
      data: { email: "sara@example.test", phone: "+989121234567", locale: "en" },
    });
    await prisma.setting.upsert({
      where: { key: "notifications_metered_kill_switch" },
      update: { value: true },
      create: {
        key: "notifications_metered_kill_switch",
        value: true,
        label: "kill switch",
        group: "notifications",
        type: "BOOLEAN",
      },
    });

    await notify(
      "auth.otp_code_sms",
      { code: "123456", expiresAt: "soon" },
      { accounts: [user.id] },
    );

    const rows = await prisma.notificationDelivery.findMany({
      where: { eventKey: "auth.otp_code_sms" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "SKIPPED", channelKind: "sms", userId: user.id });
    expect(rows[0]!.channelType.startsWith("SMS_")).toBe(true);
  });
});
