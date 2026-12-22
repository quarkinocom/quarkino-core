import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";

/**
 * Round 2 of the template findings: F-558 (reset writes the kind's own copy),
 * F-559 (a marketing text must carry its way out) and F-560 (a text is for an
 * audience the event has).
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { syncNotificationEvents } =
  await import("../../../src/services/notifications/events/sync.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await syncNotificationEvents(prisma);
});

const admin = () =>
  asAdminWithCapability(app, ["notifications:manage"] as never, { emailVerifiedAt: new Date() });
const put = (cookie: string, event: string, kind: string, payload: Record<string, unknown>) =>
  app.inject({
    method: "PUT",
    url: `/admin/notifications/events/${event}/templates/${kind}`,
    headers: { cookie },
    payload,
  });

describe("PUT /admin/notifications/events/{key}/templates/{channelKind} — F-559, F-560", () => {
  it("🔴 F-559: a marketing text without its unsubscribe variable is refused with 422", async () => {
    const actor = await admin();
    const res = await put(actor.cookie!, "cart.abandoned_reminder", "email", {
      audience: "USER",
      subject: "Come back",
      body: "<p>Your basket is waiting.</p>",
    });
    expectError(res, 422);
    expect(res.json().error.key).toBe("notification.template_needs_unsubscribe");
    const stored = await prisma.notificationTemplate.findFirstOrThrow({
      where: { eventKey: "cart.abandoned_reminder", channelKind: "email", audience: "USER" },
    });
    expect(stored.isCustomized).toBe(false);
  });

  it("F-559: with the variable it is saved, and a transactional text needs none", async () => {
    const actor = await admin();
    const marketing = await put(actor.cookie!, "cart.abandoned_reminder", "email", {
      audience: "USER",
      subject: "Come back",
      body: '<p>Waiting. <a href="{{unsubscribeUrl}}">Stop</a></p>',
    });
    expect(marketing.statusCode, marketing.body).toBe(200);
    const plain = await put(actor.cookie!, "account.welcome", "email", {
      audience: "USER",
      subject: "Hello {{firstName}}",
      body: "<p>Hi.</p>",
    });
    expect(plain.statusCode, plain.body).toBe(200);
  });

  it("🔴 F-560: a text for an audience the event is not sent to is refused with 422", async () => {
    const actor = await admin();
    // `account.welcome` is for the customer only.
    const res = await put(actor.cookie!, "account.welcome", "email", {
      audience: "ADMIN",
      subject: "Hello {{firstName}}",
      body: "<p>Hi.</p>",
    });
    expectError(res, 422);
    expect(res.json().error.key).toBe("notification.template_audience_not_of_event");
    expect(
      await prisma.notificationTemplate.count({
        where: { eventKey: "account.welcome", audience: "ADMIN" },
      }),
    ).toBe(0);
  });
});

describe("POST /admin/notifications/events/{key}/templates/{channelKind}/reset — F-558", () => {
  it("🔴 F-558: resetting an inbox text restores the inbox copy, not the email one", async () => {
    const actor = await admin();
    const KEY = "broadcasts.finished";
    const inbox = await prisma.notificationTemplate.findFirstOrThrow({
      where: { eventKey: KEY, channelKind: "inbox", audience: "ADMIN", locale: "en" },
    });
    await prisma.notificationTemplate.update({
      where: { id: inbox.id },
      data: { subject: "Mine", body: "Mine.", isCustomized: true },
    });

    const res = await app.inject({
      method: "POST",
      url: `/admin/notifications/events/${KEY}/templates/inbox/reset`,
      headers: { cookie: actor.cookie! },
      payload: { audience: "ADMIN" },
    });

    expect(res.statusCode, res.body).toBe(200);
    const after = await prisma.notificationTemplate.findUniqueOrThrow({ where: { id: inbox.id } });
    expect(after).toMatchObject({
      subject: inbox.subject,
      body: inbox.body,
      isCustomized: false,
    });
    // Which is the short inbox line, not the email's paragraphs.
    expect(after.body).not.toContain("<p>");
  });
});
