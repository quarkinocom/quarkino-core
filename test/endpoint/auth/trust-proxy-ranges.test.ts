import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * #241: the deploy files' `TRUST_PROXY`, `loopback,uniquelocal`.
 *
 * With `true` the API believed the left-most `X-Forwarded-For` address, which
 * the caller writes, so anybody chose the address the API saw. Named ranges
 * believe a proxy on the host or the private network, and only as far back as
 * the hops in them: the client is the address that proxy appended, and what
 * the caller wrote before it is not believed. A peer from outside them is not
 * believed at all.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma } = await import("../../helpers/db.js");

let app: FastifyInstance;
const previous = process.env.TRUST_PROXY;
const run = Date.now() % 200;
/** The proxy, on the private network as Traefik or Docker's bridge is. */
const PROXY = "10.0.0.2";

beforeAll(async () => {
  process.env.TRUST_PROXY = "loopback,uniquelocal";
  const { buildApp } = await import("../../../src/app.js");
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  if (previous === undefined) delete process.env.TRUST_PROXY;
  else process.env.TRUST_PROXY = previous;
});

const login = (peer: string, forwardedFor: string) =>
  app.inject({
    method: "POST",
    url: "/admin/auth/login",
    payload: { email: "nobody@example.test", password: "wrong-password-1!" },
    remoteAddress: peer,
    headers: { "x-forwarded-for": forwardedFor },
  });
const attemptsFrom = (ipAddress: string) => prisma.loginAttempt.count({ where: { ipAddress } });

describe("POST /admin/auth/login — TRUST_PROXY=loopback,uniquelocal believes the proxy and nobody else (#241)", () => {
  it("behind the proxy, the client is the address it appended, not the one the caller wrote", async () => {
    const client = `198.51.100.${run}`;
    const forged = `203.0.113.${run}`;
    await login(PROXY, `${forged}, ${client}`);
    // The attempt is written after the answer; wait on it, not on a delay.
    await vi.waitFor(async () => expect(await attemptsFrom(client)).toBe(1));
    expect(await attemptsFrom(forged)).toBe(0);
  });

  it("a forged address on each try buys no fresh bucket: one client, one bucket", async () => {
    const client = `198.51.101.${run}`;
    let last = 0;
    for (let n = 0; n < 12; n += 1) {
      last = (await login(PROXY, `203.0.114.${n}, ${client}`)).statusCode;
    }
    expect(last).toBe(429);
  });

  it("a peer from outside the ranges is not believed: its header is ignored", async () => {
    const outsider = `192.0.2.${run}`;
    await login(outsider, `203.0.115.${run}`);
    await vi.waitFor(async () => expect(await attemptsFrom(outsider)).toBe(1));
    expect(await attemptsFrom(`203.0.115.${run}`)).toBe(0);
  });
});
