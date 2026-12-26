import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";

/**
 * Round 2 of the notification findings, events and routes: F-550, F-551, F-552,
 * F-648 and F-649. The first file for them is `notification-events.test.ts`.
 */

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const providerMock = vi.hoisted(() => ({
  send: vi.fn<(config: unknown, message: unknown) => Promise<void>>(),
  verify: vi.fn<(config: unknown) => Promise<void>>(),
}));
vi.mock("../../../src/services/notifications/providers/registry.js", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  const findReal = real.findProvider as (type: string) => object | undefined;
  const provider = { ...findReal("EMAIL_SMTP"), ...providerMock };
  return {
    ...real,
    resolveProvider: () => provider,
    findProvider: (type: string) => (type === "EMAIL_SMTP" ? provider : findReal(type)),
    registeredProviders: () => [provider],
  };
});

// A route read that can be made stale, to be the loser of an append race
// deterministically: the read says "no step yet" while one exists.
const stale = vi.hoisted(() => ({ on: false }));
vi.mock(
  "../../../src/repositories/notifications/notification.repository.js",
  async (importOriginal) => {
    const real =
      (await importOriginal()) as typeof import("../../../src/repositories/notifications/notification.repository.js");
    return {
      ...real,
      listRouteSteps: ((...args: Parameters<typeof real.listRouteSteps>) =>
        stale.on
          ? Promise.resolve([])
          : real.listRouteSteps(...args)) as typeof real.listRouteSteps,
    };
  },
);

// The contract refuses a template whose subject says so: the render itself is
// real everywhere else.
vi.mock("../../../src/services/notifications/render/for-contract.js", async (importOriginal) => {
  const real =
    (await importOriginal()) as typeof import("../../../src/services/notifications/render/for-contract.js");
  return {
    ...real,
    renderForContract: ((template: { subject: string }, ...rest: unknown[]) => {
      if (template.subject === "REFUSED") throw new real.RenderContractError("over the budget");
      return (real.renderForContract as (...a: unknown[]) => unknown)(template, ...rest);
    }) as typeof real.renderForContract,
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { syncNotificationEvents } =
  await import("../../../src/services/notifications/events/sync.js");

const ROOT = "/admin/notifications/events";
const KEY = "account.welcome";
/** A mandatory event with one email route. */
const MANDATORY = "auth.otp_code";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  providerMock.send.mockResolvedValue(undefined);
  await syncNotificationEvents(prisma);
});

const admin = () =>
  asAdminWithCapability(app, ["notifications:manage"] as never, { emailVerifiedAt: new Date() });

async function seedChannel(name = "smtp") {
  return prisma.notificationChannel.create({
    data: {
      name,
      type: "EMAIL_SMTP",
      isActive: true,
      isDefault: true,
      destinationMatch: [],
      config: { host: "h", port: 587, user: "u", password: "enc", fromEmail: "f@x.co" },
    },
  });
}

describe("PATCH /admin/notifications/events/{key} — F-552: a mandatory event is not switched off", () => {
  it("🔴 F-552: 409 with a key, and the event stays on", async () => {
    const actor = await admin();
    const res = await app.inject({
      method: "PATCH",
      url: `${ROOT}/${MANDATORY}`,
      headers: { cookie: actor.cookie! },
      payload: { isEnabled: false },
    });
    expectError(res, 409);
    expect(res.json().error.key).toBe("notification.event_mandatory_cannot_switch_off");
    const row = await prisma.notificationEvent.findUniqueOrThrow({ where: { key: MANDATORY } });
    expect(row.isEnabled).toBe(true);
  });
});

describe("PATCH /admin/notifications/events/{key}/channels/{channelKind} — F-552: the last route", () => {
  it("🔴 F-552: the only enabled route of a mandatory event is refused with 409", async () => {
    const actor = await admin();
    const res = await app.inject({
      method: "PATCH",
      url: `${ROOT}/${MANDATORY}/channels/email`,
      headers: { cookie: actor.cookie! },
      payload: { audience: "USER", isEnabled: false },
    });
    expectError(res, 409);
    expect(res.json().error.key).toBe("notification.event_last_route_cannot_switch_off");
    const route = await prisma.notificationEventChannel.findFirstOrThrow({
      where: { eventKey: MANDATORY, channelKind: "email", audience: "USER" },
    });
    expect(route.isEnabled).toBe(true);
  });
});

describe("PUT /admin/notifications/events/{key}/channels/{channelKind}/order — F-550", () => {
  it("🔴 F-550: a repeated step id is 422, not a 500", async () => {
    const actor = await admin();
    const a = await seedChannel("a");
    const b = await seedChannel("b");
    for (const channelId of [a.id, b.id]) {
      await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/channels/email/steps`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", channelId },
      });
    }
    const steps = await prisma.notificationEventChannel.findMany({
      where: { eventKey: KEY, channelKind: "email", audience: "USER" },
      orderBy: { position: "asc" },
    });
    expect(steps.length).toBe(3);
    const res = await app.inject({
      method: "PUT",
      url: `${ROOT}/${KEY}/channels/email/order`,
      headers: { cookie: actor.cookie! },
      payload: { audience: "USER", stepIds: [steps[0]!.id, steps[0]!.id, steps[1]!.id] },
    });
    expectError(res, 422);
    expect(res.json().error.key).toBe("notification.route_order_duplicate_step");
  });
});

describe("POST /admin/notifications/events/{key}/channels/{channelKind}/steps — F-550", () => {
  it("🔴 F-550: two appends at once end 200 and 409, never a 500", async () => {
    const actor = await admin();
    const a = await seedChannel("a");
    const b = await seedChannel("b");
    const append = (channelId: string) =>
      app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/channels/email/steps`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", channelId },
      });
    const [one, two] = await Promise.all([append(a.id), append(b.id)]);
    const codes = [one.statusCode, two.statusCode].sort();
    expect(
      codes.every((c) => c === 200 || c === 409),
      `got ${codes.join(",")}`,
    ).toBe(true);
    const positions = (
      await prisma.notificationEventChannel.findMany({
        where: { eventKey: KEY, channelKind: "email", audience: "USER" },
      })
    ).map((r) => r.position);
    expect(new Set(positions).size).toBe(positions.length);
  });
});

