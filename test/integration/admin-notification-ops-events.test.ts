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
const { hashPassword } = await import("../../src/utils/password.js");

const PASSWORD = "super-secret-admin-pass";

describe("admin/ops notification events (M11 T11.4)", () => {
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
    await prisma.user.create({
      data: {
        email: "boss@example.com",
        role: "ADMIN",
        passwordHash: await hashPassword(PASSWORD),
        emailVerifiedAt: new Date(),
      },
    });
  });

  const login = (email: string, password: string) =>
    app.inject({ method: "POST", url: "/admin/auth/login", payload: { email, password } });

  it("emits admin.login.succeeded on a successful sign-in", async () => {
    const res = await login("boss@example.com", PASSWORD);
    expect(res.statusCode).toBe(200);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "admin.login.succeeded",
      expect.objectContaining({ email: "boss@example.com" }),
      expect.anything(),
    );
  });

  it("emits admin.login.failed for a wrong password on a known admin", async () => {
    const res = await login("boss@example.com", "wrong-password");
    expect(res.statusCode).toBe(401);
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "admin.login.failed",
      expect.objectContaining({ email: "boss@example.com" }),
      expect.anything(),
    );
  });

  it("does NOT notify for an unknown email (no bot-flood / enumeration)", async () => {
    const res = await login("nobody@example.com", "whatever");
    expect(res.statusCode).toBe(401);
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });
});
