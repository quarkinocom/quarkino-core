import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * Annotations against a report period (M59 T59.4, #402).
 *
 * ## The claim this suite is here to make evidence for
 *
 * "The note is against the PERIOD, not the run." That sentence is free to
 * write and does nothing on its own: an implementation keyed to a run passes
 * every case anybody writes on the day, because on the day the run is still
 * there. It fails a year later, which is the only occasion the feature exists
 * for.
 *
 * So the cases below spend most of their effort on the things that destroy a
 * run: a hard re-run, a dataset invalidation, and a change to the report's own
 * definition between the write and the read. An annotation that comes back
 * through all three is against something durable.
 *
 * The rest is the gate. A note says what a number MEANT, which is a statement
 * about the number and no less sensitive than it — so it is read and written
 * behind the report's own permission, and the cases assert the MESSAGE rather
 * than the status wherever two guards could refuse the same request.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks(), { transactionalEmailQueue: { add: vi.fn() } });
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const annotations = await import("../../src/services/reports/annotations.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { addTestReports, removeTestReports } =
  await import("../../src/services/reports/registry.js");
const { defineReport } = await import("../../src/services/reports/define.js");
const { REMARKABLE } = await import("../../src/services/remarks/remark.service.js");

const {
  REPORT_PERIOD_TARGET,
  createReportAnnotation,
  deleteReportAnnotation,
  listReportAnnotations,
  reportPeriodKey,
  updateReportAnnotation,
} = annotations;

const KEY = "commerce.best_sellers";
const MARCH = { periodStart: "2026-03-01", periodEnd: "2026-03-31" };
const WINDOW = { fromDay: "2026-03-01", toDay: "2026-03-31" };

const uid = () => Math.random().toString(36).slice(2, 10);

interface Actor {
  id: string;
  organizationId: string;
  grants: string[];
}

let app: FastifyInstance;
let actor: Actor;

async function operator(grants: string[], organizationId = ROOT_ORGANIZATION_ID): Promise<Actor> {
  const user = await prisma.user.create({
    data: { email: `annot-${uid()}@x.com`, role: "ADMIN" },
  });
  return { id: user.id, organizationId, grants };
}

function write(
  opts: {
    as?: Actor;
    granularity?: "day" | "month" | "quarter" | "year";
    periodStart?: string;
    periodEnd?: string;
    body?: string;
    parentId?: string;
    isPinned?: boolean;
    key?: string;
  } = {},
) {
  return createReportAnnotation(
    {
      reportKey: opts.key ?? KEY,
      granularity: opts.granularity ?? "month",
      periodStart: opts.periodStart ?? MARCH.periodStart,
      periodEnd: opts.periodEnd ?? MARCH.periodEnd,
      body: opts.body ?? "The spike was the press feature.",
      ...(opts.parentId ? { parentId: opts.parentId } : {}),
      ...(opts.isPinned !== undefined ? { isPinned: opts.isPinned } : {}),
    },
    opts.as ?? actor,
  );
}

function read(
  opts: { as?: Actor; granularity?: "day" | "month"; fromDay?: string; toDay?: string } = {},
) {
  return listReportAnnotations(
    {
      reportKey: KEY,
      granularity: opts.granularity ?? "month",
      fromDay: opts.fromDay ?? WINDOW.fromDay,
      toDay: opts.toDay ?? WINDOW.toDay,
    },
    opts.as ?? actor,
  );
}

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  actor = await operator(["orders.report"]);
});

describe("the period is validated (F-570)", () => {
  const refused = (field: string, messageKey: string) => ({
    statusCode: 422,
    details: { fields: { [field]: messageKey } },
  });

  it("🔴 F-570: refuses an end before the start, naming periodEnd", async () => {
    await expect(
      write({ periodStart: "2026-03-01", periodEnd: "2026-02-01" }),
    ).rejects.toMatchObject(refused("periodEnd", "report.annotation_period_reversed"));
    expect(await prisma.remark.count()).toBe(0);
  });

  it("🔴 F-570: refuses a day that does not exist, naming the field", async () => {
    await expect(
      write({ periodStart: "2026-02-30", periodEnd: "2026-03-31" }),
    ).rejects.toMatchObject(refused("periodStart", "report.annotation_period_invalid"));
    await expect(
      write({ periodStart: "2026-03-01", periodEnd: "2026-13-01" }),
    ).rejects.toMatchObject(refused("periodEnd", "report.annotation_period_invalid"));
  });

  it("🔴 F-570: refuses a start that is not the first day of its period", async () => {
    await expect(
      write({ periodStart: "2026-03-05", periodEnd: "2026-03-31" }),
    ).rejects.toMatchObject(refused("periodStart", "report.annotation_period_misaligned"));
  });

  it("accepts the first day of a month, a quarter, a year and any day", async () => {
    await write({ periodStart: "2026-03-01", periodEnd: "2026-03-31" });
    await write({ granularity: "quarter", periodStart: "2026-04-01", periodEnd: "2026-06-30" });
    await write({ granularity: "year", periodStart: "2026-01-01", periodEnd: "2026-12-31" });
    await write({ granularity: "day", periodStart: "2026-03-05", periodEnd: "2026-03-05" });
    expect(await prisma.remark.count()).toBe(4);
  });

  it("refuses a quarter that starts in the second month of one", async () => {
    await expect(
      write({ granularity: "quarter", periodStart: "2026-02-01", periodEnd: "2026-04-30" }),
    ).rejects.toMatchObject(refused("periodStart", "report.annotation_period_misaligned"));
  });
});

