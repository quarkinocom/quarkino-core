import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { recordTimelineNode } = await import("../../../src/services/timeline/timeline.service.js");
const { withRequestContext } = await import("../../../src/lib/request-context.js");

/**
 * A record's timeline (M37 T37.2).
 *
 * Two properties carry the milestone's risk. The scope guard — the order
 * workflow is ADAPTED, never migrated — and the confirmation semantics, where
 * the fact being recorded is who attested and when.
 */

describe("GET /admin/timeline/:targetType/:targetId", () => {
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

  const makeOrder = (number: string) =>
    prisma.order.create({
      data: {
        orderNumber: number,
        email: `${number}@example.com`,
        subtotalCents: 100,
        totalCents: 100,
        netCents: 82,
        vatCents: 18,
        stateKey: "paid",
      },
    });

  const get = (cookie: string, path: string) =>
    app.inject({ method: "GET", url: path, headers: { cookie } });

  const confirm = (cookie: string, nodeId: string) =>
    app.inject({
      method: "POST",
      url: `/admin/timeline/nodes/${nodeId}/confirm`,
      headers: { cookie },
    });

  // ---------------------------------------------------------------------------
  // AC1 — the vocabulary is declared, not free.
  // ---------------------------------------------------------------------------

  it("refuses a node kind nobody declared", async () => {
    const order = await makeOrder("ORD-T1");
    await expect(
      recordTimelineNode(prisma, "order", order.id, { kind: "invented", type: "nonsense" }),
    ).rejects.toThrow();
    expect(await prisma.timelineNode.count()).toBe(0);
  });

  it("refuses a target type that keeps no timeline", async () => {
    await expect(
      recordTimelineNode(prisma, "coupon", "whatever", { kind: "note", type: "recorded" }),
    ).rejects.toThrow();
  });

  // ---------------------------------------------------------------------------
  // AC2 / AC5 — the order workflow is read, not migrated.
  // ---------------------------------------------------------------------------

  it("shows an order's existing OrderEvent rows through the adapter", async () => {
    const admin = await asAdmin(app);
    const order = await makeOrder("ORD-T2");
    // Written by the workflow, in its own table, exactly as before.
    await prisma.orderEvent.create({ data: { orderId: order.id, type: "paid" } });

    const res = await get(admin.cookie, `/admin/timeline/order/${order.id}`);

    expect(res.statusCode).toBe(200);
    const body = res.json() as { nodes: { source: string; type: string }[]; total: number };
    expect(body.total).toBe(1);
    expect(body.nodes[0]!.source).toBe("order_event");
    expect(body.nodes[0]!.type).toBe("paid");
  });

  it("merges declared nodes with borrowed ones, newest first", async () => {
    const admin = await asAdmin(app);
    const order = await makeOrder("ORD-T3");
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "paid", createdAt: new Date("2026-01-01T00:00:00Z") },
    });
    await prisma.timelineNode.create({
      data: {
        targetType: "order",
        targetId: order.id,
        kind: "fulfilment",
        type: "packed",
        actorId: "system",
        actorKind: "SYSTEM",
        occurredAt: new Date("2026-02-01T00:00:00Z"),
      },
    });

    const res = await get(admin.cookie, `/admin/timeline/order/${order.id}`);

    const body = res.json() as { nodes: { source: string; type: string }[]; total: number };
    expect(body.total).toBe(2);
    expect(body.nodes.map((n) => n.source)).toEqual(["node", "order_event"]);
  });

  it("counts both sources in its total, or a client paging by it stops early", async () => {
    const admin = await asAdmin(app);
    const order = await makeOrder("ORD-T4");
    for (let i = 0; i < 3; i += 1) {
      await prisma.orderEvent.create({ data: { orderId: order.id, type: `step_${i}` } });
      await prisma.timelineNode.create({
        data: {
          targetType: "order",
          targetId: order.id,
          kind: "note",
          type: "recorded",
          actorId: "system",
          actorKind: "SYSTEM",
        },
      });
    }

    const res = await get(admin.cookie, `/admin/timeline/order/${order.id}?pageSize=2`);

    const body = res.json() as { nodes: unknown[]; total: number; pageSize: number };
    expect(body.total).toBe(6);
    expect(body.nodes).toHaveLength(2);
  });

  // ---------------------------------------------------------------------------
  // AC4 — a node carries its actor.
  // ---------------------------------------------------------------------------

  it("records the system sentinel when nothing human is acting", async () => {
    const order = await makeOrder("ORD-T5");
    await recordTimelineNode(prisma, "order", order.id, { kind: "note", type: "recorded" });
    const node = await prisma.timelineNode.findFirst({});
    expect(node?.actorId).toBe("system");
    expect(node?.actorKind).toBe("SYSTEM");
  });

  it("records the acting operator when there is one", async () => {
    const order = await makeOrder("ORD-T6");
    await withRequestContext({ actor: { id: "adm_9", kind: "ADMIN" } }, () =>
      recordTimelineNode(prisma, "order", order.id, { kind: "note", type: "recorded" }),
    );
    const node = await prisma.timelineNode.findFirst({});
    expect(node?.actorId).toBe("adm_9");
    expect(node?.actorKind).toBe("ADMIN");
  });

  // ---------------------------------------------------------------------------
  // The gate, and the generalisation.
  // ---------------------------------------------------------------------------

  it("gates the read on the target's own capability", async () => {
    const editor = await asAdmin(app, ["content:manage"]);
    const order = await makeOrder("ORD-T7");
    const res = await get(editor.cookie, `/admin/timeline/order/${order.id}`);
    expectError(res, 403, "FORBIDDEN");
  });

  it("serves a non-order target with no timeline-specific code (AC7)", async () => {
    // The generalisation is the point: an entry needs a registry declaration
    // and nothing else. It has no adapter — nothing was recording these before.
    const admin = await asAdmin(app);
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A piece",
        slug: "a-piece",
        urlEncode: "abc123",
        data: {},
      },
    });
    await recordTimelineNode(prisma, "entry", entry.id, { kind: "review", type: "requested" });

    const res = await get(admin.cookie, `/admin/timeline/entry/${entry.id}`);

    expect(res.statusCode).toBe(200);
    const body = res.json() as { nodes: { label: string; confirmable: boolean }[] };
    expect(body.nodes[0]!.label).toBe("Review requested");
    // Declared not-confirmable, and the read shape says so rather than leaving
    // a client to infer it from a null date.
    expect(body.nodes[0]!.confirmable).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // T37.2b — confirmation.
  // ---------------------------------------------------------------------------

  describe("confirming a node", () => {
    async function confirmableNode() {
      const order = await makeOrder(`ORD-C-${Math.random().toString(36).slice(2, 8)}`);
      return prisma.timelineNode.create({
        data: {
          targetType: "order",
          targetId: order.id,
          kind: "fulfilment",
          type: "packed",
          actorId: "system",
          actorKind: "SYSTEM",
        },
      });
    }

    it("records who confirmed it and when (AC1)", async () => {
      const admin = await asAdmin(app);
      const node = await confirmableNode();

      const res = await confirm(admin.cookie, node.id);

      expect(res.statusCode).toBe(200);
      const stored = await prisma.timelineNode.findUnique({ where: { id: node.id } });
      expect(stored?.confirmedById).toBe(admin.id);
      expect(stored?.confirmedAt).not.toBeNull();
    });

    it("refuses a second confirmation rather than replacing the first (AC1)", async () => {
      const admin = await asAdmin(app);
      const node = await confirmableNode();
      await confirm(admin.cookie, node.id);

      const second = await confirm(admin.cookie, node.id);

      // Who attested is the fact being recorded; overwriting it would erase the
      // person who is answerable.
      expectError(second, 409, "CONFLICT");
    });

    it("refuses a kind that is not declared confirmable (AC2)", async () => {
      const admin = await asAdmin(app);
      const order = await makeOrder("ORD-C-NOPE");
      const node = await prisma.timelineNode.create({
        data: {
          targetType: "order",
          targetId: order.id,
          kind: "note",
          type: "recorded",
          actorId: "system",
          actorKind: "SYSTEM",
        },
      });

      expectError(await confirm(admin.cookie, node.id), 409, "CONFLICT");
    });

    it("refuses a caller without the target's rights (AC3)", async () => {
      const editor = await asAdmin(app, ["content:manage"]);
      const node = await confirmableNode();

      expectError(await confirm(editor.cookie, node.id), 403, "FORBIDDEN");
      const stored = await prisma.timelineNode.findUnique({ where: { id: node.id } });
      expect(stored?.confirmedAt).toBeNull();
    });

    it("audits the confirmation and tells the order's subject (AC4)", async () => {
      const admin = await asAdmin(app);
      const node = await confirmableNode();

      await confirm(admin.cookie, node.id);

      // Confirmation is a claim of responsibility, so it is as auditable as a
      // permission grant.
      const audit = await prisma.auditLog.findFirst({
        where: { action: "timeline_node.confirm", targetId: node.id },
      });
      expect(audit?.actorId).toBe(admin.id);

      // And the customer is told, in the language notification sends resolve at
      // send time rather than the operator's.
      expect(mockNotify.notify).toHaveBeenCalledWith(
        "timeline.node_confirmed",
        expect.objectContaining({ stepLabel: "Packed" }),
        expect.objectContaining({ dedupeKey: expect.stringContaining("timeline-confirm:") }),
      );
    });

    it("🔴 F-311: a confirmation in flight is not overwritten by the second one (the row is held)", async () => {
      const first = await asAdmin(app);
      const second = await asAdmin(app);
      const node = await confirmableNode();
      const heldAt = new Date("2026-01-01T00:00:00.000Z");

      // The first confirmation has written and not yet committed. The second
      // reads the node as it stands on disk — unconfirmed — and comes to write.
      let pending!: ReturnType<typeof confirm>;
      await prisma.$transaction(
        async (tx) => {
          await tx.timelineNode.update({
            where: { id: node.id },
            data: { confirmedAt: heldAt, confirmedById: first.id },
          });
          pending = confirm(second.cookie, node.id);
          void pending.then(() => undefined);
          await vi.waitFor(
            async () => {
              const waiting = await prisma.$queryRaw<{ n: number }[]>`
                SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`;
              expect(waiting[0]?.n, "the second confirmation never came to wait").toBe(1);
            },
            { timeout: 5000, interval: 20 },
          );
        },
        { timeout: 10_000 },
      );

      expectError(await pending, 409, "CONFLICT");
      const stored = await prisma.timelineNode.findUniqueOrThrow({ where: { id: node.id } });
      expect(stored.confirmedById, "the first name was overwritten").toBe(first.id);
      expect(stored.confirmedAt?.toISOString()).toBe(heldAt.toISOString());
      expect(
        await prisma.auditLog.count({
          where: { action: "timeline_node.confirm", targetId: node.id },
        }),
        "the refused one is not recorded as a confirmation",
      ).toBe(0);
    });

    it("🔴 F-592: a guest is told in the instance's default language, not in English", async () => {
      await prisma.setting.upsert({
        where: { key: "i18n_default_locale" },
        update: { value: "fa" },
        create: {
          key: "i18n_default_locale",
          label: "Default locale",
          group: "locales",
          type: "TEXT",
          value: "fa",
          isPublic: false,
        },
      });
      const { bustLocaleConfigCache } = await import("../../../src/lib/cache/locale-cache.js");
      await bustLocaleConfigCache();
      const admin = await asAdmin(app);
      const node = await confirmableNode();

      await confirm(admin.cookie, node.id);

      expect(mockNotify.notify).toHaveBeenCalledWith(
        "timeline.node_confirmed",
        expect.objectContaining({ stepLabel: "بسته‌بندی شد" }),
        expect.objectContaining({ locale: "fa" }),
      );
    });

    it("🔴 F-312: two steps of one kind on one order are two messages, because the key names the node", async () => {
      const admin = await asAdmin(app);
      const first = await confirmableNode();
      const second = await prisma.timelineNode.create({
        data: {
          targetType: "order",
          targetId: first.targetId,
          kind: "fulfilment",
          type: "packed",
          actorId: "system",
          actorKind: "SYSTEM",
        },
      });

      await confirm(admin.cookie, first.id);
      await confirm(admin.cookie, second.id);

      const keys = mockNotify.notify.mock.calls
        .filter(([event]) => event === "timeline.node_confirmed")
        .map(([, , options]) => (options as { dedupeKey: string }).dedupeKey);
      expect(keys).toHaveLength(2);
      expect(new Set(keys).size, "one key for two nodes would swallow the second message").toBe(2);
      expect(keys[0]).toContain(first.id);
      expect(keys[1]).toContain(second.id);
    });

    it("distinguishes an unconfirmed node from a non-confirmable one (AC5)", async () => {
      const admin = await asAdmin(app);
      const node = await confirmableNode();

      const res = await get(admin.cookie, `/admin/timeline/order/${node.targetId}`);

      const body = res.json() as { nodes: { confirmable: boolean; confirmedAt: string | null }[] };
      expect(body.nodes[0]).toMatchObject({ confirmable: true, confirmedAt: null });
    });
  });
});
