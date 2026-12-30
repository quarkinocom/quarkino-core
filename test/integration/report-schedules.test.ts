import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * Scheduled report delivery, end to end (M43 T43.3c).
 *
 * Every assertion here is about TIME PASSING. Every other admin surface answers
 * "may this operator do this now"; a schedule answers "may this still be
 * happening in six months", and each way of getting that wrong is silent: a
 * correctly-shaped file keeps arriving for somebody who should no longer
 * receive it, or stops arriving with nothing saying so.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifySpy = vi.hoisted(() => vi.fn());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: notifySpy }));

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
const { scanDueReportSchedules, fireReportSchedule, createReportSchedule } =
  await import("../../src/services/reports/schedule.service.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { markTransferRunning } =
  await import("../../src/repositories/transfer/transfer-job.repository.js");

let app: FastifyInstance;

/**
 * Two test-only reports, gated on DIFFERENT permissions.
 *
 * Two rather than one, because half the assertions here are about a caller
 * seeing one schedule and not another — and a single report cannot tell the
 * difference between "the list is filtered" and "the list is empty".
 */
const SALES = defineReport({
  key: "test.schedule_sales",
  label: "Scheduled sales",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", additionalProperties: false, properties: {} },
  defaultRangeDays: 7,
  granularities: ["day"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: { kind: "unscoped", reason: "a synthetic report for the schedule tests." },
  columns: [{ key: "total", label: "Total", type: "integer" }],
  run: () => Promise.resolve({ rows: [{ total: 42 }] }),
});

const PEOPLE = defineReport({
  key: "test.schedule_people",
  label: "Scheduled customers",
  category: "people",
  // `users.report`, deliberately: `orders:manage` carries `inventory.report`
  // read-only, so an inventory report would be visible to the sales operator
  // below and the "lists only what you may run" assertion would pass while
  // proving nothing.
  permission: "users.report",
  filterSchema: { type: "object", additionalProperties: false, properties: {} },
  defaultRangeDays: 7,
  granularities: ["day"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: { kind: "unscoped", reason: "a synthetic report for the schedule tests." },
  columns: [{ key: "customers", label: "Customers", type: "integer" }],
  run: () => Promise.resolve({ rows: [{ customers: 9 }] }),
});

/**
 * A report with a personal column behind its own permission (F-256): the
 * schedule must deliver it without that column, to anybody, and not refuse the
 * one recipient who happens to hold the column's right.
 */
const NAMED = defineReport({
  key: "test.schedule_named",
  label: "Scheduled named customers",
  category: "people",
  permission: "users.report",
  personalColumnPermission: "users.personal.export",
  filterSchema: { type: "object", additionalProperties: false, properties: {} },
  defaultRangeDays: 7,
  granularities: ["day"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: { kind: "unscoped", reason: "a synthetic report for the schedule tests." },
  columns: [
    { key: "customers", label: "Customers", type: "integer" },
    {
      key: "email",
      label: "Email",
      type: "text",
      personal: true,
      source: { model: "User", column: "email" },
    },
  ],
  run: () => Promise.resolve({ rows: [{ customers: 9, email: "named@customers.test" }] }),
});

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  addTestReports([SALES, PEOPLE, NAMED]);
});

afterAll(async () => {
  removeTestReports([SALES.key, PEOPLE.key, NAMED.key]);
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  notifySpy.mockClear();
});

afterEach(() => {
  vi.clearAllMocks();
});

let roleSequence = 0;

async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m43_sched_role_${process.pid}_${roleSequence}`;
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
    email: user.email,
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    name: "Weekly sales",
    reportKey: SALES.key,
    cadence: "DAILY",
    sendAtMinute: 7 * 60,
    recipientIds: [] as string[],
    ...overrides,
  };
}

function post(cookie: string, payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/admin/report-schedules/",
    headers: { cookie },
    payload,
  });
}

/** The claims one sweep makes, with the enqueued run ids collected. */
async function sweep(now = new Date()) {
  const enqueued: string[] = [];
  const report = await scanDueReportSchedules(now, (runId) => {
    enqueued.push(runId);
    return Promise.resolve();
  });
  return { ...report, enqueued };
}

/** Force a schedule to be due, as if its time had come. */
function makeDue(id: string) {
  return prisma.reportSchedule.update({
    where: { id },
    data: { nextRunAt: new Date(Date.now() - 60_000) },
  });
}

/**
 * F-081: a recipient's right is the one they hold IN THE SCHEDULE'S
 * ORGANISATION, as a request of theirs would resolve it. A right held at the
 * root does not reach the figures of an organisation the person is not in.
 */
describe("🔒 F-081 — recipients are resolved in the schedule's organisation", () => {
  async function organizationWithCreator() {
    const organization = await prisma.organization.create({
      data: { key: `f081-${process.pid}-${(roleSequence += 1)}`, name: "Branch" },
    });
    const creator = await operator(["orders:manage"]);
    await prisma.membership.create({
      data: { userId: creator.id, organizationId: organization.id, roleId: creator.roleId },
    });
    await invalidateUser(creator.id);
    return { organization, creator };
  }

  function writeIn(
    organizationId: string,
    who: { id: string },
    recipientIds: string[],
    grants: string[],
  ) {
    return createReportSchedule(
      {
        name: `Branch sales ${(roleSequence += 1)}`,
        reportKey: SALES.key,
        filters: {},
        granularity: null,
        calendar: null,
        rangeDays: 7,
        cadence: "DAILY",
        sendAtMinute: 7 * 60,
        dayOfWeek: null,
        dayOfMonth: null,
        format: "CSV",
        anomalyRule: null,
        recipientIds,
      },
      { id: who.id, organizationId, grants },
    );
  }

  it("refuses at write a recipient who holds the right but is not a member there", async () => {
    const { organization, creator } = await organizationWithCreator();
    const outsider = await operator(["orders:manage"]);
    const member = await operator(["orders:manage"]);
    await prisma.membership.create({
      data: { userId: member.id, organizationId: organization.id, roleId: member.roleId },
    });
    await invalidateUser(member.id);

    await prisma.user.update({ where: { id: outsider.id }, data: { firstName: "Robin" } });
    await expect(
      writeIn(organization.id, creator, [outsider.id], creator.actor.grants),
      "the right at the root is not a right in the branch",
    ).rejects.toMatchObject({
      messageKey: "report_schedule.recipient_not_permitted",
      // Nobody of the organisation's: the id they sent, and not a name learnt by trying ids.
      details: { recipients: [{ userId: outsider.id, name: outsider.id }] },
    });
    // The control: a member holding the same right is accepted.
    await expect(
      writeIn(organization.id, creator, [member.id], creator.actor.grants),
    ).resolves.toMatchObject({ organizationId: organization.id });
  });

  it("sends nothing, at firing, to a recipient who has left the organisation since", async () => {
    const { organization, creator } = await organizationWithCreator();
    const member = await operator(["orders:manage"]);
    await prisma.membership.create({
      data: { userId: member.id, organizationId: organization.id, roleId: member.roleId },
    });
    await invalidateUser(member.id);
    const created = await writeIn(
      organization.id,
      creator,
      [creator.id, member.id],
      creator.actor.grants,
    );

    await prisma.membership.deleteMany({
      where: { userId: member.id, organizationId: organization.id },
    });
    await invalidateUser(member.id);
    await makeDue(created.id);
    const { enqueued } = await sweep();
    const result = await fireReportSchedule(enqueued[0]!);

    const delivered = notifySpy.mock.calls
      .filter((call) => call[0] === "report_schedule.delivered")
      .map((call) => (call[2] as { admin?: string } | undefined)?.admin);
    expect(delivered, "the member who stayed still receives it").toContain(creator.email);
    expect(delivered, "the one who left receives nothing").not.toContain(member.email);
    expect(result.refused).toBe(1);
  });
});

describe("F-256 — a schedule leaves personal columns out, for everybody", () => {
  it("delivers to a recipient who holds the personal-column right, without the column", async () => {
    const who = await operator(["users:manage", "personal_data:export"]);
    const created = await post(who.cookie, body({ reportKey: NAMED.key, recipientIds: [who.id] }));
    expect(created.statusCode, created.body.slice(0, 200)).toBe(201);
    await makeDue(created.json().schedule.id);
    const { enqueued } = await sweep();
    const result = await fireReportSchedule(enqueued[0]!);

    expect(
      result,
      "the right to see a column is not a reason the schedule can state",
    ).toMatchObject({
      status: "SENT",
      delivered: 1,
      refused: 0,
    });
    const file = [...objects.values()].map((bytes) => bytes.toString("utf8")).join("\n");
    expect(file).toContain("Customers");
    expect(file, "no personal column in a file nobody asked for with a reason").not.toContain(
      "named@customers.test",
    );
  });
});

describe("F-248 — a firing builds its own file", () => {
  it("🔴 delivers when the worker takes the queued job first", async () => {
    const who = await operator(["users:manage"]);
    const created = await post(who.cookie, body({ reportKey: NAMED.key, recipientIds: [who.id] }));
    expect(created.statusCode, created.body.slice(0, 200)).toBe(201);
    await makeDue(created.json().schedule.id);
    const { enqueued } = await sweep();
    // The worker claims the job inside the `add`, and the collection token
    // goes to whoever built the file: a firing that lost the claim had no link.
    const add = (queues.transferRunQueue as { add: ReturnType<typeof vi.fn> }).add;
    add.mockClear();
    add.mockImplementation(async (_name: string, data: { jobId: string }) => {
      await markTransferRunning(data.jobId, new Date());
    });

    try {
      const result = await fireReportSchedule(enqueued[0]!);
      expect(result).toMatchObject({ status: "SENT", delivered: 1, refused: 0 });
      expect(add, "the transfer queue was not asked to build it too").not.toHaveBeenCalled();
    } finally {
      add.mockReset();
    }
  });
});

/**
 * A report leaves the registry — renamed, retired, behind a feature flag, or
 * absent for a few minutes while a deployment rolls — and its schedules
 * outlive it (#737).
 *
 * Every path resolved the schedule through the same function, and that
 * function required the report in order to evaluate the permission the report
 * declares. So `GET`, `PATCH`, the enable/disable toggle and `DELETE` all
 * answered 404, the schedule vanished from the list, and the only way to
 * remove it was a database write.
 */
describe("#737 — a schedule whose report has left the registry", () => {
  /** A third report, added and removed inside a single test. */
  const TEMP = defineReport({
    key: "test.schedule_temporary",
    label: "Temporary",
    category: "commerce",
    permission: "orders.report",
    filterSchema: { type: "object", additionalProperties: false, properties: {} },
    defaultRangeDays: 7,
    granularities: ["day"],
    cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
    scope: { kind: "unscoped", reason: "a synthetic report for the #737 tests." },
    columns: [{ key: "total", label: "Total", type: "integer" }],
    run: () => Promise.resolve({ rows: [{ total: 1 }] }),
  });

  async function danglingSchedule() {
    const who = await operator(["orders:manage"]);
    addTestReports([TEMP]);
    const created = await post(who.cookie, body({ reportKey: TEMP.key, recipientIds: [who.id] }));
    expect(created.statusCode, "the fixture never made a schedule").toBe(201);
    removeTestReports([TEMP.key]);
    return { who, id: created.json().schedule.id as string };
  }

  const get = (cookie: string, id: string) =>
    app.inject({ method: "GET", url: `/admin/report-schedules/${id}`, headers: { cookie } });

  it("its creator can still read it", async () => {
    const { who, id } = await danglingSchedule();
    const res = await get(who.cookie, id);
    expect(res.statusCode).toBe(200);
    expect(res.json().schedule.reportKey).toBe(TEMP.key);
  });

  it("its creator can switch it off, and cannot switch it back on", async () => {
    const { who, id } = await danglingSchedule();
    const off = await app.inject({
      method: "PATCH",
      url: `/admin/report-schedules/${id}/enabled`,
      headers: { cookie: who.cookie },
      payload: { enabled: false },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().schedule.isEnabled).toBe(false);

    // Arming it again would queue a run that cannot execute, which looks live
    // and is not.
    const on = await app.inject({
      method: "PATCH",
      url: `/admin/report-schedules/${id}/enabled`,
      headers: { cookie: who.cookie },
      payload: { enabled: true },
    });
    expect(on.statusCode).toBe(404);
  });

  it("its creator can delete it — the whole point", async () => {
    const { who, id } = await danglingSchedule();
    const res = await app.inject({
      method: "DELETE",
      url: `/admin/report-schedules/${id}`,
      headers: { cookie: who.cookie },
    });
    expect(res.statusCode).toBe(204);
    expect(await prisma.reportSchedule.findUnique({ where: { id } })).toBeNull();
  });

  it("it appears in its creator's list, which is where they would look for it", async () => {
    const { who, id } = await danglingSchedule();
    const res = await app.inject({
      method: "GET",
      url: "/admin/report-schedules/",
      headers: { cookie: who.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().schedules.map((s: { id: string }) => s.id)).toContain(id);
  });

  it("🔒 and NOBODY else reaches it, however capable", async () => {
    const { id } = await danglingSchedule();
    // Same organisation, the same capability that authorised the creation, and
    // no claim on this row: the report that would have granted them access is
    // gone, so the only remaining gate is authorship. Dropping the gate
    // entirely was the wider reading of this fix — the route carries only
    // `authenticateAdmin`, so `requireOwnSchedule` IS the authorisation.
    const other = await operator(["orders:manage"]);
    expect((await get(other.cookie, id)).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/report-schedules/${id}`,
          headers: { cookie: other.cookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/admin/report-schedules/",
          headers: { cookie: other.cookie },
        })
      )
        .json()
        .schedules.map((s: { id: string }) => s.id),
    ).not.toContain(id);
  });

  it("🔒 and an edit is still refused — it needs the report it no longer has", async () => {
    const { who, id } = await danglingSchedule();
    const res = await app.inject({
      method: "PUT",
      url: `/admin/report-schedules/${id}`,
      headers: { cookie: who.cookie },
      payload: body({ reportKey: TEMP.key, recipientIds: [who.id], name: "Renamed" }),
    });
    expect(res.statusCode).not.toBe(200);
  });
});

