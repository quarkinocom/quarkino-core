import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * Exporting a report through M42's engine, end to end (M43 T43.3d).
 *
 * The report below exists only in this file. It is registered against the LIVE
 * registry and exported through the SAME endpoints, the same job row, the same
 * file builder, the same signed link and the same audit entries as every other
 * export — with no per-report export code anywhere, which is AC1 stated as a
 * test rather than as a claim in a document.
 *
 * The interesting assertions are all about SILENT failure: a file carrying a
 * column the requester may not have, a link that works for the wrong operator,
 * a schedule-shaped run that keeps delivering after its creator lost access,
 * and an export that quietly re-runs an aggregate the cache already held.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const objects = new Map<string, Buffer>();
const storage = {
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

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { defineReport } = await import("../../src/services/reports/define.js");
const { addTestReports, removeTestReports } =
  await import("../../src/services/reports/registry.js");
const { runReportExport } = await import("../../src/services/reports/report-export.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;

/** How many times the definition's own `run` was called. */
const runs = { count: 0 };

/**
 * A report that exists only in this file.
 *
 * `email` is sourced from `User.email`, which `personal-data.ts` classifies as
 * a person's — so the personal gate is exercised against a column the MAP says
 * is personal rather than one this test asserted to be. Its unlocking
 * permission is the three-segment `users.personal.export`, which no wildcard on
 * `users` can cover (D42.4).
 */
const THINGS = defineReport({
  key: "test.export_things",
  label: "Export things",
  category: "people",
  permission: "users.report",
  personalColumnPermission: "users.personal.export",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: { limit: { type: "integer", minimum: 1, maximum: 100, default: 3 } },
  },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: {
    kind: "scoped",
    permission: "users.report",
    ownerNote: "a synthetic aggregate has no operator-owner column.",
  },
  columns: [
    { key: "rank", label: "Rank", type: "integer" },
    { key: "total", label: "Total", type: "integer" },
    {
      key: "email",
      label: "Email",
      type: "text",
      personal: true,
      source: { model: "User", column: "email" },
    },
  ],
  run: (ctx) => {
    runs.count += 1;
    const limit = (ctx.filters.limit as number | undefined) ?? 3;
    return Promise.resolve({
      rows: Array.from({ length: limit }, (_, index) => ({
        rank: index + 1,
        total: (index + 1) * 100,
        email: `person-${index}@example.test`,
      })),
      meta: { note: "synthetic" },
    });
  },
});

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  addTestReports([THINGS]);
});

afterAll(async () => {
  removeTestReports([THINGS.key]);
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  runs.count = 0;
  // The cache is Redis and outlives a database reset, so the epoch is bumped
  // between tests — otherwise the second test's export would be served an
  // answer the first test's run cached, and the run counter would prove
  // nothing.
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
});

afterEach(() => {
  vi.clearAllMocks();
});

let roleSequence = 0;

/**
 * An admin holding EXACTLY these capabilities.
 *
 * `asAdmin` would be wrong here for D42.4's reason: the least-privileged system
 * role granting `users:manage` also holds `personal_data:export`, so every
 * "without the personal permission" assertion would be made by an operator who
 * has it and would pass while asserting nothing.
 */