describe("deleting a note deletes its answers (F-572)", () => {
  it("🔴 F-572: leaves no answer whose parent is gone, at any depth, and touches no other note", async () => {
    const root = await write({ body: "root" });
    const reply = await write({ body: "reply", parentId: root.id });
    const deeper = await write({ body: "reply to the reply", parentId: reply.id });
    const sibling = await write({ body: "second reply", parentId: root.id });
    const other = await write({
      periodStart: "2026-02-01",
      periodEnd: "2026-02-28",
      body: "other",
    });

    // Deleting a MIDDLE note takes its own answers and nothing beside it.
    await deleteReportAnnotation(reply.id, actor);
    const afterMiddle = await prisma.remark.findMany({ select: { id: true } });
    expect(afterMiddle.map((row) => row.id).sort()).toEqual([root.id, sibling.id, other.id].sort());
    expect(afterMiddle.map((row) => row.id)).not.toContain(deeper.id);

    // Deleting the ROOT takes the whole thread.
    await deleteReportAnnotation(root.id, actor);
    const left = await prisma.remark.findMany({ select: { id: true, parentId: true } });
    expect(left.map((row) => row.id)).toEqual([other.id]);
    // The invariant itself: every remaining parentId names a row that exists.
    const ids = new Set(left.map((row) => row.id));
    expect(left.filter((row) => row.parentId !== null && !ids.has(row.parentId))).toEqual([]);

    // The count of answers that went with it is on the audit entry.
    const audits = await prisma.auditLog.findMany({
      where: { action: "report_annotation.delete" },
      orderBy: { createdAt: "asc" },
    });
    expect(
      audits.map((row) => (row.metadata as { answersDeleted: number }).answersDeleted),
    ).toEqual([1, 1]);
  });
});

