import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as ReturnType<typeof makeQueueMocks>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asAdminWithout, asUser, giveSystemRole } =
  await import("../../helpers/actors.js");
const { changedTables, tableDigests } = await import("../../helpers/table-fingerprint.js");
const { syncReferenceData } = await import("../../../src/data/reference/sync.js");
const { mintStepUpToken } = await import("../../../src/services/security/step-up.service.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");
const { fanOutJobId } =
  await import("../../../src/services/notifications/broadcasts/broadcast.service.js");
const { broadcastDedupeKey } =
  await import("../../../src/services/notifications/broadcasts/fan-out.js");
const { BROADCAST_CANCELLED_REASON, finishBroadcastIfDone } =
  await import("../../../src/repositories/notifications/broadcast.repository.js");
const {
  FIXTURE_AUDIENCE_KEY,
  FIXTURE_BLAST_TYPE,
  FIXTURE_COUNT_HOLD,
  FIXTURE_LISTS,
  fixtureBroadcastModule,
} = await import("../../fixtures/modules/fixture-broadcast/module.js");

type Capability = import("../../helpers/actors.js").GrantableCapability;

/**
 * Broadcasts at the desk (M81 T81.17): `/admin/broadcasts`.
 *
 * `send` answers before anybody is written to, so what it did is read where
 * it is: the broadcast's row, the one job on the fan-out's queue, the audit
 * entry. What the fan-out then does with that job, and what a delivery worker
 * does with the deliveries, is `test/integration/broadcasts.test.ts`, which
 * runs both; here the queue is held, and the deliveries a read needs are
 * written as the fan-out writes them. Every write is read back from the
 * table, and every refusal is shown to have written nothing.
 */

const UNITS = [fixtureBroadcastModule];
let app: FastifyInstance;
let channelId: string;
let n = 0;

beforeAll(async () => {
  app = await buildApp({ modules: UNITS });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  FIXTURE_LISTS.clear();
  Object.assign(FIXTURE_COUNT_HOLD, { until: null, arrived: 0, onArrive: null });
  await syncReferenceData(prisma, {
    modules: UNITS,
    only: ["notifications.events", "notifications.routes", "notifications.templates"],
  });
  const channel = await prisma.notificationChannel.create({
    data: { name: "Blast", type: FIXTURE_BLAST_TYPE, config: {}, isActive: true },
  });
  channelId = channel.id;
  FIXTURE_LISTS.set("everybody", ["user-a", "user-b", "user-c"]);
});

const BASE = "/admin/broadcasts";

/** An operator with these capabilities and a fresh step-up, and the same without one. */
async function operator(capabilities: readonly Capability[] = ["broadcasts:manage"]) {
  const actor = await asAdminWithCapability(app, capabilities);
  const stepUp = await mintStepUpToken(app, actor.id);
  return { ...actor, fresh: `${actor.cookie}; step_up=${stepUp.token}`, stale: actor.cookie };
}

const call = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  cookie: string | undefined,
  payload?: unknown,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });

const key = () => ({ "idempotency-key": `send-${process.pid}-${++n}-${Date.now()}` });

const draftBody = (changes: Record<string, unknown> = {}) => ({
  title: "The spring notice",
  channelId,
  audience: { key: FIXTURE_AUDIENCE_KEY, params: { list: "everybody" } },
  class: "service",
  confirmService: true,
  content: { en: { subject: "A notice", text: "We are moving." } },
  ...changes,
});

/** A draft, made as the fan-out's tests make one: by its own route. */
async function aDraft(cookie: string, changes: Record<string, unknown> = {}): Promise<string> {
  const res = await call("POST", BASE, cookie, draftBody(changes));
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ broadcast: { id: string } }>().broadcast.id;
}

/** A delivery of a broadcast, as the fan-out writes one. */
async function aDelivery(
  broadcastId: string,
  status: "QUEUED" | "SENT" | "FAILED" | "SKIPPED",
  changes: { error?: string; failureClass?: string; userId?: string } = {},
) {
  const userId = changes.userId ?? (await prisma.user.create({ data: { locale: "en" } })).id;
  return prisma.notificationDelivery.create({
    data: {
      broadcastId,
      eventKey: "broadcasts.service",
      channelType: FIXTURE_BLAST_TYPE,
      channelKind: "email",
      channelId,
      audience: "USER",
      recipient: `secret-address-${++n}@example.test`,
      locale: "en",
      status,
      dedupeKey: broadcastDedupeKey(broadcastId, userId),
      userId,
      ...(changes.error ? { error: changes.error } : {}),
      ...(changes.failureClass ? { failureClass: changes.failureClass } : {}),
    },
  });
}

const rowOf = (id: string) => prisma.broadcast.findUniqueOrThrow({ where: { id } });
const snapshot = () => tableDigests(prisma);
const auditOf = (action: string) =>
  prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });

interface Route {
  name: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  payload?: unknown;
  headers?: Record<string, string>;
}

/** The ten routes, each as a request an operator with everything would be served. */
async function tenRoutes(): Promise<{ open: Route[]; send: Route }> {
  const maker = await operator();
  const draft = await aDraft(maker.fresh);
  const toSend = await aDraft(maker.fresh);
  const toCancel = await aDraft(maker.fresh);
  const toDelete = await aDraft(maker.fresh);
  await prisma.broadcast.update({ where: { id: toCancel }, data: { status: "QUEUED" } });
  return {
    open: [
      { name: "list", method: "GET", url: BASE },
      { name: "create", method: "POST", url: BASE, payload: draftBody() },
      { name: "read", method: "GET", url: `${BASE}/${draft}` },
      { name: "message", method: "GET", url: `${BASE}/${draft}/message` },
      { name: "change", method: "PATCH", url: `${BASE}/${draft}`, payload: { title: "Renamed" } },
      { name: "preview", method: "POST", url: `${BASE}/${draft}/preview`, payload: {} },
      { name: "cancel", method: "POST", url: `${BASE}/${toCancel}/cancel` },
      { name: "delete", method: "DELETE", url: `${BASE}/${toDelete}` },
      { name: "deliveries", method: "GET", url: `${BASE}/${draft}/deliveries` },
    ],
    send: { name: "send", method: "POST", url: `${BASE}/${toSend}/send`, headers: key() },
  };
}

