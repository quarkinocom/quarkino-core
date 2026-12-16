import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { marketingOptOutToken } =
  await import("../../../src/services/notifications/marketing-opt-out.js");

/**
 * The link a soft opt-in message carries (#1330).
 *
 * It is opened from an email by somebody who may not be signed in, so the
 * token is the whole of its authority: it names one account, and all it can do
 * is switch that account's marketing off. `reminder-delivery.test.ts` holds
 * that the link is IN the message and that the next message is not sent; this
 * file is the endpoint by itself, with tokens minted directly, since half of
 * what it promises is about tokens no message carries.
 */
describe("GET /notifications/opt-out/:token — an account's way out of marketing", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  const follow = (token: string) =>
    app.inject({ method: "GET", url: `/notifications/opt-out/${token}` });
  const statusOf = (res: { headers: Record<string, unknown> }) =>
    new URL(String(res.headers.location)).searchParams.get("status");
  const marketingRows = (userId: string) =>
    prisma.notificationPreference.findMany({
      where: { userId },
      select: { groupKey: true, channelKind: true, enabled: true },
      orderBy: { channelKind: "asc" },
    });

  it("S1 302 — switches marketing off for the account, on every channel, and nothing else", async () => {
    const user = await asUser(app);

    const res = await follow(marketingOptOutToken(user.id));

    expect(res.statusCode).toBe(302);
    expect(new URL(String(res.headers.location)).pathname).toBe("/notifications/opted-out");
    expect(statusOf(res)).toBe("opted_out");
    const rows = await marketingRows(user.id);
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.groupKey))).toEqual(new Set(["marketing"]));
    expect(rows.every((row) => !row.enabled)).toBe(true);
    expect(rows.map((row) => row.channelKind)).toEqual(expect.arrayContaining(["email", "sms"]));

    // What the account's owner then reads on their own preferences.
    const read = await app.inject({
      method: "GET",
      url: "/me/notification-preferences",
      headers: { cookie: user.cookie },
    });
    expect(read.statusCode).toBe(200);
    const marketing = (
      read.json() as {
        groups: { key: string; channels: { channelKind: string; enabled: boolean }[] }[];
      }
    ).groups.find((group) => group.key === "marketing");
    expect(marketing?.channels.every((channel) => !channel.enabled)).toBe(true);
  });

  it("S2 does the same thing the second time", async () => {
    const user = await asUser(app);
    const token = marketingOptOutToken(user.id);

    const first = await follow(token);
    const before = await marketingRows(user.id);
    const second = await follow(token);

    expect([first.statusCode, statusOf(first)]).toEqual([302, "opted_out"]);
    expect([second.statusCode, statusOf(second)]).toEqual([302, "opted_out"]);
    expect(await marketingRows(user.id)).toEqual(before);
  });

  it("S3 🔒 leaves another account alone", async () => {
    const one = await asUser(app);
    const other = await asUser(app);

    await follow(marketingOptOutToken(one.id));

    expect(await marketingRows(other.id)).toEqual([]);
  });

  it.each([
    [
      "a forged signature",
      (real: string) => `${real.slice(0, real.lastIndexOf("."))}.${"A".repeat(43)}`,
    ],
    [
      "another account's signature",
      (real: string) =>
        `${Buffer.from("someone-else").toString("base64url")}${real.slice(real.lastIndexOf("."))}`,
    ],
    ["no signature", () => "not-a-token"],
  ])("S4 🔒 %s switches nothing off, and is told only that it is invalid", async (_name, forge) => {
    const user = await asUser(app);

    const res = await follow(forge(marketingOptOutToken(user.id)));

    expect([res.statusCode, statusOf(res)]).toEqual([302, "invalid"]);
    expect(await prisma.notificationPreference.count()).toBe(0);
  });

  it("S5 answers a real token for an account that is gone as an invalid one", async () => {
    const res = await follow(marketingOptOutToken("no-such-account"));

    expect([res.statusCode, statusOf(res)]).toEqual([302, "invalid"]);
    expect(await prisma.notificationPreference.count()).toBe(0);
  });

  it("S7 takes the public-unauthenticated tier, and answers no JSON", async () => {
    const user = await asUser(app);
    const res = await follow(marketingOptOutToken(user.id));
    expect(res.headers["x-ratelimit-limit"]).toBe("30");
    expect(res.headers["content-type"]).toBeUndefined();
    expect(res.body).toBe("");
  });

  it("S6 414 — the router refuses a token longer than any it mints, and nothing is written", async () => {
    // A minted token is under eighty characters; the router stops a parameter
    // past its own limit before the handler is reached.
    const res = await follow("x".repeat(513));
    expect(res.statusCode).toBe(414);
    expect(await prisma.notificationPreference.count()).toBe(0);
  });
});
