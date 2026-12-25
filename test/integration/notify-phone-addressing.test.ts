import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * An SMS is addressed to a phone number, and an email to an email address (#1289).
 *
 * The defect: `notify()` parsed every recipient as an email address, so a
 * phone number was dropped before anything was written. The one event sent by
 * SMS, the phone change's code (#1086), is addressed to the new number, and so
 * it went to nobody, with no delivery row to say so. The phone change's own
 * tests mock `notify`, and say that they do; this file does not.
 *
 * Each kind takes the address it can deliver to, and a recipient of another
 * shape is a recorded SKIP naming the kind: never a phone number handed to
 * SMTP, never an email address handed to a gateway, never silence.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { asUser } = await import("../helpers/actors.js");
const { asCookieUser } = await import("../helpers/step-up.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { CHANNEL_ADDRESS, CHANNEL_KINDS } =
  await import("../../src/services/notifications/channels/kinds.js");

const PHONE = "+393401234567";
const CODE_EVENT = "account.phone_change_confirm";
const context = { firstName: "Maya", code: "123456", expiresAt: "2026-09-29T10:00:00.000Z" };

type Job = { to: string; channelKind: string };
const jobs = (): Job[] =>
  mockQueues.notificationDeliveryQueue.add.mock.calls.map((call) => call[1] as Job);
const deliveries = (eventKey: string) =>
  prisma.notificationDelivery.findMany({ where: { eventKey }, orderBy: { createdAt: "asc" } });

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await resetDatabase();
});
beforeEach(async () => {
  await resetDatabase();
  mockQueues.notificationDeliveryQueue.add.mockClear();
  await syncNotificationEvents(prisma);
  await setFeature("sms_notifications", true);
  await prisma.notificationChannel.createMany({
    data: [
      { name: "Twilio", type: "SMS_TWILIO", isActive: true, isDefault: true, config: {} },
      {
        name: "SMTP",
        type: "EMAIL_SMTP",
        isActive: true,
        isDefault: true,
        config: {
          host: "smtp.test",
          port: 587,
          user: "u",
          password: encryptSecret("p"),
          fromEmail: "no-reply@example.test",
        },
      },
    ],
  });
});

describe("an SMS reaches the number it is addressed to", () => {
  it("queues the code to the phone number, and records it", async () => {
    await notify(CODE_EVENT, context, { user: PHONE, dedupeKey: "code" });

    expect(jobs()).toMatchObject([{ to: PHONE, channelKind: "sms" }]);
    expect(await deliveries(CODE_EVENT)).toMatchObject([
      { status: "QUEUED", recipient: PHONE, channelKind: "sms" },
    ]);
  });

  it("reads the number in the form it would be dialled", async () => {
    await notify(CODE_EVENT, context, { user: "0039 340 123 4567" });
    expect(jobs()).toMatchObject([{ to: PHONE }]);
  });
});

describe("a recipient a kind cannot deliver to is a recorded skip", () => {
  it("does not hand an email address to an SMS gateway", async () => {
    await notify(CODE_EVENT, context, { user: "maya@example.com" });
    expect(jobs()).toEqual([]);
    expect(await deliveries(CODE_EVENT)).toMatchObject([
      {
        status: "SKIPPED",
        recipient: "maya@example.com",
        error: "no phone number for the sms kind",
      },
    ]);
  });

  it("does not hand a phone number to SMTP, and still mails the address beside it", async () => {
    await notify(
      "order.confirmation",
      { orderNumber: "ORD-1", formattedTotal: "€100" },
      { user: [PHONE, "buyer@example.com"], dedupeKey: "order-1" },
    );
    // The email kind's answer: the confirmation also has an inbox route, which
    // is the account's and asked of nobody here.
    expect(jobs().filter((job) => job.channelKind === "email")).toMatchObject([
      { to: "buyer@example.com", channelKind: "email" },
    ]);
    const rows = (await deliveries("order.confirmation")).filter(
      (row) => row.channelKind === "email",
    );
    expect(rows.map((row) => [row.recipient, row.status, row.error]).sort()).toEqual([
      [PHONE, "SKIPPED", "no email address for the email kind"],
      ["buyer@example.com", "QUEUED", null],
    ]);
  });

  it("answers the question for every kind", () => {
    expect(Object.keys(CHANNEL_ADDRESS).sort()).toEqual([...CHANNEL_KINDS].sort());
    expect(CHANNEL_ADDRESS.sms).toBe("phone");
    expect(CHANNEL_ADDRESS.email).toBe("email");
  });
});

describe("the phone change sends its code, end to end (#1086)", () => {
  it("queues the code to the new number, and the notice to the account's address", async () => {
    const user = await asUser(app);
    const res = await app.inject({
      method: "PATCH",
      url: "/me/profile",
      headers: await asCookieUser(app, user.cookie),
      payload: { phone: PHONE },
    });
    expect(res.statusCode).toBe(200);

    expect(await deliveries(CODE_EVENT)).toMatchObject([
      { status: "QUEUED", recipient: PHONE, channelKind: "sms" },
    ]);
    expect(await deliveries("account.phone_change_requested")).toMatchObject([
      { status: "QUEUED", recipient: user.email, channelKind: "email" },
    ]);
    expect(
      jobs()
        .map((job) => [job.channelKind, job.to])
        .sort(),
    ).toEqual([
      ["email", user.email],
      ["sms", PHONE],
    ]);
  });
});
