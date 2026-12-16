import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — POST /auth/otp/request  (tier 2, public).
 * Scenarios: docs/endpoints/scenarios/auth/POST_auth_otp_request.md
 * Depends on: none (entry point of the OTP login chain).
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { OTP_REQUEST_MAX_PER_WINDOW } = await import("../../../src/config/constants.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { prisma } = await import("../../helpers/db.js");

describe("POST /auth/otp/request", () => {
  let app: FastifyInstance;
  let ipCounter = 0;
  const ip = () => `10.20.0.${++ipCounter}`;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("S1 200 — emails a code for a fresh address (enqueues auth.otp_code)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: "s1@b.com" },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(200);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "auth.otp_code",
      expect.objectContaining({ code: expect.any(String) }),
      expect.objectContaining({ user: "s1@b.com" }),
    );

    // The notify() assertion proves an email was raised, not that anything was
    // stored — and a code that was mailed but never persisted can never be
    // verified. Read the row back (M30 exit criterion 3).
    const token = await expectPersisted<{ codeHash: string; attempts: number }>(
      "otpToken",
      { email: "s1@b.com" },
      { attempts: 0, purpose: "LOGIN", channel: "EMAIL" },
    );
    // Never the raw six digits: what is mailed and what is stored must differ.
    const mailed = mockNotify.notify.mock.calls.at(-1)?.[1] as { code?: string };
    expect(token.codeHash).not.toBe(mailed.code);
    expect(token.codeHash.length).toBeGreaterThan(20);
  });

  it("S2 200 — does not leak account existence (same 200 for unknown email)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: "nobody-here@b.com" },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(200);
  });

  it("S3 429 — rate-limits repeated requests from one IP", async () => {
    const address = ip();
    for (let i = 0; i < OTP_REQUEST_MAX_PER_WINDOW; i++) {
      const r = await app.inject({
        method: "POST",
        url: "/auth/otp/request",
        payload: { email: "rl@b.com" },
        remoteAddress: address,
      });
      expect(r.statusCode).toBe(200);
    }
    const over = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: "rl@b.com" },
      remoteAddress: address,
    });
    expect(over.statusCode).toBe(429);
    expect(over.json().error.code).toBeTruthy();

    // The refusal must be real: a 429 that still wrote a token would mean the
    // limiter throttles the response and not the work behind it.
    await expectRowCount("otpToken", { email: "rl@b.com" }, OTP_REQUEST_MAX_PER_WINDOW);
  });

  it("S3b 🔴 429 — the EMAIL-side throttle bites independently of the IP one", async () => {
    // Two layers guard this endpoint and both are set to the same number, so a
    // test that fires everything from one address cannot say which one it
    // proved. S3 above is the per-IP limiter; this is the other layer, isolated
    // by giving every request its own address — and told apart by its error
    // code, which is OTP_RATE_LIMITED rather than the limiter's RATE_LIMITED.
    for (let i = 0; i < OTP_REQUEST_MAX_PER_WINDOW; i++) {
      const r = await app.inject({
        method: "POST",
        url: "/auth/otp/request",
        payload: { email: "spread@b.com" },
        remoteAddress: ip(),
      });
      expect(r.statusCode).toBe(200);
    }

    const over = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: "spread@b.com" },
      remoteAddress: ip(),
    });
    expectError(over, 429, "OTP_RATE_LIMITED");
    // And it throttled the WORK, not just the answer.
    await expectRowCount("otpToken", { email: "spread@b.com" }, OTP_REQUEST_MAX_PER_WINDOW);
  });

  it("S3c 429 — the two layers are told apart by their error code", async () => {
    // The per-IP limiter answers RATE_LIMITED; the per-email one answers
    // OTP_RATE_LIMITED. Spending the IP budget on DIFFERENT addresses keeps the
    // email counter at one apiece, so only the route limiter can be what fires.
    const address = ip();
    for (let i = 0; i < OTP_REQUEST_MAX_PER_WINDOW; i++) {
      const r = await app.inject({
        method: "POST",
        url: "/auth/otp/request",
        payload: { email: `distinct-${i}@b.com` },
        remoteAddress: address,
      });
      expect(r.statusCode).toBe(200);
    }
    const over = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: "never-asked@b.com" },
      remoteAddress: address,
    });
    expectError(over, 429, "RATE_LIMITED");
    // Nothing was written for the address that never got past the limiter.
    await expectRowCount("otpToken", { email: "never-asked@b.com" }, 0);
  });

  it("S3d 200 round-trip — the address is stored lower-cased, so the code can be spent", async () => {
    // `POST /auth/otp/verify` looks the token up by the lower-cased address, so
    // a code requested at `MiXeD@B.CoM` and stored verbatim would be a code
    // that can never be spent. The service lower-cases before it writes.
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: "MiXeD@B.CoM" },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted("otpToken", { email: "mixed@b.com" }, { purpose: "LOGIN" });
    expect(await prisma.otpToken.count()).toBe(1);
  });

  it("S3e 400 — a padded address is refused by the schema before the service trims it", async () => {
    // The service calls `.trim()`, but `format: "email"` rejects surrounding
    // whitespace first, so that trim is unreachable from here. Asserted so the
    // next reader does not take the trim as evidence that padded input works.
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: "  padded@b.com  " },
      remoteAddress: ip(),
    });
    expectValidationError(res, "email");
  });

  it("S4 400 — missing email → REQUEST_VALIDATION with a field-scoped detail", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: {},
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("REQUEST_VALIDATION");
    expect(res.json().error.details.fields).toBeTruthy();
  });

  it("S5 400 — malformed email → REQUEST_VALIDATION", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: "not-an-email" },
      remoteAddress: ip(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("REQUEST_VALIDATION");
  });
});
