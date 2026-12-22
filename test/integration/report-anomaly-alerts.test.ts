import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";
import type { ReportCell, ReportResult } from "../../src/services/reports/types.js";

/**
 * Anomaly alerts on the existing scheduler (M59 T59.3, #403).
 *
 * ## Why almost every case here asserts a RECORDED OUTCOME rather than a silence
 *
 * Three of this feature's outcomes send nothing: the figure is inside its band,
 * the comparison window has no baseline, and the figure is still outside after
 * having already been alerted on. A test that asserted only "no notification was
 * sent" cannot tell those apart — so the no-baseline guard could be deleted
 * entirely and the quiet-case assertion would stay green, which is the same
 * instrument problem as counting rows to prove a write did not happen.
 *
 * `ReportScheduleRun.anomalyOutcome` exists for exactly this. Every case below
 * asserts the outcome the run recorded, and the notification count second.
 *
 * ## Why the metric is driven from the test
 *
 * The interesting behaviour is over SEVERAL consecutive firings — a single run
 * cannot show a re-alert, and AC 4 is entirely about what the fifth one does.
 * So the test report reads its figure from a map keyed by the window it is
 * asked for, and the test sets the two windows the service will actually
 * compute, through the same `scheduledWindow` the service uses. A fixture that
 * guessed at those windows would pass or fail on the day it ran.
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
const { validateAnomalyRule } = await import("../../src/services/reports/anomaly.js");
const { scheduledWindow } = await import("../../src/services/reports/schedule-cadence.js");
const { comparisonWindow } = await import("../../src/services/reports/series.js");
const { windowBounds } = await import("../../src/services/reports/period.js");
const { resolvedReportPeriodOptions } =
  await import("../../src/services/settings/report-settings.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { Prisma } = await import("../../src/generated/prisma/client.js");

let app: FastifyInstance;

/** What the watched report will answer for a given window's first day. */
const figures = new Map<string, number>();

