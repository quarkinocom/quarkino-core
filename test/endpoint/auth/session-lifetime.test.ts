import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * How long a session lasts, as the instance's settings (M81 T81.21).
 *
 * Time is the whole subject, so the clock is the test's: `Date` is faked and
 * moved by hand, timers are left real (the database driver needs them), and
 * nothing here sleeps. Every moment a row carries that the code compares is
 * written from that clock: the service stamps `expiresAt` and
 * `familyStartedAt` itself, and a fixture that stands for an old session
 * writes its `createdAt` explicitly instead of taking the database's.
 *
 * Sessions are opened on token transport so a refresh is one body field, and
 * each request comes from its own address so the route's ceiling is never the
 * thing under test.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asBareAdmin } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { TOKEN_TRANSPORT, bearer } = await import("../../helpers/token-transport.js");
const { issueTokenPair } = await import("../../../src/services/auth/token.service.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { hashOpaqueToken, generateOpaqueToken } = await import("../../../src/utils/crypto.js");
const { parseDurationToMs } = await import("../../../src/utils/duration.js");
const { isOverridable } = await import("../../../src/services/settings/setting-overrides.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_SESSION_IDLE_DAYS_KEY,
  AUTH_SESSION_MAX_DAYS_KEY,
  SESSION_LIFETIME_BOUNDS,
} = await import("../../../src/services/settings/auth-settings.js");

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
/** Where the clock starts. Any moment would do; a fixed one makes a failure readable. */
const T0 = new Date("2027-03-01T09:00:00.000Z").getTime();

let app: FastifyInstance;
let idleFromEnvironment: number;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  idleFromEnvironment = parseDurationToMs(app.config.REFRESH_TOKEN_TTL);
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

/** Put the clock at a moment counted from the start. */
const at = (offsetMs: number) => vi.setSystemTime(T0 + offsetMs);

async function saveSetting(key: string, value: number) {
  await prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "NUMBER", value },
  });
}

let sequence = 0;
const from = () => `10.82.${Math.floor(++sequence / 250)}.${sequence % 250}`;

const newUser = () =>
  prisma.user.create({ data: { email: `session-${++sequence}@example.com`, role: "CUSTOMER" } });

/** A sign-in, as every door makes one: a session that begins now. */
const signIn = (userId: string) => issueTokenPair(app, userId, { origin: { transport: "token" } });

const refresh = (refreshToken: string) =>
  app.inject({
    method: "POST",
    url: "/auth/refresh",
    headers: TOKEN_TRANSPORT,
    payload: { refreshToken },
    remoteAddress: from(),
  });

const rowOf = (refreshToken: string) =>
  prisma.refreshToken.findUniqueOrThrow({ where: { tokenHash: hashOpaqueToken(refreshToken) } });

const me = (accessToken: string) =>
  app.inject({ method: "GET", url: "/auth/me", headers: bearer(accessToken) });

/** The refusal a lapsed session gets. */
function expectLapsed(res: Awaited<ReturnType<typeof refresh>>) {
  expect(expectError(res, 401).key).toBe("auth.refresh_expired");
}

