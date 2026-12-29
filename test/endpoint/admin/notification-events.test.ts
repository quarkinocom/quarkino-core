import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";
import { expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

/**
 * T30.60 — admin notification events and routing (#629).
 *
 * ## Already covered elsewhere — referenced, not repeated
 *
 * `test/integration/admin-notification-events.test.ts` (M11 T11.2) proves the
 * grouped shape and its localised labels, the locale fallback, that toggling an
 * event off makes `notify()` a no-op, that binding an incompatible config is a
 * 400, that an unknown event and an audience with no route both 404, that the
 * test send reaches the acting admin, and the 401/403 pair.
 *
 * `test/endpoint/admin/notification-route-ordering.test.ts` covers the three
 * multi-step routing endpoints — append, remove and reorder — which are not in
 * this bundle.
 *
 * What is left, and what this file takes: the routing toggle proved by
 * TRIGGERING the event (AC 3), the 404/400 split on unknown keys and kinds
 * asserted with the row count (AC 4), the invariants the list's own comments
 * claim, and the event test send — which is where the defects are.
 */

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

/**
 * The provider double wraps the REAL registry rather than replacing it.
 *
 * `resolveProvider`, `typesOfKind` and `kindForType` all carry real behaviour
 * this bundle depends on — the kind-to-type mapping decides which route a send
 * traverses — and a hand-written stand-in for them would be a second answer to
 * a question the registry already answers. Only `send` and `verify` are faked,
 * because those are the two that reach outside the process.
 */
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

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { syncNotificationEvents } =
  await import("../../../src/services/notifications/events/sync.js");
const { notify } = await import("../../../src/services/notifications/notify.js");

const ROOT = "/admin/notifications/events";
/** Declares `variables: ["firstName"]`, one channel, USER audience — the simplest real event. */
const KEY = "account.welcome";
const MANAGE = ["notifications:manage"] as const;
const OTHER = ["media:manage"] as const;

describe("admin notification events (T30.60)", () => {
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
    // The queue double is module-level and outlives the database reset, so a
    // "nothing was queued" assertion would otherwise read the previous test's
    // send. The M11 suite learned this the same way.
    vi.clearAllMocks();
    providerMock.send.mockResolvedValue(undefined);
    providerMock.verify.mockResolvedValue(undefined);
    await syncNotificationEvents(prisma);
  });

  const admin = () => asAdminWithCapability(app, MANAGE as never, { emailVerifiedAt: new Date() });

  it("#212: an event says what sends it and who receives it, and names its group, in the reader's language", async () => {
    const { cookie } = await admin();
    const read = async (locale: string) =>
      (
        await app.inject({
          method: "GET",
          url: "/admin/notifications/events/account.password_changed",
          headers: { cookie, "accept-language": locale },
        })
      ).json();
    const en = await read("en");
    expect(en).toMatchObject({
      descriptionKey: "kernel_event.account.password_changed.description",
      group: "account_security",
      groupLabelKey: "notification.group.account_security",
    });
    expect(en.description).toMatch(/^When the password of an account is changed/);
    expect(en.groupLabel).not.toBe("account_security");
    const fa = await read("fa");
    expect(fa.description).toMatch(/^وقتی رمز عبور/);
    expect(fa.groupLabel).toMatch(/[\u0600-\u06FF]/);

    const list = await app.inject({
      method: "GET",
      url: "/admin/notifications/events",
      headers: { cookie, "accept-language": "fa" },
    });
    for (const group of list.json().groups) {
      expect(group.labelKey).toBe(`notification.group.${group.key}`);
      expect(group.descriptionKey).toBeTypeOf("string");
    }
  });
  const outsider = () => asAdminWithCapability(app, OTHER as never);

  /** An active default EMAIL_SMTP channel, so a route has something to resolve to. */
  /** An enabled route to operators, whom these sends do not address: the event's last enabled route is not switched off (#270). */
  async function anotherRoute() {
    await prisma.notificationEventChannel.create({
      data: {
        eventKey: KEY,
        channelKind: "email",
        audience: "ADMIN",
        position: 0,
        isEnabled: true,
      },
    });
  }

  async function seedChannel() {
    return prisma.notificationChannel.create({
      data: {
        name: "smtp",
        type: "EMAIL_SMTP",
        isActive: true,
        isDefault: true,
        destinationMatch: [],
        config: { host: "h", port: 587, user: "u", password: "enc", fromEmail: "f@x.co" },
      },
    });
  }

  /**
   * Deliveries produced by triggering the event — the observable for `notify`.
   *
   * NOT `providerMock.send`. `notify` does not talk to a provider: it writes a
   * `QUEUED` delivery row and enqueues a job, and the worker sends later. The
   * two action endpoints in this file DO send inline, so the file uses two
   * different observables on purpose and each scenario names the one it means.
   *
   * Measured while writing this: with the event enabled, one trigger produces
   * exactly one QUEUED row and zero provider calls. Without that baseline, "no
   * provider call after disabling" would have been true for both hypotheses —
   * the toggle works, and the toggle does nothing — which is why every toggle
   * scenario below asserts the enabled side too.
   */
  async function triggerAndCountDeliveries(): Promise<number> {
    const before = await prisma.notificationDelivery.count();
    await notify(KEY, { firstName: "Ada" }, { user: "ada@example.com" });
    return (await prisma.notificationDelivery.count()) - before;
  }

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/notifications/events/ — the grouped catalogue", () => {
    it("S1 200 — the page unit is the GROUP, and `total` counts groups", async () => {
      // Asserted because it is surprising and deliberate. The service fetches
      // every matching event and pages the GROUPS, so `?pageSize=1` returns one
      // group containing many events — not one event. A client that assumed the
      // usual unit would page through a hundred events one screen at a time and
      // never notice it was already holding all of them.
      const actor = await admin();
      const all = await app.inject({
        method: "GET",
        url: ROOT,
        headers: { cookie: actor.cookie! },
      });
      expect(all.statusCode).toBe(200);
      const full = all.json() as { groups: { key: string; events: unknown[] }[]; total: number };
      expect(full.groups.length).toBeGreaterThan(1);
      expect(full.total).toBe(full.groups.length);

      const one = await app.inject({
        method: "GET",
        url: `${ROOT}?pageSize=1`,
        headers: { cookie: actor.cookie! },
      });
      const paged = one.json() as { groups: { events: unknown[] }[]; total: number };
      expect(paged.groups).toHaveLength(1);
      // The total does not shrink to the page, and it is still in groups.
      expect(paged.total).toBe(full.total);
      // One group carries many events — the unit really is the group.
      expect(paged.groups[0]!.events.length).toBeGreaterThan(0);
    });

    it("S2 200 — an event whose definition is gone survives to the screen", async () => {
      // Two comments in the service promise this and they are one layer apart,
      // which is exactly where a promise gets lost. The read takes
      // `registry + STALE_ROW_MARGIN` so a retired row is FETCHED, and `groupOf`
      // falls back to `ops_platform` so it is not then dropped by the grouping
      // filter, which only keeps declared group keys. Either half alone would
      // leave the row invisible while the other half's comment still claimed it
      // was handled.
      const actor = await admin();
      await prisma.notificationEvent.create({
        data: {
          key: "retired.event_nobody_declares",
          label: "Retired",
          description: "Its definition was deleted; the row is the evidence.",
          isEnabled: true,
        },
      });

      const res = await app.inject({
        method: "GET",
        url: `${ROOT}?pageSize=100`,
        headers: { cookie: actor.cookie! },
      });
      const groups = (res.json() as { groups: { key: string; events: { key: string }[] }[] })
        .groups;
      const found = groups.flatMap((g) => g.events.map((e) => ({ group: g.key, key: e.key })));
      expect(found).toContainEqual({ group: "ops_platform", key: "retired.event_nobody_declares" });
    });

    it("S3 200 — a stale row declares no variables rather than guessing", async () => {
      const actor = await admin();
      await prisma.notificationEvent.create({
        data: { key: "retired.two", label: "R2", description: "d", isEnabled: true },
      });
      const res = await app.inject({
        method: "GET",
        url: `${ROOT}?pageSize=100`,
        headers: { cookie: actor.cookie! },
      });
      const events = (
        res.json() as { groups: { events: { key: string; variables: string[] }[] }[] }
      ).groups.flatMap((g) => g.events);
      expect(events.find((e) => e.key === "retired.two")!.variables).toEqual([]);
    });

    it("S4 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: ROOT });
      expect(res.statusCode).toBe(401);
    });

    it("S5 403 — an admin without `notifications:manage`", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "GET",
        url: ROOT,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("GET /admin/notifications/events/{key} — one event", () => {
    it("S1 200 — the declared variables include the AMBIENT one", async () => {
      // `account.welcome` declares `variables: ["firstName"]` in code and its
      // shipped subject is "Welcome to {{siteName}}". If the editor were shown
      // only the declared list, the template it ships with could not be saved
      // back — `assertTemplateVariables` would refuse `siteName` as undeclared.
      // `AMBIENT_TEMPLATE_VARIABLES` is appended so the two agree. Asserted
      // here and exercised end to end on the PUT document.
      const actor = await admin();
      const res = await app.inject({
        method: "GET",
        url: `${ROOT}/${KEY}`,
        headers: { cookie: actor.cookie! },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { key: string; variables: string[]; channels: unknown[] };
      expect(body.key).toBe(KEY);
      expect(body.variables).toContain("firstName");
      expect(body.variables).toContain("siteName");
      expect(body.channels.length).toBeGreaterThan(0);
    });

    it("🔴 #155: each variable carries a label key and an example", async () => {
      const actor = await admin();
      const res = await app.inject({
        method: "GET",
        url: `${ROOT}/${KEY}`,
        headers: { cookie: actor.cookie! },
      });
      const body = res.json() as {
        variables: string[];
        variableInfo: { name: string; labelKey: string; example: string | null }[];
      };
      expect(body.variableInfo.map((v) => v.name)).toEqual(body.variables);
      const first = body.variableInfo.find((v) => v.name === "firstName");
      expect(first).toEqual({
        name: "firstName",
        labelKey: "notification.variable.firstName",
        example: "Sara",
      });
    });

    it("S2 404 — an event key nobody declares", async () => {
      const actor = await admin();
      const res = await app.inject({
        method: "GET",
        url: `${ROOT}/nobody.declares_this`,
        headers: { cookie: actor.cookie! },
      });
      expectError(res, 404);
    });

    it("S3 403 — an admin without `notifications:manage`", async () => {
      const other = await outsider();
      const res = await app.inject({
        method: "GET",
        url: `${ROOT}/${KEY}`,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S4 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: `${ROOT}/${KEY}` });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("PATCH /admin/notifications/events/{key} — the event switch", () => {
    it("S1 200 — the round-trip, and the send really stops", async () => {
      // A 2xx and a persisted column would leave the interesting half unproven.
      // The column is only worth anything if `notify` reads it, so the scenario
      // triggers the event on both sides of the toggle and counts sends.
      const actor = await admin();
      await seedChannel();

      expect(await triggerAndCountDeliveries()).toBe(1);

      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}`,
        headers: { cookie: actor.cookie! },
        payload: { isEnabled: false },
      });
      expect(res.statusCode).toBe(200);
      await expectPersisted("notificationEvent", { key: KEY }, { isEnabled: false });

      expect(await triggerAndCountDeliveries()).toBe(0);
    });

    it("S2 404 — an event key nobody declares, and no row is created", async () => {
      const actor = await admin();
      const before = await prisma.notificationEvent.count();
      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/nobody.declares_this`,
        headers: { cookie: actor.cookie! },
        payload: { isEnabled: false },
      });
      expectError(res, 404);
      await expectRowCount("notificationEvent", {}, before);
    });

    it("S3 403 — an admin without `notifications:manage`, and the event still fires", async () => {
      const other = await outsider();
      await seedChannel();
      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}`,
        headers: { cookie: other.cookie! },
        payload: { isEnabled: false },
      });
      expect(res.statusCode).toBe(403);
      await expectPersisted("notificationEvent", { key: KEY }, { isEnabled: true });
    });

    it("S4 401 — no cookie", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}`,
        payload: { isEnabled: false },
      });
      expect(res.statusCode).toBe(401);
      await expectPersisted("notificationEvent", { key: KEY }, { isEnabled: true });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("PATCH /admin/notifications/events/{key}/channels/{channelKind} — the route toggle", () => {
    it("S1 200 — disabling a kind stops that kind's delivery (AC3)", async () => {
      const actor = await admin();
      await seedChannel();
      await anotherRoute();

      expect(await triggerAndCountDeliveries()).toBe(1);

      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}/channels/email`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", isEnabled: false },
      });
      expect(res.statusCode).toBe(200);

      expect(await triggerAndCountDeliveries()).toBe(0);
    });

    it("S2 200 — and it leaves NO delivery row, because a disabled route is a decision", async () => {
      // The distinction that matters, and the reason this is a separate
      // scenario. When a route exists but no channel can carry it, `notify`
      // records a SKIPPED delivery naming the reason — that is a failure and it
      // should leave evidence. A route the operator switched OFF is not a
      // failure, and `groupRoutes` drops it before any delivery is considered,
      // so there is nothing in the ledger. An operator reading SKIPPED rows is
      // reading real problems, not their own configuration.
      const actor = await admin();
      await seedChannel();
      await anotherRoute();
      await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}/channels/email`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", isEnabled: false },
      });

      await notify(KEY, { firstName: "Ada" }, { user: "ada@example.com" });
      await expectRowCount("notificationDelivery", {}, 0);
      // Specifically NOT a SKIPPED row. `groupRoutes` drops a disabled step
      // before any delivery is considered, so the ledger stays clean.
      await expectRowCount("notificationDelivery", { status: "SKIPPED" }, 0);
    });

    it("S3 200 — re-enabling restores it, so the toggle is a toggle", async () => {
      const actor = await admin();
      await seedChannel();
      await anotherRoute();
      const off = { audience: "USER", isEnabled: false };
      const on = { audience: "USER", isEnabled: true };
      const url = `${ROOT}/${KEY}/channels/email`;
      await app.inject({ method: "PATCH", url, headers: { cookie: actor.cookie! }, payload: off });
      expect(await triggerAndCountDeliveries()).toBe(0);
      await app.inject({ method: "PATCH", url, headers: { cookie: actor.cookie! }, payload: on });
      expect(await triggerAndCountDeliveries()).toBe(1);
    });

    it("S4 404 — an unknown event key creates no routing row (AC4)", async () => {
      const actor = await admin();
      const before = await prisma.notificationEventChannel.count();
      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/nobody.declares_this/channels/email`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", isEnabled: false },
      });
      expectError(res, 404);
      await expectRowCount("notificationEventChannel", {}, before);
    });

    it("S5 400 — an unregistered channel kind is refused by the PARAMS enum, not by the service", async () => {
      // Worth recording which layer answers. `requireEventKind` has its own
      // guard raising `notification.channel_kind_unregistered`, and that message
      // is unreachable through this endpoint because the route's params schema
      // rejects the value first. The service guard is not redundant — it is the
      // write point for callers that are not this route — but a scenario that
      // asserted only "400" would credit it for work the schema did.
      const actor = await admin();
      const before = await prisma.notificationEventChannel.count();
      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}/channels/carrier-pigeon`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", isEnabled: false },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: "REQUEST_VALIDATION" } });
      await expectRowCount("notificationEventChannel", {}, before);
    });

    it("S6 400 — a registered kind this event does not route to (AC4)", async () => {
      // `account.welcome` declares `channels: ["EMAIL_SMTP"]`, so `inbox` is a
      // real kind that this event does not support. Distinct from S5: the kind
      // is valid, the pairing is not, and the service is the only thing that
      // can know that.
      const actor = await admin();
      const before = await prisma.notificationEventChannel.count();
      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}/channels/inbox`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", isEnabled: false },
      });
      expect(res.statusCode).toBe(400);
      await expectRowCount("notificationEventChannel", {}, before);
    });

    it("S7 404 — an audience this event has no route for creates nothing", async () => {
      const actor = await admin();
      const before = await prisma.notificationEventChannel.count();
      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}/channels/email`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "ADMIN", isEnabled: false },
      });
      expectError(res, 404);
      await expectRowCount("notificationEventChannel", {}, before);
    });

    it("S8 400 — binding a channel that does not exist", async () => {
      const actor = await admin();
      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}/channels/email`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", channelId: "00000000-0000-4000-8000-000000000000" },
      });
      expect(res.statusCode).toBe(400);
    });

    it("S9 403 — an admin without `notifications:manage`, and the route still fires", async () => {
      const other = await outsider();
      await seedChannel();
      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}/channels/email`,
        headers: { cookie: other.cookie! },
        payload: { audience: "USER", isEnabled: false },
      });
      expect(res.statusCode).toBe(403);
      expect(await triggerAndCountDeliveries()).toBe(1);
    });

    it("S10 401 — no cookie", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}/channels/email`,
        payload: { audience: "USER", isEnabled: false },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  describe("POST /admin/notifications/events/{key}/test — the event test send", () => {
    it("S1 200 — it goes to the acting admin, and a `to` in the body is refused", async () => {
      const actor = await asAdminWithCapability(app, MANAGE as never, {
        email: "ops-events@example.test",
        emailVerifiedAt: new Date(),
      });
      await seedChannel();
      const send = (payload?: object) =>
        app.inject({
          method: "POST",
          url: `${ROOT}/${KEY}/test`,
          headers: { cookie: actor.cookie! },
          ...(payload ? { payload } : {}),
        });
      // 🔒 400, not dropped (#358): the body names a route, never a recipient.
      expect((await send({ to: "attacker@evil.test" })).statusCode).toBe(400);
      expect(providerMock.send).not.toHaveBeenCalled();
      const res = await send();
      // `blockedBy: null` is "the provider was reached" — see S4c/S4d (#931).
      expect(res.json()).toEqual({ ok: true, blockedBy: null });
      const [, message] = providerMock.send.mock.calls[0]!;
      expect(message).toMatchObject({ to: "ops-events@example.test" });
      expect(JSON.stringify(message)).not.toContain("attacker@evil.test");
    });

    it("S2 200 — the sample context is placeholders, so no real data can reach the wire (AC5)", async () => {
      // The context is built as `{[v]: "[v]"}` from the event's declared
      // variables. There is no path from a customer record, a channel config or
      // an internal id into a test message, because nothing but the declaration
      // is ever read.
      const actor = await admin();
      await seedChannel();
      await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/test`,
        headers: { cookie: actor.cookie! },
      });
      const [config, message] = providerMock.send.mock.calls[0]!;
      const rendered = JSON.stringify(message);
      expect(rendered).toContain("[firstName]");
      // The channel's own credential is handed to the provider, as it must be —
      // and it must not appear in what is rendered.
      expect((config as { password: string }).password).toBe("enc");
      expect(rendered).not.toContain("enc");
    });

    it("🔴 S3 200 — a DISABLED event sends nothing and says which switch stopped it (#931)", async () => {
      // The route's own summary says "via its current routing".
      // `testEventForAdmin` read neither `event.isEnabled` nor the route's, so
      // an operator who had switched the event off pressed Test, the recipient
      // got a message the configuration says they must never get, and the
      // operator concluded it was live.
      const actor = await admin();
      await seedChannel();
      await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}`,
        headers: { cookie: actor.cookie! },
        payload: { isEnabled: false },
      });

      // The real path produces nothing. That is the comparator: the test send's
      // answer has to agree with what `notify` actually does, counted as
      // DELIVERIES, which is the observable it has.
      expect(await triggerAndCountDeliveries()).toBe(0);

      providerMock.send.mockClear();
      const res = await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/test`,
        headers: { cookie: actor.cookie! },
      });
      // 🔴 AC4: the PROVIDER CALL COUNT, not the body. A body saying "sent"
      // while nothing was, and one saying "blocked" while something was, are
      // the two failures this endpoint exists to have.
      expect(providerMock.send).not.toHaveBeenCalled();
      expect(res.json()).toMatchObject({ ok: false, blockedBy: "event_disabled" });
    });

    it("🔴 S4 200 — a DISABLED route is the second switch, and it is named separately (#931)", async () => {
      const actor = await admin();
      await seedChannel();
      await anotherRoute();
      await app.inject({
        method: "PATCH",
        url: `${ROOT}/${KEY}/channels/email`,
        headers: { cookie: actor.cookie! },
        payload: { audience: "USER", isEnabled: false },
      });

      expect(await triggerAndCountDeliveries()).toBe(0);

      providerMock.send.mockClear();
      const res = await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/test`,
        headers: { cookie: actor.cookie! },
      });
      expect(providerMock.send).not.toHaveBeenCalled();
      // Named separately from the event's, because they are two different
      // things for an operator to go and switch back on.
      expect(res.json()).toMatchObject({ ok: false, blockedBy: "route_disabled" });
    });

    it("🔴 S4a 200 — with its first route off, the user's route that is on is tried; one is named by kind and audience (#358)", async () => {
      const actor = await admin();
      await seedChannel();
      await anotherRoute();
      const route = (
        audience: "USER" | "ADMIN",
        channelKind: string,
        isEnabled: boolean,
        position = 0,
      ) =>
        prisma.notificationEventChannel.create({
          data: { eventKey: KEY, channelKind, audience, position, isEnabled },
        });
      await prisma.notificationEventChannel.deleteMany({ where: { eventKey: KEY } });
      await route("USER", "push", false);
      await route("USER", "email", false);
      await route("USER", "email", true, 1);
      await route("ADMIN", "push", false);
      const test = (payload?: object) =>
        app.inject({
          method: "POST",
          url: `${ROOT}/${KEY}/test`,
          headers: { cookie: actor.cookie! },
          ...(payload ? { payload } : {}),
        });
      providerMock.send.mockClear();
      expect((await test()).json()).toMatchObject({ ok: true, blockedBy: null });
      expect(providerMock.send).toHaveBeenCalledOnce();
      expect((await test({ channelKind: "push" })).json()).toMatchObject({
        blockedBy: "route_disabled",
      });
      expect((await test({ audience: "ADMIN" })).json()).toMatchObject({
        blockedBy: "route_disabled",
      });
      expect((await test({ channelKind: "email", audience: "ADMIN" })).json()).toMatchObject({
        blockedBy: "no_route",
      });
      expect(providerMock.send).toHaveBeenCalledOnce();
      expect((await test({ channelKind: "pigeon" })).statusCode).toBe(400);
    });

    it("🔴 S4b 200 — the THIRD switch: an inactive channel (#931)", async () => {
      // The task's own risk note asks for the switches to be ENUMERATED rather
      // than for the third to be assumed covered. It was — `channel.isActive`
      // was the only one this endpoint read — and it is asserted here so the
      // enumeration is a fact in the suite rather than a claim in a commit.
      const actor = await admin();
      const channel = await seedChannel();
      await prisma.notificationChannel.update({
        where: { id: channel.id },
        data: { isActive: false },
      });

      providerMock.send.mockClear();
      const res = await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/test`,
        headers: { cookie: actor.cookie! },
      });
      expect(providerMock.send).not.toHaveBeenCalled();
      expect(res.json()).toMatchObject({ ok: false, blockedBy: "channel_inactive" });
    });

    it("🔴 S4c 200 — with everything on it sends EXACTLY ONE, and blockedBy is null (AC3, AC5)", async () => {
      // Pinned so the repair cannot be "disable test-send", which would satisfy
      // every assertion above and destroy the feature. And `blockedBy: null`
      // with `ok: true` is the positive half of AC5: the provider was reached.
      const actor = await admin();
      await seedChannel();

      providerMock.send.mockClear();
      const res = await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/test`,
        headers: { cookie: actor.cookie! },
      });
      expect(providerMock.send).toHaveBeenCalledOnce();
      expect(res.json()).toMatchObject({ ok: true, blockedBy: null });
    });

    it("🔴 S4d 200 — attempted-and-failed is not blocked: ok false, blockedBy null (AC5)", async () => {
      // The distinction the whole discriminator exists for. Both answers carry
      // `ok: false`, and an operator shown one sentence for both goes looking in
      // the wrong place: one means "go and switch something on", the other means
      // "the provider said no".
      const actor = await admin();
      await seedChannel();
      providerMock.send.mockRejectedValueOnce(new Error("connection refused"));

      const res = await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/test`,
        headers: { cookie: actor.cookie! },
      });
      expect(providerMock.send).toHaveBeenCalledOnce();
      expect(res.json()).toMatchObject({ ok: false, blockedBy: null });
    });

    it("S5 200 — 🔒 the third copy of #917 discloses nothing either", async () => {
      // `testEventForAdmin` had `safeError`'s body written out again INLINE
      // rather than sharing it, so a repair applied to
      // `channel-admin.service.ts` alone would have left this endpoint
      // echoing. It now goes through the same exported `providerFailure`, and
      // this scenario is what holds it there: the assertion is on the raw body
      // of THIS route, so a future inline copy fails here and not only next
      // door.
      const actor = await admin();
      await seedChannel();
      providerMock.send.mockRejectedValueOnce(new Error("535 auth failed for u with s3cr3t-pass"));
      const res = await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/test`,
        headers: { cookie: actor.cookie! },
      });
      expect(res.body).not.toContain("s3cr3t-pass");
      expect(res.body).not.toContain("535 auth failed");
      const body = res.json() as {
        ok: boolean;
        error: string;
        reason: string;
        correlationId: string;
      };
      expect(body.ok).toBe(false);
      expect(body.reason).toBe("auth");
      expect(body.correlationId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(body.error).toContain("rejected our credentials");
    });

    it("S6 200 — with no channel configured it reports the reason and sends nothing", async () => {
      const actor = await admin();
      const res = await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/test`,
        headers: { cookie: actor.cookie! },
      });
      expect(res.json()).toMatchObject({ ok: false });
      expect(providerMock.send).not.toHaveBeenCalled();
    });

    it("S7 200 — the test send writes no delivery record", async () => {
      const actor = await admin();
      await seedChannel();
      await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/test`,
        headers: { cookie: actor.cookie! },
      });
      await expectRowCount("notificationDelivery", {}, 0);
      expect(mockQueues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    });

    it("S8 404 — an event key nobody declares", async () => {
      const actor = await admin();
      const res = await app.inject({
        method: "POST",
        url: `${ROOT}/nobody.declares_this/test`,
        headers: { cookie: actor.cookie! },
      });
      expectError(res, 404);
    });

    it("S9 403 — an admin without `notifications:manage`, and nothing is sent", async () => {
      const other = await outsider();
      await seedChannel();
      const res = await app.inject({
        method: "POST",
        url: `${ROOT}/${KEY}/test`,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
      expect(providerMock.send).not.toHaveBeenCalled();
    });

    it("S10 401 — no cookie", async () => {
      const res = await app.inject({ method: "POST", url: `${ROOT}/${KEY}/test` });
      expect(res.statusCode).toBe(401);
      expect(providerMock.send).not.toHaveBeenCalled();
    });
  });
});