const WATCHED = defineReport({
  key: "test.anomaly_watched",
  label: "Watched figure",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", additionalProperties: false, properties: {} },
  defaultRangeDays: 7,
  granularities: ["day"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: { kind: "unscoped", reason: "a synthetic report for the anomaly tests." },
  alertMetrics: ["figure"],
  columns: [{ key: "figure", label: "Figure", type: "integer" }],
  run: (ctx): Promise<ReportResult> => {
    const value = figures.get(ctx.window.fromDay);
    // Absent rather than zero when the window has no figure: that is the
    // no-baseline case, and a zero would be a baseline OF zero, which is a
    // different fact and would divide rather than refuse.
    const meta: Record<string, ReportCell> = value === undefined ? {} : { figure: value };
    return Promise.resolve({ rows: value === undefined ? [] : [{ figure: value }], meta });
  },
});

/** A report that declares no alertable metric, for the refusal case. */
const UNWATCHABLE = defineReport({
  key: "test.anomaly_unwatchable",
  label: "Not watchable",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", additionalProperties: false, properties: {} },
  defaultRangeDays: 7,
  granularities: ["day"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: { kind: "unscoped", reason: "a synthetic report for the anomaly tests." },
  columns: [{ key: "figure", label: "Figure", type: "integer" }],
  run: () => Promise.resolve({ rows: [{ figure: 1 }], meta: { figure: 1 } }),
});

/**
 * WATCHED, narrowed on an operator-owner column (F-082): an `:own` grant sees
 * only its own rows, so its figure is not the one an unscoped creator sees.
 * `run` stands in for the narrowing by answering 1 to an `:own` caller.
 */
const OWNED = defineReport({
  key: "test.anomaly_owned",
  label: "Watched, per owner",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", additionalProperties: false, properties: {} },
  defaultRangeDays: 7,
  granularities: ["day"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: {
    kind: "scoped",
    permission: "orders.report",
    owner: { field: "authorId", column: Prisma.raw('"author_id"') },
  },
  alertMetrics: ["figure"],
  columns: [{ key: "figure", label: "Figure", type: "integer" }],
  run: (ctx): Promise<ReportResult> => {
    const value = ctx.scope?.scope === "own" ? 1 : figures.get(ctx.window.fromDay);
    const meta: Record<string, ReportCell> = value === undefined ? {} : { figure: value };
    return Promise.resolve({ rows: value === undefined ? [] : [{ figure: value }], meta });
  },
});

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  addTestReports([WATCHED, UNWATCHABLE, OWNED]);
});

afterAll(async () => {
  removeTestReports([WATCHED.key, UNWATCHABLE.key, OWNED.key]);
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  figures.clear();
  notifySpy.mockClear();
});

afterEach(() => {
  vi.clearAllMocks();
});

let sequence = 0;

async function operator(capabilities: Capability[] = ["orders:manage"]) {
  sequence += 1;
  const key = `m59_anomaly_role_${process.pid}_${sequence}`;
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

/**
 * The two windows one firing at `at` will actually ask about.
 *
 * Computed through the SAME functions the service uses — `scheduledWindow` for
 * the delivery window, `comparisonWindow` for the baseline — rather than by
 * arithmetic that looks equivalent. It is not equivalent: the bounds are taken
 * in the reporting timezone and the comparison ends the millisecond before the
 * current window begins, so a hand-rolled "seven days earlier" is off by a day
 * in one direction or the other depending on the zone, and every case here
 * would then report NO_BASELINE for a fixture that looked correct.
 */
async function windowsFor(at: Date, rangeDays = 7) {
  const period = await resolvedReportPeriodOptions(null);
  const current = scheduledWindow(at, rangeDays, period.timeZone);
  const bounds = windowBounds(current.from, current.to, period.timeZone);
  const previous = comparisonWindow(
    { fromDay: current.from, toDay: current.to, ...bounds },
    "previous_period",
    period,
  )!;
  return { current, previous: { from: previous.fromDay, to: previous.toDay } };
}

/** Set the figure for a window, and retire whatever was cached under it. */
async function setFigure(window: { from: string }, value: number | undefined) {
  if (value === undefined) figures.delete(window.from);
  else figures.set(window.from, value);
  // The cache outlives the change, and this suite deliberately moves a figure
  // between firings — without the bump the second firing is served the first
  // one's answer and every re-alert case would prove nothing.
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
}

interface ScheduleOpts {
  reportKey?: string;
  rule?: unknown;
  recipientIds?: string[];
  creatorId?: string;
  actor?: { id: string; organizationId: string; grants: string[] };
}

async function schedule(who: Awaited<ReturnType<typeof operator>>, opts: ScheduleOpts = {}) {
  return createReportSchedule(
    {
      name: `Watch ${(sequence += 1)}`,
      reportKey: opts.reportKey ?? WATCHED.key,
      filters: {},
      granularity: null,
      calendar: null,
      rangeDays: 7,
      cadence: "DAILY",
      sendAtMinute: 7 * 60,
      dayOfWeek: null,
      dayOfMonth: null,
      format: "CSV",
      // `in`, not `??` — an explicit `rule: null` means "this schedule watches
      // nothing", which is the ordinary case and is exactly what one test below
      // is about. `??` would silently replace it with the default rule.
      anomalyRule: ("rule" in opts
        ? opts.rule
        : {
            metric: "figure",
            comparison: "previous_period",
            band: { belowPercent: 20, abovePercent: 20 },
            reAlert: "once_until_recovered",
          }) as never,
      recipientIds: opts.recipientIds ?? [who.id],
    },
    opts.actor ?? who.actor,
  );
}

/** One whole firing: make it due, sweep, fire, and hand back the run row. */
async function fire(scheduleId: string, at = new Date()) {
  await prisma.reportSchedule.update({
    where: { id: scheduleId },
    data: { nextRunAt: new Date(at.getTime() - 60_000) },
  });
  const enqueued: string[] = [];
  // 🔴 AC 8. The alert rides the EXISTING sweep. There is no second scan
  // function to call, and this helper is the proof: every case below reaches an
  // alert through `scanDueReportSchedules` and `fireReportSchedule`, the two
  // functions M43 already had.
  await scanDueReportSchedules(at, (runId) => {
    enqueued.push(runId);
    return Promise.resolve();
  });
  expect(enqueued).toHaveLength(1);
  await fireReportSchedule(enqueued[0]!, at);
  return prisma.reportScheduleRun.findUniqueOrThrow({ where: { id: enqueued[0]! } });
}

const anomalyCalls = () =>
  notifySpy.mock.calls.filter((call) => call[0] === "report_schedule.anomaly");

// --- AC 1: the rule is declared, and an absolute band is refused BY NAME ----

describe("an anomaly rule is a declared comparison against a declared band (AC 1)", () => {
  it("takes a metric, a comparison window and a percentage band", () => {
    const rule = validateAnomalyRule(WATCHED, {
      metric: "figure",
      comparison: "previous_period",
      band: { belowPercent: 20 },
      reAlert: "once_until_recovered",
    });
    expect(rule).toEqual({
      metric: "figure",
      comparison: "previous_period",
      band: { belowPercent: 20 },
      reAlert: "once_until_recovered",
    });
  });

  it("🔴 refuses an ABSOLUTE band by name — a threshold with no unit must not exist", () => {
    expect(
      () =>
        validateAnomalyRule(WATCHED, {
          metric: "figure",
          comparison: "previous_period",
          band: { belowAbsolute: 100 },
          reAlert: "once_until_recovered",
        }),
      // The MESSAGE KEY and its parameter, not the status. Every refusal here
      // is a 400, so asserting the status would pass on any of eight guards.
    ).toThrow(
      expect.objectContaining({
        messageKey: "report_schedule.anomaly_unknown_field",
        messageParams: { field: "band.belowAbsolute" },
      }),
    );
  });

  it("🔴 refuses a band so wide nothing reaches it — and the ceiling is on the WIRE", async () => {
    // The empty band below is refused in the service; this one is refused by the
    // request schema, because a percentage has no natural upper bound and the
    // service has no figure to compare it against. Both are the same defect —
    // a rule that cannot fire is silence wearing a rule's clothes.
    const who = await operator();
    const cookie = `access_token=${app.jwt.sign({ userId: who.id })}`;
    const withBand = (abovePercent: number) =>
      app.inject({
        method: "POST",
        url: "/admin/report-schedules/",
        headers: { cookie },
        payload: {
          name: `Ceiling ${abovePercent}`,
          reportKey: WATCHED.key,
          cadence: "DAILY",
          sendAtMinute: 7 * 60,
          recipientIds: [who.id],
          anomalyRule: {
            metric: "figure",
            comparison: "previous_period",
            band: { abovePercent },
            reAlert: "once_until_recovered",
          },
        },
      });

    // The accepted case first, and one percent under the edge rather than a
    // comfortable 20: without it a refusal proves only that SOMETHING in this
    // payload is wrong, and the assertion would stay green with the bound gone.
    expect((await withBand(9_999)).statusCode).toBe(201);
    expect((await withBand(10_001)).statusCode).toBe(400);
  });

  it("refuses a band with no edge — a rule that can never fire is silence in disguise", () => {
    expect(() =>
      validateAnomalyRule(WATCHED, {
        metric: "figure",
        comparison: "previous_period",
        band: {},
        reAlert: "once_until_recovered",
      }),
    ).toThrow();
  });

  it("refuses a metric the report does not declare alertable", () => {
    expect(() =>
      validateAnomalyRule(WATCHED, {
        metric: "figur",
        comparison: "previous_period",
        band: { belowPercent: 20 },
        reAlert: "once_until_recovered",
      }),
    ).toThrow();
  });

  it("refuses any rule at all on a report that declares no alertable metric", () => {
    expect(() =>
      validateAnomalyRule(UNWATCHABLE, {
        metric: "figure",
        comparison: "previous_period",
        band: { belowPercent: 20 },
        reAlert: "once_until_recovered",
      }),
    ).toThrow();
  });

  it("declares no learned baseline anywhere — no model, by construction (D59.2)", () => {
    // Structural, and deliberately crude: the whole point of D59.2 is that
    // nothing here computes a standard deviation or a moving average, and the
    // cheapest way to keep that true is to notice the day somebody adds one.
    const source = readFileSync("src/services/reports/anomaly.ts", "utf8");
    expect(source).not.toMatch(/stddev|standardDeviation|movingAverage|Math\.sqrt/i);
  });
});

// --- AC 2 / AC 3: it alerts when it should, and is silent when it should not

describe("the band decides, and the quiet case is quiet (AC 2, AC 3)", () => {
  it("sends one alert naming the metric, both values and the band", async () => {
    const who = await operator();
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 50);

    const created = await schedule(who);
    const run = await fire(created.id);

    expect(run.anomalyOutcome).toBe("ALERTED");
    const calls = anomalyCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toMatchObject({
      metric: "figure",
      current: "50",
      baseline: "100",
      percent: "-50",
      direction: "below",
      band: "20% below",
    });
  });

  it("🔴 sends nothing when the figure is INSIDE the band, and records that it looked", async () => {
    const who = await operator();
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 95);

    const created = await schedule(who);
    const run = await fire(created.id);

    // The outcome, not the silence. Three different paths send nothing, and an
    // assertion on the count alone cannot say which one produced this one — so
    // the band check could be missing entirely and still pass here.
    expect(run.anomalyOutcome).toBe("INSIDE_BAND");
    expect(anomalyCalls()).toHaveLength(0);
  });

  it("alerts on a rise as well as a fall, when the band declares one", async () => {
    const who = await operator();
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 300);

    const created = await schedule(who);
    const run = await fire(created.id);
    expect(run.anomalyOutcome).toBe("ALERTED");
    expect(anomalyCalls()[0]![1]).toMatchObject({ direction: "above", percent: "200" });
  });
});

