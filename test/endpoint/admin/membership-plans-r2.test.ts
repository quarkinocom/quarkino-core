import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { ENTITLEMENTS } = await import("../../../src/services/membership/entitlement-registry.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/** F-523: a plan edit's audit row says what changed, from and to. */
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

describe("PATCH /admin/membership-plans/{id} — F-523: the audit row records each changed field", () => {
  it("🔴 names the term, the name and the benefits that changed, from and to, and not the ones that did not", async () => {
    const operator = await asAdmin(app, ["settings:manage"]);
    const category = await prisma.membershipPlanCategory.create({
      data: { organizationId: ROOT_ORGANIZATION_ID, key: "cat", name: "Category" },
    });
    const plan = await prisma.membershipPlan.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        key: "gold",
        name: "Gold",
        categoryId: category.id,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        entitlements: [],
      },
    });
    const entitlement = Object.values(ENTITLEMENTS)[0]!.key;

    const res = await app.inject({
      method: "PATCH",
      url: `/admin/membership-plans/${plan.id}`,
      headers: { cookie: operator.cookie },
      payload: { name: "Gold plus", termCount: 24, entitlements: [entitlement] },
    });
    expect([res.statusCode, res.body.slice(0, 200)]).toEqual([200, res.body.slice(0, 200)]);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "membership_plan.update", targetId: plan.id },
    });
    expect(audit.metadata).toEqual({
      key: "gold",
      changes: {
        name: { from: "Gold", to: "Gold plus" },
        termCount: { from: 12, to: 24 },
        entitlements: { from: [], to: [entitlement] },
      },
    });
  });
});
