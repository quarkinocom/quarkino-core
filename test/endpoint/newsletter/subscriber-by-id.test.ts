import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

/**
 * GET /admin/newsletter/subscribers/{id} (#20, 1470 D7): one subscriber, in the
 * shape of its list row, under the list's permission and the list's reach. The
 * list is the instance's (one list, sent by the operator), so the read is too.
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

const get = (url: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url, headers });

describe("GET /admin/newsletter/subscribers/{id}", () => {
  it("🔴 returns the row exactly as the list gives it, and no token hash", async () => {
    const admin = await asAdmin(app);
    const row = await prisma.newsletterSubscriber.create({
      data: {
        email: "reader@example.test",
        consentStatus: "SUBSCRIBED",
        confirmationToken: "hash-a",
        unsubscribeToken: "hash-b",
      },
    });
    const one = await get(`/admin/newsletter/subscribers/${row.id}`, { cookie: admin.cookie });
    expect(one.statusCode, one.body).toBe(200);
    const list = await get("/admin/newsletter/subscribers", { cookie: admin.cookie });
    expect(one.json()).toEqual(list.json().subscribers[0]);
    expect(one.body).not.toMatch(/hash-a|hash-b|[Tt]oken/);
  });

  it("🔴 an unknown id is a 404; the anonymous 401; a customer and a role without the list 403", async () => {
    const admin = await asAdmin(app);
    expectError(await get("/admin/newsletter/subscribers/nope", { cookie: admin.cookie }), 404);
    const row = await prisma.newsletterSubscriber.create({ data: { email: "a@example.test" } });
    const url = `/admin/newsletter/subscribers/${row.id}`;
    expectError(await get(url), 401);
    expectError(await get(url, { cookie: (await asUser(app)).cookie }), 403);
    const other = await asAdminWithCapability(app, ["media:read"]);
    expectError(await get(url, { cookie: other.cookie }), 403);
  });

  it("🔴 reaches exactly who the list reaches: a company's operator sees the same answer in both", async () => {
    const row = await prisma.newsletterSubscriber.create({ data: { email: "b@example.test" } });
    const org = await prisma.organization.create({ data: { key: "org-n", name: "N" } });
    const outsider = await asOperatorIn(app, org, ["newsletter:view"]);
    const list = await get("/admin/newsletter/subscribers", outsider.headers);
    const one = await get(`/admin/newsletter/subscribers/${row.id}`, outsider.headers);
    expect(one.statusCode, "the read and the list disagree on who may look").toBe(list.statusCode);
    if (list.statusCode === 200) {
      expect(list.json().subscribers.map((s: { id: string }) => s.id)).toContain(row.id);
    } else {
      expect(one.json().error.code).toBe(list.json().error.code);
    }
  });
});