describe("POST /admin/notifications/events/{key}/channels/{channelKind}/steps — F-550, the loser", () => {
  it("🔴 F-550: an append that read a stale route is a 409 on the unique index, not a 500", async () => {
    const actor = await admin();
    const a = await seedChannel("a");
    const b = await seedChannel("b");
    const append = (channelId: string) =>
      app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/channels/email/steps`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", channelId },
      });
    expect((await append(a.id)).statusCode).toBe(200);
    stale.on = true;
    try {
      const res = await append(b.id);
      expectError(res, 409);
      expect(res.json().error.key).toBe("notification.route_changed_concurrently");
    } finally {
      stale.on = false;
    }
  });
});

describe("POST /admin/notifications/events/{key}/test — F-551, F-648", () => {
  it("🔴 F-648: a switched-off event answers a message key, not an English sentence", async () => {
    const actor = await admin();
    await seedChannel();
    await prisma.notificationEvent.update({ where: { key: KEY }, data: { isEnabled: false } });
    const res = await app.inject({
      method: "POST",
      url: `${ROOT}/${KEY}/test`,
      headers: { cookie: actor.cookie! },
    });
    expect(res.json()).toMatchObject({ ok: false, blockedBy: "event_disabled" });
    expect(res.json().error).not.toBe("this event is switched off");
    expect(res.json().error).toMatch(/switched off/);
  });

  it("🔴 F-551: a template the contract refuses is a 422, not a 500", async () => {
    const actor = await admin();
    await seedChannel();
    await prisma.notificationTemplate.updateMany({
      where: { eventKey: KEY, channelKind: "email" },
      data: { subject: "REFUSED" },
    });
    const res = await app.inject({
      method: "POST",
      url: `${ROOT}/${KEY}/test`,
      headers: { cookie: actor.cookie! },
    });
    expectError(res, 422);
    expect(res.json().error.key).toBe("notification.test_template_refused");
    expect(providerMock.send).not.toHaveBeenCalled();
  });
});

describe("PATCH /admin/notifications/events/{key} — F-649: the audit says from what to what", () => {
  it("🔴 F-649: the row carries the old and the new value", async () => {
    const actor = await admin();
    await prisma.auditLog.deleteMany({});
    const res = await app.inject({
      method: "PATCH",
      url: `${ROOT}/${KEY}`,
      headers: { cookie: actor.cookie! },
      payload: { isEnabled: false },
    });
    expect(res.statusCode).toBe(200);
    const row = await prisma.auditLog.findFirstOrThrow({
      where: { targetType: "notification_event", targetId: KEY },
    });
    expect(row.metadata).toEqual({ isEnabled: { before: true, after: false } });
  });
});

describe("#270, F-552: an event that is on keeps an enabled route, whatever its group", () => {
  const routes = () =>
    prisma.notificationEventChannel.findMany({ where: { eventKey: KEY, isEnabled: true } });
  const route = (cookie: string, payload: object) =>
    app.inject({
      method: "PATCH",
      url: `${ROOT}/${KEY}/channels/email`,
      headers: { cookie },
      payload: { audience: "USER", ...payload },
    });
  /** A fallback step of the event's one route: its second enabled row. */
  async function withStep(cookie: string) {
    const channel = await seedChannel("fallback");
    const res = await app.inject({
      method: "POST",
      url: `${ROOT}/${KEY}/channels/email/steps`,
      headers: { cookie },
      payload: { audience: "USER", channelId: channel.id },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (await routes()).find((row) => row.position === 1)!;
  }

  it("🔴 the last one is a 409 that names the event, and stays on", async () => {
    const actor = await admin();
    expect(await routes()).toHaveLength(1);
    const res = await route(actor.cookie!, { isEnabled: false });
    expectError(res, 409);
    expect(res.json().error.key).toBe("notification.event_last_route_cannot_switch_off");
    expect(res.json().error.message).toContain(KEY);
    expect(await routes()).toHaveLength(1);
  });

  it("switched off with the event itself, or while another stays, it is not refused", async () => {
    const actor = await admin();
    await withStep(actor.cookie!);
    expect((await route(actor.cookie!, { isEnabled: false })).statusCode).toBe(200);

    await prisma.notificationEvent.update({ where: { key: KEY }, data: { isEnabled: false } });
    const step = await route(actor.cookie!, { isEnabled: false, position: 1 });
    expect(step.statusCode, step.body).toBe(200);
    expect(await routes()).toEqual([]);
  });

  const switchOn = (cookie: string, payload: object = {}) =>
    app.inject({
      method: "PATCH",
      url: `${ROOT}/${KEY}`,
      headers: { cookie },
      payload: { isEnabled: true, ...payload },
    });
  const stored = () => prisma.notificationEvent.findUniqueOrThrow({ where: { key: KEY } });

  it("🔴 an event that is off is not switched on with no route to go by, and is once it has one", async () => {
    const actor = await admin();
    await prisma.notificationEvent.update({ where: { key: KEY }, data: { isEnabled: false } });
    expect((await route(actor.cookie!, { isEnabled: false })).statusCode).toBe(200);
    const before = await stored();
    const form = before.smsForm === "text" ? "pattern" : "text";

    const res = await switchOn(actor.cookie!, { smsForm: form });
    expectError(res, 409);
    expect(res.json().error.key).toBe("notification.event_without_route_cannot_switch_on");
    expect(res.json().error.message).toContain(KEY);
    expect(await stored()).toMatchObject({ isEnabled: false, smsForm: before.smsForm });

    expect((await route(actor.cookie!, { isEnabled: true })).statusCode).toBe(200);
    expect((await switchOn(actor.cookie!)).statusCode).toBe(200);
    expect((await stored()).isEnabled).toBe(true);
  });

  it("🔴 switching it on while its last route is being switched off does not leave it on with none", async () => {
    const actor = await admin();
    await prisma.notificationEvent.update({ where: { key: KEY }, data: { isEnabled: false } });
    // The route's transaction holds the event's row and has not committed yet.
    let asked!: Promise<Awaited<ReturnType<typeof switchOn>>>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "notification_events" WHERE "key" = ${KEY} FOR UPDATE`;
      await tx.notificationEventChannel.updateMany({
        where: { eventKey: KEY },
        data: { isEnabled: false },
      });
      asked = Promise.resolve(switchOn(actor.cookie!));
      await vi.waitFor(
        async () => {
          const waiting = await prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE '%notification_events%'`;
          expect(waiting[0]!.n).toBeGreaterThan(0);
        },
        { timeout: 4000, interval: 20 },
      );
    });
    expectError(await asked, 409);
    expect((await stored()).isEnabled).toBe(false);
  });

  it("🔴 nor is the last enabled step removed", async () => {
    const actor = await admin();
    const step = await withStep(actor.cookie!);
    expect((await route(actor.cookie!, { isEnabled: false })).statusCode).toBe(200);
    const res = await app.inject({
      method: "DELETE",
      url: `${ROOT}/${KEY}/route-steps/${step.id}`,
      headers: { cookie: actor.cookie! },
    });
    expectError(res, 409);
    expect(res.json().error.key).toBe("notification.event_last_route_cannot_switch_off");
    expect((await routes()).map((row) => row.id)).toEqual([step.id]);
  });

  it("🔴 the loser of two removals of one step is a 404, not a 500", async () => {
    const actor = await admin();
    const step = await withStep(actor.cookie!);
    // Another removal holds the event's row, and commits after this one has read the step.
    let asked!: Promise<Awaited<ReturnType<typeof route>>>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "notification_events" WHERE "key" = ${KEY} FOR UPDATE`;
      await tx.notificationEventChannel.delete({ where: { id: step.id } });
      asked = Promise.resolve(
        app.inject({
          method: "DELETE",
          url: `${ROOT}/${KEY}/route-steps/${step.id}`,
          headers: { cookie: actor.cookie! },
        }),
      );
      await vi.waitFor(
        async () => {
          const waiting = await prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE '%notification_events%'`;
          expect(waiting[0]!.n).toBeGreaterThan(0);
        },
        { timeout: 4000, interval: 20 },
      );
    });
    const res = await asked;
    expectError(res, 404);
    expect(res.json().error.key).toBe("notification.route_step_not_found");
  });

  it("🔴 two requests that each take one of the last two do not both pass", async () => {
    const actor = await admin();
    await withStep(actor.cookie!);
    // Both wait at the event's row, held here, before either may count.
    let both: Promise<{ statusCode: number }[]> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "notification_events" WHERE "key" = ${KEY} FOR UPDATE`;
        both = Promise.all([
          route(actor.cookie!, { isEnabled: false }),
          route(actor.cookie!, { isEnabled: false, position: 1 }),
        ]);
        await vi.waitFor(
          async () => {
            const [waiting] = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(waiting!.n).toBe(2);
          },
          { timeout: 10_000, interval: 20 },
        );
      },
      { timeout: 20_000 },
    );
    expect((await both!).map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect(await routes()).toHaveLength(1);
  });
});
