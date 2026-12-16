import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * The membership report (M59 T59.8, #523).
 *
 * M48 shipped memberships and grace periods and nothing measured whether any of
 * it works, so the metric that matters here is grace conversion: it is the one
 * that says whether a whole shipped feature does anything.
 *
 * Two properties get most of the effort, because both are ways of producing a
 * confident number that is wrong:
 *
 * 1. **The counts are derived from DATES, not from `status`.** A membership
 *    that ran all through March and expired in April is `EXPIRED` today, so a
 *    `WHERE status = 'ACTIVE'` would say March had fewer members than it did —
 *    and would keep saying something different every time the report was
 *    re-run, which a closed period must not do.
 * 2. **A grace period still running has no outcome.** Counting it as a failure
 *    understates conversion exactly as counting it as a recovery overstates it,
 *    and both look like data.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks(), { transactionalEmailQueue: { add: vi.fn() } });
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { runDrillThrough } = await import("../../src/services/reports/drill-through.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { getReport } = await import("../../src/services/reports/registry.js");
const { CAPABILITIES } = await import("../../src/services/authz/capabilities.js");
const { expandAlias } = await import("../../src/services/authz/legacy-aliases.js");

const KEY = "people.membership";
const WINDOW = { from: "2026-03-01", to: "2026-03-31" };

const uid = () => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;
let actor: { id: string; organizationId: string; grants: string[] };
let planId: string;
let planKey: string;

async function plan(organizationId = ROOT_ORGANIZATION_ID) {
  const category = await prisma.membershipPlanCategory.create({
    data: { organizationId, key: `cat-${uid()}`, name: "Tier" },
  });
  const key = `plan-${uid()}`;
  const row = await prisma.membershipPlan.create({
    data: {
      organizationId,
      key,
      name: "Gold",
      categoryId: category.id,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 12,
    },
  });
  return { id: row.id, key, categoryId: category.id };
}

async function member(opts: {
  status?: "PENDING" | "ACTIVE" | "EXPIRED" | "CANCELLED" | "SUSPENDED";
  startsAt: string;
  endsAt?: string | null;
  cancelledAt?: string | null;
  graceEndsAt?: string | null;
  source?: "PURCHASED" | "GRANTED";
  autoRenew?: boolean;
  paidMinor?: number;
  currency?: string;
  plan?: { id: string; key: string; categoryId: string };
  organizationId?: string;
}) {
  const target = opts.plan ?? { id: planId, key: planKey, categoryId: "" };
  const user = await prisma.user.create({
    data: { email: `m-${uid()}@x.com`, role: "CUSTOMER" },
  });
  let orderId: string | undefined;
  if (opts.paidMinor !== undefined) {
    const order = await prisma.order.create({
      data: {
        orderNumber: `o-${uid()}`,
        email: user.email!,
        currency: opts.currency ?? "EUR",
        subtotalCents: opts.paidMinor,
        totalCents: opts.paidMinor,
        netCents: opts.paidMinor,
        vatCents: 0,
        paidAt: new Date(opts.startsAt),
        ...(opts.organizationId ? { organizationId: opts.organizationId } : {}),
      },
    });
    orderId = order.id;
  }
  const planRow = await prisma.membershipPlan.findUniqueOrThrow({ where: { id: target.id } });
  // A check constraint requires a mandate behind `autoRenew` — a standing
  // permission to charge somebody cannot exist without the card it charges.
  const mandate = opts.autoRenew
    ? await prisma.paymentMandate.create({
        data: { userId: user.id, providerKey: "fake", providerToken: `pm-${uid()}` },
      })
    : null;
  return prisma.subscription.create({
    data: {
      userId: user.id,
      planId: target.id,
      planCategoryId: planRow.categoryId,
      status: opts.status ?? "ACTIVE",
      startsAt: new Date(opts.startsAt),
      endsAt: opts.endsAt ? new Date(opts.endsAt) : null,
      cancelledAt: opts.cancelledAt ? new Date(opts.cancelledAt) : null,
      graceEndsAt: opts.graceEndsAt ? new Date(opts.graceEndsAt) : null,
      source: opts.source ?? "PURCHASED",
      ...(opts.source === "GRANTED" ? { grantReason: "comped for a launch event" } : {}),
      autoRenew: opts.autoRenew ?? false,
      ...(mandate ? { mandateId: mandate.id } : {}),
      ...(orderId ? { orderId } : {}),
    },
  });
}

/**
 * A renewal charge, which is where a grace RECOVERY is actually recorded.
 *
 * `periodKey` is the ISO day of the term end being renewed, so an attempt whose
 * `attemptedAt` is later than it is a payment that landed after the term had
 * already run out — the member was in grace. The subscription row cannot say
 * this: the renewal sets `graceEndsAt` back to null.
 */
function charge(opts: {
  subscriptionId: string;
  periodKey: string;
  attemptedAt: string;
  outcome?: "SUCCEEDED" | "SOFT_DECLINE" | "HARD_DECLINE";
  attemptNumber?: number;
}) {
  return prisma.subscriptionChargeAttempt.create({
    data: {
      subscriptionId: opts.subscriptionId,
      periodKey: opts.periodKey,
      attemptNumber: opts.attemptNumber ?? 1,
      outcome: opts.outcome ?? "SUCCEEDED",
      amountMinor: 1000,
      currencyCode: "EUR",
      attemptedAt: new Date(opts.attemptedAt),
      idempotencyKey: `idem-${uid()}`,
    },
  });
}

function run(opts: { as?: typeof actor; filters?: Record<string, unknown> } = {}) {
  return runReport(
    { key: KEY, ...WINDOW, filters: opts.filters ?? {}, refresh: "hard" },
    opts.as ?? actor,
  );
}

const cell = (rows: Record<string, unknown>[], currency = "EUR") =>
  rows.find((r) => r.currency === currency)!;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  const user = await prisma.user.create({
    data: { email: `reporter-${uid()}@x.com`, role: "ADMIN" },
  });
  actor = {
    id: user.id,
    organizationId: ROOT_ORGANIZATION_ID,
    grants: ["subscriptions.report", "subscriptions.view", "users.personal.export"],
  };
  const created = await plan();
  planId = created.id;
  planKey = created.key;
});