describe("AC8 — who may manage broadcasts", () => {
  it("nobody signed in is 401 on all ten, and a customer's session is 403; nothing is written or enqueued", async () => {
    const { open, send } = await tenRoutes();
    const customer = await asUser(app);
    vi.clearAllMocks();
    const before = await snapshot();

    for (const route of [...open, send]) {
      expectError(
        await call(route.method, route.url, undefined, route.payload, route.headers),
        401,
      );
      expectError(
        await call(route.method, route.url, customer.cookie, route.payload, route.headers),
        403,
      );
    }
    expect(changedTables(before, await snapshot())).toEqual([]);
    expect(queues.broadcastFanOutQueue.add).not.toHaveBeenCalled();
    expect(queues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });

  it("AC8: an operator without `broadcasts:manage` is 403 on all ten, with a fresh step-up, and nothing is written", async () => {
    const { open, send } = await tenRoutes();
    const without = await asAdminWithout(app, "broadcasts:manage");
    const stepUp = await mintStepUpToken(app, without.id);
    const cookie = `${without.cookie}; step_up=${stepUp.token}`;
    vi.clearAllMocks();
    const before = await snapshot();

    for (const route of [...open, send]) {
      const res = await call(route.method, route.url, cookie, route.payload, route.headers);
      expect(expectError(res, 403, "FORBIDDEN").key, route.name).toBe(
        "auth.you_do_not_have_permission_to",
      );
    }
    expect(changedTables(before, await snapshot())).toEqual([]);
    expect(queues.broadcastFanOutQueue.add).not.toHaveBeenCalled();
  });

  it("AC8: with the capability and no fresh step-up, a send is refused and nothing is queued; the other nine are served", async () => {
    const { open, send } = await tenRoutes();
    const admin = await operator();
    vi.clearAllMocks();
    const before = await snapshot();

    expectError(
      await call(send.method, send.url, admin.stale, undefined, send.headers),
      403,
      "STEP_UP_REQUIRED",
    );
    expect(changedTables(before, await snapshot())).toEqual([]);
    expect(queues.broadcastFanOutQueue.add).not.toHaveBeenCalled();

    for (const route of open) {
      const res = await call(route.method, route.url, admin.stale, route.payload);
      expect(res.statusCode, `${route.name}: ${res.body}`).toBeLessThan(300);
    }
    // The premise: the same operator, with the step-up, is served the send.
    const served = await call(send.method, send.url, admin.fresh, undefined, key());
    expect(served.statusCode, served.body).toBe(202);
  });

  it("the developer and the super-admin hold the capability; an editor does not", async () => {
    for (const [roleKey, expected] of [
      ["developer", 200],
      ["super_admin", 200],
      ["editor", 403],
    ] as const) {
      const actor = await asAdminWithCapability(app, []);
      await giveSystemRole(actor.id, roleKey);
      expect((await call("GET", BASE, actor.cookie)).statusCode, roleKey).toBe(expected);
    }
  });
});

describe("POST /admin/broadcasts/ — a draft is made", () => {
  it("creates a draft that reaches nobody, read back from the table, and audits it", async () => {
    const admin = await operator();

    const res = await call("POST", BASE, admin.stale, draftBody({ class: "marketing" }));

    expect(res.statusCode, res.body).toBe(201);
    const { broadcast } = res.json<{ broadcast: Record<string, unknown> }>();
    expect(broadcast).toMatchObject({
      title: "The spring notice",
      status: "DRAFT",
      class: "marketing",
      channelId,
      channelKind: "email",
      audience: {
        key: FIXTURE_AUDIENCE_KEY,
        params: { list: "everybody" },
        available: true,
        label: "A fixture list",
      },
      content: { en: { subject: "A notice", text: "We are moving." } },
      counts: { total: 0, sent: 0, failed: 0, skipped: 0, pending: 0 },
      createdById: admin.id,
      // The operator, resolved (#545): the panel names them without a request per row.
      createdBy: { id: admin.id, deleted: false },
      sentById: null,
      sentBy: null,
      cancelledBy: null,
    });
    const row = await rowOf(broadcast.id as string);
    expect(row).toMatchObject({
      status: "DRAFT",
      messageClass: "marketing",
      channelId,
      audienceKey: FIXTURE_AUDIENCE_KEY,
      audienceParams: { list: "everybody" },
      createdById: admin.id,
    });
    expect(queues.broadcastFanOutQueue.add).not.toHaveBeenCalled();
    expect(await prisma.notificationDelivery.count()).toBe(0);
    const audit = await auditOf(AuditAction.BroadcastCreated);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorId: admin.id,
      targetType: "broadcast",
      targetId: broadcast.id,
      metadata: { class: "marketing", audienceKey: FIXTURE_AUDIENCE_KEY },
    });
  });

  it("🔴 F-540: marketing is the default class, and `service` needs `confirmService: true`", async () => {
    const admin = await operator();
    const { class: _class, confirmService: _confirm, ...withoutClass } = draftBody();
    const made = await call("POST", BASE, admin.stale, withoutClass);
    expect(made.statusCode, made.body).toBe(201);
    expect(made.json().broadcast.class).toBe("marketing");

    // Said without the answer: refused, and nothing is written.
    const before = await prisma.broadcast.count();
    const { confirmService: _c, ...unconfirmed } = draftBody({ class: "service" });
    const refused = await call("POST", BASE, admin.stale, unconfirmed);
    expect(expectError(refused, 422).key).toBe("broadcast.service_needs_confirmation");
    const no = await call("POST", BASE, admin.stale, draftBody({ confirmService: false }));
    expect(expectError(no, 422).key).toBe("broadcast.service_needs_confirmation");
    expect(await prisma.broadcast.count()).toBe(before);

    // A change of class to service is asked the same.
    const patchRefused = await call("PATCH", `${BASE}/${made.json().broadcast.id}`, admin.stale, {
      class: "service",
    });
    expect(expectError(patchRefused, 422).key).toBe("broadcast.service_needs_confirmation");
    const ok = await call("PATCH", `${BASE}/${made.json().broadcast.id}`, admin.stale, {
      class: "service",
      confirmService: true,
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().broadcast.class).toBe("service");

    expectValidationError(
      await call("POST", BASE, admin.stale, draftBody({ class: "transactional" })),
      "class",
    );
  });

  it("AC9: an audience key no composed module declares cannot be saved", async () => {
    const admin = await operator();
    // The sample module declares this key; the sample is not composed here.
    const res = await call(
      "POST",
      BASE,
      admin.stale,
      draftBody({ audience: { key: "sample.nobody" } }),
    );
    expect(expectFieldValidationError(res, "audience.key").key).toBe("broadcast.audience_unknown");
    const params = await call(
      "POST",
      BASE,
      admin.stale,
      draftBody({ audience: { key: FIXTURE_AUDIENCE_KEY, params: { list: "" } } }),
    );
    expect(expectFieldValidationError(params, "audience.params.list").key).toBe(
      "broadcast.audience_params_invalid",
    );
    expect(await prisma.broadcast.count()).toBe(0);
  });

  it("🔴 says why an audience refuses its parameters in the reader's language (#368)", async () => {
    const admin = await operator();
    const refused = async (
      audience: { key: string; params?: Record<string, unknown> },
      field: string,
      locale: string,
    ) => {
      const headers = { "accept-language": locale };
      const res = await call("POST", BASE, admin.stale, draftBody({ audience }), headers);
      const error = expectFieldValidationError(res, `audience.params.${field}`);
      expect(error.key).toBe("broadcast.audience_params_invalid");
      const fields = error.details!.fields as Record<string, string>;
      expect(fields[`audience.params.${field}`]).toBe(error.message);
      return error.message;
    };
    const cases = [
      [{ key: "all_users", params: { days: 1 } }, "days", "it takes none", "پارامتری نمی‌گیرد"],
      [{ key: "with_identity" }, "provider", "no identity provider is chosen", "انتخاب نشده"],
      [
        { key: "with_identity", params: { provider: "nobody" } },
        "provider",
        "this instance has no such identity provider",
        "در این سامانه نیست",
      ],
    ] as const;
    for (const [audience, field, en, fa] of cases) {
      const label = audience.key === "all_users" ? "Every customer" : "Accounts known at an";
      expect.soft(await refused(audience, field, "en")).toContain(en);
      expect.soft(await refused(audience, field, "en")).toContain(`The audience "${label}`);
      const persian = await refused(audience, field, "fa");
      expect.soft(persian).toContain(fa);
      expect.soft(persian, "no English left in it").not.toMatch(/[a-z]{3}/i);
    }
    // A module's own literal, with no message of its catalogue, is said as it was written.
    const literal = { key: FIXTURE_AUDIENCE_KEY, params: { list: "" } };
    expect(await refused(literal, "list", "fa")).toContain("names the list");
  });

  it("refuses a channel that cannot send, and content the channel's kind does not carry", async () => {
    const admin = await operator();
    const off = await prisma.notificationChannel.create({
      data: { name: "Off", type: FIXTURE_BLAST_TYPE, config: {}, isActive: false },
    });
    const cases: [Record<string, unknown>, string, string][] = [
      [{ channelId: "no-such-channel" }, "channelId", "broadcast.channel_unusable"],
      [{ channelId: off.id }, "channelId", "broadcast.channel_unusable"],
      // The default locale is what everybody else is sent.
      [
        { content: { fa: { subject: "A", text: "B" } } },
        "content.en",
        "broadcast.default_locale_missing",
      ],
      // An email has a subject.
      [{ content: { en: { text: "B" } } }, "content.en.subject", "broadcast.subject_required"],
      // And no buttons.
      [
        {
          content: {
            en: { subject: "A", text: "B", buttons: [{ text: "Go", url: "https://x.test" }] },
          },
        },
        "content.en.buttons",
        "broadcast.content_not_for_kind",
      ],
      [
        { content: { en: { subject: "A", text: "   " } } },
        "content.en.text",
        "broadcast.text_required",
      ],
    ];
    for (const [changes, field, messageKey] of cases) {
      const res = await call("POST", BASE, admin.stale, draftBody(changes));
      expect(expectFieldValidationError(res, field).key, field).toBe(messageKey);
    }
    expect(await prisma.broadcast.count()).toBe(0);
  });
});