describe("POST /auth/refresh — how long a session lasts is the instance's settings (M81 T81.21)", () => {
  it("AC1 — with no setting saved a session lasts exactly as it did: the environment's lifetime from each refresh, and no absolute end", async () => {
    const user = await newUser();
    const first = await signIn(user.id);

    expect(first.refreshTokenMaxAgeSeconds).toBe(idleFromEnvironment / 1000);
    expect(await rowOf(first.refreshToken)).toMatchObject({
      expiresAt: new Date(T0 + idleFromEnvironment),
      familyStartedAt: new Date(T0),
    });

    // Sliding: used a day before it lapses, again and again, far past any one lifetime.
    let token = first.refreshToken;
    const step = idleFromEnvironment - DAY;
    for (let turn = 1; turn <= 12; turn += 1) {
      at(turn * step);
      const res = await refresh(token);
      expect(res.statusCode, `turn ${turn}: ${res.body}`).toBe(200);
      expect(res.json().refreshExpiresInSeconds).toBe(idleFromEnvironment / 1000);
      token = res.json().refreshToken;
      expect(await rowOf(token)).toMatchObject({
        expiresAt: new Date(T0 + turn * step + idleFromEnvironment),
        // The family's start travels with it, and limits nothing.
        familyStartedAt: new Date(T0),
      });
    }
    expect(12 * step).toBeGreaterThan(10 * idleFromEnvironment);

    // And unused for its lifetime, it lapses as it always did.
    at(12 * step + idleFromEnvironment + 1000);
    expectLapsed(await refresh(token));
  });

  it("AC2 — with `auth_session_idle_days = 7` a session unused for seven days is refused, and one used on the sixth day is good for seven more", async () => {
    await saveSetting(AUTH_SESSION_IDLE_DAYS_KEY, 7);
    const user = await newUser();
    const unused = await signIn(user.id);
    const used = await signIn(user.id);
    expect(unused.refreshTokenMaxAgeSeconds).toBe((7 * DAY) / 1000);
    expect((await rowOf(unused.refreshToken)).expiresAt).toEqual(new Date(T0 + 7 * DAY));

    at(6 * DAY);
    const sixth = await refresh(used.refreshToken);
    expect(sixth.statusCode, sixth.body).toBe(200);
    expect(sixth.json().refreshExpiresInSeconds).toBe((7 * DAY) / 1000);
    expect((await rowOf(sixth.json().refreshToken)).expiresAt).toEqual(new Date(T0 + 13 * DAY));

    // The control, a second before the seven days are up: its session is still live.
    at(7 * DAY - 1000);
    expect((await rowOf(unused.refreshToken)).expiresAt.getTime()).toBeGreaterThan(Date.now());

    at(7 * DAY + 1000);
    expectLapsed(await refresh(unused.refreshToken));
    // The one used on the sixth day is good until the thirteenth, and not after.
    at(13 * DAY - 1000);
    const late = await refresh(sixth.json().refreshToken);
    expect(late.statusCode, late.body).toBe(200);
    at(20 * DAY + 1000);
    expectLapsed(await refresh(late.json().refreshToken));
  });

  it("AC3 🔒 — with `auth_session_max_days = 30` a session refreshed every day is refused on the thirty-first, and the refusal closes the family", async () => {
    await saveSetting(AUTH_SESSION_IDLE_DAYS_KEY, 7);
    await saveSetting(AUTH_SESSION_MAX_DAYS_KEY, 30);
    const user = await newUser();
    const first = await signIn(user.id);
    const familyEnd = new Date(T0 + 30 * DAY);

    let token = first.refreshToken;
    let accessToken = first.accessToken;
    // Day 1 is the sign-in's. Days 2 to 30, an hour into each: every one is served.
    for (let day = 2; day <= 30; day += 1) {
      const now = (day - 1) * DAY + HOUR;
      at(now);
      const res = await refresh(token);
      expect(res.statusCode, `day ${day}: ${res.body}`).toBe(200);
      token = res.json().refreshToken;
      accessToken = res.json().accessToken;
      const row = await rowOf(token);
      const idleEnd = T0 + now + 7 * DAY;
      // The earlier of "seven days from now" and "thirty days from the start".
      expect(row.expiresAt, `day ${day}`).toEqual(new Date(Math.min(idleEnd, familyEnd.getTime())));
      expect(row.familyStartedAt).toEqual(new Date(T0));
      // What the client is told is what the row says, to the second.
      expect(res.json().refreshExpiresInSeconds).toBe(
        Math.floor((row.expiresAt.getTime() - (T0 + now)) / 1000),
      );
    }
    // Not vacuous: the last days were cut short by the end, and the first were not.
    expect((await rowOf(token)).expiresAt).toEqual(familyEnd);
    expect((await me(accessToken)).statusCode).toBe(200);

    at(30 * DAY + HOUR);
    expectLapsed(await refresh(token));

    // Closed: no live token of the family is left, its access token is refused,
    // and asking again is the same answer, not a theft alarm.
    expect(
      await prisma.refreshToken.count({
        where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      }),
    ).toBe(0);
    expect((await me(accessToken)).statusCode).toBe(401);
    expectLapsed(await refresh(token));
    // A new sign-in is a new session with thirty days of its own.
    const again = await signIn(user.id);
    expect(await rowOf(again.refreshToken)).toMatchObject({
      familyStartedAt: new Date(T0 + 30 * DAY + HOUR),
      expiresAt: new Date(T0 + 30 * DAY + HOUR + 7 * DAY),
    });
  });

  it("AC3 — a maximum saved AFTER a session began holds it from its own start, closes it by expiry, and leaves the account's other sessions alone", async () => {
    const user = await newUser();
    const old = await signIn(user.id);
    at(25 * DAY);
    const recent = await signIn(user.id);
    // Both were issued with the environment's lifetime and no end.
    expect((await rowOf(old.refreshToken)).expiresAt).toEqual(new Date(T0 + idleFromEnvironment));

    await saveSetting(AUTH_SESSION_MAX_DAYS_KEY, 20);
    // The control: the same setting does not touch a session inside its twenty days.
    const served = await refresh(recent.refreshToken);
    expect(served.statusCode, served.body).toBe(200);
    expect((await rowOf(served.json().refreshToken)).expiresAt).toEqual(
      new Date(T0 + 25 * DAY + 20 * DAY),
    );

    const before = await rowOf(old.refreshToken);
    expect(before.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expectLapsed(await refresh(old.refreshToken));

    const closed = await rowOf(old.refreshToken);
    // Closed at the moment the session ended, and NOT revoked: a second try is
    // a lapsed session again, and nobody else's session is ended by it.
    expect(closed).toMatchObject({ expiresAt: new Date(T0 + 20 * DAY), revokedAt: null });
    expectLapsed(await refresh(old.refreshToken));
    expect((await me(served.json().accessToken)).statusCode).toBe(200);
    // Removing the maximum afterwards does not bring it back.
    await saveSetting(AUTH_SESSION_MAX_DAYS_KEY, 0);
    expectLapsed(await refresh(old.refreshToken));
  });

  it("AC5 — a session issued before the upgrade is held to the maximum from its own start, not from the upgrade", async () => {
    await saveSetting(AUTH_SESSION_MAX_DAYS_KEY, 30);
    const user = await newUser();
    /** A token as the release before wrote it, or as the migration left it. */
    const legacy = async (createdDaysAgo: number, familyStartedDaysAgo: number | null) => {
      const raw = generateOpaqueToken();
      await prisma.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: hashOpaqueToken(raw),
          transport: "token",
          createdAt: new Date(T0 - createdDaysAgo * DAY),
          // Sliding, as it was: good for the environment's lifetime from its last use.
          expiresAt: new Date(T0 + 20 * DAY),
          familyStartedAt:
            familyStartedDaysAgo === null ? null : new Date(T0 - familyStartedDaysAgo * DAY),
        },
      });
      return raw;
    };
    // Backfilled by the migration: never rotated, so its family began with it.
    const young = await legacy(10, 10);
    const aged = await legacy(31, 31);
    // Rotated before the upgrade: no recorded start, so its own creation stands in.
    const rotatedYoung = await legacy(4, null);
    const rotatedAged = await legacy(40, null);

    // Ten days in: served, and what it is issued ends thirty days from ITS
    // start, twenty from now. Counted from the upgrade it would be thirty.
    const served = await refresh(young);
    expect(served.statusCode, served.body).toBe(200);
    expect(await rowOf(served.json().refreshToken)).toMatchObject({
      familyStartedAt: new Date(T0 - 10 * DAY),
      expiresAt: new Date(T0 + 20 * DAY),
    });
    const servedToo = await refresh(rotatedYoung);
    expect(servedToo.statusCode, servedToo.body).toBe(200);
    expect(await rowOf(servedToo.json().refreshToken)).toMatchObject({
      familyStartedAt: new Date(T0 - 4 * DAY),
      expiresAt: new Date(T0 + 26 * DAY),
    });

    // Past thirty days from its start: refused, though its own expiry is weeks away.
    for (const token of [aged, rotatedAged]) {
      expect((await rowOf(token)).expiresAt.getTime()).toBeGreaterThan(Date.now());
      expectLapsed(await refresh(token));
      expect((await rowOf(token)).expiresAt.getTime()).toBeLessThan(Date.now());
    }
  });

  it("review Q6 — the query the upgrade note gives counts exactly the sessions a saved maximum then ends at their next refresh", async () => {
    // The query as the operator is handed it, read from the note and run as it
    // is, with the database's clock replaced by the test's.
    const note = readFileSync("docs/upgrade-notes/session-lifetime-settings.md", "utf8");
    const query = /```sql\n([\s\S]*?refresh_tokens[\s\S]*?)```/.exec(note)?.[1];
    expect(query, "the note gives the query that counts the sessions").toBeDefined();
    const days = Number(/interval '(\d+) days'/.exec(query!)?.[1]);
    expect(days).toBeGreaterThan(0);

    const customer = await newUser();
    const operator = await prisma.user.create({
      data: { email: `session-op-${++sequence}@example.com`, role: "ADMIN" },
    });
    const opened = async (
      userId: string,
      startedDaysAgo: number,
      extra: { familyStartedAt?: null; expiresAt?: Date; revokedAt?: Date } = {},
    ) => {
      const raw = generateOpaqueToken();
      await prisma.refreshToken.create({
        data: {
          userId,
          tokenHash: hashOpaqueToken(raw),
          transport: "token",
          createdAt: new Date(T0 - startedDaysAgo * DAY),
          familyStartedAt: new Date(T0 - startedDaysAgo * DAY),
          expiresAt: new Date(T0 + 20 * DAY),
          ...extra,
        },
      });
      return raw;
    };
    const ending = [
      await opened(customer.id, days + 10),
      // Rotated before the upgrade, no recorded start: its creation stands in.
      await opened(customer.id, days + 5, { familyStartedAt: null }),
      // An operator's session is held by the same maximum.
      await opened(operator.id, days + 1),
    ];
    const staying = [
      await opened(customer.id, days - 1),
      await opened(operator.id, 2, { familyStartedAt: null }),
    ];
    // Already over, and counted by nobody: a session that lapsed, and one signed out.
    await opened(customer.id, days + 30, { expiresAt: new Date(T0 - DAY) });
    await opened(customer.id, days + 30, { revokedAt: new Date(T0 - DAY) });

    const answer = await prisma.$queryRawUnsafe<{ sessions_it_ends: bigint }[]>(
      query!.replaceAll("now()", "$1::timestamptz"),
      new Date(T0).toISOString(),
    );
    expect(Number(answer[0]?.sessions_it_ends)).toBe(ending.length);

    await saveSetting(AUTH_SESSION_MAX_DAYS_KEY, days);
    for (const token of ending) expectLapsed(await refresh(token));
    for (const token of staying) {
      const res = await refresh(token);
      expect(res.statusCode, res.body).toBe(200);
    }
  });

  it("AC5 — the migration's backfill gives a start to the live token of a session never refreshed, and to no other", async () => {
    const user = await newUser();
    const row = (data: Record<string, unknown>) =>
      prisma.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: hashOpaqueToken(generateOpaqueToken()),
          expiresAt: new Date(T0 + 20 * DAY),
          ...data,
        },
      });
    const alone = await row({ createdAt: new Date(T0 - 9 * DAY) });
    const successor = await row({ createdAt: new Date(T0 - 2 * DAY) });
    const rotated = await row({
      createdAt: new Date(T0 - 12 * DAY),
      revokedAt: new Date(T0 - 2 * DAY),
      replacedByTokenId: successor.id,
    });
    const loggedOut = await row({
      createdAt: new Date(T0 - 5 * DAY),
      revokedAt: new Date(T0 - 1 * DAY),
    });

    // The statement the migration ships, read from its file and run as it is.
    const folder = readdirSync("prisma/migrations").find((name) =>
      name.endsWith("_refresh_tokens_family_started_at"),
    )!;
    const sql = readFileSync(join("prisma/migrations", folder, "migration.sql"), "utf8");
    const update = /UPDATE "refresh_tokens"[\s\S]*?;/.exec(sql)![0];
    expect(await prisma.$executeRawUnsafe(update)).toBe(1);

    const started = async (id: string) =>
      (await prisma.refreshToken.findUniqueOrThrow({ where: { id } })).familyStartedAt;
    expect(await started(alone.id)).toEqual(new Date(T0 - 9 * DAY));
    // Its family began twelve days ago, not two: left for the code to hold to its own creation.
    expect(await started(successor.id)).toBeNull();
    expect(await started(rotated.id)).toBeNull();
    expect(await started(loggedOut.id)).toBeNull();
  });

  it("the settings hold an operator's session as they hold a customer's, and the refresh cookie lives as long as its token", async () => {
    await saveSetting(AUTH_SESSION_IDLE_DAYS_KEY, 2);
    await saveSetting(AUTH_SESSION_MAX_DAYS_KEY, 3);
    const admin = await prisma.user.create({ data: { email: "op@example.com", role: "ADMIN" } });
    const pair = await issueTokenPair(app, admin.id, {});
    expect((await rowOf(pair.refreshToken)).expiresAt).toEqual(new Date(T0 + 2 * DAY));

    at(2 * DAY - HOUR);
    const res = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: `refresh_token=${pair.refreshToken}` },
      remoteAddress: from(),
    });
    expect(res.statusCode, res.body).toBe(200);
    // A day and an hour are left of the three days: the cookie is given that, not two days.
    const cookie = res.cookies.find((c) => c.name === "refresh_token")!;
    expect(cookie.maxAge).toBe((DAY + HOUR) / 1000);
    expect((await rowOf(cookie.value)).expiresAt).toEqual(new Date(T0 + 3 * DAY));
  });
});