async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m43_export_role_${process.pid}_${roleSequence}`;
  const role = await prisma.role.create({
    data: {
      key,
      name: key,
      level: 50,
      sortOrder: 500,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `${key}@actors.test`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  await invalidateUser(user.id);
  return {
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
    id: user.id,
    roleId: role.id,
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

/** The grants this operator holds NOW — what the worker re-resolves. */
async function actorNow(id: string) {
  await invalidateUser(id);
  return { id, organizationId: ROOT_ORGANIZATION_ID, grants: await resolvePermissions(id) };
}

function ask(cookie: string, body: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: `/admin/reports/${THINGS.key}/export`,
    headers: { cookie },
    payload: body,
  });
}

async function fileOf(jobId: string): Promise<string> {
  const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
  return (objects.get(job.objectKey!) ?? Buffer.alloc(0)).toString("utf8").replace(/^\uFEFF/, "");
}

describe("any registered report exports through M42, with no per-report code (AC1)", () => {
  it("queues a job whose definition key names the report, and builds the file", async () => {
    const who = await operator(["users:manage"]);
    const res = await ask(who.cookie, { format: "csv" });

    expect(res.statusCode).toBe(202);
    const jobId = res.json().job.id as string;
    const queued = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(queued.definitionKey).toBe(`report:${THINGS.key}`);
    expect(queued.status).toBe("QUEUED");

    const result = await runReportExport(jobId, who.actor);
    expect(result.status).toBe("READY");
    expect(result.rowCount).toBe(3);

    const csv = await fileOf(jobId);
    // The declared columns, as labels, and the rows the report produced.
    expect(csv.split("\r\n")[0]).toBe("Rank,Total");
    expect(csv).toContain("1,100");
  });

  it("writes an xlsx from the same declaration, with no second code path", async () => {
    const who = await operator(["users:manage"]);
    const res = await ask(who.cookie, { format: "xlsx" });
    const jobId = res.json().job.id as string;
    await runReportExport(jobId, who.actor);

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.status).toBe("READY");
    expect(job.fileName).toMatch(/^test-export-things-\d{4}-\d{2}-\d{2}\.xlsx$/);
    // A real zip container, not a CSV with the wrong extension.
    expect(objects.get(job.objectKey!)!.subarray(0, 2).toString("latin1")).toBe("PK");
  });

  it("refuses an operator who may not run the report at all, before a job row exists", async () => {
    const who = await operator(["media:manage"]);
    const res = await ask(who.cookie);

    // 🔴 404 rather than 403 (#998): the export request is a run by another
    // name, and it must not confirm a key the report catalogue withheld.
    expect(res.statusCode).toBe(404);
    expect(await prisma.transferJob.count()).toBe(0);

    // The premise: the same request from a permitted operator creates a job, so
    // the refusal above is the permission gate and not a missing route.
    const allowed = await operator(["users:manage"]);
    expect((await ask(allowed.cookie)).statusCode).toBe(202);
    expect(await prisma.transferJob.count()).toBe(1);
  });

  it("refuses a filter the report does not declare, rather than ignoring it", async () => {
    const who = await operator(["users:manage"]);
    const res = await ask(who.cookie, { filters: { nonsense: 1 } });

    expect(res.statusCode).toBe(400);
    expect(await prisma.transferJob.count()).toBe(0);
  });
});

describe("M42's scope, audit and signed-link behaviour all apply (AC3)", () => {
  it("stores the collection token hashed and binds the link to its requester", async () => {
    const mine = await operator(["users:manage"]);
    const theirs = await operator(["users:manage"]);
    const res = await ask(mine.cookie);
    const jobId = res.json().job.id as string;
    const { token } = await runReportExport(jobId, mine.actor);

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    // The raw token is returned once and never stored.
    expect(job.tokenHash).toHaveLength(64);
    expect(job.tokenHash).not.toBe(token);
    expect(job.expiresAt).not.toBeNull();

    const collected = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${token}`,
      headers: { cookie: mine.cookie },
    });
    expect(collected.statusCode).toBe(200);

    // The same link, forwarded. A signed URL that only checked the signature
    // would work for whoever received it.
    const forwarded = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${token}`,
      headers: { cookie: theirs.cookie },
    });
    expect(forwarded.statusCode).toBe(403);
  });

  it("shows up in the requester's own job list, polled like every other export", async () => {
    const who = await operator(["users:manage"]);
    const jobId = (await ask(who.cookie)).json().job.id as string;
    await runReportExport(jobId, who.actor);

    const listed = await app.inject({
      method: "GET",
      url: "/admin/exports/jobs",
      headers: { cookie: who.cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().jobs.map((j: { id: string }) => j.id)).toContain(jobId);
  });

  it("audits the request and the completion with counts and flags, never a value", async () => {
    const who = await operator(["users:manage"]);
    const jobId = (await ask(who.cookie)).json().job.id as string;
    await runReportExport(jobId, who.actor);

    const audits = await prisma.auditLog.findMany({ where: { targetId: jobId } });
    expect(audits.map((a) => a.action).sort()).toEqual([
      "transfer.completed",
      "transfer.requested",
    ]);
    // The row count is the fact worth recording; the rows themselves are not.
    const done = audits.find((a) => a.action === "transfer.completed")!;
    expect(done.metadata).toMatchObject({ rowCount: 3 });
    expect(JSON.stringify(audits)).not.toContain("person-0@example.test");
  });
});

describe("the personal columns are gated exactly as every other export is (D42.4)", () => {
  it("omitting columns yields the impersonal set for an operator without the right", async () => {
    const who = await operator(["users:manage"]);
    const jobId = (await ask(who.cookie)).json().job.id as string;
    await runReportExport(jobId, who.actor);

    const csv = await fileOf(jobId);
    expect(csv.split("\r\n")[0]).toBe("Rank,Total");
    expect(csv).not.toContain("person-0@example.test");

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.includesPersonal).toBe(false);
    expect(job.reason).toBeNull();
  });

  it("naming a personal column without the right is REFUSED, never silently dropped", async () => {
    const who = await operator(["users:manage"]);
    const res = await ask(who.cookie, { columns: ["rank", "email"], reason: "reconciling" });

    expect(res.statusCode).toBe(403);
    expect(await prisma.transferJob.count()).toBe(0);
  });

  it("taking one requires a reason and records it in its own audit entry", async () => {
    const who = await operator(["users:manage", "personal_data:export"]);

    const unreasoned = await ask(who.cookie, { columns: ["rank", "email"] });
    expect(unreasoned.statusCode).toBe(400);

    const res = await ask(who.cookie, {
      columns: ["rank", "email"],
      reason: "quarterly reconciliation",
    });
    expect(res.statusCode).toBe(202);
    const jobId = res.json().job.id as string;
    await runReportExport(jobId, who.actor);

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.includesPersonal).toBe(true);
    expect(job.reason).toBe("quarterly reconciliation");

    const disclosure = await prisma.auditLog.findFirst({
      where: { targetId: jobId, action: "transfer.personal_disclosure" },
    });
    expect(disclosure).not.toBeNull();
    expect(disclosure!.metadata).toMatchObject({ personalColumns: ["email"] });
    expect(await fileOf(jobId)).toContain("person-0@example.test");
  });

  it("a reason where none is required is refused rather than stored and ignored", async () => {
    const who = await operator(["users:manage"]);
    const res = await ask(who.cookie, { columns: ["rank"], reason: "no need" });

    expect(res.statusCode).toBe(400);
  });

  it("an unknown column is a 400 naming it, distinct from the personal refusal", async () => {
    const who = await operator(["users:manage"]);
    const res = await ask(who.cookie, { columns: ["nope"] });

    expect(res.statusCode).toBe(400);
  });
});

describe("the export reuses the cached result rather than re-running (AC4)", () => {
  it("a report already in the cache is exported without a second aggregate", async () => {
    const who = await operator(["users:manage"]);

    const run = await app.inject({
      method: "GET",
      url: `/admin/reports/${THINGS.key}`,
      headers: { cookie: who.cookie },
    });
    expect(run.statusCode).toBe(200);
    expect(runs.count).toBe(1);

    const jobId = (await ask(who.cookie)).json().job.id as string;
    await runReportExport(jobId, who.actor);

    // The aggregate ran ONCE. An export that re-ran it would look identical
    // from the file and would double the cost of every heavy report.
    expect(runs.count).toBe(1);
    expect(await fileOf(jobId)).toContain("1,100");
  });
});

describe("the grants are re-resolved when the job RUNS, not snapshotted (T43.3c's control)", () => {
  it("a requester who has lost the report's permission gets a failed job, not a file", async () => {
    const who = await operator(["users:manage"]);
    const jobId = (await ask(who.cookie)).json().job.id as string;

    // The access goes away between the request and the run — the standing-leak
    // scenario a schedule makes routine.
    await prisma.roleCapability.deleteMany({ where: { roleId: who.roleId } });

    const result = await runReportExport(jobId, await actorNow(who.id));
    expect(result.status).toBe("FAILED");

    const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job.errorKey).toBe("transfer.export_forbidden");
    // Nothing collectable was written: no object, no token, no expiry.
    expect(job.objectKey).toBeNull();
    expect(job.tokenHash).toBeNull();
    expect(objects.size).toBe(0);
  });

  it("a requester who has lost only the PERSONAL right gets the file without that column", async () => {
    const who = await operator(["users:manage", "personal_data:export"]);
    const jobId = (
      await ask(who.cookie, { columns: ["rank", "email"], reason: "reconciling" })
    ).json().job.id as string;

    await prisma.roleCapability.deleteMany({
      where: { roleId: who.roleId, capability: "personal_data:export" },
    });

    const result = await runReportExport(jobId, await actorNow(who.id));
    expect(result.status).toBe("READY");
    const csv = await fileOf(jobId);
    expect(csv.split("\r\n")[0]).toBe("Rank");
    expect(csv).not.toContain("person-0@example.test");
  });
});