describe("GET and PATCH /admin/broadcasts/{id} — a draft is read and changed", () => {
  it("reads a broadcast with its counts taken from its deliveries", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    await aDelivery(id, "SENT");
    await aDelivery(id, "SENT");
    await aDelivery(id, "FAILED");
    await aDelivery(id, "SKIPPED");
    await aDelivery(id, "QUEUED");
    // A delivery of nothing, and one of another broadcast: neither is counted.
    const other = await aDraft(admin.stale);
    await aDelivery(other, "SENT");

    const res = await call("GET", `${BASE}/${id}`, admin.stale);

    expect(res.statusCode).toBe(200);
    expect(res.json<{ broadcast: { counts: unknown } }>().broadcast.counts).toEqual({
      total: 5,
      sent: 2,
      failed: 1,
      skipped: 1,
      pending: 1,
      final: false,
    });
    expectError(await call("GET", `${BASE}/nobody-has-this`, admin.stale), 404);
    expectValidationError(await call("GET", `${BASE}/${"x".repeat(65)}`, admin.stale), "id");
  });

  it("changes a draft, read back from the table, checks the whole again, and audits what changed", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);

    const res = await call("PATCH", `${BASE}/${id}`, admin.stale, {
      title: "The summer notice",
      class: "marketing",
      scheduledAt: "2031-01-01T00:00:00.000Z",
    });

    expect(res.statusCode, res.body).toBe(200);
    expect(await rowOf(id)).toMatchObject({
      title: "The summer notice",
      messageClass: "marketing",
      scheduledAt: new Date("2031-01-01T00:00:00.000Z"),
      status: "DRAFT",
    });
    const audit = await auditOf(AuditAction.BroadcastUpdated);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({ changed: ["title", "class", "scheduledAt"] });

    // An audience that is not declared here is refused on a change as on a create.
    const before = await snapshot();
    const bad = await call("PATCH", `${BASE}/${id}`, admin.stale, {
      audience: { key: "sample.nobody" },
    });
    expect(expectFieldValidationError(bad, "audience.key").key).toBe("broadcast.audience_unknown");
    expectValidationError(await call("PATCH", `${BASE}/${id}`, admin.stale, {}));
    expect(changedTables(before, await snapshot())).toEqual([]);
    expectError(await call("PATCH", `${BASE}/nobody-has-this`, admin.stale, { title: "x" }), 404);
  });

  it("refuses to change a broadcast that is no longer a draft", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    await prisma.broadcast.update({ where: { id }, data: { status: "SENDING" } });
    const before = await snapshot();

    const res = await call("PATCH", `${BASE}/${id}`, admin.stale, { title: "Too late" });

    expect(expectError(res, 409).key).toBe("broadcast.not_a_draft");
    expect(changedTables(before, await snapshot())).toEqual([]);
  });
});

