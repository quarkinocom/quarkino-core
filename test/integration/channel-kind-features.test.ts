import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * A channel kind stops while its feature is off, and while the kill switch is
 * thrown (M72 T72.9).
 *
 * `sms_notifications` and `web_push_notifications` were declared, off by
 * default, and read by nothing: a configured SMS gateway sent whatever the
 * switch said. Each is now read by one function, `kindStoppedBecause`, beside
 * the kill switch, and every path a message of the kind can take asks it: the
 * send, the delivery worker, the operator's three test sends, and the admin's
 * channel create. The kill switch had no test at all; it is held here too,
 * because it now shares the reading.
 */

const mockQueues = {
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
};
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

/**
 * A push-only event, for this file: no shipped event declares push, and the
 * send path is held on it. SMS is addressed by phone number, which is
 * `notify-phone-addressing.test.ts`'s (#1289); `notify-push-addressing.test.ts`
 * has the reasoning for extending the registry this way, and every other key is
 * the real registry's.
 */
const { PUSH_EVENT } = vi.hoisted(() => ({ PUSH_EVENT: "test.push_only" }));
vi.mock("../../src/services/notifications/events/registry.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/services/notifications/events/registry.js")>();
  const { defineNotificationEvent } =
    await import("../../src/services/notifications/events/define.js");
  const pushEvent = defineNotificationEvent({
    key: PUSH_EVENT,
    label: "A push-only event",
    audience: { user: true },
    group: "order_lifecycle",
    transactional: true,
    channels: ["WEB_PUSH"],
    variables: ["orderNumber"],
    defaults: { subject: "Order {{orderNumber}}", body: "Your order {{orderNumber}} has shipped." },
  });
  return {
    ...actual,
    allNotificationEvents: () => [...actual.allNotificationEvents(), pushEvent],
    everyNotificationEvent: () => [...actual.everyNotificationEvent(), pushEvent],
    getEventDefinition: (key: string) =>
      key === PUSH_EVENT ? pushEvent : actual.getEventDefinition(key),
    hasEventDefinition: (key: string) => key === PUSH_EVENT || actual.hasEventDefinition(key),
  };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { createChannelForAdmin, testChannelForAdmin } =
  await import("../../src/services/notifications/channel-admin.service.js");
const { testEventForAdmin } =
  await import("../../src/services/notifications/event-admin.service.js");
const { testSendTemplateForAdmin } =
  await import("../../src/services/notifications/test-send.service.js");
const { processNotificationDelivery } =
  await import("../../src/lib/queue/workers/notification-delivery.worker.js");
const { CHANNEL_KINDS, CHANNEL_KIND_FEATURE, KIND_FOR_TYPE } =
  await import("../../src/services/notifications/channels/kinds.js");
const { KILL_SWITCH_KEY, KILL_SWITCH_SKIP_REASON } =
  await import("../../src/services/notifications/limits.js");
const { findProvider } = await import("../../src/services/notifications/providers/registry.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { hasFeature, isCoreFeature } = await import("../../src/services/features/registry.js");

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const EVENT = "account.phone_change_confirm";
const PHONE = "+393401234567";
const OPERATOR = { id: "operator-1", email: "admin@example.com" };
const OFF = "the sms_notifications feature is off";

const twilio = {
  accountSid: "AC00000000000000000000000000000001",
  authToken: "tok",
  fromNumber: "+15005550006",
  pricePerMessageMinor: 7,
  currencyCode: "EUR",
};

const gateway = () =>
  prisma.notificationChannel.create({
    data: { name: "Twilio", type: "SMS_TWILIO", isActive: true, isDefault: true, config: {} },
  });

const throwKillSwitch = () =>
  prisma.setting.upsert({
    where: { key: KILL_SWITCH_KEY },
    update: { value: true },
    create: {
      key: KILL_SWITCH_KEY,
      group: "notifications",
      label: "Kill switch",
      type: "BOOLEAN",
      value: true,
    },
  });

const PUSH_OFF = "the web_push_notifications feature is off";

const pushChannel = () =>
  prisma.notificationChannel.create({
    data: {
      name: "Web push",
      type: "WEB_PUSH",
      isDefault: true,
      isActive: true,
      config: {
        subject: "mailto:ops@example.test",
        publicKey: "BJ_test_public_key",
        privateKey: encryptSecret("test-private-key"),
      },
    },
  });

/** A person with one registered browser, and the push that would reach it. */
async function subscriber() {
  const user = await prisma.user.create({ data: { email: "pushy@example.com", role: "CUSTOMER" } });
  await prisma.pushSubscription.create({
    data: {
      userId: user.id,
      endpoint: "https://push.test/device",
      p256dh: encryptSecret("p256dh-key"),
      auth: encryptSecret("auth-key"),
      label: "Firefox",
    },
  });
  return user;
}

const pushes = () => prisma.notificationDelivery.findMany({ where: { eventKey: PUSH_EVENT } });

let providerSend: ReturnType<typeof vi.spyOn>;
let pushSend: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  await resetDatabase();
  mockQueues.notificationDeliveryQueue.add.mockClear();
  await syncNotificationEvents(prisma);
  // Nothing here may reach a gateway: every case below is one that must not try.
  providerSend = vi.spyOn(findProvider("SMS_TWILIO")!, "send");
  pushSend = vi.spyOn(findProvider("WEB_PUSH")!, "send");
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => resetDatabase());

