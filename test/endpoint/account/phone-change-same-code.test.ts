import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-286 — two open phone changes that were given the same six digits.
 *   POST /me/profile/phone/confirm → docs/endpoints/scenarios/profile/POST_me_profile_phone_confirm.md
 *
 * A six-digit code has a million values, so two people with an open change at
 * once will, sooner or later, hold the same one. The hash of it was a unique
 * column, and the second request failed in the database with a 500.
 */
vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { setPendingPhoneChange } = await import("../../../src/repositories/user/user.repository.js");
const { hashOtpCode } = await import("../../../src/utils/crypto.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

describe("POST /me/profile/phone/confirm — F-286: the same code on two open changes", () => {
  it("🔴 F-286: two people holding the same code both complete their own change", async () => {
    const a = await asUser(app);
    const b = await asUser(app);
    const code = "123456";
    const codeHash = hashOtpCode(code, process.env.OTP_PEPPER!);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    await setPendingPhoneChange(a.id, { phone: "+393400000001", codeHash, expiresAt });
    await setPendingPhoneChange(b.id, { phone: "+393400000002", codeHash, expiresAt });

    for (const [who, phone] of [
      [a, "+393400000001"],
      [b, "+393400000002"],
    ] as const) {
      const res = await app.inject({
        method: "POST",
        url: "/me/profile/phone/confirm",
        headers: { cookie: who.cookie },
        payload: { code },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: who.id } })).phone).toBe(phone);
    }
  });

  it("F-286: a wrong code still completes nothing", async () => {
    const a = await asUser(app);
    const codeHash = hashOtpCode("123456", process.env.OTP_PEPPER!);
    await setPendingPhoneChange(a.id, {
      phone: "+393400000001",
      codeHash,
      expiresAt: new Date(Date.now() + 600_000),
    });
    const res = await app.inject({
      method: "POST",
      url: "/me/profile/phone/confirm",
      headers: { cookie: a.cookie },
      payload: { code: "654321" },
    });
    expect(res.statusCode).toBe(422);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.id } })).phone).not.toBe(
      "+393400000001",
    );
  });
});
