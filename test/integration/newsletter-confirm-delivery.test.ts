import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-223, through the real notification layer.
 *
 * The endpoint file replaces `notify` by a stub, and a stub sees a call where
 * the defect was in what the layer does with its key: an equal key is skipped
 * silently for 90 days. This file keeps `notify` real and counts the rows.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { syncNotificationEvents } = await import("../../src/services/notifications/events/sync.js");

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
  await prisma.notificationChannel.create({
    data: {
      name: "smtp",
      type: "EMAIL_SMTP",
      isActive: true,
      isDefault: true,
      destinationMatch: [],
      config: { host: "h", port: 587, user: "u", password: "enc", fromEmail: "f@x.co" },
    },
  });
});

const subscribe = (email: string) =>
  app.inject({
    method: "POST",
    url: "/newsletter/subscribe",
    remoteAddress: `10.9.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`,
    payload: { email },
  });

describe("POST /newsletter/subscribe — F-223: a lost confirmation mail is replaced", () => {
  it("🔴 F-223: subscribing twice writes two confirmation deliveries, one for each link", async () => {
    const email = "lost-mail@example.com";
    expect((await subscribe(email)).statusCode).toBe(200);
    expect((await subscribe(email)).statusCode).toBe(200);

    const rows = await prisma.notificationDelivery.findMany({
      where: { recipient: email },
      select: { status: true, dedupeKey: true },
    });
    expect(
      rows.filter((r) => r.status !== "SKIPPED"),
      "the second request's link was never mailed",
    ).toHaveLength(2);
    expect(new Set(rows.map((r) => r.dedupeKey)).size).toBe(2);
  });
});
