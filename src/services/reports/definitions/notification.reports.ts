import {
  CHANNEL_KINDS,
  CHANNEL_REPORTS_ENGAGEMENT,
  isChannelKind,
  kindOfType,
} from "../../notifications/channels/kinds.js";
import type { TinySchemaOption } from "../../../utils/tiny-schema.js";
import { getNotificationLimits } from "../../notifications/limits.js";
import { getCurrency } from "../../currency/currency.service.js";
import { findLatestExchangeRate } from "../../../repositories/currency/currency.repository.js";
import {
  countAttemptsBetween,
  spendByChannelBetween,
} from "../../../repositories/notifications/notification.repository.js";
import { loadNotificationAnalytics } from "../../../repositories/reports/notification-report.repository.js";
import { describeUnconvertible } from "../../../lib/money/spend.js";
import { notificationSpendBasis } from "../../notifications/spend-basis.js";
import { Money } from "../../../lib/money/money.js";
import { defineReport } from "../define.js";
import { QUEUE_PRIORITY } from "../report-jobs.js";
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * Provider cost reporting (M51 T51.9a, #349).
 *
 * ## This report is a control, not a convenience
 *
 * The metered-provider policy deliberately has **no hard spend ceiling** — the
 * owner's explicit call, with the runaway-loop risk stated in writing. A policy
 * without a ceiling depends entirely on the spend being visible, and until this
 * report the only thing that looked at the ledger was an alert that fires after
 * the money is gone. So this is the visibility the missing ceiling assumes, and
 * it is written to the standard that implies: no figure here is estimated, and
 * a figure that cannot be produced honestly is returned as `null` rather than
 * as a zero.
 *
 * ## Uncosted is a row of its own, never a zero
 *
 * `cost_minor` defaults to `0`, so a zero says nothing: an unmetered email and
 * a metered SMS whose price nobody configured look identical. What tells them
 * apart is `currency_code`, which only a provider that priced the send fills
 * in. Every group therefore reports its `costing` as `costed` or `uncosted`,
 * and an uncosted row carries a null cost rather than a zero one. A metered
 * channel appearing in an `uncosted` row is the configuration gap this column
 * exists to surface (#349 AC3).
 *
 * ## Costed at the rate in effect when it was sent
 *
 * By construction, not by care: the cost is on the ATTEMPT ROW, written by the
 * provider at send time and never revised. The price list is not consulted here
 * and could not be — the history is read (#349 AC2). The same property is why
 * this report's cache dataset has no invalidation hook: a closed period cannot
 * reopen when nothing rewrites the rows.
 *
 * ## One function, so agreement is not a coincidence
 *
 * #349 AC6 asks that this report and the two alerts agree. Comparing two
 * numbers is the weak way to get that — it cannot see a second implementation
 * while it still agrees, which M68 T68.3 demonstrated by sabotage. The strong
 * way is one place that computes the number: the report calls
 * `notificationSpendBasis()` and `countAttemptsBetween()`, the very functions
 * the alert calls, so the alarm and the dashboard cannot drift apart without
 * the function changing under both of them. `spend-basis.test.ts` keeps it to
 * one place.
 *
 * `alertBasisMinor` is published in `meta` because it is the exact figure the
 * monthly alert compares against its threshold, so an operator can reproduce
 * the alarm from the report.
 *
 * ⚠️ It used to carry an `alertBasisNote` saying the figure was a naive sum of
 * minor units across currencies — which it was (M41 T41.1g), and this report
 * deliberately printed the defect rather than quietly disagreeing with it.
 * **M68 T68.3 fixed the alert (#686), so the note is gone.** A field that exists
 * to warn about a defect must not outlive it: the next reader would believe the
 * defect is still there, which is the same lie in the other direction.
 */

/** The instance's own currency, per row, so the money column has its unit. */
interface ConvertedSpend {
  usageCostMinor: number | null;
  fxRate: string | null;
  fxAsOf: string | null;
}

/** The kinds a message is sent by, as a filter offers them: `CHANNEL_KINDS`, each with its word. */
const CHANNEL_OPTIONS: TinySchemaOption[] = [
  { value: "email", label: "Email", labelKey: "kernel_report.filter.channel.option.email" },
  { value: "inbox", label: "In-app inbox", labelKey: "kernel_report.filter.channel.option.inbox" },
  { value: "sms", label: "Text message", labelKey: "kernel_report.filter.channel.option.sms" },
  {
    value: "push",
    label: "Push notification",
    labelKey: "kernel_report.filter.channel.option.push",
  },
  { value: "chat", label: "Chat", labelKey: "kernel_report.filter.channel.option.chat" },
];

/**
 * A minute. Spend is read by somebody who thinks something is running away, and
 * a figure they have to distrust is a figure they will go and check by hand.
 */
const SPEND_TTL = 60;

const notificationProviderCost: ReportDefinition = defineReport({
  key: "notifications.provider_cost",
  label: "Notification provider cost",
  labelKey: "kernel_report.notifications_provider_cost.label",
  description:
    "What the instance spent on notification providers in the window, per channel kind and per " +
    "provider, in the provider's own currency and converted to the instance's — with the " +
    "exchange rate and the date it took effect. Messages with no recorded cost are counted " +
    "SEPARATELY as uncosted, never as zero, because zero hides a provider nobody priced. " +
    "Refused sends are excluded: the kill switch and the rate caps cost nothing.",
  descriptionKey: "kernel_report.notifications_provider_cost.description",
  category: "operations",
  permission: "notifications.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      channelKind: {
        type: "string",
        label: "Channel",
        labelKey: "kernel_report.filter.channel.label",
        description: "Only messages sent this way.",
        descriptionKey: "kernel_report.filter.channel.description",
        options: CHANNEL_OPTIONS,
      },
      provider: {
        type: "string",
        label: "Provider",
        labelKey: "kernel_report.filter.provider.label",
        description: "Only messages sent through this provider.",
        descriptionKey: "kernel_report.filter.provider.description",
      },
    },
  },
  defaultRangeDays: 30,
  granularities: ["month", "quarter", "year"],
  cachePolicy: { dataset: "notifications", openPeriodTtlSeconds: SPEND_TTL },
  scope: {
    kind: "unscoped",
    reason:
      "A notification attempt carries no organisation and could not: the providers are " +
      "configured once for the instance and bill it once. Narrowing this to an organisation " +
      "would print a portion of an invoice nobody receives in portions. The gate is instead the " +
      "capability — `notifications:manage`, which is the grant that already sees the provider " +
      "credentials and the price list this report totals.",
  },
  queuePriority: QUEUE_PRIORITY.Money,
  columns: [
    { key: "channelKind", label: "Channel", labelKey: "kernel_report.field.channel", type: "text" },
    { key: "provider", label: "Provider", labelKey: "kernel_report.field.provider", type: "text" },
    { key: "costing", label: "Costing", labelKey: "kernel_report.field.costing", type: "text" },
    {
      key: "currency",
      label: "Provider currency",
      labelKey: "kernel_report.field.provider_currency",
      type: "text",
    },
    { key: "sends", label: "Sends", labelKey: "kernel_report.field.sends", type: "integer" },
    {
      key: "units",
      label: "Billable units",
      labelKey: "kernel_report.field.billable_units",
      type: "integer",
    },
    {
      key: "costMinor",
      label: "Cost",
      labelKey: "kernel_report.field.cost",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "usageCurrency",
      label: "Instance currency",
      labelKey: "kernel_report.field.instance_currency",
      type: "text",
    },
    {
      key: "usageCostMinor",
      label: "Cost (instance currency)",
      labelKey: "kernel_report.field.cost_instance_currency",
      type: "money",
      currencyKey: "usageCurrency",
    },
    { key: "fxRate", label: "Rate used", labelKey: "kernel_report.field.rate_used", type: "text" },
    {
      key: "fxAsOf",
      label: "Rate effective from",
      labelKey: "kernel_report.field.rate_effective_from",
      type: "date",
    },
  ],
  async run(ctx) {
    const limits = await getNotificationLimits();
    const usageCurrency = limits.usageCurrency;

    // The conversion instant. A window still open converts at `now`; a closed
    // one converts at its own end, so re-running last March next year returns
    // the same answer it returned in April. Converting a past period at
    // today's rate would contradict AC2 in the other dimension, which is why
    // the date is part of the answer rather than an implementation detail.
    const convertAt = ctx.window.to > ctx.now ? ctx.now : ctx.window.to;

    const grouped = await spendByChannelBetween(ctx.window.from, ctx.window.to);

    const kindFilter = ctx.filters.channelKind as string | undefined;
    const providerFilter = ctx.filters.provider as string | undefined;

    // One lookup per SOURCE currency rather than per row: a period has a
    // handful of currencies and a rate read is a query.
    const converted = new Map<string, ConvertedSpend | null>();
    let target: Awaited<ReturnType<typeof getCurrency>> | null = null;
    try {
      target = await getCurrency(usageCurrency);
    } catch {
      // The instance's usage currency is not a configured currency. Nothing
      // converts, and `meta.conversionNote` says so rather than the rows
      // quietly reading as if no rate existed for any of them.
      target = null;
    }

    async function convert(costMinor: number, fromCode: string): Promise<ConvertedSpend> {
      const blank: ConvertedSpend = { usageCostMinor: null, fxRate: null, fxAsOf: null };
      if (!target) return blank;
      if (fromCode === usageCurrency) {
        return { usageCostMinor: costMinor, fxRate: "1", fxAsOf: null };
      }
      if (!converted.has(fromCode)) {
        const rate = await findLatestExchangeRate(fromCode, usageCurrency, convertAt);
        converted.set(
          fromCode,
          rate
            ? {
                usageCostMinor: null,
                fxRate: rate.rate.toString(),
                fxAsOf: rate.effectiveAt.toISOString(),
              }
            : null,
        );
      }
      const found = converted.get(fromCode);
      if (!found?.fxRate) return blank;
      let source;
      try {
        source = await getCurrency(fromCode);
      } catch {
        // The provider bills in a currency this instance does not carry, so
        // the minor-unit scale is unknown and a conversion would be a guess.
        return blank;
      }
      return {
        usageCostMinor: Money.of(costMinor, source).convertTo(target, found.fxRate).amountMinor,
        fxRate: found.fxRate,
        fxAsOf: found.fxAsOf,
      };
    }

    const rows: ReportRow[] = [];
    let uncostedSends = 0;
    let missingRate = false;

    for (const group of grouped) {
      const channelKind = kindOfType(group.channelType) ?? "unknown";
      if (kindFilter && channelKind !== kindFilter) continue;
      if (providerFilter && group.channelType !== providerFilter) continue;

      if (!group.currencyCode) {
        uncostedSends += group.attempts;
        rows.push({
          channelKind,
          provider: group.channelType,
          costing: "uncosted",
          currency: null,
          sends: group.attempts,
          units: group.units,
          // Null, not zero. See the header: zero is the lie this column exists
          // to stop telling.
          costMinor: null,
          usageCurrency,
          usageCostMinor: null,
          fxRate: null,
          fxAsOf: null,
        });
        continue;
      }

      const conversion = await convert(group.costMinor, group.currencyCode);
      if (conversion.usageCostMinor === null) missingRate = true;
      rows.push({
        channelKind,
        provider: group.channelType,
        costing: "costed",
        currency: group.currencyCode,
        sends: group.attempts,
        units: group.units,
        costMinor: group.costMinor,
        usageCurrency,
        usageCostMinor: conversion.usageCostMinor,
        fxRate: conversion.fxRate,
        fxAsOf: conversion.fxAsOf,
      });
    }

    rows.sort(
      (a, b) =>
        String(a.channelKind).localeCompare(String(b.channelKind)) ||
        String(a.provider).localeCompare(String(b.provider)) ||
        String(a.costing).localeCompare(String(b.costing)) ||
        String(a.currency ?? "").localeCompare(String(b.currency ?? "")),
    );

    // The two figures the alerts read, from the alert's own function — not the
    // same query and converter assembled again here, which is a second
    // implementation that agrees until it does not.
    const alertBasis = await notificationSpendBasis({
      since: ctx.window.from,
      until: ctx.window.to,
      at: convertAt,
      usageCurrency,
    });
    const alertBasisMinor = alertBasis.convertedMinor;
    const sends = await countAttemptsBetween(ctx.window.from, ctx.window.to);

    return {
      rows,
      meta: {
        sends,
        uncostedSends,
        usageCurrency,
        alertBasisMinor,
        // Spend the alert could not express in the instance's currency, named
        // here for the same reason the alert names it: a total that quietly
        // excludes rows is the defect this report exists to make visible, one
        // step over (#686 AC 2). A `meta` cell is a scalar, so it is the same
        // one-line rendering the alert body carries — and empty, not absent,
        // when everything converted, because an absent key reads as "not
        // checked".
        alertBasisUnconvertible: describeUnconvertible(alertBasis.unconvertible),
        convertedAt: convertAt.toISOString(),
        conversionNote: !target
          ? `No currency "${usageCurrency}" is configured, so nothing was converted.`
          : missingRate
            ? "At least one provider currency has no exchange rate on or before the conversion " +
              "date, and those rows report no converted cost. A missing rate is never a zero."
            : "Every costed row converted at the newest rate effective on or before the " +
              "conversion date.",
        costBasis:
          "Each message is costed at what the provider charged when it was SENT — the cost is " +
          "on the attempt row and is never re-derived from the current price list.",
        excluded:
          "Refused sends. The kill switch, a rate cap and an unmatched destination all record " +
          "an attempt and hand nothing to a provider, so they cost nothing and are not sends.",
      },
    };
  },
});

/**
 * Ten minutes. Delivery analytics answer "is this template working" and "is
 * this channel worth keeping", both of which are asked about a period that has
 * mostly finished. A send a minute ago does not change either answer.
 */
const ANALYTICS_TTL = 60 * 10;

/** What the engagement columns mean on a row, when they are not a count. */
const NOT_TRACKED = "not_supported";

const notificationDeliveryAnalytics: ReportDefinition = defineReport({
  key: "notifications.delivery_analytics",
  label: "Notification delivery analytics",
  labelKey: "kernel_report.notifications_delivery_analytics.label",
  description:
    "Per event and channel kind: how many messages were sent, how many the provider accepted, " +
    "how many failed and \u2014 grouped by failure class \u2014 why, plus how many were opened " +
    "and clicked.\n\n" +
    "Engagement is counted in DISTINCT DELIVERIES, never in tracking rows: a message with three " +
    "tracked links clicked is one reader, and counting the rows would say three. On a channel " +
    "that cannot report opens at all \u2014 SMS, push, the in-app inbox \u2014 the engagement " +
    "columns are marked as not supported rather than zero, because a zero open rate on a channel with " +
    "no open pixel is a number somebody will retire a channel over.\n\n" +
    "An operator\u2019s TEST sends are excluded. They are real messages with a real cost and the " +
    "usage ledger counts them, but they are not the shop serving a customer, which is the only " +
    "question this report is asked.",
  descriptionKey: "kernel_report.notifications_delivery_analytics.description",
  category: "operations",
  permission: "notifications.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      eventKey: {
        type: "string",
        label: "Event",
        labelKey: "kernel_report.filter.event.label",
        description: "Only messages about this event.",
        descriptionKey: "kernel_report.filter.event.description",
      },
      channelKind: {
        type: "string",
        enum: [...CHANNEL_KINDS],
        label: "Channel",
        labelKey: "kernel_report.filter.channel.label",
        description: "Only messages sent this way.",
        descriptionKey: "kernel_report.filter.channel.description",
        options: CHANNEL_OPTIONS,
      },
    },
  },
  defaultRangeDays: 30,
  granularities: ["month", "quarter", "year"],
  cachePolicy: { dataset: "notifications", openPeriodTtlSeconds: ANALYTICS_TTL },
  scope: {
    kind: "unscoped",
    reason:
      "A notification delivery carries no organisation and could not: the channels are " +
      "configured once for the instance and the events fire from the instance\u2019s own " +
      "workflows. The gate is the capability \u2014 `notifications.report`, the grant that " +
      "already sees the templates these figures judge.",
  },
  queuePriority: QUEUE_PRIORITY.Background,
  // 🔒 AC 6: `recipient` is NOT here, and there is no column from which one
  // could be reconstructed. The report is about EVENTS, not about people —
  // which is also why it needs no `personalColumnPermission` and declares no
  // personal column: there is nothing to withhold.
  columns: [
    { key: "eventKey", label: "Event", labelKey: "kernel_report.field.event", type: "text" },
    { key: "channelKind", label: "Channel", labelKey: "kernel_report.field.channel", type: "text" },
    { key: "sends", label: "Sends", labelKey: "kernel_report.field.sends", type: "integer" },
    {
      key: "delivered",
      label: "Accepted",
      labelKey: "kernel_report.field.accepted",
      type: "integer",
    },
    { key: "failed", label: "Failed", labelKey: "kernel_report.field.failed", type: "integer" },
    { key: "skipped", label: "Skipped", labelKey: "kernel_report.field.skipped", type: "integer" },
    {
      key: "queued",
      label: "In flight",
      labelKey: "kernel_report.field.in_flight",
      type: "integer",
    },
    {
      key: "failedRetryHere",
      label: "Failed: retry here",
      labelKey: "kernel_report.field.failed_retry_here",
      type: "integer",
    },
    {
      key: "failedRetryElsewhere",
      label: "Failed: retry elsewhere",
      labelKey: "kernel_report.field.failed_retry_elsewhere",
      type: "integer",
    },
    {
      key: "failedTerminal",
      label: "Failed: terminal",
      labelKey: "kernel_report.field.failed_terminal",
      type: "integer",
    },
    {
      key: "failedUnclassified",
      label: "Failed: unclassified",
      labelKey: "kernel_report.field.failed_unclassified",
      type: "integer",
    },
    {
      key: "engagement",
      label: "Engagement",
      labelKey: "kernel_report.field.engagement",
      type: "text",
    },
    { key: "opened", label: "Opened", labelKey: "kernel_report.field.opened", type: "integer" },
    { key: "clicked", label: "Clicked", labelKey: "kernel_report.field.clicked", type: "integer" },
    {
      key: "openRatePercent",
      label: "Open rate",
      labelKey: "kernel_report.field.open_rate",
      type: "percent",
    },
  ],
  alertMetrics: ["totalSends", "totalFailed", "totalTerminal"],
  alertMetricLabels: {
    totalSends: { label: "Sends", labelKey: "kernel_report.field.sends" },
    totalFailed: { label: "Failed", labelKey: "kernel_report.field.failed" },
    totalTerminal: { label: "Failed: terminal", labelKey: "kernel_report.field.failed_terminal" },
  },
  async run(ctx) {
    const rows = await loadNotificationAnalytics({
      from: ctx.window.from,
      to: ctx.window.to,
      eventKey: ctx.filters.eventKey as string | undefined,
      channelKind: ctx.filters.channelKind as string | undefined,
    });

    let totalSends = 0;
    let totalFailed = 0;
    let totalTerminal = 0;
    const reportRows: ReportRow[] = rows.map((r) => {
      totalSends += r.sends;
      totalFailed += r.failed;
      totalTerminal += r.failedTerminal;
      // Declared, never inferred from whether any tracking row happens to
      // exist: "no opens recorded" and "opens cannot be recorded" are different
      // answers, and inferring one from the other makes a quiet week on email
      // indistinguishable from SMS (AC 4).
      const tracked = isChannelKind(r.channelKind) && CHANNEL_REPORTS_ENGAGEMENT[r.channelKind];
      return {
        eventKey: r.eventKey,
        channelKind: r.channelKind,
        sends: r.sends,
        delivered: r.delivered,
        failed: r.failed,
        skipped: r.skipped,
        queued: r.queued,
        failedRetryHere: r.failedRetryHere,
        failedRetryElsewhere: r.failedRetryElsewhere,
        failedTerminal: r.failedTerminal,
        failedUnclassified: r.failedUnclassified,
        engagement: tracked ? "tracked" : NOT_TRACKED,
        opened: tracked ? r.openedDeliveries : null,
        clicked: tracked ? r.clickedDeliveries : null,
        // Over what the provider ACCEPTED, not over what was attempted: a
        // message that never left cannot have been opened, and putting it in
        // the denominator turns a provider outage into a template problem.
        openRatePercent:
          tracked && r.delivered > 0
            ? Math.round((r.openedDeliveries / r.delivered) * 1000) / 10
            : null,
      };
    });

    return {
      rows: reportRows,
      meta: {
        totalSends,
        totalFailed,
        totalTerminal,
        engagement:
          "Opens and clicks are DISTINCT DELIVERIES, not tracking rows. One reader who clicks " +
          "three links in one message is one click here, and a pixel fetched by four proxies is " +
          "one open \u2014 the row-level half of that is the model\u2019s own unique key.",
        untracked:
          "A channel with no open pixel reports `" +
          NOT_TRACKED +
          "` rather than zero. A zero would be read as nobody opening it, which is a conclusion " +
          "about a template drawn from the absence of a mechanism.",
        excluded:
          "Test sends. They are real messages with a real cost and the usage ledger counts them; " +
          "they are not the shop serving a customer.",
      },
    };
  },
});

export const notificationReports: ReportDefinition[] = [
  notificationProviderCost,
  notificationDeliveryAnalytics,
];
