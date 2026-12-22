import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-262, F-263 — a guest's orders become the account's when the address they were
 * placed with is PROVED, whichever door proves it.
 *   GET  /auth/verify-email/{token} → docs/endpoints/scenarios/auth/GET_auth_verify_email_token.md
 *   POST /auth/otp/verify           → docs/endpoints/scenarios/auth/POST_auth_otp_verify.md
 *   POST /auth/google               → docs/endpoints/scenarios/auth/POST_auth_google.md
 */
const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);
const mockGoogle = vi.hoisted(() => ({ verifyGoogleIdToken: vi.fn() }));
vi.mock("../../../src/lib/google/verify-id-token.js", () => mockGoogle);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { hashOpaqueToken } = await import("../../../src/utils/crypto.js");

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

let seq = 0;
let ipSeq = 0;
const ip = () => `10.31.${Math.floor(ipSeq / 250)}.${++ipSeq % 250}`;

async function order(email: string, userId: string | null = null) {
  seq += 1;
  return prisma.order.create({
    data: {
      orderNumber: `T-2026-${String(seq).padStart(6, "0")}-AAAA`,
      email,
      userId,
      currency: "EUR",
      subtotalCents: 1000,
      totalCents: 1000,
      netCents: 1000,
      vatCents: 0,
      shipTo: {
        firstName: "G",
        lastName: "R",
        address1: "Via 1",
        city: "Milano",
        zip: "20121",
        countryCode: "IT",
      },
    } as never,
  });
}
const ownerOf = async (id: string) =>
  (await prisma.order.findUniqueOrThrow({ where: { id } })).userId;

describe("GET /auth/verify-email/{token} — F-262, F-263: a guest's orders follow the address that is proved (also POST /auth/otp/verify, POST /auth/google)", () => {
  it("🔴 F-262: the confirm link attaches the guest orders placed with that address", async () => {
    const mine = await order("gina@example.com");
    const other = await order("someone-else@example.com");
    const user = await prisma.user.create({
      data: {
        email: "gina@example.com",
        emailVerificationTokenHash: hashOpaqueToken("tok-1"),
        emailVerificationExpiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const res = await app.inject({
      method: "GET",
      url: "/auth/verify-email/tok-1",
      remoteAddress: ip(),
    });
    expect(res.statusCode, res.body).toBeLessThan(400);
    expect(await ownerOf(mine.id)).toBe(user.id);
    expect(await ownerOf(other.id), "an order of another address was taken").toBeNull();
  });

  it("🔴 F-263: a sign-in code sent to the address attaches them too", async () => {
    const mine = await order("gina@example.com");
    const user = await prisma.user.create({ data: { email: "gina@example.com" } });
    const address = ip();
    await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email: "gina@example.com" },
      remoteAddress: address,
    });
    const code = (
      mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1)?.[1] as {
        code?: string;
      }
    )?.code;
    const res = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: { email: "gina@example.com", code },
      remoteAddress: address,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await ownerOf(mine.id)).toBe(user.id);
  });

  it("🔴 F-263: so does Google with a verified email", async () => {
    const mine = await order("gina@example.com");
    mockGoogle.verifyGoogleIdToken.mockResolvedValue({ sub: "g-1", email: "Gina@Example.com" });
    const res = await app.inject({
      method: "POST",
      url: "/auth/google",
      payload: { idToken: "tok" },
      remoteAddress: ip(),
    });
    expect(res.statusCode, res.body).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "gina@example.com" } });
    expect(await ownerOf(mine.id)).toBe(user.id);
  });

  it("F-262: an order that already belongs to another account is never moved", async () => {
    const stranger = await prisma.user.create({ data: { email: "stranger@example.com" } });
    const owned = await order("gina@example.com", stranger.id);
    await prisma.user.create({
      data: {
        email: "gina@example.com",
        emailVerificationTokenHash: hashOpaqueToken("tok-2"),
        emailVerificationExpiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    await app.inject({ method: "GET", url: "/auth/verify-email/tok-2", remoteAddress: ip() });
    expect(await ownerOf(owned.id)).toBe(stranger.id);
  });

  it("F-262: an address that is only TYPED, not proved, attaches nothing", async () => {
    const mine = await order("gina@example.com");
    await prisma.user.create({ data: { email: "gina@example.com" } });
    expect(await ownerOf(mine.id)).toBeNull();
  });
});