describe("review Q8 — a broadcast that ended reads the counts kept on its row", () => {
  it("GET and the list answer the counts a finished broadcast kept, with `final`, after every delivery of it is purged", async () => {
    const admin = await operator();
    const ended = await aDraft(admin.stale, { title: "Ended" });
    for (const status of ["SENT", "SENT", "FAILED", "SKIPPED"] as const) {
      await aDelivery(ended, status);
    }
    // Finished as the last delivery to settle finishes it, by the one statement.
    await prisma.broadcast.update({
      where: { id: ended },
      data: { status: "SENDING", fannedOutAt: new Date() },
    });
    expect(await finishBroadcastIfDone(ended, new Date())).toBe(true);
    expect(await rowOf(ended)).toMatchObject({
      status: "SENT",
      finalTotal: 4,
      finalSent: 2,
      finalFailed: 1,
      finalSkipped: 1,
    });
    const kept = { total: 4, sent: 2, failed: 1, skipped: 1, pending: 0, final: true };

    // The delivery log's retention purges them; the broadcast is kept, and so are its counts.
    await prisma.notificationDelivery.deleteMany({ where: { broadcastId: ended } });

    const one = await call("GET", `${BASE}/${ended}`, admin.stale);
    expect(one.statusCode).toBe(200);
    expect(one.json<{ broadcast: { counts: unknown } }>().broadcast.counts).toEqual(kept);
    const list = await call("GET", BASE, admin.stale);
    expect(list.statusCode).toBe(200);
    const rows = list.json<{ broadcasts: { id: string; counts: unknown }[] }>().broadcasts;
    expect(rows.find((row) => row.id === ended)?.counts).toEqual(kept);

    // A draft beside it is still its deliveries' (none), and says so.
    const draft = await aDraft(admin.stale, { title: "Draft" });
    const fresh = await call("GET", `${BASE}/${draft}`, admin.stale);
    expect(fresh.json<{ broadcast: { counts: unknown } }>().broadcast.counts).toEqual({
      total: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
      pending: 0,
      final: false,
    });
  });
});

describe("DELETE /admin/broadcasts/{id} — a draft is removed", () => {
  it("🔴 removes the draft and nothing else, and audits it", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    const other = await aDraft(admin.stale, { title: "Stays" });

    const res = await call("DELETE", `${BASE}/${id}`, admin.stale);

    expect(res.statusCode, res.body).toBe(204);
    expect(await prisma.broadcast.findUnique({ where: { id } })).toBeNull();
    expect((await rowOf(other)).title).toBe("Stays");
    expect(await auditOf(AuditAction.BroadcastDeleted)).toMatchObject([
      { actorId: admin.id, targetId: id, metadata: { title: "The spring notice", channelId } },
    ]);
    expectError(await call("DELETE", `${BASE}/${id}`, admin.stale), 404);
    expect(await auditOf(AuditAction.BroadcastDeleted)).toHaveLength(1);
  });

  it("🔴 refuses one that is not a draft, whatever became of it, and removes nothing", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    for (const status of ["QUEUED", "SENDING", "SENT", "CANCELLED", "FAILED"]) {
      await prisma.broadcast.update({ where: { id }, data: { status } });
      const before = await snapshot();
      const res = await call("DELETE", `${BASE}/${id}`, admin.stale);
      expect(expectError(res, 409).key, status).toBe("broadcast.not_a_draft");
      expect(changedTables(before, await snapshot())).toEqual([]);
    }
  });
});

