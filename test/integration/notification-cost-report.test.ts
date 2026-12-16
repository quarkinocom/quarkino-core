import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * Provider cost reporting (M51 T51.9a, #349).
 *
 * The report exists because the metered-provider policy has no spend ceiling,
 * so the properties under test here are the ones a control needs and a
 * dashboard does not:
 *
 * 1. A message is costed at what it cost WHEN IT WAS SENT. The mid-period price
 *    change is seeded explicitly, and so is a later exchange rate that a naive
 *    conversion would reach for.
 * 2. An uncosted message is counted as uncosted, never as zero — the case that
 *    separates "this channel is free" from "nobody priced this provider".
 * 3. The report and the two alerts read ONE function. The agreement case runs
 *    the alert for real and compares its payload with the report's, because two
 *    numbers that merely happen to match today are how a dashboard and an alarm
 *    drift apart.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { giveSystemRole } = await import("../helpers/actors.js");
const { resolvePermissions, permissionsForCapabilities } =
  await import("../../src/services/authz/permission-resolver.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { checkUsageAlerts, startOfMonth } =
  await import("../../src/services/notifications/usage.service.js");
const { getNotificationLimits } = await import("../../src/services/notifications/limits.js");
const { spendByCurrencySince, countAttemptsSince } =
  await import("../../src/repositories/notifications/notification.repository.js");
const { convertSpend } = await import("../../src/services/currency/spend-conversion.js");
const { notify } = await import("../../src/services/notifications/notify.js");

const KEY = "notifications.provider_cost";

/** A closed window in the past, so the fixtures own every instant in it. */
const WINDOW = { from: "2026-03-01", to: "2026-03-31" };
const EARLY = new Date("2026-03-05T10:00:00Z");
const LATE = new Date("2026-03-25T10:00:00Z");

const uid = () => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;
let actor: { id: string; organizationId: string; grants: string[] };

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  // The instance ships with the euro only (M29); the dollar is here because a
  // provider that bills in one is the case AC1 is about.
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await prisma.currency.create({
    data: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2 },
  });
  await bustCurrencyCache();
  // Redis outlives the truncation, so without the bump a case is served the
  // previous one's answer under the same key.
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "notifications");
  vi.clearAllMocks();
  const user = await prisma.user.create({
    data: { email: `spend-${uid()}@x.com`, role: "ADMIN" },
  });
  actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID, grants: ["notifications.report"] };
});

// --- fixtures ---------------------------------------------------------------

const deliveries = new Map<string, string>();

/** One delivery per channel type; the attempts are what this report reads. */
async function deliveryFor(type: string): Promise<string> {
  const existing = deliveries.get(type);
  if (existing) {
    const still = await prisma.notificationDelivery.findUnique({ where: { id: existing } });
    if (still) return existing;
  }
  const row = await prisma.notificationDelivery.create({
    data: {
      eventKey: "order.confirmation",
      channelType: type as never,
      channelKind: type === "SMS_TWILIO" ? "sms" : "email",
      audience: "USER",
      recipient: "someone@x.com",
      status: "SENT",
    },
  });
  deliveries.set(type, row.id);
  return row.id;
}

let attemptSeq = 0;

async function attempt(opts: {
  type: string;
  at?: Date;
  costMinor?: number;
  currencyCode?: string | null;
  units?: number;
  outcome?: string;
}) {
  const deliveryId = await deliveryFor(opts.type);
  attemptSeq += 1;
  return prisma.notificationAttempt.create({
    data: {
      deliveryId,
      routePosition: 0,
      attemptNumber: attemptSeq,
      channelType: opts.type,
      outcome: opts.outcome ?? "OK",
      units: opts.units ?? 1,
      costMinor: opts.costMinor ?? 0,
      currencyCode: opts.currencyCode ?? null,
      ...(opts.at ? { createdAt: opts.at } : {}),
    },
  });
}

function report(filters: Record<string, unknown> = {}, window = WINDOW) {
  return runReport({ key: KEY, ...window, filters, refresh: "hard" }, actor);
}

