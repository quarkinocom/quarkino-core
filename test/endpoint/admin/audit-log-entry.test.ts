import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { collectStream } from "../../helpers/storage.js";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    const objectKey = key ?? `media/${objects.size}.bin`;
    objects.set(objectKey, body);
    return objectKey;
  },
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
    body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
    contentLength: objects.get(key)?.length,
  }),
  delete: async (key: string) => {
    objects.delete(key);
  },
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { runTransferJob } = await import("../../../src/lib/queue/workers/transfer-run.worker.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * `GET /admin/audit-logs/{id}` and the audit log's export (#1470 D15).
 *
 * The list's reach is the thing both must keep (#1113): the root organisation,
 * and a grant held across organisations, read every entry, and any other
 * operator reads the entries recorded in the organisation they act in. Another
 * organisation's entry is the 404 an unknown id is, and a file is no wider than
 * the screen.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
});

type Headers = Record<string, string | undefined>;
const GARBAGE = { cookie: "access_token=not-a-real-token" };
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const BASE = "/admin/audit-logs";
const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });

const entry = (over: Record<string, unknown> = {}) =>
  prisma.auditLog.create({
    data: {
      action: "user.deactivate",
      targetType: "user",
      targetId: "some-id",
      metadata: { reason: "x" },
      ...over,
    } as never,
  });

async function twoOrganizations() {
  const tag = Math.random().toString(36).slice(2, 8);
  const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
  const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
  return { a, b };
}

