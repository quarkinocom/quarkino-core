import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { createPlan, createPlanCategory } =
  await import("../../../src/services/membership/plan.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * `GET /admin/memberships/` — every customer's memberships in one list (#1470 D8).
 *
 * A subscription has no organisation of its own: it belongs to its plan's. So
 * the scenarios that matter are the two ways a plan of another organisation
 * could reach this list, and that the filters narrow the rows and the count
 * together.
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

type Headers = Record<string, string | undefined>;
const GARBAGE = { cookie: "access_token=not-a-real-token" };
const BASE = "/admin/memberships/";
const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const day = 86_400_000;
let seq = 0;

async function plan(organizationId: string, key: string) {
  const owner = { id: "setup", organizationId, orgScope: "own_org" as const };
  const category = (await createPlanCategory(owner, { key: `tier-${key}`, name: "Tier" })).category
    .id;
  const made = await createPlan(owner, {
    key,
    name: key.toUpperCase(),
    categoryId: category,
    volumeType: "TIME",
    termUnit: "DAY",
    termCount: 30,
    visibility: "INVITE_ONLY",
    entitlements: ["content.read"],
  });
  return { planId: made.plan.id, categoryId: category };
}

async function member(
  p: { planId: string; categoryId: string },
  over: Record<string, unknown> = {},
) {
  seq += 1;
  const user = await prisma.user.create({ data: { email: `m${seq}-${Date.now()}@example.test` } });
  const row = await prisma.subscription.create({
    data: {
      userId: user.id,
      planId: p.planId,
      planCategoryId: p.categoryId,
      status: "ACTIVE",
      startsAt: new Date(Date.now() - 10 * day),
      endsAt: new Date(Date.now() + 20 * day),
      source: "PURCHASED",
      ...over,
    } as never,
  });
  return { user, row };
}

const operator = async (): Promise<Headers> => ({
  cookie: (await asAdminWithCapability(app, ["subscriptions:manage"])).cookie,
});
const ids = (res: { json: () => { subscriptions: { id: string }[] } }) =>
  res.json().subscriptions.map((m) => m.id);

describe("GET /admin/memberships/ — who holds what", () => {
  it("S1 lists every customer's memberships newest first, each naming the customer and the plan", async () => {
    const H = await operator();
    const gold = await plan(ROOT_ORGANIZATION_ID, "gold");
    const a = await member(gold, { createdAt: new Date(Date.now() - 5 * day) });
    const b = await member(gold, { source: "GRANTED", grantReason: "partner" });

    const res = await get(H, BASE);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(ids(res)).toEqual([b.row.id, a.row.id]);
    expect(res.json().subscriptions[0]).toMatchObject({
      userId: b.user.id,
      planKey: "gold",
      planName: "GOLD",
      status: "ACTIVE",
      source: "GRANTED",
      inGrace: false,
      entitlements: ["content.read"],
    });
    expect(res.json()).toMatchObject({ total: 2, page: 1 });
    expectNoPii(res.json());
    expect(res.body).not.toContain("grantReason");
    expect(res.body).not.toContain("example.test");
  });

  it("S2 filters by plan, status, source and customer, each with the filtered total", async () => {
    const H = await operator();
    const gold = await plan(ROOT_ORGANIZATION_ID, "gold");
    const silver = await plan(ROOT_ORGANIZATION_ID, "silver");
    const g1 = await member(gold);
    const g2 = await member(gold, { status: "CANCELLED", cancelledAt: new Date() });
    const s1 = await member(silver, { source: "GRANTED", grantReason: "partner" });

    expect(ids(await get(H, `${BASE}?planId=${silver.planId}`))).toEqual([s1.row.id]);
    const cancelled = await get(H, `${BASE}?status=CANCELLED`);
    expect(ids(cancelled)).toEqual([g2.row.id]);
    expect(cancelled.json().total).toBe(1);
    expect(ids(await get(H, `${BASE}?source=GRANTED`))).toEqual([s1.row.id]);
    expect(ids(await get(H, `${BASE}?userId=${g1.user.id}`))).toEqual([g1.row.id]);
    expect(ids(await get(H, `${BASE}?planId=${gold.planId}&status=ACTIVE`))).toEqual([g1.row.id]);
  });

  it("S3 expiringBefore selects those that end earlier, never one with no end, and composes with status", async () => {
    const H = await operator();
    const p = await plan(ROOT_ORGANIZATION_ID, "gold");
    const soon = await member(p, { endsAt: new Date(Date.now() + 3 * day) });
    const later = await member(p, { endsAt: new Date(Date.now() + 40 * day) });
    const forever = await member(p, { endsAt: null });
    const lapsed = await member(p, { endsAt: new Date(Date.now() - 2 * day), status: "EXPIRED" });
    const cutoff = encodeURIComponent(new Date(Date.now() + 10 * day).toISOString());

    expect(ids(await get(H, `${BASE}?expiringBefore=${cutoff}`)).sort()).toEqual(
      [soon.row.id, lapsed.row.id].sort(),
    );
    expect(ids(await get(H, `${BASE}?expiringBefore=${cutoff}&status=ACTIVE`))).toEqual([
      soon.row.id,
    ]);
    const all = await get(H, BASE);
    expect(ids(all)).toEqual(expect.arrayContaining([later.row.id, forever.row.id]));
    expectValidationError(await get(H, `${BASE}?expiringBefore=next-week`), "expiringBefore");
  });

  it("S4 pages, sorts by the declared contract, bounds by date and answers an empty set with a 200", async () => {
    const H = await operator();
    expect((await get(H, BASE)).json()).toMatchObject({ subscriptions: [], total: 0 });
    const p = await plan(ROOT_ORGANIZATION_ID, "gold");
    const early = await member(p, { endsAt: new Date(Date.now() + 5 * day) });
    const mid = await member(p, { endsAt: new Date(Date.now() + 15 * day) });
    const last = await member(p, { endsAt: new Date(Date.now() + 25 * day) });

    expect(ids(await get(H, `${BASE}?sort=endsAt`))).toEqual([
      early.row.id,
      mid.row.id,
      last.row.id,
    ]);
    expect(ids(await get(H, `${BASE}?sort=-endsAt`))).toEqual([
      last.row.id,
      mid.row.id,
      early.row.id,
    ]);
    const page2 = await get(H, `${BASE}?page=2&pageSize=2&sort=endsAt`);
    expect(ids(page2)).toEqual([last.row.id]);
    expect(page2.json().total).toBe(3);
    const today = new Date().toISOString().slice(0, 10);
    expect((await get(H, `${BASE}?createdFrom=${today}`)).json().total).toBe(3);
    expect((await get(H, `${BASE}?createdFrom=2099-01-01`)).json().total).toBe(0);
    expectValidationError(await get(H, `${BASE}?sort=userId`), "sort");
    expectValidationError(await get(H, `${BASE}?status=GONE`), "status");
    expectValidationError(await get(H, `${BASE}?pageSize=500`), "pageSize");
  });

  it("S5 🔴 lists the acting organisation's plans' memberships only, and a plan id of another organisation matches nothing", async () => {
    const tag = Math.random().toString(36).slice(2, 8);
    const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
    const ours = await plan(a.id, "ours");
    const theirs = await plan(b.id, "theirs");
    const mine = await member(ours);
    await member(theirs);
    const tenant = await asOperatorIn(app, a, ["subscriptions:manage"]);

    const res = await get(tenant.headers, BASE);
    expect(ids(res)).toEqual([mine.row.id]);
    expect(res.json().total).toBe(1);
    const probe = await get(tenant.headers, `${BASE}?planId=${theirs.planId}`);
    expect(probe.json()).toMatchObject({ subscriptions: [], total: 0 });
    expect(await prisma.subscription.count()).toBe(2);
  });

  it("S6 is closed to the anonymous, to a bad token and to an operator without memberships", async () => {
    expectError(await get({}, BASE), 401);
    expectError(await get(GARBAGE, BASE), 401);
    const other = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await get({ cookie: other.cookie }, BASE), 403);
  });
});
