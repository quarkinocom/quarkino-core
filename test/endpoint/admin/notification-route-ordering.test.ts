import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A notification route is a LIST (M30 T30.95, #655).
 *
 * Since M41 T41.2a an event does not have "a channel" — it has a primary and
 * its fallbacks, in order, each naming an already-configured channel. Three
 * endpoints maintain that list, and everything below follows from the list
 * being ordered rather than from it being a set:
 *
 * - the order decides which gateway is TRIED FIRST, proved through a send
 *   rather than by reading the positions back;
 * - a reorder supplies the whole list, because a partial one has to guess about
 *   the steps the operator did not mention;
 * - position 0 is the primary and is not removable, because a route whose
 *   lowest position is 1 reads as a fallback with nothing in front of it.
 *
 * The queue is mocked here so `notify()` hands its job straight to the worker
 * in-process. That is allowed because the queue is not what is under test —
 * the route ORDER is — and the job data is asserted on the way past.
 */

const queue = { add: vi.fn() };
vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: queue,
  scheduleReservationRelease: vi.fn(),
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { syncNotificationEvents } =
  await import("../../../src/services/notifications/events/sync.js");
const { notify } = await import("../../../src/services/notifications/notify.js");
const { resolveProvider } =
  await import("../../../src/services/notifications/providers/registry.js");
const { processNotificationDelivery } =
  await import("../../../src/lib/queue/workers/notification-delivery.worker.js");

const EVENT = "order.confirmation";
const BASE = `/admin/notifications/events/${EVENT}`;

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  queue.add.mockClear();
  await syncNotificationEvents(prisma);
});

/** Two ACTIVE channels of the same kind, told apart by their `fromEmail`. */
async function seedChannel(name: string, fromEmail: string, isDefault = false) {
  return prisma.notificationChannel.create({
    data: {
      name,
      type: "EMAIL_SMTP",
      isActive: true,
      isDefault,
      config: {
        host: `${name}.test`,
        port: 587,
        user: "u",
        password: encryptSecret("p"),
        fromEmail,
      },
    },
  });
}

const post = (path: string, cookie: string | undefined, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: path,
    ...(cookie ? { headers: { cookie } } : {}),
    payload,
  });
const put = (path: string, cookie: string | undefined, payload: Record<string, unknown>) =>
  app.inject({
    method: "PUT",
    url: path,
    ...(cookie ? { headers: { cookie } } : {}),
    payload,
  });
const del = (path: string, cookie?: string) =>
  app.inject({ method: "DELETE", url: path, ...(cookie ? { headers: { cookie } } : {}) });

const appendStep = (cookie: string, channelId: string, kind = "email") =>
  post(`${BASE}/channels/${kind}/steps`, cookie, { audience: "USER", channelId });

interface RouteStepAudit {
  stepId: string;
  channelKind: string;
  audience: string;
  channelId: string | null;
  position: number;
  isEnabled: boolean;
}

/** The single audit row this event has, with its metadata read back as written. */
async function theAuditRow(): Promise<{
  actorId: string | null;
  action: string;
  targetId: string | null;
  routes: RouteStepAudit[];
  /** The USER email route these tests move; the event's inbox and text routes are recorded too. */
  emailRoutes: RouteStepAudit[];
}> {
  const rows = await prisma.auditLog.findMany({ where: { targetType: "notification_event" } });
  expect(rows, "exactly one mutation should have been audited").toHaveLength(1);
  const row = rows[0]!;
  const metadata = (row.metadata ?? {}) as { routes?: RouteStepAudit[] };
  return {
    actorId: row.actorId,
    action: row.action,
    targetId: row.targetId,
    routes: metadata.routes ?? [],
    emailRoutes: (metadata.routes ?? []).filter(
      (route) => route.channelKind === "email" && route.audience === "USER",
    ),
  };
}

/** This event's USER route for `email`, in position order. */
async function routeSteps() {
  return prisma.notificationEventChannel.findMany({
    where: { eventKey: EVENT, channelKind: "email", audience: "USER" },
    orderBy: { position: "asc" },
  });
}

