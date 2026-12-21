import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

// Mock the queue module so importing the service never opens a Redis
// connection, and we can assert what was enqueued.
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { subscribe, confirm } =
  await import("../../src/modules/engagement/newsletter/services/newsletter.service.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const BASE = "http://api.test";

function tokenFromEmailJob(): string {
  const call = mockNotify.notify.mock.calls.find((c) => c[0] === "newsletter.confirm");
  if (!call) throw new Error("no confirmation email was enqueued");
  const { confirmUrl } = call[1] as { confirmUrl: string };
  return confirmUrl.split("/").pop() as string;
}

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("subscribe", () => {
  it("subscribes an EXISTING account immediately when the OWNER asks (no double opt-in)", async () => {
    const user = await prisma.user.create({ data: { email: "vip@example.com" } });

    // `requesterUserId` is what selects this branch now (#909) — the address
    // having an account is necessary and no longer sufficient.
    const result = await subscribe({
      email: "VIP@example.com",
      confirmBaseUrl: BASE,
      requesterUserId: user.id,
    });

    expect(result.status).toBe("subscribed");

    const reloaded = await prisma.user.findUnique({ where: { id: user.id } });
    expect(reloaded?.marketingConsent).toBe(true);

    const sub = await prisma.newsletterSubscriber.findUnique({
      where: { email: "vip@example.com" },
    });
    expect(sub?.consentStatus).toBe("SUBSCRIBED");
    expect(sub?.userId).toBe(user.id);

    // No confirmation email for an already-verified account.
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("puts a brand-new email into PENDING and enqueues a confirmation email", async () => {
    const result = await subscribe({ email: "new@example.com", confirmBaseUrl: BASE });

    expect(result.status).toBe("pending");

    const sub = await prisma.newsletterSubscriber.findUnique({
      where: { email: "new@example.com" },
    });
    expect(sub?.consentStatus).toBe("PENDING");
    expect(sub?.confirmationToken).toBeTruthy(); // stored HASHED, never the raw token
    expect(sub?.confirmationToken).not.toContain("/");

    expect(mockNotify.notify).toHaveBeenCalledWith(
      "newsletter.confirm",
      expect.objectContaining({
        confirmUrl: expect.stringContaining(`${BASE}/newsletter/confirm/`),
      }),
      expect.objectContaining({
        user: "new@example.com",
        // One key per link issued, with a hash of the token and never the token (F-223).
        dedupeKey: expect.stringMatching(/^newsletter-confirm-new@example\.com-[0-9a-f]{16}$/),
      }),
    );
  });

  it("is idempotent for an already-subscribed email (no new email sent)", async () => {
    await prisma.newsletterSubscriber.create({
      data: { email: "done@example.com", consentStatus: "SUBSCRIBED", confirmedAt: new Date() },
    });

    const result = await subscribe({ email: "done@example.com", confirmBaseUrl: BASE });

    // `pending` and not `subscribed` (#908): an anonymous caller must not learn
    // whether an address is on the list. Still no email — mailing a fresh
    // confirmation link to somebody already subscribed is how this endpoint
    // becomes a way to send mail to a victim on demand.
    expect(result.status).toBe("pending");
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("subscribes the OWNER of an already-subscribed address, and says so", async () => {
    // The other half of the row above, and the reason `pending` there is not a
    // regression: the owner asking about their own address gets the real answer.
    const user = await prisma.user.create({ data: { email: "done@example.com" } });
    await prisma.newsletterSubscriber.create({
      data: {
        email: "done@example.com",
        consentStatus: "SUBSCRIBED",
        confirmedAt: new Date(),
        userId: user.id,
      },
    });

    const result = await subscribe({
      email: "done@example.com",
      confirmBaseUrl: BASE,
      requesterUserId: user.id,
    });

    expect(result.status).toBe("subscribed");
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });
});

describe("confirm", () => {
  it("confirms a pending subscription", async () => {
    await subscribe({ email: "new@example.com", confirmBaseUrl: BASE });
    const token = tokenFromEmailJob();

    const result = await confirm(token);

    expect(result.status).toBe("subscribed");
    const sub = await prisma.newsletterSubscriber.findUnique({
      where: { email: "new@example.com" },
    });
    expect(sub?.consentStatus).toBe("SUBSCRIBED");
    expect(sub?.confirmedAt).toBeInstanceOf(Date);
    expect(sub?.confirmationToken).toBeNull(); // single-use, cleared
  });

  it("reports an invalid token", async () => {
    expect(await confirm("not-a-real-token")).toEqual({ status: "invalid" });
  });

  it("reports an expired token", async () => {
    await subscribe({ email: "slow@example.com", confirmBaseUrl: BASE });
    const token = tokenFromEmailJob();
    await prisma.newsletterSubscriber.update({
      where: { email: "slow@example.com" },
      data: { confirmationTokenExpiresAt: new Date(Date.now() - 1000) },
    });

    expect(await confirm(token)).toEqual({ status: "expired" });
  });

  it("cannot be replayed (token is single-use)", async () => {
    await subscribe({ email: "once@example.com", confirmBaseUrl: BASE });
    const token = tokenFromEmailJob();

    expect(await confirm(token)).toEqual({ status: "subscribed" });
    expect(await confirm(token)).toEqual({ status: "invalid" });
  });
});