describe("the four metrics (AC 1)", () => {
  it("returns active members, churn, lifetime value and grace conversion", async () => {
    // Ran through the whole window and is still going.
    await member({
      startsAt: "2026-01-05T00:00:00Z",
      endsAt: "2027-01-05T00:00:00Z",
      paidMinor: 5000,
    });
    // Started inside the window.
    await member({
      startsAt: "2026-03-10T00:00:00Z",
      endsAt: "2027-03-10T00:00:00Z",
      paidMinor: 3000,
    });
    // Ended inside the window: active at its start, gone by its end.
    await member({
      status: "EXPIRED",
      startsAt: "2025-03-01T00:00:00Z",
      endsAt: "2026-03-20T00:00:00Z",
      paidMinor: 2000,
    });

    const result = await run();
    const eur = cell(result.rows);
    expect(eur).toMatchObject({
      activeAtStart: 2,
      activeMembers: 2,
      started: 1,
      ended: 1,
      payingMembers: 3,
      lifetimeValueMinor: 10000,
    });
    // Churn in March: one of the two who were here at its start left. 50%.
    expect(eur.churnRatePercent).toBe(50);
    // Lifetime value from what the ORDERS charged, and its average over the
    // members who actually paid — never over the granted ones.
    expect(eur.averageLifetimeValueMinor).toBe(3333);
  });

  it("derives the counts from dates, not from today's status", async () => {
    // Active all through March, expired in April. `status` says EXPIRED now.
    await member({
      status: "EXPIRED",
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2026-04-15T00:00:00Z",
      paidMinor: 1000,
    });
    const eur = cell((await run()).rows);
    // A `WHERE status = 'ACTIVE'` reports 0 here, and reports something
    // different again next month.
    expect(eur).toMatchObject({ activeAtStart: 1, activeMembers: 1, ended: 0 });
  });

  it("does not count a PENDING subscription as a member", async () => {
    await member({ status: "PENDING", startsAt: "2026-01-01T00:00:00Z", paidMinor: 1000 });
    const eur = cell((await run()).rows);
    // It entitles nothing, and its dates describe a term nobody has paid for.
    expect(eur).toMatchObject({ members: 0, activeAtStart: 0, activeMembers: 0 });
  });

  it("does not count a renewal as churn (AC 5)", async () => {
    // A term that ends inside the window on a membership that is still ACTIVE
    // was renewed. A naive `ends_at BETWEEN` counts it as a loss.
    await member({
      status: "ACTIVE",
      startsAt: "2025-03-01T00:00:00Z",
      endsAt: "2026-03-15T00:00:00Z",
      paidMinor: 1000,
    });
    expect(cell((await run()).rows)).toMatchObject({ ended: 0, churnRatePercent: 0 });
  });

  it("returns no churn rate at all when nobody was here to leave", async () => {
    await member({
      startsAt: "2026-03-10T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      paidMinor: 100,
    });
    // Null, not 0%: a rate over an empty denominator is not zero churn.
    expect(cell((await run()).rows)).toMatchObject({ activeAtStart: 0, churnRatePercent: null });
  });
});

