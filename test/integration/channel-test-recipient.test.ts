import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { setFeature } from "../helpers/features.js";
import { testChannelForAdmin } from "../../src/services/notifications/channel-admin.service.js";
import { testEventForAdmin } from "../../src/services/notifications/event-admin.service.js";
import { findProvider } from "../../src/services/notifications/providers/registry.js";
import { encryptSecret } from "../../src/lib/crypto/secret-box.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * What a channel's test is sent to, by the channel's kind (F-239, F-542).
 * The providers are spied on at their boundary: nothing here reaches a gateway.
 */
await composeFirstParty();

const sms = () =>
  prisma.notificationChannel.create({
    data: { name: "Twilio", type: "SMS_TWILIO", isActive: true, isDefault: true, config: {} },
  });
const push = () =>
  prisma.notificationChannel.create({
    data: {
      name: "Web push",
      type: "WEB_PUSH",
      isActive: true,
      config: {
        subject: "mailto:ops@example.test",
        publicKey: "BJ_public",
        privateKey: encryptSecret("private"),
      },
    },
  });
const inbox = () =>
  prisma.notificationChannel.create({
    data: { name: "Inbox", type: "INBOX", isActive: true, config: {} },
  });

let smsSend: ReturnType<typeof vi.spyOn>;
let pushSend: ReturnType<typeof vi.spyOn>;
let inboxSend: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  await resetDatabase();
  await setFeature("sms_notifications", true);
  await setFeature("web_push_notifications", true);
  smsSend = vi.spyOn(findProvider("SMS_TWILIO")!, "send").mockResolvedValue(undefined as never);
  pushSend = vi.spyOn(findProvider("WEB_PUSH")!, "send").mockResolvedValue(undefined as never);
  inboxSend = vi.spyOn(findProvider("INBOX")!, "send").mockResolvedValue(undefined as never);
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => resetDatabase());

const operator = (data: Record<string, unknown> = {}) =>
  prisma.user.create({
    data: { email: `op-${Math.random()}@example.test`, role: "ADMIN", ...data },
  });

describe("a channel's test goes where its kind is addressed", () => {
  it("🔴 F-239: an SMS test goes to the operator's verified phone, not to their email", async () => {
    const channel = await sms();
    const op = await operator({ phone: "+393401234567", phoneVerifiedAt: new Date() });

    expect(await testChannelForAdmin(channel.id, { id: op.id, email: op.email })).toEqual({
      ok: true,
      blockedBy: null,
    });
    expect(smsSend.mock.calls[0]![1]).toMatchObject({ to: "+393401234567" });
  });

  it("🔴 F-239: a push test goes to the account of an operator with a registered browser", async () => {
    const channel = await push();
    const op = await operator();
    await prisma.pushSubscription.create({
      data: {
        userId: op.id,
        endpoint: "https://push.test/device",
        p256dh: encryptSecret("p"),
        auth: encryptSecret("a"),
      },
    });

    expect(await testChannelForAdmin(channel.id, { id: op.id, email: op.email })).toMatchObject({
      ok: true,
    });
    expect(pushSend.mock.calls[0]![1]).toMatchObject({ to: op.id });
  });

  it("🔴 F-239: an inbox test goes to the account", async () => {
    const channel = await inbox();
    const op = await operator();
    expect(await testChannelForAdmin(channel.id, { id: op.id, email: op.email })).toMatchObject({
      ok: true,
    });
    expect(inboxSend.mock.calls[0]![1]).toMatchObject({ to: op.id });
  });

  it("refuses with the kind's own localized 400 when the operator cannot be reached on it", async () => {
    const op = await operator();
    await expect(
      testChannelForAdmin((await sms()).id, { id: op.id, email: op.email }),
    ).rejects.toMatchObject({
      statusCode: 400,
      messageKey: "notification.test_send_phone_unverified",
    });
    await expect(
      testChannelForAdmin((await push()).id, { id: op.id, email: op.email }),
    ).rejects.toMatchObject({
      statusCode: 400,
      messageKey: "notification.test_send_no_push_device",
    });
    expect(smsSend).not.toHaveBeenCalled();
    expect(pushSend).not.toHaveBeenCalled();
  });

  it("🔴 F-542: an operator with no email can test a channel that is not an email", async () => {
    const channel = await inbox();
    const op = await operator({ email: null });
    expect(await testChannelForAdmin(channel.id, { id: op.id, email: null })).toMatchObject({
      ok: true,
    });
  });

  it("🔴 F-239: a gateway that needs an approved pattern, with none on the channel, is a failed test and not a 500", async () => {
    const channel = await sms();
    const op = await operator({ phone: "+393401234567", phoneVerifiedAt: new Date() });
    const provider = findProvider("SMS_TWILIO")!;
    const original = provider.renderContract;
    Object.defineProperty(provider, "renderContract", { value: "pattern", configurable: true });
    try {
      expect(await testChannelForAdmin(channel.id, { id: op.id, email: op.email })).toEqual({
        ok: false,
        blockedBy: null,
        error: "notification.test_render_refused",
      });
    } finally {
      Object.defineProperty(provider, "renderContract", { value: original, configurable: true });
    }
    expect(smsSend).not.toHaveBeenCalled();
  });
});

describe("an event's test goes where its route's kind is addressed (#259)", () => {
  const KEY = "account.welcome";
  /** The event routed by this one kind, to this channel. */
  async function routed(channelKind: string, channelId: string) {
    await prisma.notificationEvent.create({
      data: {
        key: KEY,
        label: "Welcome",
        channels: { create: { channelKind, audience: "USER", isEnabled: true, channelId } },
        templates: {
          create: {
            channelKind,
            audience: "USER",
            locale: "en",
            subject: "Welcome",
            body: "Hello {{firstName}}",
          },
        },
      },
    });
  }

  it("🔴 a text goes to the operator's verified phone, and none is refused as the channel's test is", async () => {
    await routed("sms", (await sms()).id);
    // No email on the account: a text needs none.
    const op = await operator({
      email: null,
      phone: "+393401234567",
      phoneVerifiedAt: new Date(),
    });
    expect(await testEventForAdmin(KEY, { id: op.id, email: null })).toEqual({
      ok: true,
      blockedBy: null,
    });
    expect(smsSend.mock.calls[0]![1]).toMatchObject({ to: "+393401234567" });

    const without = await operator();
    await expect(
      testEventForAdmin(KEY, { id: without.id, email: without.email }),
    ).rejects.toMatchObject({
      statusCode: 400,
      messageKey: "notification.test_send_phone_unverified",
    });
  });

  it("🔴 an inbox message goes to the account", async () => {
    await routed("inbox", (await inbox()).id);
    const op = await operator();
    expect(await testEventForAdmin(KEY, { id: op.id, email: op.email })).toMatchObject({
      ok: true,
    });
    expect(inboxSend.mock.calls[0]![1]).toMatchObject({ to: op.id });
  });
});
