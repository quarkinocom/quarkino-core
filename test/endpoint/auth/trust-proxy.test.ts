import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * #127: `TRUST_PROXY` as a list of addresses or CIDRs, and `ADMIN_APP_URL`.
 *
 * The panel's server calls the API: its `X-Forwarded-For` must be believed
 * from the panel's address and from nobody else, and the per-IP sign-in limit
 * must then key on the operator's address.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { prisma } = await import("../../helpers/db.js");
const { parseTrustProxy } = await import("../../../src/config/trust-proxy.js");
const { adminAppBase } = await import("../../../src/utils/admin-app-url.js");

describe("TRUST_PROXY parsing — #127", () => {
  it("keeps true and false, and reads a comma-separated list", () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("true")).toBe(true);
    expect(parseTrustProxy(" 10.0.0.5 , 172.16.0.0/12 ")).toEqual(["10.0.0.5", "172.16.0.0/12"]);
  });

  it("refuses a count of hops, which Fastify would read as no hop at all (#241)", () => {
    expect(() => parseTrustProxy("1")).toThrow(/count of hops.*loopback,uniquelocal/s);
    expect(() => parseTrustProxy(" 2 ")).toThrow(/count of hops/);
    expect(parseTrustProxy("loopback, uniquelocal")).toEqual(["loopback", "uniquelocal"]);
  });
});

describe("ADMIN_APP_URL — #127", () => {
  it("is used when set, PUBLIC_APP_URL otherwise", () => {
    expect(adminAppBase({ PUBLIC_APP_URL: "https://api.test" })).toBe("https://api.test");
    expect(adminAppBase({ PUBLIC_APP_URL: "https://api.test", ADMIN_APP_URL: "" })).toBe(
      "https://api.test",
    );
    expect(
      adminAppBase({ PUBLIC_APP_URL: "https://api.test", ADMIN_APP_URL: "https://panel.test/" }),
    ).toBe("https://panel.test");
  });
});

let app: FastifyInstance;
const previous = process.env.TRUST_PROXY;
const run = Date.now() % 200;
const PANEL = "10.201.0.7";

beforeAll(async () => {
  process.env.TRUST_PROXY = `${PANEL},10.202.0.0/16`;
  process.env.ADMIN_APP_URL = "https://panel.example.test";
  const { buildApp } = await import("../../../src/app.js");
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  delete process.env.ADMIN_APP_URL;
  if (previous === undefined) delete process.env.TRUST_PROXY;
  else process.env.TRUST_PROXY = previous;
});

const login = (peer: string, forwardedFor: string | undefined) =>
  app.inject({
    method: "POST",
    url: "/admin/auth/login",
    payload: { email: "nobody@example.test", password: "wrong-password-1!" },
    remoteAddress: peer,
    headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {},
  });

async function burn(peer: string, forwardedFor: (n: number) => string | undefined) {
  let last = 0;
  for (let n = 0; n < 12; n += 1) last = (await login(peer, forwardedFor(n))).statusCode;
  return last;
}

describe("POST /admin/auth/login — the per-IP limit follows X-Forwarded-For (#127)", () => {
  it("from a trusted peer the limit keys on the forwarded address", async () => {
    const operator = `203.0.113.${run}`;
    // 12 attempts for ONE operator behind the panel's server: refused.
    expect(await burn(PANEL, () => operator)).toBe(429);
    // The sign-in log holds the operator's address, not the panel server's.
    expect(await prisma.loginAttempt.count({ where: { ipAddress: operator } })).toBeGreaterThan(0);
    expect(await prisma.loginAttempt.count({ where: { ipAddress: PANEL } })).toBe(0);
    // Another operator behind the same server is not caught by it.
    expect((await login(PANEL, `198.51.100.${run}`)).statusCode).not.toBe(429);
  });

  it("a peer in a trusted CIDR is believed too", async () => {
    const operator = `203.0.114.${run}`;
    expect(await burn("10.202.3.4", () => operator)).toBe(429);
    expect((await login("10.202.3.4", `198.51.101.${run}`)).statusCode).not.toBe(429);
  });

  it("from an untrusted peer the header is ignored: one peer, one bucket", async () => {
    const peer = `192.0.2.${run}`;
    // A different forwarded address on each try does not buy a fresh bucket.
    expect(await burn(peer, (n) => `203.0.115.${n}`)).toBe(429);
  });
});

describe("POST /admin/auth/password-reset — the link's origin (#127)", () => {
  it("is built from ADMIN_APP_URL when it is set", async () => {
    const { resetDatabase } = await import("../../helpers/db.js");
    const { giveSystemRole } = await import("../../helpers/actors.js");
    await resetDatabase();
    const user = await prisma.user.create({
      data: { email: "panel-admin@example.test", role: "ADMIN", emailVerifiedAt: new Date() },
    });
    await giveSystemRole(user.id, "super_admin");

    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/password-reset",
      payload: { email: "panel-admin@example.test" },
      remoteAddress: `192.0.2.${100 + run}`,
    });
    expect(res.statusCode).toBe(200);
    const call = notifyMock.notify.mock.calls.find(
      (c: unknown[]) => c[0] === "auth.admin_password_reset",
    );
    const url = (call?.[1] as { resetUrl?: string } | undefined)?.resetUrl;
    expect(url).toMatch(/^https:\/\/panel\.example\.test\/admin\/reset-password\/[^/]+$/);
  });
});