describe("every kind answers whether a feature stops it", () => {
  it("names a feature for each metered kind, and one that exists and can be switched off", () => {
    expect(Object.keys(CHANNEL_KIND_FEATURE).sort()).toEqual([...CHANNEL_KINDS].sort());
    for (const feature of Object.values(CHANNEL_KIND_FEATURE)) {
      if (feature === null) continue;
      expect(hasFeature(feature), feature).toBe(true);
      expect(isCoreFeature(feature), feature).toBe(false);
    }
    expect(CHANNEL_KIND_FEATURE.sms).toBe("sms_notifications");
    expect(CHANNEL_KIND_FEATURE.push).toBe("web_push_notifications");
  });
});

describe("the send records a message of a switched-off kind SKIPPED, with the reason", () => {
  it("skips a push while its feature is off, and queues it once it is on", async () => {
    await pushChannel();
    const user = await subscriber();
    await notify(PUSH_EVENT, { orderNumber: "ORD-1" }, { user: user.email!, dedupeKey: "off" });
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    expect(await pushes()).toMatchObject([{ status: "SKIPPED", error: PUSH_OFF }]);

    await setFeature("web_push_notifications", true);
    await notify(PUSH_EVENT, { orderNumber: "ORD-1" }, { user: user.email!, dedupeKey: "on" });
    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    expect((await pushes()).map((row) => row.status).sort()).toEqual(["QUEUED", "SKIPPED"]);
  });

  it("skips it on the kill switch, with the feature on", async () => {
    await pushChannel();
    const user = await subscriber();
    await setFeature("web_push_notifications", true);
    await throwKillSwitch();
    await notify(PUSH_EVENT, { orderNumber: "ORD-1" }, { user: user.email! });
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    expect(await pushes()).toMatchObject([{ status: "SKIPPED", error: KILL_SWITCH_SKIP_REASON }]);
  });
});

describe("the delivery worker stops a message queued before the switch went off", () => {
  it("records it SKIPPED and never calls the provider", async () => {
    await pushChannel();
    const user = await subscriber();
    await setFeature("web_push_notifications", true);
    await notify(PUSH_EVENT, { orderNumber: "ORD-1" }, { user: user.email! });
    const [, data] = mockQueues.notificationDeliveryQueue.add.mock.calls[0]!;

    await setFeature("web_push_notifications", false);
    await processNotificationDelivery({ data } as Job<typeof data>);

    expect(pushSend).not.toHaveBeenCalled();
    const [row] = await pushes();
    expect(row).toMatchObject({ status: "SKIPPED", error: PUSH_OFF });
    const attempts = await prisma.notificationAttempt.findMany({
      where: { deliveryId: row!.id },
    });
    expect(attempts).toMatchObject([{ outcome: "REFUSED", error: PUSH_OFF }]);
  });
});