describe("GET /admin/broadcasts/ — the list", () => {
  it("🔴 names the kernel's audiences in the reader's language; a module's literal has a null key (#368)", async () => {
    const admin = await operator();
    const named = async (locale: string) => {
      const res = await app.inject({
        method: "GET",
        url: BASE,
        headers: { cookie: admin.stale, "accept-language": locale },
      });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      return res.json().availableAudiences as Record<string, string | null>[];
    };
    const fa = await named("fa");
    for (const key of ["all_users", "with_identity"]) {
      const audience = fa.find((each) => each.key === key)!;
      expect(audience).toMatchObject({
        labelKey: `broadcast.audience.${key}.label`,
        descriptionKey: `broadcast.audience.${key}.description`,
      });
      expect(audience.label).toMatch(/[\u0600-\u06FF]/);
      expect(audience.description).toMatch(/[\u0600-\u06FF]/);
    }
    expect(fa.find((each) => each.key === FIXTURE_AUDIENCE_KEY)).toMatchObject({
      labelKey: null,
      descriptionKey: null,
    });
    expect((await named("en"))[0]!.label).toBe("Every customer");
  });

  it("🔴 names a broadcast's own audience in the reader's language, in the list and in every single answer", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    // The kernel's audience, whose words are in the catalogue; the fixture's are a literal.
    await prisma.broadcast.update({
      where: { id },
      data: { audienceKey: "all_users", audienceParams: {} },
    });
    const read = async (locale: string, url: string, method: "GET" | "PATCH" = "GET") => {
      const res = await app.inject({
        method,
        url,
        headers: { cookie: admin.stale, "accept-language": locale },
        ...(method === "PATCH" ? { payload: { title: "Renamed" } } : {}),
      });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      return res.json();
    };
    expect((await read("fa", BASE)).broadcasts[0].audience.label).toBe("همهٔ مشتریان");
    expect((await read("en", BASE)).broadcasts[0].audience.label).toBe("Every customer");
    expect((await read("fa", `${BASE}/${id}`)).broadcast.audience.label).toBe("همهٔ مشتریان");
    expect((await read("fa", `${BASE}/${id}`, "PATCH")).broadcast.audience.label).toBe(
      "همهٔ مشتریان",
    );
  });

  it("lists broadcasts newest first with their counts, the audiences that can be named, and filters by status", async () => {
    const admin = await operator();
    const first = await aDraft(admin.stale, { title: "First" });
    const second = await aDraft(admin.stale, { title: "Second" });
    await prisma.broadcast.update({ where: { id: first }, data: { status: "SENT" } });
    await aDelivery(first, "SENT");

    const res = await call("GET", BASE, admin.stale);

    expect(res.statusCode).toBe(200);
    const body = res.json<{
      broadcasts: { id: string; counts: { total: number } }[];
      availableAudiences: { key: string; takesParams: boolean }[];
      total: number;
    }>();
    expect(body.total).toBe(2);
    expect(body.broadcasts.map((row) => row.id)).toEqual([second, first]);
    expect(body.broadcasts.map((row) => row.counts.total)).toEqual([0, 1]);
    expect(body.availableAudiences.map((audience) => [audience.key, audience.takesParams])).toEqual(
      [
        ["all_users", false],
        ["with_identity", true],
        [FIXTURE_AUDIENCE_KEY, true],
      ],
    );
    // 🔴 #222: what `with_identity` may be given, so a form offers it. Each is accepted.
    const options = res
      .json<{ availableAudiences: { key: string; paramOptions: Record<string, unknown[]> }[] }>()
      .availableAudiences.map((audience) => [audience.key, audience.paramOptions]);
    expect(options).toEqual([
      ["all_users", {}],
      [
        "with_identity",
        {
          provider: expect.arrayContaining([
            { value: "google", label: "Google", labelKey: expect.any(String) },
          ]),
        },
      ],
      [FIXTURE_AUDIENCE_KEY, {}],
    ]);
    await aDraft(admin.stale, {
      audience: { key: "with_identity", params: { provider: "google" } },
    });
    const sent = await call("GET", `${BASE}?status=SENT`, admin.stale);
    expect(sent.json<{ broadcasts: { id: string }[] }>().broadcasts.map((row) => row.id)).toEqual([
      first,
    ]);
    expectValidationError(await call("GET", `${BASE}?status=GONE`, admin.stale), "status");
  });
});

describe("GET /admin/broadcasts/{id} — why people were passed over", () => {
  it("🔴 counts the skipped by reason, and says null once the delivery log is purged", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    await aDelivery(id, "SENT");
    await aDelivery(id, "FAILED", { error: "the mailbox does not exist" });
    await aDelivery(id, "SKIPPED", { error: "no email address for the email kind" });
    await aDelivery(id, "SKIPPED", { error: "no marketing consent" });
    await aDelivery(id, "SKIPPED", { error: "no marketing consent" });
    const other = await aDraft(admin.stale);
    await aDelivery(other, "SKIPPED", { error: "no marketing consent" });
    const reasons = async () =>
      (await call("GET", `${BASE}/${id}`, admin.stale)).json<{ skippedByReason: unknown }>()
        .skippedByReason;
    const told = [
      { reason: "no marketing consent", count: 2 },
      { reason: "no email address for the email kind", count: 1 },
    ];
    expect(await reasons()).toEqual(told);

    await prisma.broadcast.update({
      where: { id },
      data: { status: "SENDING", fannedOutAt: new Date() },
    });
    expect(await finishBroadcastIfDone(id, new Date())).toBe(true);
    expect(await reasons()).toEqual(told);
    // The retention purges by age: one row of the three is enough to make the rest a wrong count.
    const one = await prisma.notificationDelivery.findFirstOrThrow({
      where: { broadcastId: id, status: "SKIPPED" },
    });
    await prisma.notificationDelivery.delete({ where: { id: one.id } });
    expect(await reasons()).toBeNull();
  });
});

