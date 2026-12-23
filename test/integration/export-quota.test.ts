import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * The export quota (M56 T56.5, #379) — a soft ceiling that alerts and does not
 * block.
 *
 * ## What this file is actually defending
 *
 * The owner ruled that crossing the threshold must NOT refuse the export, with
 * the risk stated: the control is visibility. That makes "the export still
 * completes" a load-bearing assertion rather than a smoke test — it is the one
 * a later, well-meaning change would break, and it would break silently for
 * everybody except the operator standing in front of it.
 *
 * The other half is that an alert nobody reads is not a control either. So the
 * numbers are asserted on the RENDERED BODY, through the same
 * `renderEmailMessage` a send uses, rather than on the fact that `notify` was
 * called: a payload carrying a row count and a template that never mentions it
 * would pass any assertion made one layer earlier.
 *
 * `notify` is mocked at the module boundary because what is under test is WHICH
 * alert fires, how often, and what it says — not whether the notification
 * engine can deliver an email, which has its own tests.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn(async () => undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { defineExporter } = await import("../../src/services/export/define.js");
const { addTestExporters, removeTestExporters } =
  await import("../../src/services/export/registry.js");
const { runExport } = await import("../../src/services/export/export.service.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { AuditAction } = await import("../../src/services/audit/audit.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { getEventDefinition } = await import("../../src/services/notifications/events/registry.js");
const { renderEmailMessage } = await import("../../src/services/notifications/render/index.js");
const quota = await import("../../src/services/export/quota.js");

let app: FastifyInstance;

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

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

/** Rows the test exporter is holding. */
const source = { rows: [] as { id: string; label: string }[] };

const THINGS = defineExporter({
  key: "test.quota_things",
  label: "Quota things",
  permission: "users.export",
  fileStem: "quota-things",
  filterSchema: { type: "object", additionalProperties: false, properties: {} },
  scope: {
    model: "User",
    listPermission: "users.list",
    ownerNote: "a synthetic row has no operator owner.",
  },
  columns: [
    { key: "id", label: "Id", type: "text", computed: "the row's own id" },
    { key: "label", label: "Label", type: "text", computed: "a plain label" },
  ],
  cursorField: "id",
  count: async () => source.rows.length,
  page: async (_context, after) => {
    const start = after === null ? 0 : source.rows.findIndex((r) => r.id === after) + 1;
    const slice = source.rows.slice(start, start + 500);
    const last = slice.at(-1);
    return {
      rows: slice.map((row) => ({ ...row })),
      nextCursor: start + slice.length >= source.rows.length ? null : (last?.id ?? null),
    };
  },
});

function seedRows(count: number): void {
  source.rows = Array.from({ length: count }, (_, index) => ({
    id: `row-${String(index).padStart(6, "0")}`,
    label: `label ${index}`,
  }));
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
  objects.clear();
  notifyMock.notify.mockClear();
  notifyMock.notify.mockImplementation(async () => undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});

let roleSequence = 0;

/** An admin holding exactly these capabilities — see `export-engine.test.ts`. */
async function operator(capabilities: Capability[] = ["users:manage"]) {
  roleSequence += 1;
  const key = `m56_quota_role_${process.pid}_${roleSequence}`;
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
      firstName: "Dana",
      lastName: "Okafor",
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

/** Threshold and period as settings, the way an operator would tune them. */
async function setQuota(rows: number, periodDays = 30) {
  await prisma.setting.createMany({
    data: [
      {
        key: "export_quota_rows",
        group: "notifications",
        label: "export_quota_rows",
        type: "NUMBER",
        value: rows,
      },
      {
        key: "export_quota_period_days",
        group: "notifications",
        label: "export_quota_period_days",
        type: "NUMBER",
        value: periodDays,
      },
    ],
  });
}

/** A completed export of `rowCount` rows, written straight to the table. */
async function completedExport(operatorId: string, rowCount: number, finishedAt: Date) {
  return prisma.transferJob.create({
    data: {
      direction: "EXPORT",
      status: "READY",
      format: "CSV",
      definitionKey: "people.customers",
      requestedById: operatorId,
      organizationId: ROOT_ORGANIZATION_ID,
      rowCount,
      finishedAt,
      startedAt: finishedAt,
    },
  });
}

async function runOneExport(who: Awaited<ReturnType<typeof operator>>) {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: { definitionKey: THINGS.key, format: "csv" },
  });
  expect(created.statusCode).toBe(202);
  return runExport(created.json().job.id, who.actor);
}

type NotifyCall = [string, Record<string, string>, { dedupeKey?: string }?];
const quotaCalls = () =>
  (notifyMock.notify.mock.calls as unknown as NotifyCall[]).filter(
    (call) => call[0] === "ops.export_quota.exceeded",
  );

/**
 * The single quota alert, or a failure that says there was not exactly one.
 *
 * `quotaCalls()[0]` is `T | undefined` under this project's index checking, and
 * the honest fix is not a `!` — it is asserting the premise before reading it,
 * so a case that fires zero alerts fails on the count rather than on a property
 * of `undefined` three lines later.
 */
function onlyQuotaCall(): NotifyCall {
  const calls = quotaCalls();
  expect(calls).toHaveLength(1);
  return calls[0]!;
}

async function quotaAuditRows(operatorId: string) {
  return prisma.auditLog.findMany({
    where: { action: AuditAction.ExportQuotaExceeded, actorId: operatorId },
  });
}

describe("the export quota accumulates across jobs (T56.5 AC6)", () => {
  it("does not alert while the period total is below the threshold", async () => {
    const who = await operator();
    await setQuota(10_000);
    await completedExport(who.id, 900, new Date());

    seedRows(50);
    await runOneExport(who);

    // Asserted over THIS operator's rows rather than a global count: the audit
    // table is written by many things, including the export that just ran.
    expect(quotaCalls()).toHaveLength(0);
    expect(await quotaAuditRows(who.id)).toHaveLength(0);
  });

  it("crosses on the SUM of several small exports, which one export never would", async () => {
    const who = await operator();
    await setQuota(10_000);
    // Ten exports of 1,100 rows. Not one of them is remarkable; together they
    // are 11,000 — the reading a per-export rule would miss entirely, and the
    // reason every published account of volume detection says to accumulate.
    for (let index = 0; index < 10; index += 1) {
      await completedExport(who.id, 1_100, new Date());
    }

    seedRows(1);
    await runOneExport(who);

    expect(onlyQuotaCall()[1].rows).toBe("11001");
  });

  it("does NOT cross on a single export below the threshold", async () => {
    const who = await operator();
    await setQuota(10_000);

    seedRows(900);
    await runOneExport(who);

    expect(quotaCalls()).toHaveLength(0);
  });
});

describe("what counts toward the quota (T56.5 AC7, AC10)", () => {
  it("measures a ROLLING window back from now, not a calendar month", async () => {
    const who = await operator();
    await setQuota(1_000, 30);
    const now = new Date();
    const dayMs = 24 * 60 * 60 * 1000;

    // One row inside the window and one just outside it. A calendar-month rule
    // would count both in the same month or neither — the boundary is what
    // tells the two designs apart.
    await completedExport(who.id, 800, new Date(now.getTime() - 29 * dayMs));
    await completedExport(who.id, 800, new Date(now.getTime() - 31 * dayMs));

    const status = await quota.exportQuotaStatus(
      { operatorId: who.id, organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" },
      now,
    );
    expect(status.rows).toBe(800);
    expect(status.jobs).toBe(1);
    expect(status.exceeded).toBe(false);
  });

  it("counts a job finished exactly ON the window's edge", async () => {
    const who = await operator();
    await setQuota(1_000, 30);
    const now = new Date();
    const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    await completedExport(who.id, 800, since);

    const status = await quota.exportQuotaStatus(
      { operatorId: who.id, organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" },
      now,
    );
    // `gte`, not `gt`. Stated as a case because a boundary nobody sits on is a
    // boundary no test distinguishes.
    expect(status.rows).toBe(800);
  });

  it("ignores cancelled and failed jobs — they disclosed nothing", async () => {
    const who = await operator();
    await setQuota(1_000);
    for (const status of ["CANCELLED", "FAILED", "QUEUED", "RUNNING"] as const) {
      await prisma.transferJob.create({
        data: {
          direction: "EXPORT",
          status,
          format: "CSV",
          definitionKey: "people.customers",
          requestedById: who.id,
          organizationId: ROOT_ORGANIZATION_ID,
          rowCount: 5_000,
          finishedAt: new Date(),
        },
      });
    }

    const status = await quota.exportQuotaStatus({
      operatorId: who.id,
      organizationId: ROOT_ORGANIZATION_ID,
      orgScope: "own_org",
    });
    expect(status.rows).toBe(0);
    expect(status.exceeded).toBe(false);
  });

  it("counts one operator's exports and not another's", async () => {
    const mine = await operator();
    const theirs = await operator();
    await setQuota(1_000);
    await completedExport(theirs.id, 9_000, new Date());

    const status = await quota.exportQuotaStatus({
      operatorId: mine.id,
      organizationId: ROOT_ORGANIZATION_ID,
      orgScope: "own_org",
    });
    expect(status.rows).toBe(0);
  });
});

describe("crossing the threshold (T56.5 AC2, AC3, AC5, AC8)", () => {
  it("🔒 STILL COMPLETES THE EXPORT — the ceiling is soft, by decision", async () => {
    const who = await operator();
    await setQuota(100);
    await completedExport(who.id, 5_000, new Date());

    seedRows(40);
    const result = await runOneExport(who);

    // The whole ruling, in four assertions: the job is READY, the file exists,
    // the token was minted, and the operator collects it. A change that made
    // the quota refuse an export would fail here and nowhere else — every other
    // test in this file would still pass, because the alert would still fire.
    expect(result.status).toBe("READY");
    expect(result.rowCount).toBe(40);
    expect(objects.size).toBe(1);
    expect(result.token).toBeTruthy();

    const download = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${result.token}`,
      headers: { cookie: who.cookie },
    });
    expect(download.statusCode).toBe(200);
    expect(quotaCalls()).toHaveLength(1);
  });

  it("writes exactly one audit entry naming the operator and the numbers", async () => {
    const who = await operator();
    await setQuota(100);
    await completedExport(who.id, 5_000, new Date());

    seedRows(40);
    await runOneExport(who);

    const rows = await quotaAuditRows(who.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actorId).toBe(who.id);
    expect(rows[0]!.metadata).toMatchObject({ rows: 5_040, threshold: 100, periodDays: 30 });
  });

  it("🔒 puts the NUMBERS in the rendered body, not just in the payload", async () => {
    const who = await operator();
    await setQuota(100);
    await completedExport(who.id, 5_000, new Date());

    seedRows(40);
    await runOneExport(who);

    const [, variables] = onlyQuotaCall();
    const definition = getEventDefinition("ops.export_quota.exceeded");
    expect(definition).toBeDefined();

    // Rendered through the same function a send uses. A payload carrying the
    // row count and a template that never mentions it would pass an assertion
    // made on `variables` alone — and the alert an operator actually receives
    // would say "quota exceeded" and nothing else, which is the alert they mute.
    const rendered = renderEmailMessage(definition!.defaults, { ...variables, siteName: "Test" });
    for (const expected of ["5040", "100", "30", who.id, "Dana Okafor", "people.customers"]) {
      expect(rendered.text).toContain(expected);
    }
    expect(rendered.subject).toContain("5040");
  });

  it("alerts ONCE per operator per period, however many times they cross", async () => {
    const who = await operator();
    await setQuota(100);
    await completedExport(who.id, 5_000, new Date());

    seedRows(40);
    await runOneExport(who);
    await runOneExport(who);
    await runOneExport(who);

    expect(await quotaAuditRows(who.id)).toHaveLength(1);
    expect(onlyQuotaCall()[2]?.dedupeKey).toMatch(/^export-quota:[^:]+:\d+$/);
  });

  it("re-arms in the next period", async () => {
    const who = await operator();
    await setQuota(100, 1);
    const now = new Date();
    await completedExport(who.id, 5_000, now);

    const job = { requestedById: who.id, organizationId: ROOT_ORGANIZATION_ID };
    await quota.recordExportAgainstQuota(job, now);
    await quota.recordExportAgainstQuota(job, now);
    expect(quotaCalls()).toHaveLength(1);

    // A day later is a new period bucket, and the same standing is announced
    // afresh — the `commerce.stock.low` behaviour, which exists so a condition
    // that persists does not go silent forever after one message.
    const later = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    await completedExport(who.id, 5_000, later);
    await quota.recordExportAgainstQuota(job, later);
    expect(quotaCalls()).toHaveLength(2);
  });

  it("alerts each operator separately", async () => {
    const one = await operator();
    const two = await operator();
    await setQuota(100);
    await completedExport(one.id, 5_000, new Date());
    await completedExport(two.id, 5_000, new Date());

    seedRows(10);
    await runOneExport(one);
    await runOneExport(two);

    expect(quotaCalls()).toHaveLength(2);
    const keys = quotaCalls().map((call) => call[2]?.dedupeKey);
    expect(new Set(keys).size).toBe(2);
  });
});

describe("the alert is best-effort (T56.5 AC4)", () => {
  it("🔒 completes the export when the notification provider throws", async () => {
    const who = await operator();
    await setQuota(100);
    await completedExport(who.id, 5_000, new Date());
    notifyMock.notify.mockImplementation(() => {
      throw new Error("smtp is down");
    });

    seedRows(40);
    const result = await runOneExport(who);

    // A failed alert is an ops problem. A failed EXPORT because of a failed
    // alert is the soft ceiling turning hard by accident — which is exactly how
    // a decision gets reversed without anybody deciding.
    expect(result.status).toBe("READY");
    expect(result.token).toBeTruthy();
    expect(objects.size).toBe(1);
  });

  it("still records the audit entry when the alert fails", async () => {
    const who = await operator();
    await setQuota(100);
    await completedExport(who.id, 5_000, new Date());
    notifyMock.notify.mockImplementation(() => {
      throw new Error("smtp is down");
    });

    seedRows(10);
    await runOneExport(who);

    // The audit write happens FIRST, deliberately: the durable record of a
    // disclosure must not depend on an email leaving the building.
    expect(await quotaAuditRows(who.id)).toHaveLength(1);
  });
});

describe("the settings (T56.5, D56.1/D56.2)", () => {
  it("ships ON: an instance that configured nothing still has a quota", async () => {
    const who = await operator();
    // No setting rows at all.
    const status = await quota.exportQuotaStatus({
      operatorId: who.id,
      organizationId: ROOT_ORGANIZATION_ID,
      orgScope: "own_org",
    });
    expect(status.threshold).toBe(10_000);
    expect(status.periodDays).toBe(30);
  });

  it("falls back rather than disabling itself on a zero or a negative", async () => {
    const who = await operator();
    await setQuota(0, -5);

    const status = await quota.exportQuotaStatus({
      operatorId: who.id,
      organizationId: ROOT_ORGANIZATION_ID,
      orgScope: "own_org",
    });
    // "0" is what somebody types when they mean off, and a threshold of zero
    // would alert on every single export — which is how the alert gets muted
    // and the control is lost. Turning it off is the event toggle's job.
    expect(status.threshold).toBe(10_000);
    expect(status.periodDays).toBe(30);
  });

  it("is overridable per organisation, which needs the INSTANCE row to exist", async () => {
    const who = await operator();
    const org = await prisma.organization.create({
      data: {
        name: "Exporters Ltd",
        key: `exporters-${process.pid}`,
      },
    });
    await setQuota(10_000);
    await prisma.organizationSetting.create({
      data: { organizationId: org.id, key: "export_quota_rows", value: 50 },
    });

    const scoped = await quota.exportQuotaStatus({
      operatorId: who.id,
      organizationId: org.id,
      orgScope: "own_org",
    });
    const instance = await quota.exportQuotaStatus({
      operatorId: who.id,
      organizationId: ROOT_ORGANIZATION_ID,
      orgScope: "own_org",
    });
    // The half of the overlay that is easy to get wrong: `resolveSettingValue`
    // returns early when the instance row is missing, so an override written
    // against an unseeded key does nothing at all and looks like it worked.
    expect(scoped.threshold).toBe(50);
    expect(instance.threshold).toBe(10_000);
  });
});