// --- AC 4: a continuing anomaly does not alert five times -------------------

describe("🔴 a continuing anomaly alerts once, not on every firing (AC 4)", () => {
  it("alerts on the first firing outside the band and stays quiet for the next four", async () => {
    const who = await operator();
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 40);

    const created = await schedule(who);
    const outcomes: (string | null)[] = [];
    for (let i = 0; i < 5; i += 1) {
      const run = await fire(created.id, new Date(Date.now() + i * 1000));
      outcomes.push(run.anomalyOutcome);
    }

    // One ALERTED, then four STILL_OUTSIDE. An alert that repeated every hour
    // would be muted in week two, and a muted alert is worse than one that
    // never existed because everybody still believes it is watching.
    expect(outcomes).toEqual([
      "ALERTED",
      "STILL_OUTSIDE",
      "STILL_OUTSIDE",
      "STILL_OUTSIDE",
      "STILL_OUTSIDE",
    ]);
    expect(anomalyCalls()).toHaveLength(1);
  });

  it("re-arms once the figure comes back inside — RECOVERED is its own outcome", async () => {
    const who = await operator();
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 40);

    const created = await schedule(who);
    expect((await fire(created.id)).anomalyOutcome).toBe("ALERTED");
    expect((await fire(created.id, new Date(Date.now() + 1000))).anomalyOutcome).toBe(
      "STILL_OUTSIDE",
    );

    await setFigure(current, 100);
    // Coming back inside is an EVENT, not merely the absence of one: it is what
    // makes the alert safe to be quiet about, so it is recorded distinctly from
    // an ordinary inside-the-band firing.
    expect((await fire(created.id, new Date(Date.now() + 2000))).anomalyOutcome).toBe("RECOVERED");

    await setFigure(current, 40);
    expect((await fire(created.id, new Date(Date.now() + 3000))).anomalyOutcome).toBe("ALERTED");
    expect(anomalyCalls()).toHaveLength(2);
  });
});