describe("GET /admin/broadcasts/{id}/message — the message, sent to nobody", () => {
  it("🔴 answers the words a recipient would get, and writes and enqueues nothing", async () => {
    const admin = await operator();
    // No verified address: the preview refuses this operator, and looking does not.
    await prisma.user.update({ where: { id: admin.id }, data: { emailVerifiedAt: null } });
    const id = await aDraft(admin.stale, { class: "marketing" });
    vi.clearAllMocks();
    const before = await snapshot();

    const res = await call("GET", `${BASE}/${id}/message`, admin.stale);

    expect(res.statusCode, res.body).toBe(200);
    const { message } = res.json<{ message: Record<string, string | null> }>();
    expect(message).toMatchObject({
      channelKind: "email",
      locale: "en",
      subject: "A notice",
      buttons: [],
      assetId: null,
      refusal: null,
    });
    expect(message.text).toContain("We are moving.");
    expect(message.html).toContain("We are moving.");
    // The copy's way out is in it: the text alone is not the message.
    expect(message.html).toMatch(/https?:/);
    expect(changedTables(before, await snapshot())).toEqual([]);
    expect(queues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });

  it("answers a locale's own content, the default's for one not written, and refuses one that is off", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale, {
      content: {
        en: { subject: "A notice", text: "We are moving." },
        fa: { subject: "یک خبر", text: "جابه‌جا می‌شویم." },
      },
    });
    const read = (query: string) =>
      call("GET", `${BASE}/${id}/message${query}`, admin.stale).then((res) => res);
    expect((await read("?locale=fa")).json()).toMatchObject({
      message: { locale: "fa", subject: "یک خبر" },
    });
    expect(expectError(await read("?locale=zz"), 422).key).toBe("broadcast.locale_not_enabled");
    expectError(await call("GET", `${BASE}/nobody-has-this/message`, admin.stale), 404);

    const plain = await aDraft(admin.stale);
    const fallback = await call("GET", `${BASE}/${plain}/message?locale=fa`, admin.stale);
    expect(fallback.json()).toMatchObject({ message: { locale: "en", subject: "A notice" } });
  });

  it("says why nobody would be sent it, and reads a broadcast that was sent", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale, { class: "marketing" });
    await prisma.broadcast.update({ where: { id }, data: { status: "SENT" } });
    await prisma.notificationTemplate.updateMany({
      where: { eventKey: "broadcasts.marketing" },
      data: { body: "{{text}}" },
    });
    const { message } = (await call("GET", `${BASE}/${id}/message`, admin.stale)).json<{
      message: { text: string | null; refusal: string | null };
    }>();
    expect(message).toMatchObject({
      text: null,
      refusal: "its template renders no unsubscribe link",
    });
  });
});

describe("POST /admin/broadcasts/{id}/preview — one message, to the operator", () => {
  it("AC2: enqueues exactly one message, to the operator's own address, as a test send, and no delivery carries the broadcast's id", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);

    const res = await call("POST", `${BASE}/${id}/preview`, admin.stale, {});

    expect(res.statusCode, res.body).toBe(200);
    const me = await prisma.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(res.json()).toEqual({
      preview: { status: "QUEUED", channelKind: "email", locale: "en", destination: me.email },
      // Email is not metered: the audience's count, and no price.
      estimate: {
        recipients: 3,
        metered: false,
        unitCostMinor: null,
        unitKind: null,
        currencyCode: null,
        unitsPerMessage: null,
        costMinor: null,
      },
    });
    expect(queues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    const [, job] = queues.notificationDeliveryQueue.add.mock.calls[0] as [
      string,
      { to: string; broadcastId?: string; rendered: { email?: { subject: string; html: string } } },
    ];
    expect(job.to).toBe(me.email);
    expect(job.broadcastId).toBeUndefined();
    expect(job.rendered.email).toMatchObject({ subject: "A notice" });
    expect(job.rendered.email!.html).toContain("We are moving.");
    const deliveries = await prisma.notificationDelivery.findMany({
      select: { broadcastId: true, isTest: true, userId: true, recipient: true, status: true },
    });
    expect(deliveries).toEqual([
      { broadcastId: null, isTest: true, userId: admin.id, recipient: me.email, status: "QUEUED" },
    ]);
    expect(await rowOf(id)).toMatchObject({ status: "DRAFT" });
    expect(queues.broadcastFanOutQueue.add).not.toHaveBeenCalled();
    expect(await auditOf(AuditAction.BroadcastPreviewed)).toHaveLength(1);
  });

  it("has nowhere to put a destination, and refuses an operator with no verified address on the kind", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    expectValidationError(
      await call("POST", `${BASE}/${id}/preview`, admin.stale, { to: "somebody@example.test" }),
    );
    await prisma.user.update({ where: { id: admin.id }, data: { emailVerifiedAt: null } });
    const res = await call("POST", `${BASE}/${id}/preview`, admin.stale, {});
    expect(expectError(res, 400).key).toBe("notification.test_send_email_unverified");
    expect(queues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
    expect(await prisma.notificationDelivery.count()).toBe(0);
    expectError(await call("POST", `${BASE}/nobody-has-this/preview`, admin.stale, {}), 404);
  });

  it("previews a draft only", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    await prisma.broadcast.update({ where: { id }, data: { status: "SENT" } });
    const res = await call("POST", `${BASE}/${id}/preview`, admin.stale, {});
    expect(expectError(res, 409).key).toBe("broadcast.not_a_draft");
    expect(queues.notificationDeliveryQueue.add).not.toHaveBeenCalled();
  });
});