describe("POST /admin/notifications/events/{key}/channels/{channelKind}/steps — appending a fallback", () => {
  it("S1 200 — two appends land BEHIND the synced primary, at positions 1 and 2", async () => {
    // 🔴 The route is never empty here. `syncNotificationEvents` upserts a
    // primary at position 0 binding no channel, which resolves to the kind's
    // default. An operator's first fallback is therefore position 1.
    const admin = await asAdmin(app, ["notifications:manage"]);
    const first = await seedChannel("first", "first@example.test");
    const second = await seedChannel("second", "second@example.test");

    expect((await routeSteps()).map((s) => [s.position, s.channelId])).toEqual([[0, null]]);
    expect((await appendStep(admin.cookie, first.id)).statusCode).toBe(200);
    const res = await appendStep(admin.cookie, second.id);
    expect(res.statusCode).toBe(200);

    expect((await routeSteps()).map((s) => [s.position, s.channelId])).toEqual([
      [0, null],
      [1, first.id],
      [2, second.id],
    ]);
    const listed = res
      .json()
      .channels.filter((c: { channelKind: string }) => c.channelKind === "email");
    expect(listed.map((c: { channelId: string | null }) => c.channelId)).toEqual([
      null,
      first.id,
      second.id,
    ]);
  });

  it("🔴 S2 — the same channel twice is refused, so a message is not offered one gateway twice", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const channel = await seedChannel("only", "one@example.test");
    await appendStep(admin.cookie, channel.id);

    const again = await appendStep(admin.cookie, channel.id);
    expectError(again, 400, "BAD_REQUEST");
    // The synced primary, plus the one append that succeeded.
    expect(await routeSteps()).toHaveLength(2);
  });

  it("S3 404/400 — an unknown event, then a channel kind this event does not support", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const channel = await seedChannel("c", "c@example.test");

    const unknownEvent = await post(
      "/admin/notifications/events/nope.unknown/channels/email/steps",
      admin.cookie,
      { audience: "USER", channelId: channel.id },
    );
    const wrongKindForEvent = await appendStep(admin.cookie, channel.id, "sms");

    expect(unknownEvent.statusCode).toBe(404);
    expect(wrongKindForEvent.statusCode).toBe(400);
    expect(await routeSteps()).toEqual([expect.objectContaining({ position: 0, channelId: null })]);
  });

  it("🔴 S4 — a channel of the wrong KIND is refused at save, not at send", async () => {
    // A route step naming an SMS gateway under an email route could only fail
    // when a customer was already waiting for the message.
    //
    // 🔴 The refusal is real but its message is not: a wrong-kind channel and a
    // channel that does not exist both answer
    // `notification.the_chosen_channel_does_not_exist`, so an operator is told
    // the channel is missing while they are looking at it. Asserted as it
    // behaves; a future split of the two keys has a test waiting here.
    const admin = await asAdmin(app, ["notifications:manage"]);
    const sms = await prisma.notificationChannel.create({
      data: {
        name: "sms gateway",
        type: "SMS_TWILIO",
        isActive: true,
        config: { accountSid: "AC0", authToken: encryptSecret("t"), from: "+15550000000" },
      },
    });

    const wrongKind = await appendStep(admin.cookie, sms.id);
    const missing = await appendStep(admin.cookie, "does-not-exist");

    expect(wrongKind.statusCode).toBe(400);
    expect(missing.statusCode).toBe(400);
    expect(wrongKind.json().error.code).toBe(missing.json().error.code);
    expect(await routeSteps()).toHaveLength(1);
  });

  it("S5 400 — a body with no channelId, then an audience outside the enum", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);

    const noChannel = await post(`${BASE}/channels/email/steps`, admin.cookie, {
      audience: "USER",
    });
    const badAudience = await post(`${BASE}/channels/email/steps`, admin.cookie, {
      audience: "EVERYONE",
      channelId: "x",
    });

    expectValidationError(noChannel, "channelId");
    expectValidationError(badAudience, "audience");
    expect(await routeSteps()).toHaveLength(1);
  });

  it("S6 403 — an admin without notifications:manage, and the route is unchanged", async () => {
    // The capability, not the permission string: `notifications.create` and
    // `notifications.edit` both resolve to `notifications:manage`, so no role
    // can append without also being able to reorder and delete.
    const admin = await asAdmin(app, ["notifications:manage"]);
    const channel = await seedChannel("c", "c@example.test");
    await appendStep(admin.cookie, channel.id);

    const outsider = await asAdminWithout(app, "notifications:manage");
    const res = await appendStep(outsider.cookie, channel.id);

    expect(res.statusCode).toBe(403);
    expect(await routeSteps()).toHaveLength(2);
  });

  it("S7 401 — no cookie or a garbage token, and no row is written", async () => {
    const channel = await seedChannel("c", "c@example.test");

    const anonymous = await post(`${BASE}/channels/email/steps`, undefined, {
      audience: "USER",
      channelId: channel.id,
    });
    const garbage = await appendStep("access_token=not-a-real-token", channel.id);

    expect(anonymous.statusCode).toBe(401);
    expect(garbage.statusCode).toBe(401);
    expect(await routeSteps()).toHaveLength(1);
  });

  it("S8 — the append is audited by its own name, with the resulting order (#765)", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const channel = await seedChannel("c", "c@example.test");
    await appendStep(admin.cookie, channel.id);

    const row = await theAuditRow();
    expect(row).toMatchObject({
      actorId: admin.id,
      // 🔴 Its OWN action, not the string a plain event edit writes. Four
      // different acts shared `notification_event.update` before #765, so the
      // log recorded that routing changed and not what changed.
      action: "notification_event.route_append",
      targetId: EVENT,
    });

    // The row answers "what did the route become?" — read back from the
    // database rather than inspected at the call, and compared against the
    // route as the database actually holds it.
    const steps = await routeSteps();
    expect(row.emailRoutes.map((r) => r.stepId)).toEqual(steps.map((step) => step.id));
    expect(row.emailRoutes.map((r) => r.position)).toEqual([0, 1]);
    // The appended step names the gateway it was bound to. An order of
    // anonymous ids would not tell an auditor which provider was added.
    expect(row.emailRoutes.at(-1)).toMatchObject({
      channelId: channel.id,
      channelKind: "email",
      audience: "USER",
    });
  });
});