describe("the alert's own promise: a word when the figure is back inside (F-573)", () => {
  const recoveredCalls = () =>
    notifySpy.mock.calls.filter((call) => call[0] === "report_schedule.recovered");

  it("🔴 F-573: sends report_schedule.recovered once, on the RECOVERED firing, and not on the ones around it", async () => {
    const who = await operator();
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 40);

    const created = await schedule(who);
    expect((await fire(created.id)).anomalyOutcome).toBe("ALERTED");
    expect((await fire(created.id, new Date(Date.now() + 1000))).anomalyOutcome).toBe(
      "STILL_OUTSIDE",
    );
    expect(recoveredCalls(), "nothing to say while it is still outside").toHaveLength(0);

    await setFigure(current, 100);
    expect((await fire(created.id, new Date(Date.now() + 2000))).anomalyOutcome).toBe("RECOVERED");
    expect(recoveredCalls()).toHaveLength(1);
    const [, variables] = recoveredCalls()[0]!;
    expect(variables).toMatchObject({ metric: "figure", current: "100", baseline: "100" });

    // Inside again: the ordinary quiet outcome sends nothing more.
    expect((await fire(created.id, new Date(Date.now() + 3000))).anomalyOutcome).toBe(
      "INSIDE_BAND",
    );
    expect(recoveredCalls()).toHaveLength(1);
  });
});