describe("🔴 grace conversion (AC 2)", () => {
  it("counts a recovery from the CHARGE, because the row no longer says", async () => {
    // Recovered: the renewal landed on 10 March for a term that ended on
    // 1 March, and the renewal then set `graceEndsAt` back to null. Nothing on
    // this row records that grace ever happened.
    const back = await member({
      status: "ACTIVE",
      startsAt: "2025-06-01T00:00:00Z",
      endsAt: "2027-03-01T00:00:00Z",
      graceEndsAt: null,
      paidMinor: 1000,
    });
    await charge({
      subscriptionId: back.id,
      periodKey: "2026-03-01",
      attemptedAt: "2026-03-10T00:00:00Z",
    });

    // Lapsed: grace ran out inside the window and it expired. THIS half is
    // still on the row, because `expireSubscription` does not clear it.
    await member({
      status: "EXPIRED",
      startsAt: "2025-06-01T00:00:00Z",
      endsAt: "2026-02-20T00:00:00Z",
      graceEndsAt: "2026-03-05T00:00:00Z",
      paidMinor: 1000,
    });

    // 🔴 STILL IN GRACE at the window's edge: no outcome yet.
    await member({
      status: "ACTIVE",
      startsAt: "2025-06-01T00:00:00Z",
      endsAt: "2026-02-25T00:00:00Z",
      graceEndsAt: "2026-04-10T00:00:00Z",
      paidMinor: 1000,
    });

    const eur = cell((await run()).rows);
    expect(eur).toMatchObject({
      graceRecovered: 1,
      graceLapsed: 1,
      graceResolved: 2,
      graceUnresolved: 1,
      graceConversionPercent: 50,
    });
    // With the unresolved one in the denominator it reads 33.3%, which is a
    // claim about a membership whose grace has not run out.
    expect(eur.graceConversionPercent).not.toBe(33.3);
  });

  it("does not read an on-time renewal as a recovery", async () => {
    // Charged on the day the term ended: the member never lapsed, so this is a
    // renewal and not a recovery. `attempted_at > period_key` is the whole
    // distinction, and an inclusive comparison would erase it.
    const onTime = await member({
      status: "ACTIVE",
      startsAt: "2025-06-01T00:00:00Z",
      endsAt: "2027-03-01T00:00:00Z",
      paidMinor: 1000,
    });
    await charge({
      subscriptionId: onTime.id,
      periodKey: "2026-03-08",
      attemptedAt: "2026-03-08T09:00:00Z",
    });
    expect(cell((await run()).rows)).toMatchObject({
      graceRecovered: 0,
      graceConversionPercent: null,
    });
  });

  it("does not read a FAILED late charge as a recovery", async () => {
    const failed = await member({
      status: "EXPIRED",
      startsAt: "2025-06-01T00:00:00Z",
      endsAt: "2026-02-20T00:00:00Z",
      graceEndsAt: "2026-03-05T00:00:00Z",
      paidMinor: 1000,
    });
    await charge({
      subscriptionId: failed.id,
      periodKey: "2026-02-20",
      attemptedAt: "2026-03-02T00:00:00Z",
      outcome: "HARD_DECLINE",
    });
    // One lapse, no recovery — a declined charge is the reason it lapsed.
    expect(cell((await run()).rows)).toMatchObject({
      graceRecovered: 0,
      graceLapsed: 1,
      graceConversionPercent: 0,
    });
  });

  it("counts a dunning sequence as ONE recovery, not one per attempt", async () => {
    const recovered = await member({
      status: "ACTIVE",
      startsAt: "2025-06-01T00:00:00Z",
      endsAt: "2027-03-01T00:00:00Z",
      paidMinor: 1000,
    });
    // A soft decline and then a success for the March period...
    await charge({
      subscriptionId: recovered.id,
      periodKey: "2026-03-01",
      attemptedAt: "2026-03-03T00:00:00Z",
      outcome: "SOFT_DECLINE",
      attemptNumber: 1,
    });
    await charge({
      subscriptionId: recovered.id,
      periodKey: "2026-03-01",
      attemptedAt: "2026-03-06T00:00:00Z",
      outcome: "SUCCEEDED",
      attemptNumber: 2,
    });
    // ...and a SECOND late recovery in the same window, for the period before
    // it. This is the row that makes the aggregate load-bearing: two successful
    // late charges on one subscription. Joined without one, this member is
    // counted twice and every other figure on the row is doubled with them —
    // members, paying members, active members, the lot.
    await charge({
      subscriptionId: recovered.id,
      periodKey: "2026-03-08",
      attemptedAt: "2026-03-14T00:00:00Z",
      outcome: "SUCCEEDED",
    });

    const eur = cell((await run()).rows);
    // One member, recovered once. Not two, and not three.
    expect(eur).toMatchObject({
      graceRecovered: 1,
      members: 1,
      payingMembers: 1,
      activeMembers: 1,
    });
  });

  it("reports no rate rather than 0% when no grace has resolved", async () => {
    await member({
      status: "ACTIVE",
      startsAt: "2025-06-01T00:00:00Z",
      endsAt: "2026-02-25T00:00:00Z",
      graceEndsAt: "2026-04-10T00:00:00Z",
      paidMinor: 1000,
    });
    const eur = cell((await run()).rows);
    // A 0% here reads as "grace recovers nobody" — the exact conclusion this
    // metric exists to support or refute, drawn from no evidence at all.
    expect(eur).toMatchObject({ graceResolved: 0, graceConversionPercent: null });
    expect(eur.graceUnresolved).toBe(1);
    expect((await run()).meta?.graceUnresolved).toBe(1);
  });

  it("writes its definition where the reader meets the number", () => {
    const def = getReport(KEY)!;
    expect(def.description).toMatch(/KNOWN OUTCOME/);
    expect(def.description).toMatch(/neither the numerator nor the denominator/);
    // The floor, stated: a manual renewal writes no charge attempt.
    expect(def.description).toMatch(/floor/);
  });
});