interface Row {
  channelKind: string;
  provider: string;
  costing: string;
  currency: string | null;
  sends: number;
  units: number;
  costMinor: number | null;
  usageCurrency: string;
  usageCostMinor: number | null;
  fxRate: string | null;
  fxAsOf: string | null;
}

const rowsOf = (out: { rows: unknown[] }) => out.rows as unknown as Row[];

// --- AC1: per provider, per channel, in both currencies ---------------------

describe("spend per provider per channel, in both currencies (#349 AC1)", () => {
  it("splits by channel kind and provider, and converts at a named rate and date", async () => {
    await prisma.exchangeRate.create({
      data: { fromCode: "USD", toCode: "EUR", rate: "0.9", effectiveAt: new Date("2026-02-01") },
    });
    await attempt({
      type: "SMS_TWILIO",
      at: EARLY,
      costMinor: 1500,
      currencyCode: "USD",
      units: 1,
    });
    await attempt({ type: "SMS_TWILIO", at: LATE, costMinor: 1000, currencyCode: "USD", units: 2 });
    await attempt({ type: "EMAIL_SMTP", at: EARLY, costMinor: 400, currencyCode: "EUR" });

    const out = await report();
    const rows = rowsOf(out);
    expect(rows).toHaveLength(2);

    const email = rows.find((r) => r.provider === "EMAIL_SMTP")!;
    expect(email.channelKind).toBe("email");
    expect(email.currency).toBe("EUR");
    expect(email.costMinor).toBe(400);
    // Already the instance's currency: converted one-for-one, with no rate read.
    expect(email.usageCostMinor).toBe(400);
    expect(email.fxRate).toBe("1");

    const sms = rows.find((r) => r.provider === "SMS_TWILIO")!;
    expect(sms.channelKind).toBe("sms");
    expect(sms.sends).toBe(2);
    expect(sms.units).toBe(3);
    expect(sms.currency).toBe("USD");
    expect(sms.costMinor).toBe(2500);
    expect(sms.usageCurrency).toBe("EUR");
    expect(sms.usageCostMinor).toBe(2250); // $25.00 × 0.9
    expect(sms.fxRate).toBe("0.9");
    expect(sms.fxAsOf).toBe(new Date("2026-02-01").toISOString());
  });

  it("reports no converted cost — never a zero — when the pair has no rate", async () => {
    await attempt({ type: "SMS_TWILIO", at: EARLY, costMinor: 1500, currencyCode: "USD" });

    const out = await report();
    const sms = rowsOf(out)[0]!;
    expect(sms.costMinor).toBe(1500);
    expect(sms.usageCostMinor).toBeNull();
    expect(sms.fxRate).toBeNull();
    expect(String(out.meta.conversionNote)).toContain("never a zero");
  });
});

// --- AC2: costed at the rate in effect when it was sent ---------------------

describe("costed at the price in effect when it was sent (#349 AC2)", () => {
  it("a mid-period price change costs each message at its own price", async () => {
    // Twilio at €0.05, then €0.20 from the 20th. Three sends before, two after.
    for (let i = 0; i < 3; i++) {
      await attempt({ type: "SMS_TWILIO", at: EARLY, costMinor: 5, currencyCode: "EUR" });
    }
    for (let i = 0; i < 2; i++) {
      await attempt({ type: "SMS_TWILIO", at: LATE, costMinor: 20, currencyCode: "EUR" });
    }

    const sms = rowsOf(await report())[0]!;
    expect(sms.sends).toBe(5);
    // 3×5 + 2×20. The current price is 20; costing the period at it would give
    // 100, and at the old one 25. Neither is the answer.
    expect(sms.costMinor).toBe(55);
  });

  it("converts a closed period at the rate in effect then, not the newest one", async () => {
    await prisma.exchangeRate.create({
      data: { fromCode: "USD", toCode: "EUR", rate: "0.9", effectiveAt: new Date("2026-02-01") },
    });
    // Staged after the window: a conversion reaching for "the latest rate"
    // would halve a March figure because of a June observation.
    await prisma.exchangeRate.create({
      data: { fromCode: "USD", toCode: "EUR", rate: "0.5", effectiveAt: new Date("2026-06-01") },
    });
    await attempt({ type: "SMS_TWILIO", at: LATE, costMinor: 2000, currencyCode: "USD" });

    const sms = rowsOf(await report())[0]!;
    expect(sms.fxRate).toBe("0.9");
    expect(sms.usageCostMinor).toBe(1800);
  });
});