// --- AC 5: no baseline is not an infinite rise ------------------------------

describe("🔴 an absent baseline is not an anomaly (AC 5)", () => {
  it("fires nothing and records NO_BASELINE — distinct from the quiet case", async () => {
    const who = await operator();
    const { current, previous } = await windowsFor(new Date());
    // A new shop: this window has a figure, the one before it does not exist.
    await setFigure(previous, undefined);
    await setFigure(current, 500);

    const created = await schedule(who);
    const run = await fire(created.id);

    // Dividing by an absent baseline would read as an infinite rise and alert
    // on every new shop, every new product and every first month — which is how
    // an alerting feature comes to be switched off before anybody trusts it.
    expect(run.anomalyOutcome).toBe("NO_BASELINE");
    expect(anomalyCalls()).toHaveLength(0);
  });

  it("records METRIC_MISSING when the report stops producing the figure", async () => {
    const who = await operator();
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 100);
    const created = await schedule(who);

    // The rule was legal when it was written; the report has moved on. Silent
    // is the only safe behaviour, and recorded is what makes it findable.
    figures.clear();
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
    const run = await fire(created.id);
    expect(run.anomalyOutcome).toBe("METRIC_MISSING");
    expect(anomalyCalls()).toHaveLength(0);
  });
});

// --- AC 6: a report that has left the registry ------------------------------

describe("a schedule whose report is gone is skipped, not fatal (AC 6)", () => {
  it("records REPORT_GONE and leaves the sweep intact", async () => {
    const who = await operator();
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 100);
    const created = await schedule(who);

    // Renamed, retired, put behind a feature flag — the schedule outlives it.
    removeTestReports([WATCHED.key]);
    try {
      const run = await fire(created.id);
      expect(run.status).toBe("SKIPPED");
      expect(run.reason).toMatch(/no longer registered/);
      expect(run.anomalyOutcome).toBe("REPORT_GONE");
    } finally {
      addTestReports([WATCHED]);
    }
  });
});

// --- AC 7: an alert is a figure, and a figure is the report in miniature ----

describe("🔒 an alert reaches only somebody who could run the report (AC 7)", () => {
  it("does not alert a recipient who has since lost the report's permission", async () => {
    const creator = await operator();
    const recipient = await operator();
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 40);

    const created = await schedule(creator, { recipientIds: [creator.id, recipient.id] });

    // Demoted after the schedule was written — the case a check at write time
    // alone cannot catch, and the reason this is re-resolved at every firing.
    await prisma.roleCapability.deleteMany({ where: { roleId: recipient.roleId } });
    await invalidateUser(recipient.id);

    const run = await fire(created.id);
    expect(run.anomalyOutcome).toBe("ALERTED");

    const told = anomalyCalls().map((call) => call[2]?.admin);
    // The pair, both directions: the creator is told and the demoted recipient
    // is not. Asserting only the absence would pass if nobody were told at all.
    expect(told).toContain(creator.email);
    expect(told).not.toContain(recipient.email);
  });
});

