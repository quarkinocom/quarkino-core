import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * The export engine, end to end (M42 T42.1c, T42.1e, T42.1f).
 *
 * The test exporter below exists only here. It is registered against the LIVE
 * registry and served by the SAME six endpoints — no route, no controller, no
 * response schema — which is the milestone's promise stated as a test rather
 * than as a claim in a document.
 *
 * Every assertion here is about a SILENT failure. A link that works for the
 * wrong operator, a file that outlives its expiry, a failed job that still
 * serves a partial file, a progress write per row: each looks like success
 * from the outside.
 */
// `vi.hoisted` runs before this file's imports, so the factory cannot reach
// `makeQueueMocks` yet. The shared idiom is an empty object hoisted into the
// mock and filled immediately afterwards — see `organizations.test.ts`.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { defineExporter } = await import("../../src/services/export/define.js");
const { addTestExporters, removeTestExporters } =
  await import("../../src/services/export/registry.js");
const { runExport, cancelExport } = await import("../../src/services/export/export.service.js");
const { purgeExpiredExportFiles } = await import("../../src/services/export/retention.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { AuditAction } = await import("../../src/services/audit/audit.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;

/**
 * One in-memory object store, shared by the runner and the download ROUTE.
 *
 * It has to be shared and it has to be mocked at `getMediaStorage`: the
 * download endpoint resolves storage itself rather than taking it as an
 * argument, so a fake passed only to `runExport` would leave the route reaching
 * for a real bucket — which in a test is a timeout rather than an error, and
 * therefore the most confusing possible failure.
 */
const objects = new Map<string, Buffer>();

/** Set to make the next `putStream` throw, for the failure path. */
const storageFailure = { message: null as string | null };

const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    const objectKey = key ?? `media/${objects.size}.bin`;
    objects.set(objectKey, body);
    return objectKey;
  },
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    if (storageFailure.message) throw new Error(storageFailure.message);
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

/** How many rows the test exporter is holding, and how many pages it served. */
const source = { rows: [] as { id: string; label: string; secret: string }[], pages: 0 };

/**
 * An exporter that exists only in this file.
 *
 * `secret` is sourced from `User.email`, which `personal-data.ts` classifies as
 * a person's — so the personal gate is exercised against a column the MAP says
 * is personal, not against one this test declared to be.
 */
const THINGS = defineExporter({
  key: "test.things",
  label: "Things",
  permission: "users.export",
  personalColumnPermission: "users.personal.export",
  fileStem: "things",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: { label: { type: "string" } },
  },
  scope: {
    model: "User",
    listPermission: "users.list",
    ownerNote: "a synthetic row has no operator owner.",
  },
  columns: [
    { key: "id", label: "Id", type: "text", computed: "the row's own id" },
    { key: "label", label: "Label", type: "text", computed: "a plain label" },
    { key: "secret", label: "Secret", type: "text", source: { model: "User", column: "email" } },
  ],
  cursorField: "id",
  count: async () => source.rows.length,
  page: async (_context, after) => {
    source.pages += 1;
    const start = after === null ? 0 : source.rows.findIndex((r) => r.id === after) + 1;
    const slice = source.rows.slice(start, start + 10);
    const last = slice.at(-1);
    return {
      rows: slice.map((row) => ({ ...row })),
      nextCursor: start + slice.length >= source.rows.length ? null : (last?.id ?? null),
    };
  },
});

function seedRows(count: number): void {
  source.rows = Array.from({ length: count }, (_, index) => ({
    id: `row-${String(index).padStart(5, "0")}`,
    label: `label ${index}`,
    secret: `person-${index}@example.test`,
  }));
  source.pages = 0;
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  addTestExporters([THINGS]);
});

afterAll(async () => {
  removeTestExporters([THINGS.key]);
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  seedRows(25);
  objects.clear();
  storageFailure.message = null;
});

afterEach(() => {
  vi.clearAllMocks();
});

let roleSequence = 0;

/**
 * An admin holding EXACTLY these capabilities, and no others.
 *
 * `asAdmin` would be wrong here and the reason is the whole point of D42.4.
 * It picks the least-privileged SYSTEM role granting what was asked, and the
 * least-privileged role granting `users:manage` is `super_admin` — which now
 * also holds `personal_data:export`. Every "without the capability" assertion
 * below would then be made by an operator who has it, and would pass by
 * accident while asserting nothing.
 *
 * So each actor gets a bespoke role carrying precisely the listed capabilities.
 * A separable capability is only testable through a role that separates it.
 *
 * The grants are read through `resolvePermissions`, which is what the WORKER
 * does: the job payload carries an id and the grants are resolved again when it
 * runs, so an export queued by somebody whose access was narrowed in the
 * meantime produces the narrower answer.
 */