describe("the admin cannot add a channel of a switched-off kind", () => {
  it("refuses an SMS gateway while SMS is off, naming the feature, and stores nothing", async () => {
    await expect(
      createChannelForAdmin({ name: "Twilio", type: "SMS_TWILIO", config: twilio }),
    ).rejects.toMatchObject({
      messageKey: "notification.channel_kind_feature_off",
      messageParams: { kind: "sms", feature: "sms_notifications" },
    });
    expect(await prisma.notificationChannel.count()).toBe(0);

    // A kind that is part of notifications is untouched by it.
    await createChannelForAdmin({
      name: "SMTP",
      type: "EMAIL_SMTP",
      config: { host: "smtp.test", port: 587, user: "u", password: "p", fromEmail: "a@b.test" },
    });
    // And once somebody decides SMS may spend, it is offered.
    await setFeature("sms_notifications", true);
    await createChannelForAdmin({ name: "Twilio", type: "SMS_TWILIO", config: twilio });
    expect((await prisma.notificationChannel.findMany()).map((row) => row.type).sort()).toEqual([
      "EMAIL_SMTP",
      "SMS_TWILIO",
    ]);
  });

  it("keeps a gateway created while SMS was on, when it goes off", async () => {
    await setFeature("sms_notifications", true);
    const created = await createChannelForAdmin({
      name: "Twilio",
      type: "SMS_TWILIO",
      config: twilio,
    });
    await setFeature("sms_notifications", false);
    expect(
      await prisma.notificationChannel.findUnique({ where: { id: created.id } }),
    ).not.toBeNull();
  });
});

describe("an operator's test send meets the same switches an ordinary send does", () => {
  it("refuses a test through an SMS gateway, by feature and by kill switch", async () => {
    const channel = await gateway();
    expect(await testChannelForAdmin(channel.id, OPERATOR)).toEqual({
      ok: false,
      blockedBy: "feature_off",
      error: "notification.test_kind_feature_off",
    });

    await setFeature("sms_notifications", true);
    await throwKillSwitch();
    expect(await testChannelForAdmin(channel.id, OPERATOR)).toEqual({
      ok: false,
      blockedBy: "kill_switch",
      error: "notification.test_kill_switch",
    });
    expect(providerSend).not.toHaveBeenCalled();
  });

  it("🔴 an event's test by text goes to the operator's own phone, with no email needed", async () => {
    await gateway();
    await setFeature("sms_notifications", true);
    const operator = await prisma.user.create({
      data: { role: "ADMIN", phone: PHONE, phoneVerifiedAt: new Date() },
    });
    providerSend.mockResolvedValueOnce(undefined);
    expect(await testEventForAdmin(EVENT, { id: operator.id, email: null })).toEqual({
      ok: true,
      blockedBy: null,
    });
    expect(providerSend.mock.calls[0]![1]).toMatchObject({ to: PHONE });

    await prisma.user.update({ where: { id: operator.id }, data: { phoneVerifiedAt: null } });
    await expect(
      testEventForAdmin(EVENT, { id: operator.id, email: "operator@example.com" }),
    ).rejects.toMatchObject({ messageKey: "notification.test_send_phone_unverified" });
    expect(providerSend).toHaveBeenCalledOnce();
  });

  it("refuses an event's test through a switched-off kind", async () => {
    await gateway();
    expect(await testEventForAdmin(EVENT, OPERATOR)).toMatchObject({
      ok: false,
      blockedBy: "feature_off",
      error: "notification.test_kind_feature_off",
    });
    expect(providerSend).not.toHaveBeenCalled();
  });

  it("refuses an event's test while the feature the event belongs to is off", async () => {
    await setFeature("public_profiles", false);
    expect(await testEventForAdmin("profile.approved", OPERATOR)).toEqual({
      ok: false,
      blockedBy: "feature_off",
      error: "notification.test_event_feature_off",
    });
  });

  it("records a template's test SKIPPED, with the reason an ordinary send records", async () => {
    await gateway();
    const operator = await prisma.user.create({
      data: {
        email: "operator@example.com",
        role: "ADMIN",
        emailVerifiedAt: new Date(),
        phone: PHONE,
        phoneVerifiedAt: new Date(),
      },
    });
    const result = await testSendTemplateForAdmin(EVENT, "sms", "USER", "en", operator.id);
    expect(result).toMatchObject({ status: "SKIPPED", error: OFF });

    await setFeature("public_profiles", false);
    const byEvent = await testSendTemplateForAdmin(
      "profile.approved",
      "email",
      "USER",
      "en",
      operator.id,
    );
    expect(byEvent).toMatchObject({
      status: "SKIPPED",
      error: "the public_profiles feature this event belongs to is off",
    });
  });
});

describe("the kinds that are part of notifications are never stopped by a feature", () => {
  it("maps no feature to email or inbox", () => {
    expect(CHANNEL_KIND_FEATURE.email).toBeNull();
    expect(CHANNEL_KIND_FEATURE.inbox).toBeNull();
    // Every shipped provider type has a kind the table answers for.
    for (const kind of Object.values(KIND_FOR_TYPE))
      expect(kind in CHANNEL_KIND_FEATURE).toBe(true);
  });
});
