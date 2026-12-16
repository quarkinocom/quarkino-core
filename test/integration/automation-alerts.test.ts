import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const notifyMock = vi.hoisted(() => ({ notify: vi.fn(async () => undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const usage = await import("../../src/services/automation/usage.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// The widgets are the modules' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

async function setting(key: string, value: number) {
  await prisma.setting.create({
    data: { key, group: "automation", label: key, type: "NUMBER", value },
  });
}

/** One recorded call at a given price. The ledger's own writer, so it stamps
 * the instance's spend currency on the row exactly as production does. */
const record = (costPerMillionMinor: number, units = 1_000_000) =>
  usage.recordModelUsage({
    purpose: "assist",
    providerKey: "echo",
    actorId: "operator",
    actorKind: "ADMIN",
    usage: { units, unitKind: "characters" },
    outcome: "OK",
    pricePerMillionMinor: costPerMillionMinor,
  });

/**
 * The two alerts that stand in for a spend ceiling (M45 T45.3d, D45.4).
 *
 * The owner chose usage accounting and alerting over a hard ceiling, with the
 * runaway-loop risk put in front of them in writing. That makes these two
 * alerts the load-bearing control rather than a nicety, and it is why they are
 * tested as a pair: a monthly threshold notices a runaway loop only AFTER it
 * has finished being expensive, and the rate anomaly is the one that catches it
 * while it is happening. Neither covers for the other.
 *
 * `notify` is mocked at the module boundary because what is under test is WHICH
 * alert fires and how often — not whether the notification engine can send an
 * email, which is M10's business and already has its own tests.
 */
describe("automation spend and rate alerting", () => {
  beforeEach(async () => {
    await resetDatabase();
    notifyMock.notify.mockClear();
  });

  afterAll(async () => resetDatabase());

  type NotifyCall = [string, Record<string, string>, { dedupeKey?: string }?];
  const notifyCalls = () => notifyMock.notify.mock.calls as unknown as NotifyCall[];
  const alertsFired = () => notifyCalls().map((call) => call[0]);

  it("fires the monthly spend alert once the threshold is crossed", async () => {
    await setting("automation_spend_alert_minor", 1_000);
    // Rate alert far out of reach, so only the spend one can fire.
    await setting("automation_rate_alert_calls", 10_000);

    await record(400);
    expect(alertsFired()).not.toContain("automation.spend_threshold");

    await record(400);
    await record(400); // 1200 total, past 1000
    expect(alertsFired()).toContain("automation.spend_threshold");
  });

  it("dedupes the spend alert to once per calendar month", async () => {
    await setting("automation_spend_alert_minor", 100);
    await setting("automation_rate_alert_calls", 10_000);

    await record(1_000);
    await record(1_000);
    await record(1_000);

    const dedupeKeys = notifyCalls()
      .filter((call) => call[0] === "automation.spend_threshold")
      .map((call) => call[2]?.dedupeKey);
    expect(new Set(dedupeKeys).size).toBe(1);
  });

  it("fires the rate alert on call VOLUME, whatever the spend was", async () => {
    // Nothing costs anything here — a runaway loop against a free-tier vendor
    // is still a runaway loop, and the spend alert would never see it.
    await setting("automation_spend_alert_minor", 1_000_000);
    await setting("automation_rate_alert_calls", 3);
    await setting("automation_rate_alert_window_minutes", 10);

    await record(0);
    await record(0);
    expect(alertsFired()).not.toContain("automation.rate_anomaly");

    await record(0);
    expect(alertsFired()).toContain("automation.rate_anomaly");
    expect(alertsFired()).not.toContain("automation.spend_threshold");
  });

  it("does not count a refusal towards either alert", async () => {
    await setting("automation_spend_alert_minor", 1);
    await setting("automation_rate_alert_calls", 1);

    await usage.recordModelUsage({
      purpose: "assist",
      providerKey: "none",
      actorId: "operator",
      actorKind: "ADMIN",
      outcome: "REFUSED",
      errorClass: "feature_disabled",
    });

    expect(notifyMock.notify).not.toHaveBeenCalled();
    // But it IS in the ledger — an operator asking why nothing happened needs it.
    expect(await prisma.modelUsage.count()).toBe(1);
  });

  it("never lets an alert failure break the call it was describing", async () => {
    await setting("automation_spend_alert_minor", 1);
    notifyMock.notify.mockRejectedValueOnce(new Error("ops inbox unreachable"));

    // The write survives the alert failure AND still reports its row id —
    // the id a later verdict lands on (T61.4), so it cannot be optional here.
    const usageId = await record(1_000);
    expect(usageId).not.toBeNull();
    expect(await prisma.modelUsage.count()).toBe(1);
  });

  it("reports this month's spend from the ledger, for the ops widget", async () => {
    await setting("automation_spend_alert_minor", 0);
    await record(1_500);
    await record(2_500);
    expect(await usage.spendThisMonth()).toBe(4_000);
  });

  it("measures the month from the first instant of it, UTC", () => {
    const start = usage.startOfMonth(new Date("2026-03-17T13:45:00.000Z"));
    expect(start.toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });
});

/**
 * The spend widget reads the LEDGER (M45 T45.3d AC6).
 *
 * A second copy of a figure is a second copy that can disagree with the first,
 * so the widget has no running total of its own — and with no spend ceiling in
 * the design (D45.4), this figure is where an operator sees where they are the
 * rest of the month, between one alert and the next.
 */
describe("the model-spend widget", () => {
  beforeEach(async () => {
    await resetDatabase();
    notifyMock.notify.mockClear();
  });

  it("reports exactly what the ledger holds for this month", async () => {
    const { allWidgets } = await import("../../src/services/dashboard/widgets/registry.js");
    const widget = allWidgets().find((w) => w.key === "system.model_spend");
    expect(widget, "the spend widget must be registered").toBeDefined();

    await usage.recordModelUsage({
      purpose: "assist",
      providerKey: "echo",
      actorId: "operator",
      actorKind: "ADMIN",
      usage: { units: 1_000_000, unitKind: "characters" },
      outcome: "OK",
      pricePerMillionMinor: 1_500,
    });
    await usage.recordModelUsage({
      purpose: "translation",
      providerKey: "echo",
      actorId: "operator",
      actorKind: "ADMIN",
      usage: { units: 1_000_000, unitKind: "characters" },
      outcome: "OK",
      pricePerMillionMinor: 2_500,
    });

    // Both halves, because one ledger is what makes the figure the WHOLE spend.
    expect(await usage.spendThisMonth()).toBe(4_000);
  });
});

/**
 * 🔴 THE ALERT'S FIGURE IS MONEY, NOT A SUM ACROSS CURRENCIES (M68 T68.3, #686).
 *
 * #686 was reported against the notification ledger. This ledger carried the
 * identical defect in the identical control — and `ModelUsage.currencyCode` is
 * not even nullable, so every row has a currency and a bare `_sum` crossed all
 * of them. €1 and $1 made 200, which is not money in either currency.
 *
 * It matters here for the reason D45.4 gives: the owner declined a hard spend
 * ceiling with the runaway-loop risk in front of them, which leaves this alert
 * carrying the whole weight. An alarm reading a meaningless quantity fires at
 * the wrong point in both directions.
 *
 * 🔴 TWO CURRENCIES IS THE WHOLE TEST. Every other test in this file bills in
 * one, where the converted total and the naive sum coincide — so all of them
 * pass against the defect, and none of them is coverage of this.
 */
describe("the spend alert's basis is converted money (#686)", () => {
  beforeEach(async () => {
    await resetDatabase();
    notifyMock.notify.mockClear();
    await bustCurrencyCache();
  });

  afterAll(async () => resetDatabase());

  async function currencies() {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.currency.create({
      data: { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2 },
    });
    await bustCurrencyCache();
  }

  /** A ledger row in a currency of its own — what `recordModelUsage` cannot make. */
  const spent = (costMinor: number, currencyCode: string) =>
    prisma.modelUsage.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        purpose: "assist",
        providerKey: "echo",
        actorId: "operator",
        actorKind: "ADMIN",
        units: 1_000_000,
        unitKind: "characters",
        costMinor,
        currencyCode,
        outcome: "OK",
      },
    });

  const spendCall = () =>
    (notifyMock.notify.mock.calls as unknown as [string, Record<string, string>][]).find(
      (call) => call[0] === "automation.spend_threshold",
    );

  it("🔴 converts two currencies into one total, which the naive sum is not", async () => {
    await currencies();
    await prisma.exchangeRate.create({
      data: { fromCode: "USD", toCode: "EUR", rate: "0.9", effectiveAt: new Date("2026-01-01") },
    });
    await setting("automation_spend_alert_minor", 1);
    await setting("automation_rate_alert_calls", 10_000);

    await spent(1_000, "EUR");
    await spent(500, "USD");

    // €10.00 + $5.00 at 0.9 = €14.50. A literal, not a value recomputed from
    // the converter under test — an expected value derived from the thing it
    // checks asserts nothing.
    expect(await usage.spendThisMonth()).toBe(1_450);
    // And NOT the naive sum. Named separately, because 1450 and 1500 are both
    // plausible at a glance and this is the assertion that fails if the bare
    // `_sum` comes back.
    expect(await usage.spendThisMonth()).not.toBe(1_500);

    // The widget is not the control. Run the alarm for real and read what
    // reaches the operator: a fix nobody can see in the message has not shipped.
    // The zero-cost call is only the trigger — it adds nothing to the total.
    await record(0);
    expect(spendCall()?.[1].spentMinor).toBe("1450");
    expect(spendCall()?.[1].currency).toBe("EUR");
    // Everything converted, so nothing is held back. Asserted, because an empty
    // string here and a total that silently dropped the dollars look the same.
    expect(spendCall()?.[1].unconvertible).toBe("");
  });

  it("🔒 keeps spend it cannot convert whole and NAMES it, never dropping it", async () => {
    await currencies();
    // No USD→EUR rate at all. The two wrong answers are opposite: coercing the
    // dollars at some rate invents a number, and dropping them makes the total
    // quietly not the total — the same defect one step over.
    await setting("automation_spend_alert_minor", 1);
    await setting("automation_rate_alert_calls", 10_000);

    await spent(700, "EUR");
    await spent(500, "USD");
    await record(0);

    expect(spendCall()?.[1].spentMinor).toBe("700");
    // The operator reading the alert is the only person who can go and add the
    // missing rate, so a silent exclusion removes the one signal that anything
    // is missing.
    expect(spendCall()?.[1].unconvertible).toBe("500 USD");
  });

  it("🔴 a COSTED refusal is not in the basis — the cost must be non-zero to prove it", async () => {
    // The twin of the notification ledger's case, and the same trap: a refused
    // call reaches no vendor, so `recordModelUsage` derives `costMinor = 0` and
    // the filtered and unfiltered reads return the same number on every row the
    // product writes. A guard seeded with a zero-cost refusal passes with the
    // filter removed — it tests the default, not the rule.
    await setting("automation_spend_alert_minor", 1);
    await setting("automation_rate_alert_calls", 10_000);

    await spent(1_000, "EUR");
    const refused = await prisma.modelUsage.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        purpose: "assist",
        providerKey: "echo",
        actorKind: "SYSTEM",
        units: 0,
        unitKind: "characters",
        costMinor: 900,
        currencyCode: "EUR",
        outcome: "REFUSED",
        errorClass: "feature_disabled",
      },
    });

    expect(await usage.spendThisMonth()).toBe(1_000);
    expect(await usage.spendThisMonth()).not.toBe(1_900);
    // The row IS in the ledger — an operator asking why nothing happened needs
    // it. Excluded from the money, kept in the account.
    expect(await prisma.modelUsage.findUnique({ where: { id: refused.id } })).not.toBeNull();
  });

  it("🔒 sums a single-currency ledger with NO currency table configured", async () => {
    // The fail-open this test exists to keep out, and it is not hypothetical:
    // `recordModelUsage` stamps `usageCurrency` on every row, so an instance
    // that never touched the currency table has a ledger entirely in its own
    // currency. If conversion demanded a configured `Currency` first, that
    // instance would report a spend of ZERO and its alarm would never fire —
    // the fix meant to strengthen the control switching it off.
    //
    // Nothing is seeded here, deliberately.
    await setting("automation_spend_alert_minor", 1);
    await setting("automation_rate_alert_calls", 10_000);

    await spent(4_000, "EUR");
    await spent(1_000, "EUR");

    expect(await usage.spendThisMonth()).toBe(5_000);
    await record(0);
    expect(spendCall()?.[1].spentMinor).toBe("5000");
  });
});
