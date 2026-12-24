import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * The notification events by name in the reader's language (#20 D14, D-012 G;
 * backlog 1474). Descriptions stay as written.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");
const { syncNotificationEvents } =
  await import("../../../src/services/notifications/events/sync.js");

const ROOT = "/admin/notifications/events";
const PERSIAN = /[\u0600-\u06FF]/;

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await resetDatabase();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  await syncNotificationEvents(prisma);
  cookie = (
    await asAdminWithCapability(app, ["notifications:manage"] as never, {
      emailVerifiedAt: new Date(),
    })
  ).cookie;
});

const get = (url: string, locale: string) =>
  app.inject({ method: "GET", url, headers: { cookie, "accept-language": locale } });

interface Event {
  key: string;
  label: string;
  labelKey: string | null;
}
const eventsOf = (body: { groups: { events: Event[] }[] }) => body.groups.flatMap((g) => g.events);

describe("GET /admin/notifications/events/ — the events by name in the reader's language", () => {
  it("🔴 L1 — GET the list: every event is named in Persian in fa and in English in en, with its key", async () => {
    const fa = await get(`${ROOT}?pageSize=100`, "fa");
    expect(fa.statusCode).toBe(200);
    const events = eventsOf(fa.json());
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.labelKey, event.key).not.toBeNull();
      expect(event.label, event.key).toMatch(PERSIAN);
    }
    const en = eventsOf((await get(`${ROOT}?pageSize=100`, "en")).json());
    expect(en.find((e) => e.key === "order.shipped")).toMatchObject({
      label: "Order shipped",
      labelKey: "commerce_event.order.shipped.label",
    });
  });

  it("🔴 L1 — GET one, and the PATCH echo, answer the same language", async () => {
    const one = await get(`${ROOT}/order.shipped`, "fa");
    expect(one.json()).toMatchObject({
      label: "سفارش ارسال شد",
      labelKey: "commerce_event.order.shipped.label",
    });
    const patched = await app.inject({
      method: "PATCH",
      url: `${ROOT}/order.shipped`,
      headers: { cookie, "accept-language": "fa" },
      payload: { smsForm: "text" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ label: "سفارش ارسال شد" });
    // The row keeps the code's English word.
    const row = await prisma.notificationEvent.findUniqueOrThrow({
      where: { key: "order.shipped" },
    });
    expect(row.label).toBe("Order shipped");
  });

  it("a row whose word is not the code's (before the next sync) answers it as stored, with no key", async () => {
    await prisma.notificationEvent.update({
      where: { key: "order.shipped" },
      data: { label: "Sent on its way" },
    });
    expect((await get(`${ROOT}/order.shipped`, "fa")).json()).toMatchObject({
      label: "Sent on its way",
      labelKey: null,
    });
  });

  it("a row whose event is no longer declared answers its stored label, with no key", async () => {
    await prisma.notificationEvent.create({
      data: { key: "retired.event", label: "Retired event", audienceUser: true },
    });
    const events = eventsOf((await get(`${ROOT}?pageSize=100`, "fa")).json());
    expect(events.find((e) => e.key === "retired.event")).toMatchObject({
      label: "Retired event",
      labelKey: null,
    });
  });
});
