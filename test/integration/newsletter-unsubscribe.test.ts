import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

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
const { hashOpaqueToken } = await import("../../src/utils/crypto.js");
const { buildUnsubscribeToken } =
  await import("../../src/modules/engagement/newsletter/services/unsubscribe-token.js");

// T7.4 — one-click GDPR unsubscribe (tokenized, idempotent, branded redirect).

describe("newsletter unsubscribe (T7.4)", () => {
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

  const RAW = "unsub-raw-token-abc";

  /** A SUBSCRIBED row with a known unsubscribe token; optionally linked to a user. */
  async function subscriber(opts: { email: string; userId?: string }) {
    return prisma.newsletterSubscriber.create({
      data: {
        email: opts.email,
        consentStatus: "SUBSCRIBED",
        confirmedAt: new Date(),
        unsubscribeToken: hashOpaqueToken(RAW),
        ...(opts.userId ? { userId: opts.userId } : {}),
      },
    });
  }

  it("unsubscribes on a valid token and redirects to the branded page", async () => {
    await subscriber({ email: "reader@x.com" });
    const res = await app.inject({ method: "GET", url: `/newsletter/unsubscribe/${RAW}` });

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(
      "http://localhost:3000/newsletter/unsubscribed?status=unsubscribed",
    );
    const row = await prisma.newsletterSubscriber.findUnique({ where: { email: "reader@x.com" } });
    expect(row?.consentStatus).toBe("UNSUBSCRIBED");
    expect(row?.unsubscribedAt).toBeInstanceOf(Date);
  });

  it("is idempotent — re-clicking the link stays unsubscribed", async () => {
    await subscriber({ email: "reader@x.com" });
    const first = await app.inject({ method: "GET", url: `/newsletter/unsubscribe/${RAW}` });
    const at = (await prisma.newsletterSubscriber.findUnique({ where: { email: "reader@x.com" } }))
      ?.unsubscribedAt;

    const second = await app.inject({ method: "GET", url: `/newsletter/unsubscribe/${RAW}` });
    expect(first.headers.location).toContain("status=unsubscribed");
    expect(second.headers.location).toContain("status=unsubscribed");
    // The first opt-out timestamp is preserved (not overwritten on replay).
    const after = (
      await prisma.newsletterSubscriber.findUnique({ where: { email: "reader@x.com" } })
    )?.unsubscribedAt;
    expect(after).toEqual(at);
  });

  it("redirects with status=invalid for an unknown token", async () => {
    const res = await app.inject({ method: "GET", url: "/newsletter/unsubscribe/nope" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain("status=invalid");
  });

  it("clears the linked account's marketing consent", async () => {
    const user = await prisma.user.create({
      data: { email: "vip@x.com", marketingConsent: true },
    });
    await subscriber({ email: "vip@x.com", userId: user.id });

    await app.inject({ method: "GET", url: `/newsletter/unsubscribe/${RAW}` });
    const after = await prisma.user.findUnique({ where: { id: user.id } });
    expect(after?.marketingConsent).toBe(false);
  });

  it("re-subscribing after an unsubscribe goes back through the double opt-in, the opt-out standing until it is confirmed (F-060)", async () => {
    await subscriber({ email: "reader@x.com" });
    await app.inject({ method: "GET", url: `/newsletter/unsubscribe/${RAW}` });

    const res = await app.inject({
      method: "POST",
      url: "/newsletter/subscribe",
      payload: { email: "reader@x.com" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "pending" }); // not silently re-subscribed
    const row = await prisma.newsletterSubscriber.findUnique({ where: { email: "reader@x.com" } });
    // A request anybody can make undoes no objection: only the mailed link does.
    expect(row?.consentStatus).toBe("UNSUBSCRIBED");
    expect(mockNotify.notify.mock.calls.some((c) => c[0] === "newsletter.confirm")).toBe(true);
  });
});

/**
 * The signed link an engine-sent marketing message carries (#1321, T41.4b
 * AC3): `<subscriberId>.<hmac>`, minted at send time because the stored token
 * is hashed. The same endpoint, the same outcome, and no way to reach another
 * subscriber's consent with it.
 */
describe("newsletter unsubscribe by the signed link (#1321)", () => {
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

  const subscribed = (email: string, userId?: string) =>
    prisma.newsletterSubscriber.create({
      data: {
        email,
        consentStatus: "SUBSCRIBED",
        confirmedAt: new Date(),
        ...(userId ? { userId } : {}),
      },
    });
  const statusOf = async (id: string) =>
    (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { id } })).consentStatus;
  const follow = (token: string) =>
    app.inject({ method: "GET", url: `/newsletter/unsubscribe/${token}` });
  const outcome = (res: { headers: Record<string, unknown> }) =>
    new URL(String(res.headers.location)).searchParams.get("status");

  it("unsubscribes, clears the account's consent, and a second click changes nothing", async () => {
    const user = await prisma.user.create({
      data: { email: "buyer@x.com", marketingConsent: true },
    });
    const row = await subscribed("buyer@x.com", user.id);
    const token = buildUnsubscribeToken(row.id);

    const first = await follow(token);
    expect([first.statusCode, outcome(first)]).toEqual([302, "unsubscribed"]);
    const at = (await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { id: row.id } }))
      .unsubscribedAt;
    expect(at).toBeInstanceOf(Date);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).marketingConsent).toBe(
      false,
    );

    const second = await follow(token);
    expect([second.statusCode, outcome(second)]).toEqual([302, "unsubscribed"]);
    const after = await prisma.newsletterSubscriber.findUniqueOrThrow({ where: { id: row.id } });
    expect([after.consentStatus, after.unsubscribedAt]).toEqual(["UNSUBSCRIBED", at]);
  });

  it("clears the consent of the account the address became, when the row does not know it yet", async () => {
    const row = await subscribed("later@x.com");
    const user = await prisma.user.create({
      data: { email: "later@x.com", marketingConsent: true },
    });

    expect(outcome(await follow(buildUnsubscribeToken(row.id)))).toBe("unsubscribed");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).marketingConsent).toBe(
      false,
    );
  });

  it("🔒 refuses a forged signature, and the subscriber stays subscribed", async () => {
    const row = await subscribed("reader@x.com");
    const [id, signature] = buildUnsubscribeToken(row.id).split(".") as [string, string];
    const flipped = `${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`;

    for (const forged of [`${id}.${flipped}`, `${id}.`, id, `${id}.${signature}x`]) {
      expect(outcome(await follow(forged)), forged).toBe("invalid");
    }
    expect(await statusOf(row.id)).toBe("SUBSCRIBED");
  });

  it("🔒 refuses one subscriber's signature on another's id", async () => {
    const mine = await subscribed("mine@x.com");
    const theirs = await subscribed("theirs@x.com");
    const signature = buildUnsubscribeToken(mine.id).split(".")[1]!;
    const theirId = Buffer.from(theirs.id).toString("base64url");

    expect(outcome(await follow(`${theirId}.${signature}`))).toBe("invalid");
    expect([await statusOf(mine.id), await statusOf(theirs.id)]).toEqual([
      "SUBSCRIBED",
      "SUBSCRIBED",
    ]);
  });

  it("🔒 refuses a well-signed token for nobody, and a confirmation token in its place", async () => {
    expect(outcome(await follow(buildUnsubscribeToken("no-such-subscriber")))).toBe("invalid");

    // The token that does expire, the double opt-in's, is not an unsubscribe
    // token: the signed link itself does not expire (it must work in a year-old
    // email), so its refusals are its signature's.
    const confirmation = "confirm-raw-token";
    const pending = await prisma.newsletterSubscriber.create({
      data: {
        email: "pending@x.com",
        consentStatus: "PENDING",
        confirmationToken: hashOpaqueToken(confirmation),
        confirmationTokenExpiresAt: new Date(Date.now() - 60_000),
      },
    });
    expect(outcome(await follow(confirmation))).toBe("invalid");
    expect(await statusOf(pending.id)).toBe("PENDING");
  });
});
