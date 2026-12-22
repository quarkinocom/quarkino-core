import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

/** Round 2 of the lead inbox (#15): F-448, F-449, F-450. */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  notifyMock.notify.mockResolvedValue(undefined);
});

const ROOT = "org_root";
let n = 0;

async function seedForm(slug: string, organizationId = ROOT) {
  const form = await prisma.form.create({
    data: { slug, title: "Apply", status: "PUBLISHED", organizationId },
  });
  return form;
}
async function seedSubmission(formId: string, organizationId = ROOT, extra = {}) {
  n += 1;
  return prisma.formSubmission.create({
    data: {
      formId,
      organizationId,
      contactEmail: `jane-${n}@example.test`,
      contactName: "Jane",
      valuesJson: [],
      ...extra,
    },
  });
}
const get = (url: string, cookie: string) =>
  app.inject({ method: "GET", url, headers: { cookie } });

describe("GET /admin/submissions/ — F-450: filtering by sender needs no supervision", () => {
  it("🔴 F-450: an operator who may read every lead lists one customer's leads", async () => {
    const operator = await asAdminWithCapability(app, ["submissions:manage"]);
    const customer = await prisma.user.create({ data: { email: "cust@x.com" } });
    const other = await prisma.user.create({ data: { email: "oth@x.com" } });
    const form = await seedForm("apply");
    const mine = await seedSubmission(form.id, ROOT, { userId: customer.id });
    await seedSubmission(form.id, ROOT, { userId: other.id });

    const res = await get(`/admin/submissions?ownerId=${customer.id}`, operator.cookie);
    expect([res.statusCode, res.body.slice(0, 200)]).toEqual([200, res.body.slice(0, 200)]);
    expect(res.json().submissions.map((s: { id: string }) => s.id)).toEqual([mine.id]);
  });
});

describe("GET /admin/submissions/ — F-449: a foreign or unknown form slug is a 404", () => {
  it("🔴 F-449: another organisation's form slug answers 404, not an empty page", async () => {
    const operator = await asAdminWithCapability(app, ["submissions:manage"]);
    const org = await prisma.organization.create({ data: { key: "other-org", name: "B" } });
    await seedForm("theirs", org.id);
    expectError(await get("/admin/submissions?formSlug=theirs", operator.cookie), 404);
    expectError(await get("/admin/submissions?formSlug=nobody", operator.cookie), 404);
  });

  it("a form of the caller's own organisation with no leads is an empty page", async () => {
    const operator = await asAdminWithCapability(app, ["submissions:manage"]);
    await seedForm("mine");
    const res = await get("/admin/submissions?formSlug=mine", operator.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ submissions: [], total: 0 });
  });
});