// --- AC3: uncosted is its own row, never a zero -----------------------------

describe("an uncosted message is counted separately (#349 AC3)", () => {
  it("splits one provider's costed and uncosted sends into two rows", async () => {
    await attempt({ type: "SMS_TWILIO", at: EARLY, costMinor: 500, currencyCode: "EUR" });
    await attempt({ type: "SMS_TWILIO", at: LATE, costMinor: 0, currencyCode: null });
    await attempt({ type: "SMS_TWILIO", at: LATE, costMinor: 0, currencyCode: null });

    const rows = rowsOf(await report());
    expect(rows).toHaveLength(2);

    const costed = rows.find((r) => r.costing === "costed")!;
    expect(costed.sends).toBe(1);
    expect(costed.costMinor).toBe(500);

    const uncosted = rows.find((r) => r.costing === "uncosted")!;
    expect(uncosted.sends).toBe(2);
    // The whole point: null, not 0. A zero here reads as "these were free",
    // which is the configuration gap wearing a plausible figure.
    expect(
      uncosted.costMinor,
      "an uncosted send must report NO cost; a zero says the provider was free",
    ).toBeNull();
    expect(uncosted.currency).toBeNull();
    expect(uncosted.usageCostMinor).toBeNull();
  });

  it("carries the uncosted total in meta, beside the send count", async () => {
    await attempt({ type: "SMS_TWILIO", at: EARLY, costMinor: 500, currencyCode: "EUR" });
    await attempt({ type: "EMAIL_SMTP", at: EARLY });

    const out = await report();
    expect(out.meta.sends).toBe(2);
    expect(out.meta.uncostedSends).toBe(1);
  });
});

// --- refusals cost nothing and are not sends --------------------------------

describe("a refused send is not a send", () => {
  it("excludes it from the rows and from the send count", async () => {
    await attempt({ type: "SMS_TWILIO", at: EARLY, costMinor: 500, currencyCode: "EUR" });
    await attempt({ type: "SMS_TWILIO", at: LATE, outcome: "REFUSED" });

    const out = await report();
    expect(rowsOf(out)).toHaveLength(1);
    expect(rowsOf(out)[0]!.sends).toBe(1);
    expect(out.meta.sends).toBe(1);
  });

  it("🔴 and a COSTED refusal is not in the alert's basis either (M68 F68.2)", async () => {
    // 🔴 THE COST HAS TO BE NON-ZERO OR THIS TEST PROVES NOTHING.
    //
    // The case above already excluded a refusal from the rows, and the alert's
    // basis did NOT exclude one — the two disagreed by construction. It was
    // invisible because a refusal reaches no provider and so carries
    // `costMinor = 0` by default: the broken read and the fixed read return the
    // same number on every row the product actually writes. A sabotage against
    // a zero-cost refusal passes with the filter removed, which would have made
    // this a test of a default rather than of the rule.
    //
    // So the refusal here is given a cost it could never earn, and the
    // assertion is that the basis does not contain it.
    await attempt({ type: "SMS_TWILIO", at: EARLY, costMinor: 500, currencyCode: "EUR" });
    await attempt({
      type: "SMS_TWILIO",
      at: LATE,
      outcome: "REFUSED",
      costMinor: 900,
      currencyCode: "EUR",
    });

    const out = await report();
    // The sent one, and only the sent one. 1400 is what the un-filtered read
    // returned, and it is money the instance was never charged.
    expect(out.meta.alertBasisMinor).toBe(500);
    expect(out.meta.alertBasisMinor).not.toBe(1400);
    // And the report's rows and its alert basis now answer the same question,
    // which is the whole of #349 AC 6 — asserted together, because agreeing on
    // 500 is the property, not either number on its own.
    expect(rowsOf(out).reduce((sum, row) => sum + (row.costMinor ?? 0), 0)).toBe(
      out.meta.alertBasisMinor,
    );
  });
});

