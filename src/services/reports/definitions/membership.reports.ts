import { emailsShownTo } from "../../user/person-reach.js";
import {
  loadMembershipMembers,
  loadMembershipMetrics,
} from "../../../repositories/reports/membership-report.repository.js";
import { defineReport } from "../define.js";
import { QUEUE_PRIORITY } from "../report-jobs.js";
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * The membership report (M59 T59.8, #523).
 *
 * ## Every metric's definition, written here rather than left in a query
 *
 * M48 shipped memberships and grace periods and nothing measured whether any of
 * it works. The reason this doc comment is long is AC 2: a churn figure whose
 * denominator is unstated is a number two people will read two ways, and the
 * one that matters most here — grace conversion — is the metric that says
 * whether a whole shipped feature does anything.
 *
 * **Active members.** Entitling subscriptions at an instant, derived from the
 * DATES: started, not ended, not cancelled, and not `PENDING`. Not from
 * `status`, which is the state a row is in NOW — a membership that ran all
 * through March and expired in April is `EXPIRED` today, so counting `ACTIVE`
 * rows would say March had fewer members than it did, and would keep saying
 * something different every time the report was re-run. A closed period must
 * not move. The cost of the derivation is stated in `meta`: a `SUSPENDED`
 * subscription is counted for the part of the window before it was suspended,
 * because nothing records when the suspension began.
 *
 * **Churn.** `ended / activeAtStart`. Churn "in September" means subscriptions
 * that stopped entitling in September over those entitling at its start (AC 5).
 * A row whose term ends inside the window but which is still `ACTIVE` has been
 * RENEWED and did not churn — that is the case a naive `ends_at BETWEEN` counts
 * as a loss. With no members at the start the rate is `null`, never `0%`: a
 * rate over an empty denominator is not zero churn, it is no answer.
 *
 * **Lifetime value.** The sum of what the ORDERS behind these memberships
 * actually charged, per currency, from the order's own snapshot — never from
 * the plan's current price, which is a catalogue entry that can be repriced
 * (M50's rule). Grouped by the order's currency because adding euros to pounds
 * gives a number nobody can act on. A member with no order — granted, or a
 * purchase whose order was purged — falls in the `-` currency group, whose
 * money is zero because there is no money rather than because nobody paid.
 *
 * **Grace conversion (AC 2).** The metric the task exists for.
 *
 * - *Numerator:* a charge that SUCCEEDED in the window, attempted after the
 *   period it was renewing had already ended — a payment that landed once the
 *   term had run out, which is what being in grace means.
 * - *Denominator:* that, plus the memberships whose `graceEndsAt` fell inside
 *   the window and which are now `EXPIRED` — grace that ran out and lost.
 *   Together: grace with a known outcome.
 *
 * 🔴 The numerator does NOT come off the subscription row, and the breakdown's
 * premise that it does is stale: `renewal.service.ts` sets `graceEndsAt` back
 * to **null** when a renewal lands and captures no change record, so a
 * membership that came back is indistinguishable from one that never entered
 * grace. A row-only rate would report every recovery as a loss — 0%,
 * confidently, about the feature this metric exists to judge. `expireSubscription`
 * does not clear it, which is why the LOST half is still readable there.
 *
 * The limit is real and stated: a member who renews BY HAND writes no charge
 * attempt, so a manual recovery is invisible and the rate is a FLOOR. That is
 * the honest direction of error — an unrecorded recovery shows up as a lapse,
 * where the row-only version shows up as a confident zero.
 * - *The edge case:* a subscription still inside its grace when the window ends
 *   is in NEITHER. Its outcome has not happened yet, and putting an unresolved
 *   case in the denominator understates conversion exactly as counting it as a
 *   recovery would overstate it. It is reported on its own as
 *   `graceUnresolved`, so the reader can see how much of the answer is still
 *   pending rather than inferring a stable rate from a moving one.
 *
 * **`autoRenew` is not `status` (AC 3).** They are separate columns and the
 * report never derives one from the other. The model's own comment says this is
 * the distinction customers complain about when a system gets it wrong: turning
 * auto-renewal off is not a cancellation, and the membership runs to the end
 * date that was paid for.
 *
 * **Granted memberships (AC 4).** Counted as active — somebody is entitled —
 * and excluded from the renewal metrics, because a membership with no mandate
 * is not a renewal that failed. `granted`, `autoRenewing` and `withMandate` are
 * three separate columns so the exclusion is visible rather than asserted.
 */

/**
 * An hour. Membership figures are read while planning, and the underlying rows
 * move on a lifecycle sweep rather than on a customer's click.
 */
const MEMBERSHIP_TTL = 60 * 60;

const membershipMetrics: ReportDefinition = defineReport({
  key: "people.membership",
  label: "Membership",
  labelKey: "commerce_report.people_membership.label",
  description:
    "Active members, churn, lifetime value and grace conversion, per plan and per currency.\n\n" +
    "Churn in a window means memberships that STOPPED entitling in it, over those entitling at " +
    "its start. A term that ends inside the window on a membership that is still active was " +
    "renewed, not churned.\n\n" +
    "Grace conversion counts only the grace periods with a KNOWN OUTCOME inside the window: a " +
    "renewal charge that landed after the term had already ended, or a membership whose grace " +
    "ran out and expired. A membership still inside its grace at the window's edge is counted " +
    "separately and is in neither the numerator nor the denominator — an unresolved case in " +
    "the denominator understates the rate exactly as counting it as a recovery would overstate " +
    "it. A member who renews BY HAND leaves no charge attempt, so the rate is a floor.\n\n" +
    "Lifetime value is what the ORDERS charged, from their own snapshots, never the plan's " +
    "current price. Granted memberships have no order: they are counted as active and excluded " +
    "from the renewal and money metrics, and both exclusions have their own column.",
  descriptionKey: "commerce_report.people_membership.description",
  category: "people",
  permission: "subscriptions.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      planKey: {
        type: "string",
        label: "Plan",
        labelKey: "commerce_report.filter.plan.label",
        description: "Only this membership plan.",
        descriptionKey: "commerce_report.filter.plan.description",
      },
    },
  },
  defaultRangeDays: 365,
  granularities: ["month", "quarter", "year"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: MEMBERSHIP_TTL },
  scope: {
    kind: "scoped",
    permission: "subscriptions.report",
    ownerNote:
      "A membership plan carries the organisation and the subscription follows it. Neither has " +
      "an operator-owner column — a membership belongs to the customer who holds it, not to " +
      "whoever granted it — so an :own grant is refused rather than widened.",
  },
  queuePriority: QUEUE_PRIORITY.Background,
  // 🔒 AC 6: no column names a member. The rows are counts and totals; who
  // holds a membership is the drill-through, behind two further permissions.
  columns: [
    { key: "planKey", label: "Plan", labelKey: "commerce_report.field.plan", type: "text" },
    { key: "planName", label: "Name", labelKey: "commerce_report.field.name", type: "text" },
    {
      key: "currency",
      label: "Currency",
      labelKey: "commerce_report.field.currency",
      type: "text",
    },
    {
      key: "members",
      label: "Members",
      labelKey: "commerce_report.field.members",
      type: "integer",
    },
    {
      key: "activeAtStart",
      label: "Active at start",
      labelKey: "commerce_report.field.active_at_start",
      type: "integer",
    },
    {
      key: "activeMembers",
      label: "Active members",
      labelKey: "commerce_report.field.active_members",
      type: "integer",
    },
    {
      key: "started",
      label: "Started",
      labelKey: "commerce_report.field.started",
      type: "integer",
    },
    { key: "ended", label: "Ended", labelKey: "commerce_report.field.ended", type: "integer" },
    {
      key: "churnRatePercent",
      label: "Churn",
      labelKey: "commerce_report.field.churn",
      type: "percent",
    },
    {
      key: "granted",
      label: "Granted",
      labelKey: "commerce_report.field.granted",
      type: "integer",
    },
    {
      key: "autoRenewing",
      label: "Auto-renewing",
      labelKey: "commerce_report.field.auto_renewing",
      type: "integer",
    },
    {
      key: "withMandate",
      label: "With a mandate",
      labelKey: "commerce_report.field.with_a_mandate",
      type: "integer",
    },
    {
      key: "graceLapsed",
      label: "Grace lapsed",
      labelKey: "commerce_report.field.grace_lapsed",
      type: "integer",
    },
    {
      key: "graceResolved",
      label: "Grace resolved",
      labelKey: "commerce_report.field.grace_resolved",
      type: "integer",
    },
    {
      key: "graceRecovered",
      label: "Grace recovered",
      labelKey: "commerce_report.field.grace_recovered",
      type: "integer",
    },
    {
      key: "graceUnresolved",
      label: "Grace still open",
      labelKey: "commerce_report.field.grace_still_open",
      type: "integer",
    },
    {
      key: "graceConversionPercent",
      label: "Grace conversion",
      labelKey: "commerce_report.field.grace_conversion",
      type: "percent",
    },
    {
      key: "payingMembers",
      label: "Paying members",
      labelKey: "commerce_report.field.paying_members",
      type: "integer",
    },
    {
      key: "lifetimeValueMinor",
      label: "Lifetime value",
      labelKey: "commerce_report.field.lifetime_value",
      type: "money",
      currencyKey: "currency",
    },
    {
      key: "averageLifetimeValueMinor",
      label: "Average lifetime value",
      labelKey: "commerce_report.field.average_lifetime_value",
      type: "money",
      currencyKey: "currency",
    },
  ],
  drillThrough: {
    keys: ["planKey", "currency"],
    // `activeMembers` is deliberately NOT drillable. It is a point-in-time
    // count and the record page is every member of the cell, so the two would
    // disagree and the engine would refuse — a declared measure that always
    // refuses is worse than one that is not offered.
    measures: ["members", "payingMembers"],
    // 🔒 AC 6, and the reason the field exists: the summary is a count of
    // members, and this is the members. A report right is granted widely
    // BECAUSE it is an aggregate.
    recordPermission: "subscriptions.view",
    personalColumnPermission: "users.personal.export",
    columns: [
      {
        key: "subscriptionId",
        label: "Subscription",
        labelKey: "commerce_report.field.subscription",
        type: "text",
      },
      {
        key: "email",
        label: "Email",
        labelKey: "commerce_report.field.email",
        type: "text",
        personal: true,
        source: { model: "User", column: "email" },
      },
      {
        key: "userId",
        label: "Account",
        labelKey: "commerce_report.field.account",
        type: "text",
        personal: true,
        source: { model: "User", column: "id" },
      },
      { key: "status", label: "Status", labelKey: "commerce_report.field.status", type: "text" },
      { key: "source", label: "Source", labelKey: "commerce_report.field.source", type: "text" },
      {
        key: "startsAt",
        label: "Started",
        labelKey: "commerce_report.field.started",
        type: "date",
      },
      { key: "endsAt", label: "Ends", labelKey: "commerce_report.field.ends", type: "date" },
      {
        key: "autoRenew",
        label: "Auto-renews",
        labelKey: "commerce_report.field.auto_renews",
        type: "text",
      },
      {
        key: "currency",
        label: "Currency",
        labelKey: "commerce_report.field.currency",
        type: "text",
      },
      {
        key: "paidMinor",
        label: "Paid",
        labelKey: "commerce_report.field.paid",
        type: "money",
        currencyKey: "currency",
      },
    ],
    async run(ctx) {
      const page = await loadMembershipMembers({
        planKey: String(ctx.cell.planKey ?? ""),
        currency: String(ctx.cell.currency ?? "-"),
        scope: ctx.scopeInput,
        skip: ctx.page.skip,
        take: ctx.page.take,
      });
      const emails = await emailsShownTo(
        ctx.scopeInput,
        page.records.map((r) => ({ id: r.userId, email: r.email })),
      );
      const records: ReportRow[] = page.records.map((r) => ({
        ...r,
        email: emails.get(r.userId) ?? "",
        autoRenew: r.autoRenew ? "yes" : "no",
      }));
      return {
        records,
        total: page.total,
        // Both figures are counted over the whole set in SQL, never over the
        // page: the engine compares this against the cell, and a page-sized
        // figure would refuse every drill-through past the first page.
        measure: ctx.measure === "payingMembers" ? page.paying : page.total,
      };
    },
  },
  async run(ctx) {
    const rows = await loadMembershipMetrics({
      from: ctx.window.from,
      to: ctx.window.to,
      scope: ctx.scopeInput,
    });
    const planKey = ctx.filters.planKey as string | undefined;
    const visible = planKey === undefined ? rows : rows.filter((r) => r.planKey === planKey);

    const reportRows: ReportRow[] = visible.map((r) => ({
      planKey: r.planKey,
      planName: r.planName,
      currency: r.currency,
      members: r.members,
      activeAtStart: r.activeAtStart,
      activeMembers: r.activeAtEnd,
      started: r.started,
      ended: r.ended,
      // Null and not 0%: with nobody at the start there is no rate, and a zero
      // reads as "nobody left", which is a claim.
      churnRatePercent:
        r.activeAtStart === 0 ? null : Math.round((r.ended / r.activeAtStart) * 1000) / 10,
      granted: r.granted,
      autoRenewing: r.autoRenewing,
      withMandate: r.withMandate,
      graceLapsed: r.graceLapsed,
      graceResolved: r.graceLapsed + r.graceRecovered,
      graceRecovered: r.graceRecovered,
      graceUnresolved: r.graceUnresolved,
      // Same rule, and it matters more here: a plan whose only grace period is
      // still running has no conversion rate yet, and a 0% would be read as
      // "grace recovers nobody" — the exact conclusion this metric exists to
      // support or refute.
      graceConversionPercent:
        r.graceLapsed + r.graceRecovered === 0
          ? null
          : Math.round((r.graceRecovered / (r.graceLapsed + r.graceRecovered)) * 1000) / 10,
      payingMembers: r.payingMembers,
      lifetimeValueMinor: r.lifetimeValueMinor,
      averageLifetimeValueMinor:
        r.payingMembers === 0 ? null : Math.round(r.lifetimeValueMinor / r.payingMembers),
    }));

    return {
      rows: reportRows,
      meta: {
        plans: new Set(visible.map((r) => r.planKey)).size,
        graceUnresolved: visible.reduce((sum, r) => sum + r.graceUnresolved, 0),
        churn:
          "Churn is memberships that stopped entitling INSIDE the window over those entitling at " +
          "its start. A term ending in the window on a membership that is still active was " +
          "renewed and is not a loss.",
        graceConversion:
          "Recovered is a renewal charge that SUCCEEDED after the period it was renewing had " +
          "ended; lapsed is a grace that ran out into an expiry. Only those two have an " +
          "outcome. One still open at the window's edge is in neither half and is reported as " +
          "`graceUnresolved`. A membership that came back leaves no trace on its own row \u2014 " +
          "the renewal clears `graceEndsAt` \u2014 so the numerator is read from the charge " +
          "attempts, and a manual renewal, which writes none, makes this rate a floor.",
        derivation:
          "Membership counts are derived from the subscription's DATES, not from its current " +
          "status, so a closed period returns the same answer next year. The cost: a SUSPENDED " +
          "membership counts as entitling for the part of the window before it was suspended, " +
          "because nothing records when the suspension began.",
        granted:
          "A granted membership has no order and usually no mandate. It counts as an active " +
          "member and is excluded from the money and renewal metrics — `granted`, " +
          "`autoRenewing` and `withMandate` are separate columns so the exclusion is visible.",
      },
    };
  },
});

export const membershipReports: ReportDefinition[] = [membershipMetrics];
