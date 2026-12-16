import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * T10.2 — a light round-trip over the new notification tables + their
 * constraints. The engine (registry, notify(), worker) is built on top of this
 * in later tasks; here we just prove the schema shape and the guards it must
 * enforce (unique names, routing tuple, template tuple, dedupe key).
 */
describe("notifications schema (M10 T10.2)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await resetDatabase();
  });

  it("round-trips a channel, event, route, template, and delivery", async () => {
    const channel = await prisma.notificationChannel.create({
      data: { name: "SMTP · default", type: "EMAIL_SMTP", config: { host: "smtp.test" } },
    });
    const event = await prisma.notificationEvent.create({
      data: { key: "order.confirmation", label: "Order confirmation", audienceUser: true },
    });
    const route = await prisma.notificationEventChannel.create({
      data: {
        eventKey: event.key,
        channelKind: "email",
        audience: "USER",
        channelId: channel.id,
      },
    });
    const template = await prisma.notificationTemplate.create({
      data: {
        eventKey: event.key,
        channelKind: "email",
        audience: "USER",
        subject: "Thank you",
        body: "Hi {{firstName}}",
      },
    });
    const delivery = await prisma.notificationDelivery.create({
      data: {
        eventKey: event.key,
        channelType: "EMAIL_SMTP",
        channelId: channel.id,
        audience: "USER",
        recipient: "vip@example.com",
        dedupeKey: "order.confirmation:ord_1",
      },
    });

    expect(route.isEnabled).toBe(true);
    expect(template.isCustomized).toBe(false);
    expect(delivery.status).toBe("QUEUED");
    expect(delivery.attempts).toBe(0);
  });

  it("enforces a unique channel name", async () => {
    await prisma.notificationChannel.create({
      data: { name: "SMTP · orders", type: "EMAIL_SMTP", config: {} },
    });
    await expect(
      prisma.notificationChannel.create({
        data: { name: "SMTP · orders", type: "EMAIL_SMTP", config: {} },
      }),
    ).rejects.toThrow();
  });

  it("enforces one route + one template per (event, kind, audience)", async () => {
    await prisma.notificationEvent.create({ data: { key: "welcome", label: "Welcome" } });

    await prisma.notificationEventChannel.create({
      data: { eventKey: "welcome", channelKind: "email", audience: "USER" },
    });
    await expect(
      prisma.notificationEventChannel.create({
        data: { eventKey: "welcome", channelKind: "email", audience: "USER" },
      }),
    ).rejects.toThrow();

    await prisma.notificationTemplate.create({
      data: {
        eventKey: "welcome",
        channelKind: "email",
        audience: "USER",
        subject: "s",
        body: "b",
      },
    });
    await expect(
      prisma.notificationTemplate.create({
        data: {
          eventKey: "welcome",
          channelKind: "email",
          audience: "USER",
          subject: "s2",
          body: "b2",
        },
      }),
    ).rejects.toThrow();
  });

  it("enforces a unique delivery dedupe key (idempotency guard)", async () => {
    await prisma.notificationEvent.create({ data: { key: "otp.code", label: "OTP" } });
    const base = {
      eventKey: "otp.code",
      channelType: "EMAIL_SMTP" as const,
      channelKind: "email",
      audience: "USER" as const,
      recipient: "a@b.co",
      dedupeKey: "otp.code:same",
    };
    await prisma.notificationDelivery.create({ data: base });
    await expect(prisma.notificationDelivery.create({ data: base })).rejects.toThrow();
  });

  it("nulls a route's channelId when the bound channel is deleted (SetNull)", async () => {
    const channel = await prisma.notificationChannel.create({
      data: { name: "SMTP · temp", type: "EMAIL_SMTP", config: {} },
    });
    await prisma.notificationEvent.create({ data: { key: "email.verify", label: "Verify" } });
    const route = await prisma.notificationEventChannel.create({
      data: {
        eventKey: "email.verify",
        channelKind: "email",
        audience: "USER",
        channelId: channel.id,
      },
    });
    await prisma.notificationChannel.delete({ where: { id: channel.id } });
    const after = await prisma.notificationEventChannel.findUnique({ where: { id: route.id } });
    expect(after?.channelId).toBeNull();
  });
});