describe("POST /admin/broadcasts/{id}/send — it is sent once", () => {
  it("queues the draft and its one fan-out job, read back from the table, and audits the audience's key and count", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);

    const res = await call("POST", `${BASE}/${id}/send`, admin.fresh, undefined, key());

    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toMatchObject({
      audienceCount: 3,
      broadcast: { id, status: "QUEUED", sentById: admin.id },
    });
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "QUEUED", sentById: admin.id });
    expect(row.queuedAt).not.toBeNull();
    expect(queues.broadcastFanOutQueue.add).toHaveBeenCalledTimes(1);
    expect(queues.broadcastFanOutQueue.add.mock.calls[0]).toMatchObject([
      "fan-out",
      { broadcastId: id },
      { jobId: fanOutJobId(id), delay: 0 },
    ]);
    // Nobody is written to by the request: that is the fan-out's.
    expect(await prisma.notificationDelivery.count()).toBe(0);
    const audit = await auditOf(AuditAction.BroadcastSent);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorId: admin.id,
      targetId: id,
      metadata: {
        audienceKey: FIXTURE_AUDIENCE_KEY,
        audienceParams: { list: "everybody" },
        audienceCount: 3,
        class: "service",
        channelId,
      },
    });
  });

  it("AC3: without an `Idempotency-Key` it is refused; twice with one key the second is the first's answer; one fan-out is queued", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    const before = await snapshot();

    const bare = await call("POST", `${BASE}/${id}/send`, admin.fresh);
    expect(expectError(bare, 400).key).toBe("idempotency.key_required");
    expect(changedTables(before, await snapshot())).toEqual([]);
    expect(queues.broadcastFanOutQueue.add).not.toHaveBeenCalled();

    const same = key();
    const first = await call("POST", `${BASE}/${id}/send`, admin.fresh, undefined, same);
    const again = await call("POST", `${BASE}/${id}/send`, admin.fresh, undefined, same);

    expect(first.statusCode, first.body).toBe(202);
    expect(again.statusCode).toBe(202);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(first.headers["idempotent-replayed"]).toBeUndefined();
    expect(again.json()).toEqual(first.json());
    expect(queues.broadcastFanOutQueue.add).toHaveBeenCalledTimes(1);
    expect(await auditOf(AuditAction.BroadcastSent)).toHaveLength(1);
  });

  it("AC3: a second send under another key is told the broadcast is a draft no longer, and queues nothing more", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    expect(
      (await call("POST", `${BASE}/${id}/send`, admin.fresh, undefined, key())).statusCode,
    ).toBe(202);
    const before = await snapshot();

    const second = await call("POST", `${BASE}/${id}/send`, admin.fresh, undefined, key());

    expect(expectError(second, 409).key).toBe("broadcast.not_a_draft");
    expect(queues.broadcastFanOutQueue.add).toHaveBeenCalledTimes(1);
    // The refusal is kept under its key and nothing else is written.
    expect(changedTables(before, await snapshot())).toEqual(["idempotency_records"]);
  });

  it("delays the fan-out to `scheduledAt`, and refuses a class whose notification event is switched off", async () => {
    const admin = await operator();
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await aDraft(admin.stale, { scheduledAt: later });
    const res = await call("POST", `${BASE}/${scheduled}/send`, admin.fresh, undefined, key());
    expect(res.statusCode, res.body).toBe(202);
    const [, , options] = queues.broadcastFanOutQueue.add.mock.calls[0] as [
      string,
      unknown,
      { delay: number },
    ];
    expect(options.delay).toBeGreaterThan(3_500_000);
    expect(options.delay).toBeLessThanOrEqual(3_600_000);

    const marketing = await aDraft(admin.stale, { class: "marketing" });
    await prisma.notificationEvent.update({
      where: { key: "broadcasts.marketing" },
      data: { isEnabled: false },
    });
    const off = await call("POST", `${BASE}/${marketing}/send`, admin.fresh, undefined, key());
    expect(expectError(off, 409).key).toBe("broadcast.class_switched_off");
    expect(await rowOf(marketing)).toMatchObject({ status: "DRAFT" });
    expect(queues.broadcastFanOutQueue.add).toHaveBeenCalledTimes(1);
    expectError(
      await call("POST", `${BASE}/nobody-has-this/send`, admin.fresh, undefined, key()),
      404,
    );
  });

  it("checks the draft again as it stands: an audience that is no longer declared is refused at the send", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    await prisma.broadcast.update({ where: { id }, data: { audienceKey: "sample.nobody" } });
    const res = await call("POST", `${BASE}/${id}/send`, admin.fresh, undefined, key());
    expect(expectFieldValidationError(res, "audience.key").key).toBe("broadcast.audience_unknown");
    expect(await rowOf(id)).toMatchObject({ status: "DRAFT" });
    expect(queues.broadcastFanOutQueue.add).not.toHaveBeenCalled();
  });
});

