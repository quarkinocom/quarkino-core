import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);
const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

/**
 * F-231 — a step on a record can be recorded by a person.
 *
 * The timeline declares kinds per target, can read them and can confirm them,
 * and nothing wrote one: no route and no flow called `recordTimelineNode`, so
 * the confirmable steps could never exist. The write is
 * `POST /admin/timeline/{targetType}/{targetId}/nodes`, for whoever may confirm
 * on that target, of a kind the target declared.
 */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const unique = () => Math.random().toString(36).slice(2, 10);

const makeOrder = (over: Record<string, unknown> = {}) =>
  prisma.order.create({
    data: {
      orderNumber: `TL-${unique()}`,
      email: `buyer-${unique()}@example.com`,
      subtotalCents: 100,
      totalCents: 100,
      netCents: 82,
      vatCents: 18,
      stateKey: "paid",
      ...over,
    },
  });

const record = (cookie: string, path: string, body: Record<string, unknown>, extra = {}) =>
  app.inject({
    method: "POST",
    url: `/admin/timeline/${path}/nodes`,
    headers: { cookie, ...extra },
    payload: body,
  });

describe("POST /admin/timeline/{targetType}/{targetId}/nodes — F-231: recording a step", () => {
  it("🔴 F-231: records a declared step, shows it in the read, and lets it be confirmed", async () => {
    const admin = await asAdmin(app);
    const order = await makeOrder();

    const res = await record(admin.cookie, `order/${order.id}`, {
      kind: "fulfilment",
      type: "packed",
      note: "two boxes",
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const created = res.json();
    expect(created).toMatchObject({
      kind: "fulfilment",
      type: "packed",
      source: "node",
      confirmable: true,
      confirmedAt: null,
      actorId: admin.id,
      actorKind: "ADMIN",
    });

    const read = await app.inject({
      method: "GET",
      url: `/admin/timeline/order/${order.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(read.json().nodes.map((n: { id: string }) => n.id)).toContain(created.id);
    expect(read.json().nodes[0].payload).toEqual({ note: "two boxes" });

    const confirmed = await app.inject({
      method: "POST",
      url: `/admin/timeline/nodes/${created.id}/confirm`,
      headers: { cookie: admin.cookie },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(await prisma.timelineNode.count({ where: { id: created.id } })).toBe(1);

    const audit = await prisma.auditLog.findFirst({
      where: { action: "timeline_node.record", targetId: created.id },
    });
    expect(audit).toMatchObject({ actorId: admin.id, targetType: "timeline_node" });
  });

  it("answers 409 for a step the target never declared, and writes nothing", async () => {
    const admin = await asAdmin(app);
    const order = await makeOrder();
    expectError(
      await record(admin.cookie, `order/${order.id}`, { kind: "invented", type: "nonsense" }),
      409,
    );
    expect(await prisma.timelineNode.count()).toBe(0);
  });

  it("validates the body: a note over a thousand characters is refused", async () => {
    const admin = await asAdmin(app);
    const order = await makeOrder();
    const res = await record(admin.cookie, `order/${order.id}`, {
      kind: "note",
      type: "recorded",
      note: "x".repeat(1001),
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.timelineNode.count()).toBe(0);
  });

  it("🔒 is refused to somebody who may read the timeline but not confirm on it", async () => {
    const reader = await asAdminWithCapability(app, ["orders:author"]);
    const order = await makeOrder();
    expectError(
      await record(reader.cookie, `order/${order.id}`, { kind: "note", type: "recorded" }),
      403,
    );
    expect(await prisma.timelineNode.count()).toBe(0);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/admin/timeline/order/${order.id}/nodes`,
          payload: { kind: "note", type: "recorded" },
        })
      ).statusCode,
    ).toBe(401);
  });

  it("🔒 404s a record of another organisation, and a record that does not exist", async () => {
    const a = await prisma.organization.create({ data: { key: `org-a-${unique()}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${unique()}`, name: "B" } });
    const operator = await asOperatorIn(app, a, ["orders:manage"]);
    const theirs = await makeOrder({ organizationId: b.id });
    const ours = await makeOrder({ organizationId: a.id });
    const body = { kind: "note", type: "recorded" };
    expectError(await record(operator.cookie, `order/${theirs.id}`, body, operator.headers), 404);
    expectError(await record(operator.cookie, "order/nope", body, operator.headers), 404);
    expect(await prisma.timelineNode.count()).toBe(0);
    expect(
      (await record(operator.cookie, `order/${ours.id}`, body, operator.headers)).statusCode,
    ).toBe(201);
  });

  it("answers 404 for a target type that keeps no timeline", async () => {
    const admin = await asAdmin(app);
    expectError(
      await record(admin.cookie, "coupon/anything", { kind: "note", type: "recorded" }),
      404,
    );
  });

  it("🔒 never shows the note to the customer, though the step itself shows", async () => {
    const admin = await asAdmin(app);
    const customer = await asUser(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    const secret = `internal-${unique()}`;
    expect(
      (
        await record(admin.cookie, `order/${order.id}`, {
          kind: "fulfilment",
          type: "packed",
          note: secret,
        })
      ).statusCode,
    ).toBe(201);

    const tracker = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/tracker`,
      headers: { cookie: customer.cookie },
    });
    expect(tracker.statusCode).toBe(200);
    expect(tracker.body).not.toContain(secret);
    expect(tracker.json().entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "fulfilment", type: "packed" })]),
    );
  });
});