describe("creating a schedule", () => {
  it("binds a report, a cadence and an audience, and says when it next fires", async () => {
    const who = await operator(["orders:manage"]);
    const res = await post(who.cookie, body({ recipientIds: [who.id] }));

    expect(res.statusCode).toBe(201);
    const schedule = res.json().schedule;
    expect(schedule).toMatchObject({ reportKey: SALES.key, cadence: "DAILY", isEnabled: true });
    expect(schedule.recipients).toEqual([{ userId: who.id, email: who.email }]);
    expect(new Date(schedule.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    // #545 — the id stays and the actor is resolved beside it.
    expect(schedule.createdBy).toMatchObject({ id: who.id, deleted: false });
  });

  it("stores NOTHING about what the creator was allowed to do", async () => {
    const who = await operator(["orders:manage"]);
    await post(who.cookie, body({ recipientIds: [who.id] }));

    const columns = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
      "select column_name from information_schema.columns where table_name = 'report_schedules'",
    );
    const names = columns.map((c) => c.column_name);
    // A snapshotted grant would look like a harmless denormalisation and is the
    // exact defect this surface exists to avoid.
    expect(names).not.toContain("grants");
    expect(names).not.toContain("capabilities");
    expect(names).not.toContain("org_scope");
    expect(names).not.toContain("record_scope");
  });

  it("refuses an operator who may not run the report — with the read surface's 404", async () => {
    const who = await operator(["media:manage"]);
    const res = await post(who.cookie, body({ recipientIds: [who.id] }));

    // 🔴 404, not 403 (#998). Every READ on this surface already refuses a
    // report the caller may not run by hiding it; a write that confirmed the
    // key was real would be the one place to recover that set.
    expect(res.statusCode).toBe(404);
    expect(await prisma.reportSchedule.count()).toBe(0);

    // The premise: the SAME body from an operator who holds the permission is
    // accepted, so the 404 is the gate answering and not a broken route.
    const allowed = await operator(["orders:manage"]);
    expect((await post(allowed.cookie, body({ recipientIds: [allowed.id] }))).statusCode).toBe(201);
  });

  it("refuses a recipient who may not run the report themselves", async () => {
    const who = await operator(["orders:manage"]);
    const outsider = await operator(["media:manage"]);
    const res = await post(who.cookie, body({ recipientIds: [outsider.id] }));

    expect(res.statusCode).toBe(400);
    expect(await prisma.reportSchedule.count()).toBe(0);
  });

  it("has no address field at all — a recipient is an ACCOUNT", async () => {
    const who = await operator(["orders:manage"]);
    const res = await post(
      who.cookie,
      body({ recipientIds: [who.id], recipientEmails: ["anywhere@example.test"] }),
    );
    // Refused by the schema rather than ignored: an accepted-and-dropped field
    // is how somebody comes to believe an external address was added.
    expect(res.statusCode).toBe(400);
  });

  it("needs at least one recipient", async () => {
    const who = await operator(["orders:manage"]);
    expect((await post(who.cookie, body({ recipientIds: [] }))).statusCode).toBe(400);
  });

  it("refuses a second schedule that delivers the same thing to the same people, NAMING it", async () => {
    const who = await operator(["orders:manage"]);
    const other = await operator(["orders:manage"]);
    const first = await post(who.cookie, body({ recipientIds: [who.id, other.id] }));
    expect(first.statusCode).toBe(201);

    // The same audience in a different order is the same audience, and a
    // different name is still the same delivery.
    const second = await post(
      who.cookie,
      body({ name: "Something else", recipientIds: [other.id, who.id] }),
    );
    expect(second.statusCode).toBe(409);
    expect(JSON.stringify(second.json())).toContain(first.json().schedule.id);
  });

  it("fires at the wall-clock time in the REPORTING timezone", async () => {
    await prisma.setting.create({
      data: {
        key: "reports_timezone",
        group: "reports",
        label: "Reporting timezone",
        type: "TEXT",
        value: "Europe/Rome",
      },
    });
    const who = await operator(["orders:manage"]);
    const res = await post(who.cookie, body({ recipientIds: [who.id], sendAtMinute: 7 * 60 }));

    const next = new Date(res.json().schedule.nextRunAt);
    const romeHour = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Rome",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(next);
    expect(romeHour).toBe("07");
  });
});

describe("reading a schedule", () => {
  it("lists only the schedules whose report the caller may run", async () => {
    const sales = await operator(["orders:manage"]);
    const people = await operator(["users:manage"]);
    await post(sales.cookie, body({ recipientIds: [sales.id] }));
    await post(
      people.cookie,
      body({ name: "Customers", reportKey: PEOPLE.key, recipientIds: [people.id] }),
    );

    const seen = await app.inject({
      method: "GET",
      url: "/admin/report-schedules/",
      headers: { cookie: sales.cookie },
    });
    expect(seen.statusCode).toBe(200);
    expect(seen.json().schedules.map((s: { reportKey: string }) => s.reportKey)).toEqual([
      SALES.key,
    ]);
    expect(seen.json().total).toBe(1);
  });

  it("answers 404 — not 403 — for a schedule whose report the caller may not run", async () => {
    const people = await operator(["users:manage"]);
    const sales = await operator(["orders:manage"]);
    const created = await post(
      people.cookie,
      body({ name: "Customers", reportKey: PEOPLE.key, recipientIds: [people.id] }),
    );
    const id = created.json().schedule.id as string;

    const mine = await app.inject({
      method: "GET",
      url: `/admin/report-schedules/${id}`,
      headers: { cookie: sales.cookie },
    });
    const missing = await app.inject({
      method: "GET",
      url: "/admin/report-schedules/does-not-exist",
      headers: { cookie: sales.cookie },
    });
    expect(mine.statusCode).toBe(404);
    // Byte-identical, or the endpoint is an enumeration oracle.
    expect(mine.body).toBe(missing.body);
  });
});

describe("the sweep claims each firing exactly once", () => {
  it("a second sweep after the first claims nothing", async () => {
    const who = await operator(["orders:manage"]);
    const id = (await post(who.cookie, body({ recipientIds: [who.id] }))).json().schedule
      .id as string;
    await makeDue(id);

    const first = await sweep();
    const second = await sweep();

    expect(first.claimed).toBe(1);
    expect(second.claimed).toBe(0);
    expect(await prisma.reportScheduleRun.count()).toBe(1);
  });

  it("CONCURRENT sweeps produce ONE run — the insert is the guarantee", async () => {
    const who = await operator(["orders:manage"]);
    const id = (await post(who.cookie, body({ recipientIds: [who.id] }))).json().schedule
      .id as string;
    await makeDue(id);

    // Sequentially the advance of `nextRunAt` already hides the second sweep,
    // so the test above proves nothing about the claim. Two sweeps that both
    // READ the schedule before either advances it is the case the unique key
    // exists for — and two workers is the normal case the moment there are two.
    const [a, b] = await Promise.all([sweep(), sweep()]);

    expect(a.claimed + b.claimed).toBe(1);
    expect(await prisma.reportScheduleRun.count()).toBe(1);
  });

  it("advances the schedule immediately, so a slow firing is not claimed twice", async () => {
    const who = await operator(["orders:manage"]);
    const id = (await post(who.cookie, body({ recipientIds: [who.id] }))).json().schedule
      .id as string;
    await makeDue(id);
    await sweep();

    const after = await prisma.reportSchedule.findUniqueOrThrow({ where: { id } });
    expect(after.nextRunAt.getTime()).toBeGreaterThan(Date.now());
  });
});

describe("switching a schedule on (#349)", () => {
  it("🔴 is refused while its creator no longer holds the report's right, and it stays off", async () => {
    const who = await operator(["orders:manage"]);
    const colleague = await operator(["orders:manage"]);
    const created = await post(who.cookie, body({ recipientIds: [who.id] }));
    const id = created.json().schedule.id as string;
    const enable = (enabled: boolean) =>
      app.inject({
        method: "PATCH",
        url: `/admin/report-schedules/${id}/enabled`,
        headers: { cookie: colleague.cookie },
        payload: { enabled },
      });
    expect((await enable(false)).statusCode).toBe(200);
    expect((await enable(true)).statusCode).toBe(200);
    expect((await enable(false)).statusCode).toBe(200);

    await prisma.roleAssignment.deleteMany({ where: { userId: who.id } });
    await invalidateUser(who.id);
    const res = await enable(true);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("report_schedule.creator_lacks_right");
    const row = await prisma.reportSchedule.findUniqueOrThrow({ where: { id } });
    expect(row.isEnabled).toBe(false);
  });
});

const API_ONLY = { PUBLIC_APP_URL: "https://api.test" };

describe("delivering a firing", () => {
  async function due(recipients: string[], creator: { cookie: string }) {
    const created = await post(creator.cookie, body({ recipientIds: recipients }));
    const id = created.json().schedule.id as string;
    await makeDue(id);
    const { enqueued } = await sweep();
    return { scheduleId: id, runId: enqueued[0]! };
  }

  it("links an M42 export and embeds no figures", async () => {
    const who = await operator(["orders:manage"]);
    const { runId } = await due([who.id], who);

    const result = await fireReportSchedule(runId, new Date(), API_ONLY);
    expect(result).toMatchObject({ status: "SENT", delivered: 1, refused: 0 });

    // A real export job, requested BY the recipient so the link works for them.
    const job = await prisma.transferJob.findFirstOrThrow({
      where: { definitionKey: `report:${SALES.key}` },
    });
    expect(job).toMatchObject({ status: "READY", requestedById: who.id });

    const [event, context] = notifySpy.mock.calls.find(
      (call) => call[0] === "report_schedule.delivered",
    )!;
    expect(event).toBe("report_schedule.delivered");
    expect(context.downloadUrl).toMatch(/^https:\/\/api\.test\/admin\/exports\/download\/.+/);
    // The figures are in the FILE. A message carrying them would be the second
    // rendering T43.3d deleted.
    //
    // The RENDERED fields, not the whole context: `downloadUrl` ends in a fresh
    // 43-character token, and searching random text for a two-character figure
    // finds it about once in a hundred runs (#676). The URL is covered by the
    // shape assertion above, which is what actually forbids a figure in it.
    const { downloadUrl: _url, ...rendered } = context;
    expect(JSON.stringify(rendered)).not.toContain("42");
  });

  it("🔴 #349: the link lands on the panel where the instance says where it is", async () => {
    const who = await operator(["orders:manage"]);
    const { runId } = await due([who.id], who);
    await fireReportSchedule(runId, new Date(), {
      ...API_ONLY,
      ADMIN_APP_URL: "https://panel.test/",
    });
    const [, context] = notifySpy.mock.calls.find(
      (call) => call[0] === "report_schedule.delivered",
    )!;
    const link = /^https:\/\/panel\.test\/data\/exports\/download\/([^/]+)$/.exec(
      String(context.downloadUrl),
    );
    expect(link, String(context.downloadUrl)).not.toBeNull();
    // The page has all it needs: the token collects the recipient's own file.
    const file = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${link![1]}`,
      headers: { cookie: who.cookie },
    });
    expect(file.statusCode).toBe(200);
  });

  it("records the firing so a missed delivery is answerable later", async () => {
    const who = await operator(["orders:manage"]);
    const { runId } = await due([who.id], who);
    await fireReportSchedule(runId, new Date(), API_ONLY);

    const run = await prisma.reportScheduleRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: "SENT", delivered: 1, refused: 0 });
    expect(run.finishedAt).not.toBeNull();
  });
});

describe("the standing-disclosure controls (AC2, AC3, AC5)", () => {
  async function dueSchedule(creator: { cookie: string }, recipients: string[]) {
    const created = await post(creator.cookie, body({ recipientIds: recipients }));
    const id = created.json().schedule.id as string;
    await makeDue(id);
    const { enqueued } = await sweep();
    return { scheduleId: id, runId: enqueued[0]! };
  }

  it("DISABLES the schedule when the creator has lost the report's permission", async () => {
    const creator = await operator(["orders:manage"]);
    const reader = await operator(["orders:manage"]);
    const { scheduleId, runId } = await dueSchedule(creator, [reader.id]);

    // The demotion. Everything else about the schedule is unchanged.
    await prisma.roleCapability.deleteMany({ where: { roleId: creator.roleId } });
    await invalidateUser(creator.id);

    const result = await fireReportSchedule(runId, new Date(), API_ONLY);
    expect(result.status).toBe("SKIPPED");
    expect(result.delivered).toBe(0);

    const schedule = await prisma.reportSchedule.findUniqueOrThrow({ where: { id: scheduleId } });
    expect(schedule.isEnabled).toBe(false);
    expect(schedule.disabledReason).toContain("orders.report");
    expect(schedule.disabledAt).not.toBeNull();

    // It does not silently keep running, and it does not silently stop either.
    const told = notifySpy.mock.calls.find((call) => call[0] === "report_schedule.disabled");
    // The schedule's organisation goes with it, so its own people are told.
    expect(told?.[2]).toEqual({ organization: { id: schedule.organizationId, isRoot: true } });
    expect(notifySpy.mock.calls.map((call) => call[0])).not.toContain("report_schedule.delivered");
    expect(await prisma.transferJob.count()).toBe(0);
  });

  it("REFUSES a recipient whose own access narrowed, and reports it", async () => {
    const creator = await operator(["orders:manage"]);
    const kept = await operator(["orders:manage"]);
    const demoted = await operator(["orders:manage"]);
    const { runId } = await dueSchedule(creator, [kept.id, demoted.id]);

    await prisma.roleCapability.deleteMany({ where: { roleId: demoted.roleId } });
    await invalidateUser(demoted.id);

    const result = await fireReportSchedule(runId, new Date(), API_ONLY);
    expect(result).toMatchObject({ status: "PARTIAL", delivered: 1, refused: 1 });

    // Exactly one export was built, for the recipient who may still see it.
    const jobs = await prisma.transferJob.findMany();
    expect(jobs.map((job) => job.requestedById)).toEqual([kept.id]);

    const run = await prisma.reportScheduleRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.reason).toContain(demoted.email);
    expect(notifySpy.mock.calls.map((call) => call[0])).toContain("report_schedule.failed");
  });

  it("a firing that reaches nobody is reported and the schedule KEEPS its cadence", async () => {
    const creator = await operator(["orders:manage"]);
    const demoted = await operator(["orders:manage"]);
    const { scheduleId, runId } = await dueSchedule(creator, [demoted.id]);
    const armed = await prisma.reportSchedule.findUniqueOrThrow({ where: { id: scheduleId } });

    await prisma.roleCapability.deleteMany({ where: { roleId: demoted.roleId } });
    await invalidateUser(demoted.id);

    const result = await fireReportSchedule(runId, new Date(), API_ONLY);
    expect(result.status).toBe("FAILED");

    const after = await prisma.reportSchedule.findUniqueOrThrow({ where: { id: scheduleId } });
    // A failure costs one delivery, never the schedule.
    expect(after.isEnabled).toBe(true);
    expect(after.nextRunAt.getTime()).toBe(armed.nextRunAt.getTime());
    expect(notifySpy.mock.calls.map((call) => call[0])).toContain("report_schedule.failed");
  });

  it("a schedule switched off between the sweep and the send delivers nothing", async () => {
    const who = await operator(["orders:manage"]);
    const { scheduleId, runId } = await dueSchedule(who, [who.id]);
    await prisma.reportSchedule.update({
      where: { id: scheduleId },
      data: { isEnabled: false },
    });

    const result = await fireReportSchedule(runId, new Date(), API_ONLY);
    expect(result.status).toBe("SKIPPED");
    expect(await prisma.transferJob.count()).toBe(0);
  });
});

describe("editing and switching off", () => {
  it("re-arms the next firing from now when the send time moves", async () => {
    const who = await operator(["orders:manage"]);
    const created = await post(who.cookie, body({ recipientIds: [who.id] }));
    const id = created.json().schedule.id as string;
    const before = created.json().schedule.nextRunAt as string;

    const edited = await app.inject({
      method: "PUT",
      url: `/admin/report-schedules/${id}`,
      headers: { cookie: who.cookie },
      payload: body({ recipientIds: [who.id], sendAtMinute: 23 * 60 }),
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().schedule.nextRunAt).not.toBe(before);
  });

  it("switching off records when and why, and keeps the history", async () => {
    const who = await operator(["orders:manage"]);
    const id = (await post(who.cookie, body({ recipientIds: [who.id] }))).json().schedule
      .id as string;

    const off = await app.inject({
      method: "PATCH",
      url: `/admin/report-schedules/${id}/enabled`,
      headers: { cookie: who.cookie },
      payload: { enabled: false },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json().schedule).toMatchObject({ isEnabled: false });
    expect(off.json().schedule.disabledReason).not.toBeNull();

    // A disabled schedule is not swept.
    await makeDue(id);
    expect((await sweep()).claimed).toBe(0);
  });

  it("the run history lists a firing with its outcome, newest first", async () => {
    const who = await operator(["orders:manage"]);
    const id = (await post(who.cookie, body({ recipientIds: [who.id] }))).json().schedule
      .id as string;
    await makeDue(id);
    const { enqueued } = await sweep();
    await fireReportSchedule(enqueued[0]!, new Date(), API_ONLY);

    const runs = await app.inject({
      method: "GET",
      url: `/admin/report-schedules/${id}/runs`,
      headers: { cookie: who.cookie },
    });
    expect(runs.statusCode).toBe(200);
    expect(runs.json().runs[0]).toMatchObject({ status: "SENT", delivered: 1, refused: 0 });
    expect(runs.json().total).toBe(1);
  });
});
