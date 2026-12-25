import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdminWithCapability, asOperatorIn, asUser } = await import("../../helpers/actors.js");
const { transitionOrder } =
  await import("../../../src/services/order/workflow/transition.service.js");
const { appendOrderEvent } = await import("../../../src/repositories/order/order.repository.js");
const { resolveMessage } = await import("../../../src/i18n/message-catalog.js");
const { bustLocaleConfig } = await import("../../../src/services/i18n/locale-settings.js");
const { bustWorkflowCache } =
  await import("../../../src/services/order/workflow/workflow.service.js");

/**
 * An order event's text is made when it is read, in the reader's language
 * (#312), and an operator's note is kept apart and shown to operators only
 * (F-065).
 *
 * The admin order detail (`GET /admin/orders/{id}`) and the operator's timeline
 * (`GET /admin/timeline/order/{id}`) are the two reads that give the text; the
 * customer's order and tracker give no note at all. A row stored before #312
 * keeps its English sentence as it is.
 */

const SYSTEM = { kind: "system", reason: "test" } as const;
const NOTE = "Left the atelier; the courier was late again";

let app: FastifyInstance;
let cookie: string;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  bustWorkflowCache();
  for (const [key, value] of [
    ["i18n_active_locales", JSON.stringify(["en", "fa"])],
    ["i18n_default_locale", "en"],
  ] as const) {
    await prisma.setting.upsert({
      where: { key },
      update: { value },
      create: { key, group: "locales", label: key, type: "TEXT", value },
    });
  }
  await bustLocaleConfig();
  cookie = (await asAdminWithCapability(app, ["orders:manage"])).cookie;
});

async function paidOrder(userId?: string, organizationId?: string) {
  seq += 1;
  return prisma.order.create({
    data: {
      orderNumber: `EVT-${seq}`,
      email: "buyer@example.com",
      ...(userId ? { userId } : {}),
      ...(organizationId ? { organizationId } : {}),
      subtotalCents: 10000,
      totalCents: 10000,
      netCents: 8197,
      vatCents: 1803,
      stateKey: "paid",
      paymentStatus: "PAID",
    },
  });
}

const read = (url: string, language: string, as = cookie) =>
  app.inject({ method: "GET", url, headers: { cookie: as, "accept-language": language } });

interface EventBody {
  type: string;
  message: string | null;
  note?: string | null;
}

const eventsIn = async (id: string, language: string): Promise<EventBody[]> => {
  const res = await read(`/admin/orders/${id}`, language);
  expect(res.statusCode).toBe(200);
  return (res.json() as { order: { events: EventBody[] } }).order.events;
};

describe("GET /admin/orders/{id} — an order event's text, in the reader's language, and the note apart (#312)", () => {
  it("🔴 a move is named by its label in the reader's language, and the operator's note beside it", async () => {
    const order = await paidOrder();
    await transitionOrder(order.id, "handed_to_courier", SYSTEM, { note: NOTE });
    const stored = await prisma.orderEvent.findFirstOrThrow({ where: { orderId: order.id } });
    // Kept as a key, its values and the note: no sentence, no note in `message`.
    expect(stored).toMatchObject({
      message: null,
      messageKey: "order.event.transition",
      note: NOTE,
    });
    const params = stored.params as { label: string };

    const fa = await eventsIn(order.id, "fa");
    const en = await eventsIn(order.id, "en");

    expect(fa).toEqual([
      {
        type: "handed_to_courier",
        message: resolveMessage("order.event.transition", "fa", { params }),
        note: NOTE,
        createdAt: expect.any(String),
      },
    ]);
    expect(en[0]).toMatchObject({ message: `${params.label}.`, note: NOTE });
  });

  it("🔴 a system sentence is the catalogue's, in each reader's language", async () => {
    const order = await paidOrder();
    await appendOrderEvent(order.id, { type: "refund_due", messageKey: "order.event.refund_due" });

    const [fa] = await eventsIn(order.id, "fa");
    const [en] = await eventsIn(order.id, "en");

    expect(fa).toMatchObject({
      message: resolveMessage("order.event.refund_due", "fa"),
      note: null,
    });
    expect(en!.message).toBe("Money received by hand has to be given back.");
    expect(fa!.message).not.toBe(en!.message);
  });

  it("🔴 with no language asked, the operator's own panel language is the one", async () => {
    const operator = await asAdminWithCapability(app, ["orders:manage"]);
    await prisma.user.update({ where: { id: operator.id }, data: { panelLocale: "fa" } });
    const order = await paidOrder();
    await appendOrderEvent(order.id, { type: "refund_due", messageKey: "order.event.refund_due" });

    const res = await app.inject({
      method: "GET",
      url: `/admin/orders/${order.id}`,
      headers: { cookie: operator.cookie },
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { order: { events: EventBody[] } }).order.events[0]!.message).toBe(
      resolveMessage("order.event.refund_due", "fa"),
    );
  });

  it("a row stored before keeps its English sentence as it is, for every reader", async () => {
    const order = await paidOrder();
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "created", message: `Order placed (${order.orderNumber}).` },
    });

    const [fa] = await eventsIn(order.id, "fa");

    expect(fa).toMatchObject({ message: `Order placed (${order.orderNumber}).`, note: null });
  });

  it("the operator's timeline gives the text in the reader's language and the note", async () => {
    const order = await paidOrder();
    await transitionOrder(order.id, "handed_to_courier", SYSTEM, { note: NOTE });
    const stored = await prisma.orderEvent.findFirstOrThrow({ where: { orderId: order.id } });

    const res = await read(`/admin/timeline/order/${order.id}`, "fa");

    expect(res.statusCode).toBe(200);
    const nodes = (res.json() as { nodes: { source: string; payload: Record<string, unknown> }[] })
      .nodes;
    const node = nodes.find((n) => n.source === "order_event")!;
    expect(node.payload).toMatchObject({
      transition: "hand_to_courier",
      message: resolveMessage("order.event.transition", "fa", {
        params: stored.params as Record<string, string>,
      }),
      note: NOTE,
    });
  });

  it("🔒 an operator reads the notes on their own organisation's orders only", async () => {
    const a = await prisma.organization.create({ data: { key: `evt-a-${seq}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `evt-b-${seq}`, name: "B" } });
    const ours = await paidOrder(undefined, a.id);
    const theirs = await paidOrder(undefined, b.id);
    for (const order of [ours, theirs]) {
      await transitionOrder(order.id, "handed_to_courier", SYSTEM, { note: `${NOTE} ${order.id}` });
    }
    const operator = await asOperatorIn(app, a, ["orders:manage"]);
    const asOperator = (url: string) =>
      app.inject({ method: "GET", url, headers: operator.headers });

    for (const url of [`/admin/orders/${theirs.id}`, `/admin/timeline/order/${theirs.id}`]) {
      const res = await asOperator(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain(NOTE);
    }
    // The control: their own order's note is there, so the 404 is the scope.
    const mine = await asOperator(`/admin/orders/${ours.id}`);
    expect(mine.statusCode).toBe(200);
    expect((mine.json() as { order: { events: EventBody[] } }).order.events[0]!.note).toBe(
      `${NOTE} ${ours.id}`,
    );
  });

  it("🔒 the customer's own order and tracker carry no note (F-065)", async () => {
    const customer = await asUser(app);
    const order = await paidOrder(customer.id);
    await transitionOrder(order.id, "handed_to_courier", SYSTEM, { note: NOTE });

    for (const url of [`/me/orders/${order.id}`, `/me/orders/${order.id}/tracker`]) {
      const res = await read(url, "fa", customer.cookie);
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toContain(NOTE);
    }
  });
});