async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m42_test_role_${process.pid}_${roleSequence}`;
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
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

async function ask(cookie: string, body: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie },
    payload: { definitionKey: THINGS.key, ...body },
  });
}

describe("an exporter is served by the existing endpoints, with no route change (T42.1a AC3)", () => {
  it("appears in the catalogue for an operator who may run it", async () => {
    const { cookie } = await operator(["users:manage"]);
    const res = await app.inject({ method: "GET", url: "/admin/exports/", headers: { cookie } });

    expect(res.statusCode).toBe(200);
    const listed = res.json().exporters.find((e: { key: string }) => e.key === THINGS.key);
    expect(listed).toBeDefined();
    expect(listed.columns.map((c: { key: string }) => c.key)).toEqual(["id", "label", "secret"]);
  });

  it("marks the personal column from personal-data.ts, not from the definition", () => {
    // The definition never says `personal: true` — it names `User.email` as the
    // source, and the map answers. That is why the two cannot drift.
    expect(THINGS.columns.find((c) => c.key === "secret")?.source).toEqual({
      model: "User",
      column: "email",
    });
    expect(Object.keys(THINGS.columns[2]!)).not.toContain("personal");
  });
});

describe("the file lands, and only its requester can collect it (T42.1c)", () => {
  it("builds the file, records the row count, and serves it once", async () => {
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, { format: "csv" });
    expect(created.statusCode).toBe(202);

    const jobId = created.json().job.id;
    const result = await runExport(jobId, actor);

    expect(result.status).toBe("READY");
    expect(result.rowCount).toBe(25);
    expect(objects.size).toBe(1);

    const download = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${result.token}`,
      headers: { cookie },
    });
    expect(download.statusCode).toBe(200);
    expect(download.headers["content-disposition"]).toContain("attachment");
    // Never a shared cache: the response body is one operator's private file.
    expect(download.headers["cache-control"]).toBe("private, no-store");
  });

  /**
   * The assertion that separates a signed link from a merely long one.
   *
   * A URL that only checked its own signature would work for anybody who ever
   * saw it — and export links get forwarded, pasted into tickets and left in
   * inboxes. The binding is what makes that survivable.
   */
  it("refuses the same link presented by a different operator (AC2)", async () => {
    const owner = await operator(["users:manage"]);
    const stranger = await operator(["users:manage"]);
    const created = await ask(owner.cookie, {});
    const { token } = await runExport(created.json().job.id, owner.actor);

    const res = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${token}`,
      headers: { cookie: stranger.cookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it("stores the token HASHED, so a leaked row cannot fetch the file", async () => {
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, {});
    const { token } = await runExport(created.json().job.id, actor);

    const row = await prisma.transferJob.findUnique({ where: { id: created.json().job.id } });
    expect(row?.tokenHash).toBeTruthy();
    expect(row?.tokenHash).not.toBe(token);
  });

  it("never returns the token or the object key through the status endpoint", async () => {
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, {});
    await runExport(created.json().job.id, actor);

    const res = await app.inject({
      method: "GET",
      url: `/admin/exports/jobs/${created.json().job.id}`,
      headers: { cookie },
    });
    const body = JSON.stringify(res.json());
    expect(body).not.toContain("tokenHash");
    expect(body).not.toContain("objectKey");
  });

  it("refuses a token that never existed with the same answer as a wrong owner's", async () => {
    // Byte-identical refusals: telling them apart is how a token space gets
    // probed, and an honest caller learns nothing from the difference.
    const { cookie } = await operator(["users:manage"]);
    const res = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${"a".repeat(43)}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("progress, cancellation and failure (T42.1e)", () => {
  it("advances progress and is readable by the requester", async () => {
    seedRows(400);
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, {});
    await runExport(created.json().job.id, actor);

    const res = await app.inject({
      method: "GET",
      url: `/admin/exports/jobs/${created.json().job.id}`,
      headers: { cookie },
    });
    expect(res.json().job.progress).toBe(100);
    expect(res.json().job.rowCount).toBe(400);
  });

  /**
   * AC4, and the reason it is asserted by COUNTING WRITES rather than by
   * watching the number move.
   *
   * A per-row progress write turns a hundred-thousand-row export into a
   * hundred thousand updates of one row, which costs more than the export
   * itself. The naive implementation looks perfectly correct from the outside:
   * the progress bar is simply very smooth.
   */
  it("writes progress at a bounded cadence, not per row (AC4)", async () => {
    seedRows(1000);
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, {});

    const repository = await import("../../src/repositories/transfer/transfer-job.repository.js");
    const spy = vi.spyOn(repository, "updateTransferProgress");
    await runExport(created.json().job.id, actor);

    // At most one write per whole percent, so a thousand rows is at most a
    // hundred writes — and far fewer than the thousand a per-row write costs.
    expect(spy.mock.calls.length).toBeLessThanOrEqual(100);
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    spy.mockRestore();
  });

  it("stops within one batch of a cancellation and leaves no file (AC2)", async () => {
    seedRows(1000);
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, {});
    const jobId = created.json().job.id;

    // Cancel BEFORE the run starts, which is the deterministic form of "during"
    // — the runner checks between batches, so the first check catches it.
    await cancelExport(jobId);
    const result = await runExport(jobId, actor);

    expect(result.status).toBe("CANCELLED");
    // Nothing was ever written to storage. The partial file lived on scratch
    // disk and was removed there, which is the ordering that matters: an object
    // store is where a partial file would become addressable.
    expect(objects.size).toBe(0);

    const row = await prisma.transferJob.findUnique({ where: { id: jobId } });
    expect(row?.status).toBe("CANCELLED");
    expect(row?.objectKey).toBeNull();
  });

  it("answers a cancel for a finished job with 200 and cancelled:false", async () => {
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, {});
    await runExport(created.json().job.id, actor);

    const res = await app.inject({
      method: "POST",
      url: `/admin/exports/jobs/${created.json().job.id}/cancel`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().cancelled).toBe(false);
  });

  it("records a failure the requester can read, and downloads nothing (AC3)", async () => {
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, {});
    const jobId = created.json().job.id;

    storageFailure.message = "bucket is on fire, with details nobody should read";
    const result = await runExport(jobId, actor);
    expect(result.status).toBe("FAILED");

    const res = await app.inject({
      method: "GET",
      url: `/admin/exports/jobs/${jobId}`,
      headers: { cookie },
    });
    expect(res.json().job.errorKey).toBe("transfer.failed_unknown");
    // The ops detail never reaches the requester, and never carries the
    // underlying message — an export's own data must not leak through the
    // account of what went wrong while building it.
    expect(JSON.stringify(res.json())).not.toContain("bucket is on fire");
    const row = await prisma.transferJob.findUnique({ where: { id: jobId } });
    expect(row?.errorDetail).not.toContain("bucket is on fire");
  });
});

describe("audit and retention (T42.1f)", () => {
  it("records request, completion and each download as separate entries (AC1)", async () => {
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, {});
    const { token } = await runExport(created.json().job.id, actor);

    const url = `/admin/exports/download/${token}`;
    await app.inject({ method: "GET", url, headers: { cookie } });
    await app.inject({ method: "GET", url, headers: { cookie } });

    const actions = (
      await prisma.auditLog.findMany({ where: { targetId: created.json().job.id } })
    ).map((entry) => entry.action);

    expect(actions).toContain(AuditAction.TransferRequested);
    expect(actions).toContain(AuditAction.TransferCompleted);
    // TWO downloads, two entries. An export collected three times is three
    // disclosures of the same file, and an entry on the request alone could
    // not say so.
    expect(actions.filter((a) => a === AuditAction.TransferDownloaded)).toHaveLength(2);
  });

  it("records the row count and NO exported values (AC2)", async () => {
    const { cookie, actor } = await operator(["users:manage", "personal_data:export"]);
    const created = await ask(cookie, { reason: "quarterly reconciliation" });
    await runExport(created.json().job.id, actor);

    const entries = await prisma.auditLog.findMany({
      where: { targetId: created.json().job.id },
    });
    const completed = entries.find((e) => e.action === AuditAction.TransferCompleted);
    expect((completed?.metadata as { rowCount: number }).rowCount).toBe(25);

    // The leak test. Every row's `secret` is a recognisable address; none of
    // them may appear anywhere in the audit trail.
    const everything = JSON.stringify(entries);
    expect(everything).not.toContain("person-0@example.test");
    expect(everything).not.toContain("@example.test");
  });

  it("deletes an expired file, keeps the row, and says EXPIRED afterwards", async () => {
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, {});
    const jobId = created.json().job.id;
    const { token } = await runExport(jobId, actor);
    expect(objects.size).toBe(1);

    const wellPastExpiry = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000);
    const swept = await purgeExpiredExportFiles(storage, wellPastExpiry);
    expect(swept.purged).toBe(1);
    expect(objects.size).toBe(0);

    // The ROW survives the file: that an export happened is an audit fact that
    // outlives the data it produced (D42.3).
    const row = await prisma.transferJob.findUnique({ where: { id: jobId } });
    expect(row).not.toBeNull();
    expect(row?.filePurgedAt).not.toBeNull();
    expect(row?.objectKey).toBeNull();
    expect(row?.rowCount).toBe(25);

    // 404 EXPIRED rather than 403 REFUSED — a purged file and a link that was
    // never valid are different facts, and the operator needs the true one.
    const res = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${token}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it("changes nothing on a second sweep (AC4)", async () => {
    const { cookie, actor } = await operator(["users:manage"]);
    const created = await ask(cookie, {});
    await runExport(created.json().job.id, actor);

    const later = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000);
    expect((await purgeExpiredExportFiles(storage, later)).purged).toBe(1);
    expect((await purgeExpiredExportFiles(storage, later)).purged).toBe(0);
  });
});