describe("autoRenew is not status (AC 3), and a grant is not a renewal (AC 4)", () => {
  it("keeps the three states in three columns", async () => {
    // Auto-renewal OFF is not a cancellation: the membership runs to the end
    // date that was paid for, and is an active member until then.
    await member({
      status: "ACTIVE",
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      autoRenew: false,
      paidMinor: 1000,
    });
    await member({
      status: "ACTIVE",
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      autoRenew: true,
      paidMinor: 1000,
    });
    const eur = cell((await run()).rows);
    // Auto-renewal off is not a cancellation, and the report never derives one
    // from the other: two active members, one of whom renews itself.
    expect(eur).toMatchObject({ activeMembers: 2, autoRenewing: 1, withMandate: 1, ended: 0 });
  });

  it("counts a granted membership as active and out of the money metrics", async () => {
    await member({
      source: "GRANTED",
      status: "ACTIVE",
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
    });
    // No order, so it lands in the `-` currency group: active, granted, and
    // carrying no money because there is none — not because nobody paid.
    const none = cell((await run()).rows, "-");
    expect(none).toMatchObject({
      activeMembers: 1,
      granted: 1,
      withMandate: 0,
      payingMembers: 0,
      lifetimeValueMinor: 0,
      averageLifetimeValueMinor: null,
    });
    expect((await run()).meta?.granted).toMatch(/excluded from the money and renewal metrics/);
  });

  it("keeps two currencies apart", async () => {
    await member({
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      paidMinor: 1000,
    });
    await member({
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      paidMinor: 2000,
      currency: "GBP",
    });
    const rows = (await run()).rows;
    // Adding euros to pounds gives a number nobody can act on.
    expect(cell(rows, "EUR")).toMatchObject({ lifetimeValueMinor: 1000 });
    expect(cell(rows, "GBP")).toMatchObject({ lifetimeValueMinor: 2000 });
  });
});