describe("GET /admin/audit-logs/{id} — one entry", () => {
  it("S1 answers the entry with its actor resolved, its organisation and the acting operator", async () => {
    const admin = await asAdmin(app);
    const visitor = await asAdmin(app);
    const row = await entry({ actorId: admin.id, impersonatorId: visitor.id, metadata: { n: 1 } });

    const res = await get({ cookie: admin.cookie }, `${BASE}/${row.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().log).toMatchObject({
      id: row.id,
      action: "user.deactivate",
      targetType: "user",
      targetId: "some-id",
      metadata: { n: 1 },
      organizationId: ROOT_ORGANIZATION_ID,
      impersonatorId: visitor.id,
      actorId: admin.id,
    });
    expect(res.json().log.actor).toMatchObject({ id: admin.id });
    // The list says the same thing about the same row.
    const listed = (await get({ cookie: admin.cookie }, `${BASE}/`)).json().logs as {
      id: string;
    }[];
    expect(listed.find((l) => l.id === row.id)).toMatchObject({
      impersonatorId: visitor.id,
      impersonator: { id: visitor.id },
    });
  });

  it("🔴 #349 an entry a service client wrote names the client, not an erased account", async () => {
    const admin = await asAdmin(app);
    const client = await prisma.serviceClient.create({
      data: { key: "warehouse", name: "Warehouse sync", scopes: [], createdById: admin.id },
    });
    const row = await entry({ actorId: client.id });
    const gone = await entry({ actorId: MISSING });
    const actorOf = async (id: string) =>
      (await get({ cookie: admin.cookie }, `${BASE}/${id}`)).json().log.actor;
    expect(await actorOf(row.id)).toEqual({
      id: client.id,
      displayName: "Warehouse sync",
      avatarUrl: null,
      deleted: false,
    });
    expect(await actorOf(gone.id)).toMatchObject({ deleted: true });
  });

  it("S2 an entry with no actor and no metadata answers null for both", async () => {
    const admin = await asAdmin(app);
    const row = await entry({ metadata: undefined });
    const { log } = (await get({ cookie: admin.cookie }, `${BASE}/${row.id}`)).json();
    expect(log).toMatchObject({ actorId: null, actor: null, metadata: null, impersonatorId: null });
  });

  it("S3 an id that names nothing is a 404 in the envelope", async () => {
    const admin = await asAdmin(app);
    const res = await get({ cookie: admin.cookie }, `${BASE}/${MISSING}`);
    expect(expectError(res, 404).key).toBe("audit.log_not_found");
  });

  it("S4 🔴 a tenant's operator reads its own entry, and another organisation's is the 404 of an unknown id", async () => {
    const { a, b } = await twoOrganizations();
    const ours = await entry({ organizationId: a.id, action: "a.own" });
    const theirs = await entry({ organizationId: b.id, action: "b.secret", targetId: "B-ORDER" });
    const tenant = await asOperatorIn(app, a, ["audit:read"]);

    expect((await get(tenant.headers, `${BASE}/${ours.id}`)).statusCode).toBe(200);
    const refused = await get(tenant.headers, `${BASE}/${theirs.id}`);
    expectError(refused, 404);
    expect(refused.body).not.toContain("B-ORDER");
    expect(refused.json()).toEqual((await get(tenant.headers, `${BASE}/${MISSING}`)).json());

    // The root reads everything, as the list does.
    const root = await asAdmin(app);
    expect((await get({ cookie: root.cookie }, `${BASE}/${theirs.id}`)).statusCode).toBe(200);
  });

  it("S5 is closed to the anonymous, to a bad token and to an operator without the audit log", async () => {
    const row = await entry();
    expectError(await get({}, `${BASE}/${row.id}`), 401);
    expectError(await get(GARBAGE, `${BASE}/${row.id}`), 401);
    const other = await asAdminWithCapability(app, ["media:manage"]);
    expectError(await get({ cookie: other.cookie }, `${BASE}/${row.id}`), 403);
  });
});

describe("GET /admin/audit-logs/ — what was done to one record (#222)", () => {
  it("🔴 targetId answers the entries about it, in the reader's reach", async () => {
    const { a, b } = await twoOrganizations();
    await entry({ organizationId: a.id, targetType: "order", targetId: "O-1" });
    await entry({ organizationId: b.id, targetType: "order", targetId: "O-1" });
    await entry({ organizationId: a.id, targetType: "setting", targetId: "O-1" });
    await entry({ organizationId: a.id, targetType: "order", targetId: "O-2" });
    const root = { cookie: (await asAdmin(app)).cookie };
    const tenant = (await asOperatorIn(app, a, ["audit:read"])).headers;
    const total = async (headers: Headers, query: string) =>
      (await get(headers, `${BASE}/?${query}`)).json().total as number;
    expect(await total(root, "targetId=O-1")).toBe(3);
    expect(await total(root, "targetId=O-1&targetType=order")).toBe(2);
    expect(await total(tenant, "targetId=O-1&targetType=order")).toBe(1);
  });
});

describe("GET /admin/audit-logs/actions — what the log is filtered by (#222)", () => {
  it("names the actions declared here and the kinds of record, sorted", async () => {
    const reader = await asAdminWithCapability(app, ["audit:read"]);
    const res = await get({ cookie: reader.cookie }, `${BASE}/actions`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { actions: string[]; targetTypes: string[] };
    expect(body.actions).toEqual(expect.arrayContaining(["user.deactivate", "user.absorbed"]));
    expect(body.actions).toEqual([...new Set(body.actions)].sort());
    expect(body.targetTypes).toEqual(expect.arrayContaining(["user", "claim"]));
  });

  it("is closed as the list is", async () => {
    expectError(await get({}, `${BASE}/actions`), 401);
    expectError(await get(GARBAGE, `${BASE}/actions`), 401);
    const other = await asAdminWithCapability(app, ["media:manage"]);
    expectError(await get({ cookie: other.cookie }, `${BASE}/actions`), 403);
  });
});

describe("POST /admin/exports/ — the audit log as a file (system.audit_logs)", () => {
  async function run(
    actor: { id: string; cookie?: string; headers?: Headers },
    payload: Record<string, unknown> = {},
  ) {
    const headers = actor.headers ?? { cookie: actor.cookie };
    const created = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers,
      payload: { definitionKey: "system.audit_logs", ...payload },
    });
    expect(created.statusCode, created.body.slice(0, 200)).toBe(202);
    await runTransferJob({ jobId: created.json().job.id });
    return prisma.transferJob.findUniqueOrThrow({ where: { id: created.json().job.id } });
  }

  it("S6 lists the exporter beside the others, naming the personal columns", async () => {
    const admin = await asAdmin(app);
    const res = await get({ cookie: admin.cookie }, "/admin/exports/");
    const item = res
      .json()
      .exporters.find((e: { key: string }) => e.key === "system.audit_logs") as {
      columns: { key: string; personal: boolean }[];
    };
    expect(item).toBeTruthy();
    expect(item.columns.filter((c) => c.personal).map((c) => c.key)).toEqual([
      "actorId",
      "impersonatorId",
      "metadata",
    ]);
  });

  it("S7 🔴 writes the entries of the acting organisation and no other's, and the root's every one", async () => {
    const { a, b } = await twoOrganizations();
    await entry({ organizationId: a.id });
    await entry({ organizationId: a.id });
    await entry({ organizationId: b.id });
    const tenant = await asOperatorIn(app, a, ["audit:read"]);

    const mine = { filters: { action: "user.deactivate" } };
    const narrow = await run(tenant, mine);
    expect(narrow.status).toBe("READY");
    expect(narrow.rowCount, "the acting organisation's entries, and only those").toBe(2);
    expect(await prisma.auditLog.count(), "the instance holds more than the file").toBeGreaterThan(
      2,
    );

    const root = await asAdmin(app);
    const wide = await run(root, { ...mine, reason: "audit review" });
    expect(wide.rowCount, "the root reads every organisation's entry").toBe(3);
  });

  it("S8 narrows by action, target type and date, and refuses a date it cannot read", async () => {
    const root = await asAdmin(app);
    await entry({ action: "a.one", targetType: "alpha" });
    await entry({ action: "a.two", targetType: "alpha" });
    await entry({ action: "b.one", targetType: "beta" });
    const base = await prisma.auditLog.count();

    const ask = (filters: Record<string, unknown>) =>
      run(root, { filters, reason: "audit review" });

    expect((await ask({ action: "a.two" })).rowCount).toBe(1);
    expect((await ask({ targetType: "alpha" })).rowCount).toBe(2);
    // 🔴 One record's history is that record's, as on the list.
    await entry({ action: "a.one", targetType: "alpha", targetId: "record-1" });
    await entry({ action: "a.two", targetType: "alpha", targetId: "record-2" });
    expect((await ask({ targetType: "alpha", targetId: "record-1" })).rowCount).toBe(1);
    expect((await ask({ targetType: "alpha", targetId: "record-3" })).rowCount).toBe(0);
    expect((await ask({ createdFrom: "2099-01-01" })).rowCount).toBe(0);
    expect((await ask({ createdTo: "2099-01-01" })).rowCount).toBeGreaterThanOrEqual(base);

    // The upper edge is outside the range, as the list has it.
    const newest = await prisma.auditLog.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
    const upTo = await ask({ createdTo: newest.createdAt.toISOString() });
    const at = await prisma.auditLog.count({ where: { createdAt: newest.createdAt } });
    expect(upTo.rowCount).toBe(
      await prisma.auditLog.count({ where: { createdAt: { lt: newest.createdAt } } }),
    );
    expect(at).toBeGreaterThanOrEqual(1);

    // A date that cannot be read is not dropped: the run fails and says so, and
    // no file is written that answers a different question than the one asked.
    await expect(ask({ createdFrom: "last tuesday" })).rejects.toThrow();
    await expect(ask({ createdFrom: "1 January 2026" })).rejects.toThrow();
    const failed = await prisma.transferJob.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
    expect(failed.status).toBe("FAILED");
    expect(failed.rowCount ?? 0).toBe(0);
  });

  it("S9 gives the personal columns only to a holder of users.personal.export, and refuses them to the rest by name", async () => {
    await entry();
    const plain = await asAdminWithCapability(app, ["audit:read"]);
    const job = await run(plain);
    expect(job.includesPersonal).toBe(false);
    expect(job.columnKeys).not.toContain("actorId");
    expect(job.columnKeys).not.toContain("metadata");
    expect(job.columnKeys).toContain("action");

    const refused = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: plain.cookie },
      payload: { definitionKey: "system.audit_logs", columns: ["action", "metadata"] },
    });
    expectError(refused, 403);

    const wide = await asAdminWithCapability(app, ["audit:read", "personal_data:export"]);
    const full = await run(wide, { reason: "audit review" });
    expect(full.includesPersonal).toBe(true);
    expect(full.columnKeys).toEqual(
      expect.arrayContaining(["actorId", "impersonatorId", "metadata"]),
    );
  });

  it("S10 is closed to an operator without the audit log", async () => {
    const other = await asAdminWithCapability(app, ["media:manage"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: other.cookie },
      payload: { definitionKey: "system.audit_logs" },
    });
    expect([403, 404]).toContain(res.statusCode);
    expect(await prisma.transferJob.count()).toBe(0);
  });
});
