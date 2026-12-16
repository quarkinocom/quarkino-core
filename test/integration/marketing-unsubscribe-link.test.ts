import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");
const { notify } = await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");

/**
 * A consent-gated message carries a working unsubscribe (#1321, M41 T41.4b
 * AC3): "Given a non-transactional message, then it carries an unsubscribe
 * link, and using it twice is idempotent." Read end to end: the email the
 * engine renders, the link in it, and the endpoint that link opens. A message
 * that cannot carry one is not sent, and says why.
 */

const ADDRESS = "subscriber@example.test";
const API = "https://api.example.test";

/** The two marketing reminders, each with the context its scanner gives it. */
const MARKETING = [
  ["cart.abandoned_reminder", { itemCount: "2" }],
  ["customer.dormant_reminder", { firstName: "Ada" }],
] as const;

interface DeliveryJob {
  rendered: { email?: { html: string } };
}

/** The HTML the last queued delivery carries. */
function lastEmailHtml(): string {
  const calls = mockQueues.notificationDeliveryQueue.add.mock.calls;
  const job = calls.at(-1)?.[1] as DeliveryJob | undefined;
  return job?.rendered.email?.html ?? "";
}

const deliveriesOf = (eventKey: string) =>
  prisma.notificationDelivery.findMany({
    where: { eventKey, recipient: ADDRESS },
    select: { status: true, error: true },
  });

describe("a consent-gated message carries a working unsubscribe (#1321)", () => {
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
    await prisma.notificationChannel.create({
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
    await prisma.user.create({
      data: { email: ADDRESS, role: "CUSTOMER", emailVerifiedAt: new Date() },
    });
  });

  const subscribe = () =>
    prisma.newsletterSubscriber.create({
      data: { email: ADDRESS, consentStatus: "SUBSCRIBED", confirmedAt: new Date() },
    });

  it.each(MARKETING)(
    "%s renders a link, and following it twice unsubscribes once",
    async (eventKey, context) => {
      const subscriber = await subscribe();
      await notify(eventKey, context, { user: ADDRESS, unsubscribeBaseUrl: API });
      expect(await deliveriesOf(eventKey)).toEqual([{ status: "QUEUED", error: null }]);

      const link = /href="(https:\/\/api\.example\.test\/newsletter\/unsubscribe\/[^"]+)"/.exec(
        lastEmailHtml(),
      )?.[1];
      expect(link, "the rendered email carries the link").toBeDefined();

      const path = new URL(link!).pathname;
      for (const click of [1, 2]) {
        const res = await app.inject({ method: "GET", url: path });
        expect(
          [res.statusCode, new URL(String(res.headers.location)).searchParams.get("status")],
          `click ${click}`,
        ).toEqual([302, "unsubscribed"]);
      }
      const after = await prisma.newsletterSubscriber.findUniqueOrThrow({
        where: { id: subscriber.id },
      });
      expect(after.consentStatus).toBe("UNSUBSCRIBED");
    },
  );

  it("🔒 is not sent when no link can be minted: the send gave no base URL", async () => {
    await subscribe();
    await notify("cart.abandoned_reminder", { itemCount: "2" }, { user: ADDRESS });

    expect(await deliveriesOf("cart.abandoned_reminder")).toEqual([
      { status: "SKIPPED", error: "no unsubscribe link for a non-transactional message" },
    ]);
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });

  it("🔒 is not sent when an operator's copy renders no link", async () => {
    await subscribe();
    await prisma.notificationTemplate.updateMany({
      where: { eventKey: "cart.abandoned_reminder" },
      data: { body: "<p>Come back for your {{itemCount}} item(s).</p>", isCustomized: true },
    });
    await notify(
      "cart.abandoned_reminder",
      { itemCount: "2" },
      { user: ADDRESS, unsubscribeBaseUrl: API },
    );

    expect(await deliveriesOf("cart.abandoned_reminder")).toEqual([
      { status: "SKIPPED", error: "its template renders no unsubscribe link" },
    ]);
    expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });

  it("leaves a receipt alone: a transactional send needs neither", async () => {
    await notify(
      "order.unpaid_reminder",
      { orderNumber: "Q-1", formattedTotal: "€12.00" },
      {
        user: ADDRESS,
      },
    );
    expect(await deliveriesOf("order.unpaid_reminder")).toEqual([
      { status: "QUEUED", error: null },
    ]);
  });
});
