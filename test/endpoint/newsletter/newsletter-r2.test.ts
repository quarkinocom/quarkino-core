import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");

/** Round 2 of the newsletter (#15): F-443. */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("GET /newsletter/unsubscribe/{token} — F-443: the way out outlives the feature", () => {
  it("🔴 F-443: with the newsletter switched off the link of a delivered mail still unsubscribes", async () => {
    const raw = "tok-" + Math.random().toString(36).slice(2);
    const row = await prisma.newsletterSubscriber.create({
      data: {
        email: "reader@example.test",
        consentStatus: "SUBSCRIBED",
        unsubscribeToken: hashOpaqueToken(raw),
      },
    });
    await setFeature("newsletter", false);

    const res = await app.inject({ method: "GET", url: `/newsletter/unsubscribe/${raw}` });
    expect(res.statusCode, res.body).toBe(302);
    expect(new URL(String(res.headers.location)).searchParams.get("status")).toBe("unsubscribed");
    expect(
      (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { id: row.id } }))
        .consentStatus,
    ).toBe("UNSUBSCRIBED");

    // Signing up is still the feature's: it answers as if it were not installed.
    const subscribe = await app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      remoteAddress: "10.3.3.3",
      payload: { email: "new@example.test" },
    });
    expect(subscribe.statusCode).toBe(404);
  });
});
