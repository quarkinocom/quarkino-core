import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

// Capture enqueued delivery jobs; the real notify() runs (not mocked).
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const providerMock = vi.hoisted(() => ({
  send: vi.fn(async () => undefined),
  verify: vi.fn(async () => undefined),
}));
vi.mock("../../src/services/notifications/providers/registry.js", () => {
  // The plugin the engine drives. Since M41 T41.1b a provider declares its kind,
  // its render contract, its config schema and its limits as well as `send`, and
  // the admin surface reads all four — so the fake declares them too rather than
  // standing in for the half the old contract had.
  const provider = {
    type: "EMAIL_SMTP",
    kind: "email",
    renderContract: "email",
    configFields: [
      { name: "host", labelKey: "notification.config.smtp_host", type: "string", required: true },
      { name: "port", labelKey: "notification.config.smtp_port", type: "number", required: true },
      { name: "user", labelKey: "notification.config.smtp_user", type: "string", required: true },
      {
        name: "password",
        labelKey: "notification.config.smtp_password",
        type: "string",
        required: true,
        secret: true,
      },
      {
        name: "fromEmail",
        labelKey: "notification.config.smtp_from_email",
        type: "string",
        required: true,
      },
      {
        name: "fromName",
        labelKey: "notification.config.smtp_from_name",
        type: "string",
        required: false,
      },
      {
        name: "replyTo",
        labelKey: "notification.config.smtp_reply_to",
        type: "string",
        required: false,
      },
    ],
    limits: { maxAttempts: 3, ratePerWindow: 600, windowSeconds: 60 },
    ...providerMock,
  };
  return {
    resolveProvider: () => provider,
    findProvider: (type: string) => (type === "EMAIL_SMTP" ? provider : undefined),
    typesOfKind: (kind: string) => (kind === "email" ? ["EMAIL_SMTP"] : []),
    kindForType: () => "email",
    registeredProviders: () => [provider],
    assertEveryChannelTypeHasAProvider: () => undefined,
  };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");

describe("M11 notifications admin — end to end", () => {
  let app: FastifyInstance;
  let H: () => { cookie: string };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await syncNotificationEvents(prisma);
    const admin = await prisma.user.create({
      data: { email: "sa@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    H = () => ({ cookie });
  });

  it("config → verify → template edit → trigger → delivery → disable → suppress", async () => {
    // 1) Admin creates + verifies an SMTP channel (default).
    const created = await app.inject({
      method: "POST",
      url: "/admin/notifications/channels",
      headers: H(),
      payload: {
        name: "Default SMTP",
        type: "EMAIL_SMTP",
        isDefault: true,
        config: { host: "smtp.test", port: 587, user: "u", password: "p", fromEmail: "x@y.co" },
      },
    });
    expect(created.statusCode).toBe(201);
    const verify = await app.inject({
      method: "POST",
      url: `/admin/notifications/channels/${created.json().id}/verify`,
      headers: H(),
    });
    // `blockedBy: null` is the positive half of #931: the provider was actually
    // called, as opposed to a switch refusing to try.
    expect(verify.json()).toEqual({ ok: true, blockedBy: null });

    // 2) Admin edits the order-confirmation template copy.
    await app.inject({
      method: "PUT",
      url: "/admin/notifications/events/order.confirmation/templates/email",
      headers: H(),
      payload: {
        audience: "USER",
        subject: "Grazie — order {{orderNumber}}",
        body: "<p>Your order {{orderNumber}} for {{formattedTotal}} is confirmed.</p>",
      },
    });

    // 3) A domain action triggers the event → one delivery is enqueued.
    await notify(
      "order.confirmation",
      { orderNumber: "DEMO-777", formattedTotal: "€2,500.00" },
      { user: "vip@example.com", dedupeKey: "e2e-1" },
    );

    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    const [, job] = mockQueues.notificationDeliveryQueue.add.mock.calls[0]!;
    // The rendered message sits under `rendered.<contract>` since M41 T41.1c —
    // a job may carry more than one shape when its route's gateways speak
    // different contracts, and email is one of them rather than the only one.
    expect(job.rendered.email.subject).toBe("Grazie — order DEMO-777"); // the edited subject
    expect(job.rendered.email.html).toContain("DEMO-777");
    expect(job.rendered.email.html).toContain("€2,500.00");

    const delivery = await prisma.notificationDelivery.findFirst({
      where: { eventKey: "order.confirmation" },
    });
    expect(delivery).toMatchObject({ status: "QUEUED", recipient: "vip@example.com" });

    // 4) Admin disables the event → a subsequent trigger is suppressed.
    await app.inject({
      method: "PATCH",
      url: "/admin/notifications/events/order.confirmation",
      headers: H(),
      payload: { isEnabled: false },
    });
    mockQueues.notificationDeliveryQueue.add.mockClear();
    await notify(
      "order.confirmation",
      { orderNumber: "DEMO-778", formattedTotal: "€1.00" },
      { user: "vip@example.com", dedupeKey: "e2e-2" },
    );
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });

  it("routes an admin/ops event to the configured ops inbox", async () => {
    await app.inject({
      method: "POST",
      url: "/admin/notifications/channels",
      headers: H(),
      payload: {
        name: "Default SMTP",
        type: "EMAIL_SMTP",
        isDefault: true,
        config: { host: "smtp.test", port: 587, user: "u", password: "p", fromEmail: "x@y.co" },
      },
    });
    // Configure the ops inbox via the settings store.
    await prisma.setting.create({
      data: {
        key: "ops_notification_emails",
        group: "notifications",
        label: "Ops emails",
        type: "TEXTAREA",
        value: "ops@example.test",
      },
    });

    await notify(
      "order.paid.ops",
      { orderNumber: "DEMO-9", formattedTotal: "€10.00" },
      { dedupeKey: "e2e-ops-1" },
    );

    expect(mockQueues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    expect(mockQueues.notificationDeliveryQueue.add.mock.calls[0]![1].to).toBe("ops@example.test");
  });
});
