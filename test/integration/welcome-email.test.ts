import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

// Mock queues: buildApp + the auth services enqueue jobs, and we assert what
// was enqueued without touching Redis.
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { verifyOtpAndLogin } = await import("../../src/services/auth/auth.service.js");
const { issueOtp } = await import("../../src/services/auth/otp.service.js");
const { resetDatabase } = await import("../helpers/db.js");

function welcomeCalls() {
  return mockNotify.notify.mock.calls.filter((call) => call[0] === "account.welcome");
}

describe("welcome email on registration", () => {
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

  it("enqueues a welcome email for a brand-new user", async () => {
    const { code } = await issueOtp({ email: "new@example.com" });
    const result = await verifyOtpAndLogin(app, { email: "new@example.com", code });

    // `verifyOtpAndLogin` returns a union: a completed login, or a 2FA
    // challenge. `twoFactorRequired` is the discriminant, and asserting it
    // first says what this test assumes — that no policy forced a second factor
    // — instead of reading a field off whichever member came back.
    expect("twoFactorRequired" in result).toBe(false);
    if ("twoFactorRequired" in result) throw new Error("unexpected 2FA challenge");
    expect(result.isNewUser).toBe(true);
    expect(welcomeCalls()).toHaveLength(1);
    expect(welcomeCalls()[0]?.[2]).toMatchObject({ user: "new@example.com" });
  });

  it("does NOT enqueue a welcome email for a returning user", async () => {
    const first = await issueOtp({ email: "ret@example.com" });
    await verifyOtpAndLogin(app, { email: "ret@example.com", code: first.code });

    vi.clearAllMocks();

    const second = await issueOtp({ email: "ret@example.com" });
    const result = await verifyOtpAndLogin(app, { email: "ret@example.com", code: second.code });

    if ("twoFactorRequired" in result) throw new Error("unexpected 2FA challenge");
    expect(result.isNewUser).toBe(false);
    expect(welcomeCalls()).toHaveLength(0);
  });
});