describe("🔒 F-082 — an alert carries the figure only to somebody whose figure it is", () => {
  it("does not send the creator's whole-shop figure to a recipient whose grant is :own", async () => {
    const creator = await operator();
    const narrow = await operator();
    // The same capability, granted `:own`: the recipient may run the report,
    // over their own rows only.
    await prisma.roleCapability.updateMany({
      where: { roleId: narrow.roleId },
      data: { scope: "own" },
    });
    await invalidateUser(narrow.id);
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 40);

    const created = await schedule(creator, {
      reportKey: OWNED.key,
      recipientIds: [creator.id, narrow.id],
    });
    const run = await fire(created.id);
    expect(run.anomalyOutcome).toBe("ALERTED");

    const told = anomalyCalls().map((call) => call[2]?.admin);
    // Both directions: the creator, whose figure it is, is told; the narrower
    // recipient is not handed a total their own run would never show them.
    expect(told).toContain(creator.email);
    expect(told, "a figure wider than the recipient's own reach").not.toContain(narrow.email);
  });
});

// --- AC 8: no second scheduler ----------------------------------------------

describe("the alert rides the existing sweep (AC 8)", () => {
  it("registers no queue of its own", () => {
    // A second scheduler is a milestone failure rather than an implementation
    // detail, and the cheapest structural evidence is that nothing was added to
    // the queue vocabulary: every alert in this file arrived through
    // `scanDueReportSchedules` and `fireReportSchedule`.
    const names = readFileSync("src/lib/queue/queue-names.ts", "utf8");
    expect(names).not.toMatch(/anomal/i);
    const anomaly = readFileSync("src/services/reports/anomaly.ts", "utf8");
    expect(anomaly).not.toMatch(/Queue|enqueue|repeatable/);
  });
});

// --- the signature covers the rule ------------------------------------------

describe("two schedules differing only in their band are two schedules", () => {
  it("does not refuse the second as a duplicate of the first", async () => {
    const who = await operator();
    await schedule(who, {
      rule: {
        metric: "figure",
        comparison: "previous_period",
        band: { belowPercent: 20 },
        reAlert: "once_until_recovered",
      },
    });
    // Without the rule in the signature these two hash identically and the
    // second is refused — which would read to an operator as their alert
    // silently becoming somebody else's.
    await expect(
      schedule(who, {
        rule: {
          metric: "figure",
          comparison: "previous_period",
          band: { belowPercent: 50 },
          reAlert: "once_until_recovered",
        },
      }),
    ).resolves.toMatchObject({ reportKey: WATCHED.key });
  });

  it("still refuses a genuine duplicate — the same rule written in another key order", async () => {
    const who = await operator();
    await schedule(who, {
      rule: {
        metric: "figure",
        comparison: "previous_period",
        band: { belowPercent: 20, abovePercent: 30 },
        reAlert: "once_until_recovered",
      },
    });
    await expect(
      schedule(who, {
        rule: {
          reAlert: "once_until_recovered",
          band: { abovePercent: 30, belowPercent: 20 },
          comparison: "previous_period",
          metric: "figure",
        },
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});

// --- a schedule with no rule is the ordinary case ---------------------------

describe("a schedule that declares no rule records nothing", () => {
  it("leaves anomalyOutcome null — distinct from having looked and found nothing", async () => {
    const who = await operator();
    const { current, previous } = await windowsFor(new Date());
    await setFigure(previous, 100);
    await setFigure(current, 10);

    const created = await schedule(who, { rule: null });
    const run = await fire(created.id);

    // NULL and `INSIDE_BAND` are different facts: one says nobody asked, the
    // other says the rule ran and the figure was fine. A column that conflated
    // them would make the quiet cases indistinguishable exactly where the
    // distinction matters most.
    expect(run.anomalyOutcome).toBeNull();
    expect(anomalyCalls()).toHaveLength(0);
  });
});