describe("POST /admin/settings/ — the two lifetimes are held to their bounds and to each other (M81 T81.21)", () => {
  const { idleDays, maxDays } = SESSION_LIFETIME_BOUNDS;
  const stored = async (key: string) =>
    (await prisma.setting.findUnique({ where: { key } }))?.value ?? "no row";

  it("AC4 — a value outside the bounds, or an idle lifetime longer than a non-zero maximum, is refused at the save and nothing changes", async () => {
    const admin = await asAdmin(app);
    const headers = { cookie: admin.cookie };
    const create = (key: string, value: unknown) =>
      app.inject({
        method: "POST",
        url: "/admin/settings/",
        headers,
        payload: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "NUMBER", value },
      });
    const patch = (key: string, value: unknown) =>
      app.inject({ method: "PATCH", url: `/admin/settings/${key}`, headers, payload: { value } });
    const expectRefused = (res: Awaited<ReturnType<typeof create>>, saying: string) => {
      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(envelope.key).toBe("settings.value_out_of_bounds");
      expect(res.body).toContain(saying);
    };

    // Outside the bounds, at creation: no row is made.
    for (const value of [0, -1, idleDays.max + 1, 1.5]) {
      expectRefused(await create(AUTH_SESSION_IDLE_DAYS_KEY, value), `from ${idleDays.min} to`);
    }
    for (const value of [-1, maxDays.max + 1, 2.5]) {
      expectRefused(await create(AUTH_SESSION_MAX_DAYS_KEY, value), "must be 0, or");
    }
    expect(await stored(AUTH_SESSION_IDLE_DAYS_KEY)).toBe("no row");
    expect(await stored(AUTH_SESSION_MAX_DAYS_KEY)).toBe("no row");

    // Inside them: saved. Zero is a maximum's "none"; with none, any idle lifetime stands.
    expect((await create(AUTH_SESSION_MAX_DAYS_KEY, 0)).statusCode).toBe(201);
    expect((await create(AUTH_SESSION_IDLE_DAYS_KEY, idleDays.max)).statusCode).toBe(201);
    expect((await patch(AUTH_SESSION_IDLE_DAYS_KEY, 7)).statusCode).toBe(200);
    expect((await patch(AUTH_SESSION_MAX_DAYS_KEY, 30)).statusCode).toBe(200);

    // Outside the bounds, at an edit: the saved value stands.
    expectRefused(await patch(AUTH_SESSION_IDLE_DAYS_KEY, 0), `from ${idleDays.min} to`);
    expectRefused(await patch(AUTH_SESSION_MAX_DAYS_KEY, maxDays.max + 1), "must be 0, or");
    // Longer than the maximum, from either side.
    expectRefused(await patch(AUTH_SESSION_IDLE_DAYS_KEY, 31), "must not be longer than");
    expectRefused(await patch(AUTH_SESSION_MAX_DAYS_KEY, 6), "must not be shorter than");
    expect(await stored(AUTH_SESSION_IDLE_DAYS_KEY)).toBe(7);
    expect(await stored(AUTH_SESSION_MAX_DAYS_KEY)).toBe(30);

    // The edges that are allowed: equal, and a maximum taken away.
    expect((await patch(AUTH_SESSION_IDLE_DAYS_KEY, 30)).statusCode).toBe(200);
    expect((await patch(AUTH_SESSION_MAX_DAYS_KEY, 0)).statusCode).toBe(200);
    expect((await patch(AUTH_SESSION_IDLE_DAYS_KEY, 90)).statusCode).toBe(200);
  });

  it("a value that reached the row another way and is outside the bounds is read as not saved", async () => {
    await saveSetting(AUTH_SESSION_IDLE_DAYS_KEY, 0);
    await saveSetting(AUTH_SESSION_MAX_DAYS_KEY, -5);
    const user = await newUser();

    const pair = await signIn(user.id);

    expect((await rowOf(pair.refreshToken)).expiresAt).toEqual(new Date(T0 + idleFromEnvironment));
  });

  it("both are the instance's: an organisation cannot answer either differently", async () => {
    await saveSetting(AUTH_SESSION_IDLE_DAYS_KEY, 7);
    await saveSetting(AUTH_SESSION_MAX_DAYS_KEY, 30);
    const actor = await asBareAdmin(app);
    const role = await prisma.role.create({
      data: {
        key: "session_ops",
        name: "Ops",
        level: 60,
        capabilities: { create: [{ capability: "settings:manage" }] },
      },
    });
    await prisma.roleAssignment.create({ data: { userId: actor.id, roleId: role.id } });
    const organization = await prisma.organization.create({ data: { key: "acme", name: "Acme" } });
    await prisma.membership.create({
      data: { userId: actor.id, organizationId: organization.id, roleId: role.id },
    });
    await invalidateUser(actor.id);

    for (const key of [AUTH_SESSION_IDLE_DAYS_KEY, AUTH_SESSION_MAX_DAYS_KEY]) {
      expect(isOverridable(key, AUTH_SETTINGS_GROUP)).toBe(false);
      const res = await app.inject({
        method: "PATCH",
        url: `/admin/settings/${key}`,
        headers: { cookie: actor.cookie, "x-organization": organization.key },
        payload: { value: 1 },
      });
      expect(res.statusCode).toBe(403);
    }
    expect(await prisma.organizationSetting.count()).toBe(0);
    expect(await stored(AUTH_SESSION_IDLE_DAYS_KEY)).toBe(7);
  });
});

describe("GET /auth/config — how long a session lasts is not a client's to plan around (M81 T81.21)", () => {
  it("says neither lifetime, saved or not", async () => {
    await saveSetting(AUTH_SESSION_IDLE_DAYS_KEY, 7);
    await saveSetting(AUTH_SESSION_MAX_DAYS_KEY, 30);

    const res = await app.inject({ method: "GET", url: "/auth/config" });

    expect(res.statusCode).toBe(200);
    expect(res.body.toLowerCase()).not.toMatch(/session|idle|max_days|maxdays/);
  });
});
