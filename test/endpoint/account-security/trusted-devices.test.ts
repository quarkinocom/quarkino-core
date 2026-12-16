import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Endpoint QA — remembered browsers (tier 2, user).
 *   GET    /me/security/trusted-devices             → docs/endpoints/scenarios/account-security/GET_me_security_trusted-devices.md
 *   DELETE /me/security/trusted-devices/{id}        → docs/endpoints/scenarios/account-security/DELETE_me_security_trusted-devices_id.md
 *   POST   /me/security/trusted-devices/revoke-all  → docs/endpoints/scenarios/account-security/POST_me_security_trusted-devices_revoke-all.md
 *
 * A trusted device can only ever skip the SECOND factor, never stand in for the
 * first, so the assertion that matters is what the LOGIN does afterwards — not
 * what the directory says.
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

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { rememberDevice } = await import("../../../src/services/security/trusted-device.service.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { generateTotpSecret } = await import("../../../src/lib/security/totp.js");

let app: FastifyInstance;
let ipCounter = 0;
const ip = () => `10.31.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const list = (cookie?: string, query = "") =>
  app.inject({
    method: "GET",
    url: `/me/security/trusted-devices${query}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const revokeOne = (cookie: string | undefined, id: string) =>
  app.inject({
    method: "DELETE",
    url: `/me/security/trusted-devices/${id}`,
    ...(cookie ? { headers: { cookie } } : {}),
  });

const revokeAll = (cookie?: string) =>
  app.inject({
    method: "POST",
    url: "/me/security/trusted-devices/revoke-all",
    ...(cookie ? { headers: { cookie } } : {}),
  });

describe("GET /me/security/trusted-devices — browsers this account remembers", () => {
  it("S1 200 — the empty set is a present, empty page", async () => {
    const user = await asUser(app);
    const res = await list(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ devices: [], total: 0 });
  });

  it("S2 200 — a DIFFERENT input: two remembered browsers, with when they expire", async () => {
    const user = await asUser(app);
    await rememberDevice(user.id, { ipAddress: "10.0.0.1", userAgent: "Firefox" });
    await rememberDevice(user.id, { ipAddress: "10.0.0.2", userAgent: "Safari" });

    const body = (await list(user.cookie)).json() as {
      devices: { userAgent: string | null; expiresAt: string }[];
      total: number;
    };
    expect(body.total).toBe(2);
    expect(new Set(body.devices.map((d) => d.userAgent))).toEqual(new Set(["Firefox", "Safari"]));
    // `expiresAt` is what makes the row actionable — a person deciding whether
    // to revoke needs to know it will lapse on its own next month.
    expect(body.devices.every((d) => !Number.isNaN(Date.parse(d.expiresAt)))).toBe(true);
  });

  it("S3 200 — pagination bounds and past the end", async () => {
    const user = await asUser(app);
    await rememberDevice(user.id, {});
    await rememberDevice(user.id, {});

    const page2 = (await list(user.cookie, "?page=2&pageSize=1")).json() as {
      devices: unknown[];
      page: number;
      total: number;
    };
    expect(page2).toMatchObject({ page: 2, total: 2 });
    expect(page2.devices).toHaveLength(1);
    const beyond = (await list(user.cookie, "?page=99&pageSize=10")).json() as {
      devices: unknown[];
    };
    expect(beyond.devices).toEqual([]);
  });

  it("S4 401 — no credentials", async () => {
    expectError(await list(undefined), 401, "UNAUTHORIZED");
  });

  it("S5 🔴 200 — one account never sees another's remembered browsers", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await rememberDevice(alice.id, { userAgent: "alice-firefox" });
    await rememberDevice(bob.id, { userAgent: "bob-safari" });

    const body = (await list(alice.cookie)).json() as { devices: { userAgent: string }[] };
    expect(body.devices.map((d) => d.userAgent)).toEqual(["alice-firefox"]);
  });

  it("S6 🔴 200 — the token that makes a device trusted never reaches the body", async () => {
    const user = await asUser(app);
    const minted = await rememberDevice(user.id, { userAgent: "Firefox" });
    const res = await list(user.cookie);
    expectNoPii(res.json());
    expect(res.body, "the raw trusted-device token is a credential").not.toContain(minted.token);
    const row = await prisma.trustedDevice.findFirstOrThrow({ where: { userId: user.id } });
    expect(res.body).not.toContain(row.tokenHash);
  });
});