describe("DELETE /admin/notifications/events/{key}/route-steps/{stepId} — removing a fallback", () => {
  it("S1 200 — the fallback is gone and the primary survives", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const channel = await seedChannel("fallback", "f@example.test");
    await appendStep(admin.cookie, channel.id);
    const fallback = (await routeSteps())[1]!;

    const res = await del(`${BASE}/route-steps/${fallback.id}`, admin.cookie);
    expect(res.statusCode).toBe(200);

    const left = await routeSteps();
    expect(left.map((s) => s.position)).toEqual([0]);
    expect(
      await prisma.notificationEventChannel.findUnique({ where: { id: fallback.id } }),
    ).toBeNull();
  });

  it("🔴 S2 — the primary is not removable, and both rows survive", async () => {
    // A route whose lowest position is 1 reads as "a fallback with nothing in
    // front of it". It is also what keeps a re-sync idempotent: sync upserts
    // the primary, so a delete that worked here would undo itself next deploy.
    const admin = await asAdmin(app, ["notifications:manage"]);
    const channel = await seedChannel("fallback", "f@example.test");
    await appendStep(admin.cookie, channel.id);
    const primary = (await routeSteps())[0]!;

    const res = await del(`${BASE}/route-steps/${primary.id}`, admin.cookie);
    expectError(res, 400, "BAD_REQUEST");
    expect(await routeSteps()).toHaveLength(2);
  });

  it("S3 200 — deleting the middle step does NOT renumber the survivors", async () => {
    // Position is an ordering key, not an index. Asserting [0, 1] here would be
    // asserting a renumber the code never performs.
    const admin = await asAdmin(app, ["notifications:manage"]);
    const first = await seedChannel("first", "1@example.test");
    const second = await seedChannel("second", "2@example.test");
    await appendStep(admin.cookie, first.id);
    await appendStep(admin.cookie, second.id);
    const middle = (await routeSteps())[1]!;

    expect((await del(`${BASE}/route-steps/${middle.id}`, admin.cookie)).statusCode).toBe(200);
    expect((await routeSteps()).map((s) => s.position)).toEqual([0, 2]);
  });

  it("S4 404 — an id that never existed, and one already deleted", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const channel = await seedChannel("fallback", "f@example.test");
    await appendStep(admin.cookie, channel.id);
    const fallback = (await routeSteps())[1]!;
    await del(`${BASE}/route-steps/${fallback.id}`, admin.cookie);

    expect((await del(`${BASE}/route-steps/never-existed`, admin.cookie)).statusCode).toBe(404);
    expect((await del(`${BASE}/route-steps/${fallback.id}`, admin.cookie)).statusCode).toBe(404);
  });

  it("S5 403 — an admin without notifications:manage, and the step survives", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const channel = await seedChannel("fallback", "f@example.test");
    await appendStep(admin.cookie, channel.id);
    const fallback = (await routeSteps())[1]!;

    const outsider = await asAdminWithout(app, "notifications:manage");
    expect((await del(`${BASE}/route-steps/${fallback.id}`, outsider.cookie)).statusCode).toBe(403);
    expect(await routeSteps()).toHaveLength(2);
  });

  it("S6 401 — no cookie or a garbage token, and the step survives", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const channel = await seedChannel("fallback", "f@example.test");
    await appendStep(admin.cookie, channel.id);
    const fallback = (await routeSteps())[1]!;

    expect((await del(`${BASE}/route-steps/${fallback.id}`)).statusCode).toBe(401);
    expect(
      (await del(`${BASE}/route-steps/${fallback.id}`, "access_token=not-a-real-token")).statusCode,
    ).toBe(401);
    expect(await routeSteps()).toHaveLength(2);
  });

  it("S7 — the removal is audited by its own name, and the order it LEFT is recorded (#765)", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const first = await seedChannel("keep", "keep@example.test");
    const second = await seedChannel("drop", "drop@example.test");
    await appendStep(admin.cookie, first.id);
    await appendStep(admin.cookie, second.id);
    await prisma.auditLog.deleteMany({});

    const before = await routeSteps();
    expect(before).toHaveLength(3);
    await del(`${BASE}/route-steps/${before[2]!.id}`, admin.cookie);

    const row = await theAuditRow();
    expect(row).toMatchObject({ actorId: admin.id, action: "notification_event.route_remove" });

    // 🔴 The RESULTING order, which for a removal is the one thing a "what
    // changed" record cannot reconstruct: the removed row is gone, so a log
    // naming only the step id leaves an auditor unable to say what is left.
    expect(row.emailRoutes.map((r) => r.stepId)).toEqual(before.slice(0, 2).map((step) => step.id));
    expect(row.emailRoutes.map((r) => r.stepId)).not.toContain(before[2]!.id);
    expect(row.emailRoutes.map((r) => r.stepId)).toEqual(
      (await routeSteps()).map((step) => step.id),
    );
  });
});

