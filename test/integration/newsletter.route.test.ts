import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

// Mock queues so buildApp doesn't open Redis connections and we can inspect
// what was enqueued.
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { subscribeBodySchema } =
  await import("../../src/modules/engagement/newsletter/schemas/newsletter.schemas.js");

function tokenFromEmailJob(): string {
  const call = mockNotify.notify.mock.calls.find((c) => c[0] === "newsletter.confirm");
  if (!call) throw new Error("no confirmation email was enqueued");
  const { confirmUrl } = call[1] as { confirmUrl: string };
  return confirmUrl.split("/").pop() as string;
}

describe("newsletter routes", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("subscribes a new email (pending) and enqueues a confirmation email", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      payload: { email: "new@example.com", source: "FOOTER" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "pending" });
    expect(mockNotify.notify).toHaveBeenCalledTimes(1);
  });

  it("rejects a malformed email with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      payload: { email: "not-an-email" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("subscribes the address's OWNER, signed in, immediately", async () => {
    const user = await prisma.user.create({ data: { email: "vip@example.com" } });

    const res = await app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      remoteAddress: "203.0.113.8",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: user.id })}` },
      payload: { email: "vip@example.com" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "subscribed" });
  });

  it("asks a STRANGER naming that same address to confirm by email (#909)", async () => {
    // The branch is chosen by who is asking, not by whether the address has an
    // account. Same address, same body, no cookie.
    //
    // 🔴 Its own source address. `/newsletter/subscribe` is rate-limited to 5
    // per 10 minutes per IP and the limiter's counter is NOT reset by
    // `resetDatabase` — so every test added to this file spends the shared
    // budget, and the one that goes over the edge is whichever happens to run
    // sixth, not the one that was added.
    await prisma.user.create({ data: { email: "vip@example.com" } });

    const res = await app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      remoteAddress: "203.0.113.9",
      payload: { email: "vip@example.com" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "pending" });
  });

  it("confirms via the emailed token and redirects to the branded storefront page", async () => {
    await app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      payload: { email: "new@example.com" },
    });
    const token = tokenFromEmailJob();

    const res = await app.inject({ method: "GET", url: `/newsletter/confirm/${token}` });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(
      "http://localhost:3000/newsletter/confirmed?status=subscribed",
    );
    const sub = await prisma.newsletterSubscriber.findUnique({
      where: { email: "new@example.com" },
    });
    expect(sub?.consentStatus).toBe("SUBSCRIBED");
  });

  it("redirects with status=invalid for a bad confirmation token", async () => {
    const res = await app.inject({ method: "GET", url: "/newsletter/confirm/bogus" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain("status=invalid");
  });

  // T7.3 — journal opt-in attribution, persisted end to end. (The subscribe
  // route is rate-limited to 5/window and the suite shares one client IP, so
  // this is the single extra live subscribe; the enum's rejection of unknown
  // sources is asserted against the schema below, needing no HTTP call.)
  it("attributes a JOURNAL opt-in to the JOURNAL source", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      payload: { email: "reader@example.com", source: "JOURNAL" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "pending" });

    const sub = await prisma.newsletterSubscriber.findUnique({
      where: { email: "reader@example.com" },
    });
    expect(sub?.source).toBe("JOURNAL");
  });

  it("accepts JOURNAL but no unknown source in the subscribe schema", () => {
    const sources = subscribeBodySchema.properties.source.enum as readonly string[];
    expect(sources).toContain("JOURNAL");
    expect(sources).not.toContain("BOGUS");
  });
});