describe("POST /admin/broadcasts/{id}/cancel — it is stopped", () => {
  it("cancels a broadcast being sent: every waiting delivery is closed, what had gone stays, and the counts are the rows'", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    await prisma.broadcast.update({ where: { id }, data: { status: "SENDING" } });
    const gone = await aDelivery(id, "SENT");
    const waiting = [await aDelivery(id, "QUEUED"), await aDelivery(id, "QUEUED")];
    const elsewhere = await aDelivery(await aDraft(admin.stale), "QUEUED");

    const res = await call("POST", `${BASE}/${id}/cancel`, admin.stale);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      cancelled: true,
      stopped: 2,
      broadcast: {
        status: "CANCELLED",
        cancelledById: admin.id,
        counts: { total: 3, sent: 1, failed: 0, skipped: 2, pending: 0 },
      },
    });
    expect(await rowOf(id)).toMatchObject({ status: "CANCELLED", cancelledById: admin.id });
    const rows = await prisma.notificationDelivery.findMany({
      where: { id: { in: [gone.id, elsewhere.id, ...waiting.map((row) => row.id)] } },
      select: { id: true, status: true, error: true },
    });
    const by = new Map(rows.map((row) => [row.id, row]));
    expect(by.get(gone.id)).toMatchObject({ status: "SENT" });
    // Another broadcast's waiting delivery is not this cancel's.
    expect(by.get(elsewhere.id)).toMatchObject({ status: "QUEUED" });
    for (const row of waiting) {
      expect(by.get(row.id)).toMatchObject({
        status: "SKIPPED",
        error: BROADCAST_CANCELLED_REASON,
      });
    }
    expect(await auditOf(AuditAction.BroadcastCancelled)).toHaveLength(1);

    // Asked again: the same broadcast, nothing stopped, nothing recorded.
    const before = await snapshot();
    const again = await call("POST", `${BASE}/${id}/cancel`, admin.stale);
    expect(again.json()).toMatchObject({ cancelled: false, stopped: 0 });
    expect(changedTables(before, await snapshot())).toEqual([]);
  });

  it("refuses to cancel a draft, and one that has finished", async () => {
    const admin = await operator();
    const draft = await aDraft(admin.stale);
    const sent = await aDraft(admin.stale);
    await prisma.broadcast.update({ where: { id: sent }, data: { status: "SENT" } });
    const before = await snapshot();

    for (const id of [draft, sent]) {
      const res = await call("POST", `${BASE}/${id}/cancel`, admin.stale);
      expect(expectError(res, 409).key).toBe("broadcast.not_cancellable");
    }
    expect(changedTables(before, await snapshot())).toEqual([]);
    expectError(await call("POST", `${BASE}/nobody-has-this/cancel`, admin.stale), 404);
  });
});

describe("GET /admin/broadcasts/{id}/deliveries — what did not go", () => {
  it("lists the failures by cursor, each with the provider's class, by account and never by address", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    const failed = [];
    for (let i = 0; i < 3; i += 1) {
      failed.push(
        await aDelivery(id, "FAILED", {
          error: "the mailbox does not exist",
          failureClass: "terminal",
        }),
      );
    }
    await aDelivery(id, "SENT");
    const passedOver = await aDelivery(id, "SKIPPED", { error: "no marketing consent" });
    await aDelivery(await aDraft(admin.stale), "FAILED");

    const first = await call("GET", `${BASE}/${id}/deliveries?limit=2`, admin.stale);

    expect(first.statusCode, first.body).toBe(200);
    const page = first.json<{
      items: Record<string, unknown>[];
      nextCursor: string;
      limit: number;
    }>();
    expect(page.limit).toBe(2);
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({
      status: "FAILED",
      failureClass: "terminal",
      reason: "the mailbox does not exist",
      channelType: FIXTURE_BLAST_TYPE,
    });
    const rest = await call(
      "GET",
      `${BASE}/${id}/deliveries?limit=2&cursor=${encodeURIComponent(page.nextCursor)}`,
      admin.stale,
    );
    const last = rest.json<{ items: { id: string }[]; nextCursor: string | null }>();
    expect(last.nextCursor).toBeNull();
    // The three failures of this broadcast, each once, and nothing else.
    expect(
      [...page.items.map((item) => item.id), ...last.items.map((item) => item.id)].sort(),
    ).toEqual(failed.map((row) => row.id).sort());
    // 🔒 A person is an account's id here. No address is in either page.
    expect(first.body + rest.body).not.toContain("secret-address-");
    expect(page.items.every((item) => typeof item.userId === "string")).toBe(true);

    const skipped = await call("GET", `${BASE}/${id}/deliveries?status=SKIPPED`, admin.stale);
    expect(skipped.json<{ items: { id: string; reason: string }[] }>().items).toMatchObject([
      { id: passedOver.id, reason: "no marketing consent", failureClass: null },
    ]);
  });

  it("refuses a cursor of another list, a status it does not list, and an unknown broadcast", async () => {
    const admin = await operator();
    const id = await aDraft(admin.stale);
    const other = await aDraft(admin.stale);
    for (let i = 0; i < 2; i += 1) await aDelivery(other, "FAILED");
    const theirs = (await call("GET", `${BASE}/${other}/deliveries?limit=1`, admin.stale)).json<{
      nextCursor: string;
    }>().nextCursor;

    const crossed = await call(
      "GET",
      `${BASE}/${id}/deliveries?cursor=${encodeURIComponent(theirs)}`,
      admin.stale,
    );
    expect(expectError(crossed, 400).key).toBe("pagination.invalid_cursor");
    expectValidationError(
      await call("GET", `${BASE}/${id}/deliveries?status=SENT`, admin.stale),
      "status",
    );
    expectError(await call("GET", `${BASE}/nobody-has-this/deliveries`, admin.stale), 404);
  });
});