/** Bind the synced primary to a real channel, so the route is two BOUND steps. */
async function boundRoute(cookie: string) {
  const first = await seedChannel("first", "first@example.test");
  const second = await seedChannel("second", "second@example.test");
  const primary = (await routeSteps())[0]!;
  await prisma.notificationEventChannel.update({
    where: { id: primary.id },
    data: { channelId: first.id },
  });
  await appendStep(cookie, second.id);
  const steps = await routeSteps();
  return { first, second, steps };
}

const reorder = (cookie: string | undefined, stepIds: string[]) =>
  put(`${BASE}/channels/email/order`, cookie, { audience: "USER", stepIds });

describe("PUT /admin/notifications/events/{key}/channels/{channelKind}/order — the whole list, primary first", () => {
  it("S1 200 — a new permutation is stored, and the positions are renumbered 0..n", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const { first, second, steps } = await boundRoute(admin.cookie);

    const res = await reorder(admin.cookie, [steps[1]!.id, steps[0]!.id]);
    expect(res.statusCode).toBe(200);

    expect((await routeSteps()).map((s) => [s.position, s.channelId])).toEqual([
      [0, second.id],
      [1, first.id],
    ]);
  });

  it("🔴 S2 400 — a partial list and a foreign id are both refused, never guessed at", async () => {
    // A move-one API would have to decide where the unnamed steps go, and that
    // decision is wrong the first time two operators reorder at once.
    const admin = await asAdmin(app, ["notifications:manage"]);
    const { steps } = await boundRoute(admin.cookie);
    const before = (await routeSteps()).map((s) => s.id);

    const partial = await reorder(admin.cookie, [steps[1]!.id]);
    const foreign = await reorder(admin.cookie, [steps[0]!.id, "not-a-step-of-this-route"]);

    expectError(partial, 400, "BAD_REQUEST");
    expectError(foreign, 400, "BAD_REQUEST");
    expect((await routeSteps()).map((s) => s.id)).toEqual(before);
  });

  it("🔴 S3 — the order decides which gateway is tried FIRST, proved through a send", async () => {
    // Asserted by driving a delivery and watching the provider, not by reading
    // the positions back: reading them proves the write landed and says nothing
    // about whether anything downstream reads them.
    const admin = await asAdmin(app, ["notifications:manage"]);
    const { first, second, steps } = await boundRoute(admin.cookie);
    const send = vi.spyOn(resolveProvider("EMAIL_SMTP"), "send").mockResolvedValue(undefined);

    const senderFor = async (label: string) => {
      send.mockClear();
      queue.add.mockClear();
      await notify(
        EVENT,
        { orderNumber: `ORD-${label}`, formattedTotal: "€100" },
        { user: "buyer@example.test", dedupeKey: `order-${label}` },
      );
      const data = queue.add.mock.calls.at(-1)?.[1];
      expect(data, `notify() enqueued nothing for ${label}`).toBeDefined();
      await processNotificationDelivery({ data, attemptsMade: 0, opts: { attempts: 3 } } as never);
      return (send.mock.calls[0]?.[0] as { fromEmail?: string } | undefined)?.fromEmail;
    };

    expect(await senderFor("a")).toBe("first@example.test");

    expect((await reorder(admin.cookie, [steps[1]!.id, steps[0]!.id])).statusCode).toBe(200);
    expect(await senderFor("b")).toBe("second@example.test");

    send.mockRestore();
    // Named so the failure says which channel is which if it ever inverts.
    expect([first.id, second.id]).toHaveLength(2);
  });

  it("S4 200 — submitting the same order twice changes nothing", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const { steps } = await boundRoute(admin.cookie);
    const order = [steps[1]!.id, steps[0]!.id];

    await reorder(admin.cookie, order);
    const afterFirst = (await routeSteps()).map((s) => [s.position, s.channelId]);
    expect((await reorder(admin.cookie, order)).statusCode).toBe(200);

    expect((await routeSteps()).map((s) => [s.position, s.channelId])).toEqual(afterFirst);
  });

  it("S5 403 — an admin without notifications:manage, and the order is unchanged", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const { steps } = await boundRoute(admin.cookie);
    const before = (await routeSteps()).map((s) => s.id);

    const outsider = await asAdminWithout(app, "notifications:manage");
    expect((await reorder(outsider.cookie, [steps[1]!.id, steps[0]!.id])).statusCode).toBe(403);
    expect((await routeSteps()).map((s) => s.id)).toEqual(before);
  });

  it("S6 401 — no cookie or a garbage token, and the order is unchanged", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const { steps } = await boundRoute(admin.cookie);
    const before = (await routeSteps()).map((s) => s.id);
    const flipped = [steps[1]!.id, steps[0]!.id];

    expect((await reorder(undefined, flipped)).statusCode).toBe(401);
    expect((await reorder("access_token=not-a-real-token", flipped)).statusCode).toBe(401);
    expect((await routeSteps()).map((s) => s.id)).toEqual(before);
  });

  it("S7 — the reorder is audited by its own name, and the recorded order MOVED (#765)", async () => {
    const admin = await asAdmin(app, ["notifications:manage"]);
    const { steps } = await boundRoute(admin.cookie);
    await prisma.auditLog.deleteMany({});

    const reversed = [steps[1]!.id, steps[0]!.id];
    await reorder(admin.cookie, reversed);

    const row = await theAuditRow();
    expect(row).toMatchObject({ actorId: admin.id, action: "notification_event.route_reorder" });

    // 🔴 The recorded order is the order the operator ASKED FOR, and it is not
    // the order that was there before. A snapshot that recorded the route
    // correctly but staler by one write would satisfy "contains an order" and
    // answer the auditor's question wrongly — so the assertion is the
    // permutation, compared against the one that was replaced.
    expect(row.emailRoutes.map((r) => r.stepId)).toEqual(reversed);
    expect(row.emailRoutes.map((r) => r.stepId)).not.toEqual(steps.map((step) => step.id));
    expect(row.emailRoutes.map((r) => r.position)).toEqual([0, 1]);

    // And it agrees with the database, so neither is evidence for the other
    // alone.
    expect((await routeSteps()).map((step) => step.id)).toEqual(reversed);
  });
});