// --- AC5 + AC6: the capability, and an operator who can hold it -------------

describe("the report has its own permission, and an operator can hold it (#349 AC5)", () => {
  it("an operator whose ROLE carries notifications:manage passes the gate", async () => {
    await attempt({ type: "SMS_TWILIO", at: EARLY, costMinor: 500, currencyCode: "EUR" });
    const operator = await prisma.user.create({
      data: { email: `ops-${uid()}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(operator.id, "super_admin");

    // The grants come from the ROWS, exactly as a request's would — not from a
    // hand-written array, which is what makes this a test of the catalog.
    const grants = await resolvePermissions(operator.id);
    expect(grants).toContain("notifications.report");

    const out = await runReport(
      { key: KEY, ...WINDOW, refresh: "hard" },
      {
        id: operator.id,
        organizationId: ROOT_ORGANIZATION_ID,
        grants,
      },
    );
    expect(rowsOf(out)).toHaveLength(1);
  });

  it("names WHICH capability carries it, so widening it is a visible edit", () => {
    expect(permissionsForCapabilities(["notifications:manage"])).toContain("notifications.report");
    // And it is not something every operator holds: the fulfilment and support
    // roles administer orders and cases, not the provider bill.
    expect(permissionsForCapabilities(["orders:manage"])).not.toContain("notifications.report");
    expect(permissionsForCapabilities(["cases:manage"])).not.toContain("notifications.report");
  });

  it("refuses an operator who holds neither", async () => {
    const operator = await prisma.user.create({
      data: { email: `desk-${uid()}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(operator.id, "fulfillment");
    const grants = await resolvePermissions(operator.id);
    expect(grants).not.toContain("notifications.report");

    await expect(
      runReport(
        { key: KEY, ...WINDOW, refresh: "hard" },
        {
          id: operator.id,
          organizationId: ROOT_ORGANIZATION_ID,
          grants,
        },
      ),
    ).rejects.toThrow();
  });
});

// --- AC6/AC8: the report and the alerts read one function -------------------

describe("the report and the spend alert cannot disagree (#349 AC6)", () => {
  it("🔴 publishes the alert's figure, and it is MONEY — two currencies, converted (#686 AC 1, AC 6)", async () => {
    // The case that used to pin the defect and now proves the fix. It was
    // written when the alert added minor units across currencies: 1000 euro
    // cents plus 500 dollar cents made a basis of 1500, a quantity that is not
    // money in either currency, and this report published it under
    // `alertBasisNote` so a reader could see the alarm was wrong rather than
    // silently disagreeing with it.
    //
    // 🔴 TWO CURRENCIES IS THE WHOLE TEST. With one they coincide and every
    // assertion below passes against the defect.
    await prisma.exchangeRate.create({
      data: { fromCode: "USD", toCode: "EUR", rate: "0.9", effectiveAt: new Date("2026-01-01") },
    });
    // Seeded at `now`, so the report's window and the alert's month both
    // contain every row whatever the shop's timezone is.
    await attempt({ type: "SMS_TWILIO", costMinor: 700, currencyCode: "EUR" });
    await attempt({ type: "SMS_TWILIO", costMinor: 300, currencyCode: "EUR" });
    await attempt({ type: "EMAIL_SMTP" });
    await attempt({ type: "WEB_PUSH", costMinor: 500, currencyCode: "USD" });

    const now = new Date();
    const monthStart = startOfMonth(now);
    const window = {
      from: monthStart.toISOString().slice(0, 10),
      to: now.toISOString().slice(0, 10),
    };
    const out = await report({}, window);

    // €10.00 + $5.00 at 0.9 = €14.50. Written as a literal rather than
    // recomputed from the same converter under test: an expected value derived
    // from the thing it checks asserts nothing.
    expect(out.meta.alertBasisMinor).toBe(1450);
    // And NOT the naive sum. Named separately because 1450 and 1500 are both
    // plausible-looking numbers, and this is the assertion that fails if
    // somebody puts the bare `_sum` back.
    expect(out.meta.alertBasisMinor).not.toBe(1500);
    // Everything converted, so nothing is held back — asserted, because an
    // empty list here and a total that silently dropped the dollars would
    // otherwise look the same.
    expect(out.meta.alertBasisUnconvertible).toBe("");

    // One function, so agreement is not a coincidence (#349 AC 6).
    const spend = await convertSpend(await spendByCurrencySince(monthStart), "EUR", now);
    expect(out.meta.alertBasisMinor).toBe(spend.convertedMinor);
    expect(out.meta.sends).toBe(await countAttemptsSince(monthStart));

    // And the alarm, run for real, quotes the same number to the operator.
    const limits = await getNotificationLimits();
    await checkUsageAlerts({ ...limits, spendAlertMinor: 1 }, now);
    const call = vi.mocked(notify).mock.calls.find((c) => c[0] === "notification.spend_threshold");
    expect(call).toBeDefined();
    expect((call![1] as Record<string, string>).spentMinor).toBe(String(out.meta.alertBasisMinor));
  });

  it("🔒 counts unconvertible spend SEPARATELY and names it, never dropping it (#686 AC 2)", async () => {
    // No USD→EUR rate at all. The dollars cannot be expressed in the instance's
    // currency, and the two wrong answers are opposite: coercing them at some
    // rate invents a number, and dropping them makes the total quietly not the
    // total — which is the same defect this fix removes, one step over.
    await attempt({ type: "SMS_TWILIO", costMinor: 700, currencyCode: "EUR" });
    await attempt({ type: "WEB_PUSH", costMinor: 500, currencyCode: "USD" });

    const now = new Date();
    const monthStart = startOfMonth(now);
    const out = await report(
      {},
      { from: monthStart.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) },
    );

    // The euros, and only the euros.
    expect(out.meta.alertBasisMinor).toBe(700);
    // The dollars, kept whole and NAMED. The operator reading the alert is the
    // only person who can go and add the missing rate, so a silent exclusion
    // would remove the one signal that anything is missing.
    expect(out.meta.alertBasisUnconvertible).toBe("500 USD");

    const limits = await getNotificationLimits();
    await checkUsageAlerts({ ...limits, spendAlertMinor: 1 }, now);
    const call = vi.mocked(notify).mock.calls.find((c) => c[0] === "notification.spend_threshold");
    // 🔒 And it reaches the OPERATOR, not just the report. Asserted on the
    // payload the alert sends, because a fix nobody can see in the message is
    // a fix that has not shipped.
    expect((call![1] as Record<string, string>).spentMinor).toBe("700");
    expect((call![1] as Record<string, string>).unconvertible).toBe("500 USD");
  });
});

// --- AC7 + AC9: filters, an empty period, and freshness ---------------------

describe("filters, an empty period and freshness (#349 AC7, AC8)", () => {
  it("returns zero rows for a period with no sends rather than failing", async () => {
    const out = await report({}, { from: "2026-01-01", to: "2026-01-31" });
    expect(out.rows).toEqual([]);
    expect(out.meta.sends).toBe(0);
    expect(out.meta.uncostedSends).toBe(0);
  });

  it("narrows to one channel kind and to one provider", async () => {
    await attempt({ type: "SMS_TWILIO", at: EARLY, costMinor: 500, currencyCode: "EUR" });
    await attempt({ type: "EMAIL_SMTP", at: EARLY, costMinor: 100, currencyCode: "EUR" });

    expect(rowsOf(await report({ channelKind: "sms" }))).toHaveLength(1);
    expect(rowsOf(await report({ provider: "EMAIL_SMTP" }))[0]!.costMinor).toBe(100);
  });

  it("carries the engine's freshness block, so a reader knows how current it is", async () => {
    await attempt({ type: "SMS_TWILIO", at: EARLY, costMinor: 500, currencyCode: "EUR" });

    const out = await report();
    expect(out.cache.cached).toBe(false);
    expect(typeof out.cache.cachedAt).toBe("string");
    expect(out.cache.ageSeconds).toBe(0);
    // March 2026 is over, so the answer is held as a closed period.
    expect(out.cache.periodClosed).toBe(true);
    expect(out.cache.ttlSeconds).toBeGreaterThan(0);
  });
});
