import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Round 2: F-543 (the limits' overrides are per kind) and F-544 (a channel's
 * health says why in a key, never in the transport's words).
 */
vi.mock("../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { effectiveLimitsFor } = await import("../../src/services/notifications/limits.js");
const { recordChannelFailure, breakerStateOf } =
  await import("../../src/services/notifications/channel-health.service.js");

beforeEach(async () => {
  await resetDatabase();
});

const set = (key: string, value: number) =>
  prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, value, label: key, group: "notifications", type: "NUMBER" },
  });

const DECLARED = { maxAttempts: 3, ratePerWindow: 5, windowSeconds: 1 };

describe("F-543 — effectiveLimitsFor", () => {
  it("🔴 F-543: a kind's own override applies to that kind alone, over the one for every kind", async () => {
    await set("notifications_channel_rate_per_window", 10);
    await set("notifications_channel_rate_per_window_chat", 99);

    expect((await effectiveLimitsFor(DECLARED, "chat")).ratePerWindow).toBe(99);
    // Another kind has the override for every kind, not the chat's.
    expect((await effectiveLimitsFor(DECLARED, "sms")).ratePerWindow).toBe(10);
    // What nothing overrides is what the plugin declares.
    expect((await effectiveLimitsFor(DECLARED, "chat")).maxAttempts).toBe(3);
  });

  it("F-543: with only a kind's key, the other kinds keep what their plugins declare", async () => {
    await set("notifications_channel_max_attempts_email", 7);
    expect((await effectiveLimitsFor(DECLARED, "email")).maxAttempts).toBe(7);
    expect((await effectiveLimitsFor(DECLARED, "sms")).maxAttempts).toBe(3);
  });
});

describe("F-544 — a channel's health does not carry the transport's words", () => {
  it("🔴 F-544: a failure is stored and served as a reason key, and the secret in the vendor text goes nowhere", async () => {
    const channel = await prisma.notificationChannel.create({
      data: { name: "smtp", type: "EMAIL_SMTP", isActive: true, config: {} },
    });
    const vendorText = "Invalid login: 535 5.7.8 authentication failed with key SECRET-KEY-123";

    await recordChannelFailure(channel.id, channel.name, "retry_elsewhere", vendorText);

    const row = await prisma.notificationChannelHealth.findFirstOrThrow({
      where: { channelId: channel.id },
    });
    expect(row.lastError).toBe("notification.provider_failed_auth");
    const served = breakerStateOf(row);
    expect(served.lastError).toBe("notification.provider_failed_auth");
    expect(JSON.stringify(served)).not.toContain("SECRET-KEY-123");
  });

  it("F-544: a row written before this held raw text, and is classified when it is read", async () => {
    const served = breakerStateOf({
      consecutiveOutages: 1,
      openedAt: null,
      cooldownUntil: null,
      lastSuccessAt: null,
      lastFailureAt: new Date(),
      lastError: "connect ECONNREFUSED 10.0.0.5:587 for user admin@secret-host",
      successCount: 0,
      failureCount: 1,
    });
    expect(served.lastError).toBe("notification.provider_failed_connection");
    expect(JSON.stringify(served)).not.toContain("secret-host");
  });
});