describe("DELETE /me/security/trusted-devices/{id} — forget one browser", () => {
  it("S1 200 round-trip — the row goes and the directory agrees", async () => {
    const user = await asUser(app);
    await rememberDevice(user.id, { userAgent: "doomed" });
    await rememberDevice(user.id, { userAgent: "kept" });
    const doomed = await prisma.trustedDevice.findFirstOrThrow({ where: { userAgent: "doomed" } });

    expect((await revokeOne(user.cookie, doomed.id)).statusCode).toBe(200);
    const body = (await list(user.cookie)).json() as { devices: { userAgent: string }[] };
    expect(body.devices.map((d) => d.userAgent)).toEqual(["kept"]);
  });

  it("S2 404 — an id that does not exist", async () => {
    const user = await asUser(app);
    expectError(await revokeOne(user.cookie, "clfakefakefakefake"), 404);
  });

  it("S3 🔴 404 — another account's device, and it survives (AC3)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await rememberDevice(bob.id, { userAgent: "bob-safari" });
    const bobs = await prisma.trustedDevice.findFirstOrThrow({ where: { userId: bob.id } });

    expectError(await revokeOne(alice.cookie, bobs.id), 404);
    const still = await prisma.trustedDevice.findUniqueOrThrow({ where: { id: bobs.id } });
    expect(still.revokedAt, "Bob's remembered browser must survive").toBeNull();
  });

  it("S4 401 — no credentials, and nothing is revoked", async () => {
    const user = await asUser(app);
    await rememberDevice(user.id, {});
    const row = await prisma.trustedDevice.findFirstOrThrow({ where: { userId: user.id } });
    expectError(await revokeOne(undefined, row.id), 401, "UNAUTHORIZED");
    expect(
      (await prisma.trustedDevice.findUniqueOrThrow({ where: { id: row.id } })).revokedAt,
    ).toBeNull();
  });

  it("S5 404 — a DIFFERENT input: revoking the same device twice", async () => {
    // A revoked device is no longer an active one, so the second call cannot
    // find it. A 404 rather than a 500, and the row stays revoked.
    const user = await asUser(app);
    await rememberDevice(user.id, {});
    const row = await prisma.trustedDevice.findFirstOrThrow({ where: { userId: user.id } });
    expect((await revokeOne(user.cookie, row.id)).statusCode).toBe(200);
    expectError(await revokeOne(user.cookie, row.id), 404);
  });

  it("S6 200 — the body carries no credential material", async () => {
    const user = await asUser(app);
    await rememberDevice(user.id, {});
    const row = await prisma.trustedDevice.findFirstOrThrow({ where: { userId: user.id } });
    expectNoPii((await revokeOne(user.cookie, row.id)).json());
  });
});

describe("POST /me/security/trusted-devices/revoke-all — forget every browser", () => {
  /** A 2FA account, so the trusted-device cookie has something to skip. */
  async function twoFactorUser(email: string) {
    const user = await asUser(app, { email });
    await prisma.user.update({
      where: { id: user.id },
      data: {
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateTotpSecret()),
      },
    });
    return user;
  }

  /** A real one-time-code sign-in, optionally presenting a trusted-device cookie. */
  async function signIn(email: string, trusted?: string) {
    const address = ip();
    await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { email },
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
      payload: { email, code },
      remoteAddress: address,
      ...(trusted ? { headers: { cookie: `trusted_device=${trusted}` } } : {}),
    });
    return {
      challenged: (res.json() as { twoFactorRequired?: boolean }).twoFactorRequired === true,
      session: res.cookies.find((c) => c.name === "access_token")?.value,
    };
  }

  it("S1 200 round-trip 🔴 — the next login from that browser is challenged again (AC2)", async () => {
    // The only assertion that means anything. A row count proves the revocation
    // and says nothing about what the browser can still do.
    const user = await twoFactorUser("trusted-flow@b.com");
    const minted = await rememberDevice(user.id, { userAgent: "Firefox" });

    // Before: the remembered browser skips the second factor entirely.
    const before = await signIn("trusted-flow@b.com", minted.token);
    expect(before.challenged, "a trusted browser skips step two").toBe(false);
    expect(before.session).toBeTruthy();

    const res = await revokeAll(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ revoked: 1 });

    // After: the same cookie no longer matches anything, so the factor is asked for.
    const after = await signIn("trusted-flow@b.com", minted.token);
    expect(after.challenged, "a forgotten browser must be challenged again").toBe(true);
    expect(after.session).toBeFalsy();
  });

  it("S2 200 — a DIFFERENT input: nothing remembered, so nothing revoked", async () => {
    const user = await asUser(app);
    const res = await revokeAll(user.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ revoked: 0 });
  });

  it("S3 200 — every device goes, not just the newest", async () => {
    const user = await asUser(app);
    await rememberDevice(user.id, { userAgent: "one" });
    await rememberDevice(user.id, { userAgent: "two" });
    await rememberDevice(user.id, { userAgent: "three" });

    expect((await revokeAll(user.cookie)).json()).toMatchObject({ revoked: 3 });
    expect((await list(user.cookie)).json()).toMatchObject({ devices: [], total: 0 });
  });

  it("S4 401 — no credentials", async () => {
    expectError(await revokeAll(undefined), 401, "UNAUTHORIZED");
  });

  it("S5 🔴 200 — it never reaches another account (AC3)", async () => {
    const alice = await asUser(app);
    const bob = await asUser(app);
    await rememberDevice(alice.id, {});
    await rememberDevice(bob.id, {});

    expect((await revokeAll(alice.cookie)).json()).toMatchObject({ revoked: 1 });
    const bobs = await prisma.trustedDevice.findFirstOrThrow({ where: { userId: bob.id } });
    expect(bobs.revokedAt).toBeNull();
  });

  it("S6 200 — the body carries no credential material", async () => {
    const user = await asUser(app);
    await rememberDevice(user.id, {});
    expectNoPii((await revokeAll(user.cookie)).json());
  });
});