describe("🔒 naming a member takes the drill-through and its permissions (AC 6)", () => {
  it("names nobody in the summary", () => {
    const def = getReport(KEY)!;
    const keys = def.columns.map((c) => c.key);
    for (const forbidden of ["email", "userId", "user", "subscriptionId"]) {
      expect(keys).not.toContain(forbidden);
    }
    expect(def.columns.some((c) => c.personal)).toBe(false);
    // And the drill-through declares BOTH further rights.
    expect(def.drillThrough?.recordPermission).toBe("subscriptions.view");
    expect(def.drillThrough?.personalColumnPermission).toBe("users.personal.export");
  });

  it("serves the members behind a cell it can reconstruct", async () => {
    await member({
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      paidMinor: 1000,
    });
    await member({
      startsAt: "2026-02-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      paidMinor: 4000,
    });

    const summary = await run();
    const eur = cell(summary.rows);
    expect(eur).toMatchObject({ members: 2, payingMembers: 2 });

    const drill = await runDrillThrough(
      {
        key: KEY,
        ...WINDOW,
        cell: { planKey, currency: "EUR" },
        measure: "members",
        at: summary.cache!.cachedAt,
        pageSize: 1,
      },
      actor,
    );
    expect(drill.reconstructed).toBe(true);
    expect(drill.total).toBe(2);
    // Counted in SQL over the whole set, so page two is not a refusal.
    expect(drill.records).toHaveLength(1);
    expect(drill.records[0]).toHaveProperty("email");
  });

  it("refuses the member list to somebody who may only read the counts", async () => {
    await member({
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      paidMinor: 1000,
    });
    const summary = await run();

    // Holds the report's own right AND the personal one — everything except
    // the record right, so the only check this actor fails is the one under
    // test.
    const counter = {
      ...actor,
      grants: ["subscriptions.report", "users.personal.export"],
    };
    await expect(
      runDrillThrough(
        {
          key: KEY,
          ...WINDOW,
          cell: { planKey, currency: "EUR" },
          measure: "members",
          at: summary.cache!.cachedAt,
        },
        counter,
      ),
    ).rejects.toMatchObject({ messageKey: "auth.you_do_not_have_permission_to" });
  });

  it("refuses the names to somebody who may read the records but not the people", async () => {
    await member({
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      paidMinor: 1000,
    });
    const summary = await run();
    const reader = { ...actor, grants: ["subscriptions.report", "subscriptions.view"] };
    await expect(
      runDrillThrough(
        {
          key: KEY,
          ...WINDOW,
          cell: { planKey, currency: "EUR" },
          measure: "members",
          at: summary.cache!.cachedAt,
        },
        reader,
      ),
    ).rejects.toMatchObject({ messageKey: "auth.you_do_not_have_permission_to" });
  });
});

describe("🔒 scope and reachability", () => {
  it("counts nobody from another organisation", async () => {
    const other = await prisma.organization.create({
      data: { id: `org_${uid()}`, key: `k_${uid()}`, name: "Other" },
    });
    const theirs = await plan(other.id);
    await member({
      plan: theirs,
      organizationId: other.id,
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      paidMinor: 9999,
    });
    await member({
      startsAt: "2026-01-01T00:00:00Z",
      endsAt: "2027-01-01T00:00:00Z",
      paidMinor: 1000,
    });

    const mine = await run();
    expect(mine.rows).toHaveLength(1);
    expect(cell(mine.rows)).toMatchObject({ lifetimeValueMinor: 1000 });
  });

  it("refuses an actor without the report's permission — as an unknown key would be", async () => {
    // 🔴 The catalogue's own 404 rather than a 403 (#998): the run
    // endpoint must not name a key the list endpoint hides. The premise is
    // load-bearing now that the two refusals are identical — a misspelt KEY
    // would otherwise pass this test for the wrong reason.
    expect(getReport(KEY)).toBeDefined();
    await expect(run({ as: { ...actor, grants: ["users.report"] } })).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "report.unknown_report",
    });
  });

  it("is reachable by an operator who holds a coarse capability (#691)", () => {
    const holders = CAPABILITIES.filter((capability) =>
      expandAlias(capability).includes("subscriptions.report"),
    );
    expect(holders.length).toBeGreaterThan(0);
  });
});
