import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A push registration belongs to the session that made it (F-064).
 *
 * Signing out left the registration behind, so the next person to sign in on a
 * shared computer was sent the first person's notifications, and could not
 * register the browser for themselves (it was "another account's").
 *
 * Real sessions throughout: the access token carries the refresh token's row as
 * `sid`, a refresh rotates that row, and a sign-out revokes it. What delivery
 * would reach is read where the push provider reads it.
 */
const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { issueTokenPair } = await import("../../src/services/auth/token.service.js");
const { listPushSubscriptions } =
  await import("../../src/repositories/notifications/notification.repository.js");

const ENDPOINT = "https://push.example.test/subscription/shared-browser";
const KEYS = { p256dh: "BFakeP256dhKeyValue", auth: "FakeAuthSecret" };

let app: FastifyInstance;
let addressCounter = 0;
const from = () => `10.64.${Math.floor(++addressCounter / 250)}.${addressCounter % 250}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await setFeature("web_push_notifications", true);
});

/** A person signed in on a device: the cookies a browser would hold. */
async function signedIn(email: string) {
  const user = await prisma.user.create({
    data: { email, role: "CUSTOMER", emailVerifiedAt: new Date() },
  });
  const pair = await issueTokenPair(app, user.id, { ipAddress: "10.0.0.1", userAgent: "test" });
  return { user, access: pair.accessToken, refresh: pair.refreshToken };
}

const register = (access: string, endpoint = ENDPOINT) =>
  app.inject({
    method: "POST",
    url: "/me/push-devices",
    headers: { cookie: `access_token=${access}` },
    payload: { endpoint, keys: KEYS },
    remoteAddress: from(),
  });

const refresh = (refreshToken: string) =>
  app.inject({
    method: "POST",
    url: "/auth/refresh",
    headers: { cookie: `refresh_token=${refreshToken}` },
    remoteAddress: from(),
  });

const signOut = (access: string, refreshToken: string) =>
  app.inject({
    method: "POST",
    url: "/auth/logout",
    headers: { cookie: `access_token=${access}; refresh_token=${refreshToken}` },
    remoteAddress: from(),
  });

const reached = async (userId: string) =>
  (await listPushSubscriptions(userId, "webpush")).map((row) => row.endpoint);

describe("a push registration belongs to its session (F-064)", () => {
  it("survives a refresh, ends with the sign-out, and the next person may take the browser", async () => {
    const first = await signedIn("first@example.com");
    expect((await register(first.access)).statusCode).toBe(201);

    // A refresh is the same session going on: it is still pushed to.
    const rotated = await refresh(first.refresh);
    expect(rotated.statusCode, rotated.body.slice(0, 200)).toBe(200);
    expect(await reached(first.user.id)).toEqual([ENDPOINT]);
    const next = rotated.cookies.find((c) => c.name === "refresh_token")!.value;
    const nextAccess = rotated.cookies.find((c) => c.name === "access_token")!.value;

    // Signing out ends what the browser is sent, and the registration goes.
    expect((await signOut(nextAccess, next)).statusCode).toBeLessThan(300);
    expect(await reached(first.user.id), "nothing is sent after the sign-out").toEqual([]);
    expect(await prisma.pushSubscription.count(), "the sign-out removed the row").toBe(0);

    // The next person at the same computer registers it for themselves.
    const second = await signedIn("second@example.com");
    expect((await register(second.access)).statusCode).toBe(201);
    expect(await reached(second.user.id)).toEqual([ENDPOINT]);
    expect(await reached(first.user.id)).toEqual([]);
  });

  it("a session ended any other way is sent nothing, and frees the browser too", async () => {
    const first = await signedIn("ended@example.com");
    await register(first.access);
    // Ended from the session list, a password reset, a lapsed maximum: the
    // push table is not told, and does not need to be.
    await prisma.refreshToken.updateMany({
      where: { userId: first.user.id },
      data: { revokedAt: new Date() },
    });

    expect(await reached(first.user.id)).toEqual([]);
    const second = await signedIn("taker@example.com");
    expect((await register(second.access)).statusCode).toBe(201);
  });

  it("the same person's other device, on another session, is untouched (the control)", async () => {
    const laptop = await signedIn("two-devices@example.com");
    const phonePair = await issueTokenPair(app, laptop.user.id, {
      ipAddress: "10.0.0.2",
      userAgent: "phone",
    });
    await register(laptop.access);
    await register(phonePair.accessToken, "https://push.example.test/subscription/phone");

    await signOut(laptop.access, laptop.refresh);

    expect(await reached(laptop.user.id)).toEqual(["https://push.example.test/subscription/phone"]);
  });

  it("a browser whose session is still live stays its owner's", async () => {
    const first = await signedIn("owner@example.com");
    await register(first.access);
    const second = await signedIn("claimant@example.com");

    expect((await register(second.access)).statusCode).toBe(403);
    expect(await reached(first.user.id)).toEqual([ENDPOINT]);
  });

  it("signing out everywhere removes every registration, one from before sessions were recorded too", async () => {
    const owner = await signedIn("everywhere@example.com");
    // A registration made before the upgrade: it names no session.
    await prisma.pushSubscription.create({
      data: { userId: owner.user.id, endpoint: ENDPOINT, p256dh: "x", auth: "y" },
    });
    await register(owner.access, "https://push.example.test/subscription/other");

    const res = await app.inject({
      method: "POST",
      url: "/auth/logout-all",
      headers: { cookie: `access_token=${owner.access}; refresh_token=${owner.refresh}` },
      remoteAddress: from(),
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBeLessThan(300);

    expect(await prisma.pushSubscription.count({ where: { userId: owner.user.id } })).toBe(0);
    // The legacy browser is free for the next account, which it was not before.
    const next = await signedIn("after-everywhere@example.com");
    expect((await register(next.access)).statusCode).toBe(201);
  });
});
