import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";

/**
 * `users:set_customer_group`, commerce's action on the users list (M29 T29.10,
 * M72 T72.2). It lives in commerce's own file since M76 T76.2, so the kernel's
 * user actions no longer import commerce; these are its first tests.
 *
 * The engine itself (capabilities, caps, dry runs, the audit row) is
 * `admin-bulk.test.ts`'s. This file holds what the action does, and that an
 * instance without commerce has no such action.
 */

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

interface BulkResult {
  processed: number;
  succeeded: number;
  failed: number;
  results: { id: string; ok: boolean; error?: string }[];
}

async function superAdmin(app: FastifyInstance): Promise<string> {
  const user = await prisma.user.create({
    data: { email: `sa-${Math.random().toString(36).slice(2)}@x.co`, role: "ADMIN" },
  });
  await giveSystemRole(user.id, "super_admin");
  return `access_token=${app.jwt.sign({ userId: user.id })}`;
}

async function customers(n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const user = await prisma.user.create({
      data: { email: `c${i}-${Math.random().toString(36).slice(2)}@x.co` },
    });
    ids.push(user.id);
  }
  return ids;
}

const bulk = (app: FastifyInstance, cookie: string, body: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/admin/bulk/users", headers: { cookie }, payload: body });

const membersOf = async (groupId: string) =>
  (await prisma.userCustomerGroup.findMany({ where: { groupId }, orderBy: { userId: "asc" } })).map(
    (row) => row.userId,
  );

describe("users:set_customer_group (M29 T29.10)", () => {
  let app: FastifyInstance;
  let groupId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    groupId = (await prisma.customerGroup.create({ data: { key: "wholesale", name: "Wholesale" } }))
      .id;
  });

  it("200 — puts every selected customer in the group, and the rows say so", async () => {
    const cookie = await superAdmin(app);
    const ids = await customers(2);

    const res = await bulk(app, cookie, {
      action: "set_customer_group",
      ids,
      params: { groupKey: "wholesale" },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<BulkResult>();
    expect(body).toMatchObject({ processed: 2, succeeded: 2, failed: 0 });
    expect(await membersOf(groupId)).toEqual([...ids].sort());
  });

  it("200 — `member: false` takes them out again, and leaves the others in", async () => {
    const cookie = await superAdmin(app);
    const [leaving, staying] = await customers(2);
    await prisma.userCustomerGroup.createMany({
      data: [
        { userId: leaving!, groupId },
        { userId: staying!, groupId },
      ],
    });

    const res = await bulk(app, cookie, {
      action: "set_customer_group",
      ids: [leaving],
      params: { groupKey: "wholesale", member: false },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json<BulkResult>()).toMatchObject({ succeeded: 1, failed: 0 });
    expect(await membersOf(groupId)).toEqual([staying]);
  });

  it("422 — no group named, and nothing is written", async () => {
    const cookie = await superAdmin(app);
    const ids = await customers(1);

    const res = await bulk(app, cookie, { action: "set_customer_group", ids, params: {} });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("VALIDATION_FAILED");
    expect(Object.keys(res.json().error.details.fields)).toEqual(["groupKey"]);
    expect(await prisma.userCustomerGroup.count()).toBe(0);
  });

  it("200 — a group that does not exist fails each record, and adds nobody", async () => {
    const cookie = await superAdmin(app);
    const ids = await customers(2);

    const res = await bulk(app, cookie, {
      action: "set_customer_group",
      ids,
      params: { groupKey: "no-such-group" },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json<BulkResult>();
    expect(body).toMatchObject({ processed: 2, succeeded: 0, failed: 2 });
    expect(body.results.every((result) => !result.ok)).toBe(true);
    expect(await prisma.userCustomerGroup.count()).toBe(0);
  });

  it("is listed among the users' actions, after the kernel's own", async () => {
    const cookie = await superAdmin(app);

    const res = await app.inject({
      method: "GET",
      url: "/admin/bulk/users/actions",
      headers: { cookie },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().actions.map((action: { action: string }) => action.action)).toEqual([
      "deactivate",
      "reactivate",
      "delete",
      "apply_label",
      "remove_label",
      "set_customer_group",
    ]);
  });
});

describe("users:set_customer_group without commerce", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: ["content", "engagement"] });
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
  });

  it("is not an action here: 400, as any action the instance does not have", async () => {
    const cookie = await superAdmin(app);
    const ids = await customers(1);

    const listed = await app.inject({
      method: "GET",
      url: "/admin/bulk/users/actions",
      headers: { cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().actions.map((action: { action: string }) => action.action)).toEqual([
      "deactivate",
      "reactivate",
      "delete",
      "apply_label",
      "remove_label",
    ]);

    const res = await bulk(app, cookie, {
      action: "set_customer_group",
      ids,
      params: { groupKey: "wholesale" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("BAD_REQUEST");
    expect(await prisma.userCustomerGroup.count()).toBe(0);
  });
});