describe("storage — a target type, not a table (AC 1)", () => {
  it("stores the note as a Remark carrying the composed period key", async () => {
    const created = await write();
    const row = await prisma.remark.findUniqueOrThrow({ where: { id: created.id } });

    expect(row.targetType).toBe(REPORT_PERIOD_TARGET);
    expect(row.targetId).toBe(
      reportPeriodKey({
        reportKey: KEY,
        organizationScope: ROOT_ORGANIZATION_ID,
        granularity: "month",
        ...MARCH,
      }),
    );
    // AC 4 — the model's required author, honoured rather than defaulted.
    expect(row.authorId).toBe(actor.id);
    expect(created.author?.id).toBe(actor.id);
  });

  it("adds no table of its own — the whole feature is one targetType", async () => {
    // The Definition of Done's "the diff adds no table", asserted rather than
    // asserted-in-a-review: `Remark` is the only place these rows exist.
    const tables: { table_name: string }[] = await prisma.$queryRawUnsafe(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name LIKE '%annotation%'`,
    );
    expect(tables).toEqual([]);
  });

  it("is not reachable through the generic remark endpoints", async () => {
    // Deliberate, and fail-closed: `REMARKABLE` maps a target type to ONE
    // coarse capability, and a report's gate is per-report. Being absent there
    // means `/admin/remarks` refuses a report period rather than gating it on
    // the wrong permission.
    expect(Object.keys(REMARKABLE)).not.toContain(REPORT_PERIOD_TARGET);
  });
});

describe("against the period, not the run (AC 2)", () => {
  it("survives a hard re-run and a cache flush", async () => {
    await runReport({ key: KEY, from: WINDOW.fromDay, to: WINDOW.toDay }, actor);
    const created = await write({ body: "Warehouse moved on the 12th." });

    // A new answer computed from scratch, and then every cached answer for the
    // dataset thrown away. An annotation keyed to a run — or to the cache entry
    // it was written under — is gone by this line.
    await runReport({ key: KEY, from: WINDOW.fromDay, to: WINDOW.toDay, refresh: "hard" }, actor);
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");

    const { annotations: after } = await read();
    expect(after.map((a) => a.id)).toEqual([created.id]);
    expect(after[0]?.body).toBe("Warehouse moved on the 12th.");
  });

  it("survives the report's definition being replaced underneath it", async () => {
    // The half a re-run cannot show. A definition is frozen at boot, so this
    // does what a deploy does: takes the report out of the registry and puts a
    // DIFFERENT one back under the same key — new columns, a narrower set of
    // granularities, another cache dataset. Next year's reader is reading a
    // report that has been rewritten twice, which is the only reason the note
    // is worth keeping.
    const spec = {
      key: "commerce.annotated_example",
      label: "Annotated example",
      category: "commerce" as const,
      permission: "orders.report",
      filterSchema: { type: "object" as const, properties: {}, additionalProperties: false },
      defaultRangeDays: 30,
      granularities: ["month", "quarter"] as const,
      cachePolicy: { dataset: "orders" as const, openPeriodTtlSeconds: 60 },
      scope: {
        kind: "scoped" as const,
        permission: "orders.report",
        ownerNote: "Nothing here has an operator-owner column; an :own grant is refused.",
      },
      columns: [{ key: "period", label: "Period", type: "text" as const }],
      run: () => Promise.resolve({ rows: [] }),
    };
    addTestReports([defineReport({ ...spec, granularities: [...spec.granularities] })]);
    try {
      const created = await createReportAnnotation(
        { reportKey: spec.key, granularity: "month", ...MARCH, body: "before the rewrite" },
        actor,
      );

      removeTestReports([spec.key]);
      addTestReports([
        defineReport({
          ...spec,
          label: "Annotated example, rewritten",
          granularities: ["month"],
          columns: [
            { key: "period", label: "Period", type: "text" },
            { key: "invented", label: "Invented", type: "integer" },
          ],
          cachePolicy: { dataset: "inventory", openPeriodTtlSeconds: 30 },
        }),
      ]);

      const { annotations: after } = await listReportAnnotations(
        { reportKey: spec.key, granularity: "month", ...WINDOW },
        actor,
      );
      expect(after.map((a) => a.id)).toEqual([created.id]);
      expect(after[0]?.body).toBe("before the rewrite");
    } finally {
      removeTestReports([spec.key]);
    }
  });
});

describe("the intersecting read (AC 3)", () => {
  it("returns every period overlapping the window and nothing else", async () => {
    const inside = await write({ body: "March" });
    const before = await write({
      body: "February",
      periodStart: "2026-02-01",
      periodEnd: "2026-02-28",
    });
    const after = await write({
      body: "April",
      periodStart: "2026-04-01",
      periodEnd: "2026-04-30",
    });

    const march = await read();
    expect(march.annotations.map((a) => a.id)).toEqual([inside.id]);

    // A window spanning all three finds all three — the same read, widened.
    const quarter = await read({ fromDay: "2026-02-01", toDay: "2026-04-30" });
    expect(quarter.annotations.map((a) => a.id).sort()).toEqual(
      [inside.id, before.id, after.id].sort(),
    );
  });

  it("includes a period that only overlaps the window's edge", async () => {
    // The boundary an inclusive/exclusive slip breaks: a period ending on the
    // window's first day intersects it, and a period ending the day before
    // does not.
    const touching = await write({
      periodStart: "2026-02-01",
      periodEnd: "2026-03-01",
      body: "ends on the first",
    });
    await write({
      periodStart: "2026-01-01",
      periodEnd: "2026-02-28",
      body: "ends the day before",
    });
    const { annotations: found } = await read();
    expect(found.map((a) => a.id)).toEqual([touching.id]);
  });

  it("costs one query however many periods the window holds", async () => {
    for (const day of ["01", "05", "09", "17", "28"]) {
      await write({
        granularity: "day",
        periodStart: `2026-03-${day}`,
        periodEnd: `2026-03-${day}`,
      });
    }
    const spy = vi.spyOn(prisma.remark, "findMany");
    try {
      const { annotations: days } = await read({ granularity: "day" });
      expect(days).toHaveLength(5);
      // One, not one per bucket. A year of days is 365 round trips the other way.
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("does not answer one granularity's window with another's notes", async () => {
    await write({ granularity: "day", periodStart: "2026-03-05", periodEnd: "2026-03-05" });
    const { annotations: months } = await read({ granularity: "month" });
    expect(months).toEqual([]);
  });
});

describe("🔒 the gate is the report's own permission (AC 5)", () => {
  it("refuses a caller who cannot run the report — with the report catalogue's own 404", async () => {
    // Holds a report right — just not THIS report's — so the only check it
    // fails is the one under test.
    const stranger = await operator(["users.report"]);

    // 🔴 404, not 403 (#998). `listReports` publishes only what the caller's
    // grants cover, and this surface is reachable with a GET — so a refusal
    // that said "that report exists, but no" would be the cheapest way to
    // recover the set the catalogue withholds.
    //
    // The same argument the ORGANISATION dimension of this file already makes
    // four tests below: "404 and not 403: the same answer a made-up id gives,
    // so the id space says nothing". This is that sentence applied to the key
    // space instead of the id space.
    const expected = { statusCode: 404, messageKey: "report.unknown_report" };
    await expect(read({ as: stranger })).rejects.toMatchObject(expected);
    await expect(write({ as: stranger })).rejects.toMatchObject(expected);

    // The premise: the SAME calls succeed for a caller who holds the report's
    // permission, so the 404 is this gate answering and not a missing report.
    const held = await operator(["orders.report"]);
    await expect(read({ as: held })).resolves.toBeTruthy();
  });

  it("refuses on an UNSCOPED report, where nothing else would (sabotage-verified)", async () => {
    // The case that makes this gate load-bearing rather than decorative.
    //
    // For a SCOPED report the scope resolution refuses an ungranted caller on
    // its own, with the same message — so removing the check above leaves every
    // other case in this file green. `notifications.provider_cost` is
    // `unscoped`: `resolveScope` returns null without asking anything, and
    // `holdsReportPermission` is the only thing between a caller and the notes
    // on what the instance spent.
    const UNSCOPED = "notifications.provider_cost";
    const wrong = await operator(["orders.report"]);
    const right = await operator(["notifications.report"]);

    const refused = { statusCode: 404, messageKey: "report.unknown_report" };
    await expect(
      listReportAnnotations({ reportKey: UNSCOPED, granularity: "month", ...WINDOW }, wrong),
    ).rejects.toMatchObject(refused);
    await expect(
      createReportAnnotation(
        { reportKey: UNSCOPED, granularity: "month", ...MARCH, body: "twilio raised sms" },
        wrong,
      ),
    ).rejects.toMatchObject(refused);

    const written = await createReportAnnotation(
      { reportKey: UNSCOPED, granularity: "month", ...MARCH, body: "twilio raised sms" },
      right,
    );
    await expect(updateReportAnnotation(written.id, wrong, { body: "no" })).rejects.toMatchObject(
      refused,
    );
    await expect(deleteReportAnnotation(written.id, wrong)).rejects.toMatchObject(refused);
  });

  it("refuses editing and deleting somebody else's, too", async () => {
    const created = await write();
    const stranger = await operator(["users.report"]);

    await expect(
      updateReportAnnotation(created.id, stranger, { body: "no" }),
    ).rejects.toMatchObject({ statusCode: 404, messageKey: "report.unknown_report" });
    await expect(deleteReportAnnotation(created.id, stranger)).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "report.unknown_report",
    });
  });

  it("lets a colleague who may run the report read the note but not edit it", async () => {
    const created = await write();
    const colleague = await operator(["orders.report"]);

    const { annotations: theirs } = await read({ as: colleague });
    expect(theirs.map((a) => a.id)).toEqual([created.id]);
    // `Remark`'s own rule, unchanged: edited by the person who stands behind it.
    await expect(
      updateReportAnnotation(created.id, colleague, { body: "no" }),
    ).rejects.toMatchObject({ messageKey: "remark.not_yours" });
  });

  it("hides another organisation's note behind a 404, not a 403", async () => {
    const other = await prisma.organization.create({
      data: { id: `org_${uid()}`, key: `k_${uid()}`, name: "Other" },
    });
    const theirs = await write({ as: await operator(["orders.report"], other.id) });

    const { annotations: mine } = await read();
    expect(mine).toEqual([]);
    // 404 and not 403: the same answer a made-up id gives, so the id space
    // says nothing about which periods another tenant has written against.
    await expect(updateReportAnnotation(theirs.id, actor, { body: "no" })).rejects.toMatchObject({
      messageKey: "remark.not_found",
    });
  });

  it("keeps a cross-organisation reader's notes apart from one tenant's", async () => {
    // `all_orgs` is a different set of figures, so it is a different period —
    // the same distinction the cache key already draws.
    const global = await operator(["orders.report:all_orgs"]);
    const theirs = await write({ as: global, body: "every shop" });
    await write({ body: "this shop" });

    expect((await read({ as: global })).annotations.map((a) => a.body)).toEqual(["every shop"]);
    expect((await read()).annotations.map((a) => a.body)).toEqual(["this shop"]);
    await expect(updateReportAnnotation(theirs.id, actor, { body: "no" })).rejects.toMatchObject({
      messageKey: "remark.not_found",
    });
  });

  it("refuses an unknown report, and a granularity a known one does not offer", async () => {
    await expect(write({ key: "nope.invented" })).rejects.toMatchObject({
      messageKey: "report.unknown_report",
    });
    // `commerce.returns_by_reason` offers month, quarter and year — a claim is
    // not a daily quantity — so a note against one of its DAYS is a note
    // against a period that report will never render.
    await expect(
      write({ key: "commerce.returns_by_reason", granularity: "day" }),
    ).rejects.toMatchObject({ messageKey: "report_schedule.unsupported_granularity" });
  });
});

describe("pinning and threading are Remark's, not a second implementation (AC 6)", () => {
  it("sorts pinned first regardless of age, then newest", async () => {
    const oldest = await write({ body: "oldest", isPinned: true });
    await new Promise((r) => setTimeout(r, 5));
    const middle = await write({ body: "middle" });
    await new Promise((r) => setTimeout(r, 5));
    const newest = await write({ body: "newest" });

    const { annotations: sorted } = await read();
    expect(sorted.map((a) => a.id)).toEqual([oldest.id, newest.id, middle.id]);
  });

  it("carries the FIRST annotation's id on a reply to a reply", async () => {
    const root = await write({ body: "root" });
    const reply = await write({ body: "reply", parentId: root.id });
    const nested = await write({ body: "nested", parentId: reply.id });

    expect(reply.threadRootId).toBe(root.id);
    // The denormalised root, so a thread stays one query however deep it goes.
    expect(nested.threadRootId).toBe(root.id);
    expect(nested.parentId).toBe(reply.id);
  });

  it("refuses a parent from another period", async () => {
    const february = await write({ periodStart: "2026-02-01", periodEnd: "2026-02-28" });
    await expect(write({ parentId: february.id })).rejects.toMatchObject({
      messageKey: "remark.parent_not_found",
    });
  });

  it("tells the author when a mention notified nobody", async () => {
    // Honest rather than silent: `resolveMentions` asks whether the mentioned
    // operator may read the TARGET, and it does not know `report_period`. So a
    // mention reaches nobody, and the author is told rather than believing a
    // colleague was called.
    const mentioned = await prisma.user.create({
      data: { email: `m-${uid()}@x.com`, role: "ADMIN", username: `h${uid()}` },
    });
    const created = await write({ body: `ask @${mentioned.username}` });
    expect(created.mentionsNotDelivered).toContain(mentioned.username?.toLowerCase());
  });
});

describe("the note travels with the figures, from outside the cache", () => {
  async function cookie(): Promise<string> {
    const user = await prisma.user.create({
      data: { email: `sa-${uid()}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(user.id, "super_admin");
    return `access_token=${app.jwt.sign({ userId: user.id })}`;
  }

  it("appears under a CACHED answer written before it existed", async () => {
    const c = await cookie();
    const url = `/admin/reports/${KEY}?from=2026-03-01&to=2026-03-31&granularity=month`;

    const first = await app.inject({ method: "GET", url, headers: { cookie: c } });
    expect(first.statusCode).toBe(200);
    expect(first.json().annotations).toEqual([]);

    const created = await app.inject({
      method: "POST",
      url: `/admin/reports/${KEY}/annotations`,
      headers: { cookie: c },
      payload: { granularity: "month", ...MARCH, body: "Press feature ran on the 4th." },
    });
    expect(created.statusCode).toBe(201);

    // The same request again, served from the cache written BEFORE the note.
    // Folded into `meta` it would be frozen there and invisible until something
    // invalidated a cache with no reason to be invalidated.
    const second = await app.inject({ method: "GET", url, headers: { cookie: c } });
    expect(second.json().annotations).toMatchObject([{ body: "Press feature ran on the 4th." }]);

    const id = created.json().annotation.id;
    const patched = await app.inject({
      method: "PATCH",
      url: `/admin/reports/annotations/${id}`,
      headers: { cookie: c },
      payload: { isPinned: true },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().annotation.isPinned).toBe(true);

    const removed = await app.inject({
      method: "DELETE",
      url: `/admin/reports/annotations/${id}`,
      headers: { cookie: c },
    });
    expect(removed.statusCode).toBe(204);
    const third = await app.inject({ method: "GET", url, headers: { cookie: c } });
    expect(third.json().annotations).toEqual([]);
  });
});
