import { Money, type MoneyCurrency } from "../../lib/money/money.js";

/**
 * Campaigns (M29 T29.11) — pure. A scheduled reduction that applies by itself.
 *
 * The line this draws, and why it matters: a **campaign is a price**, a coupon
 * is a discount on a price. So a campaign resolves inside `resolvePrice` — the
 * card, the page, the cart and the tax base all see the same reduced number —
 * and the coupon engine then works on top of it. That ordering is the whole
 * precedence rule:
 *
 *   price list → campaign → coupon
 *
 * Two properties this is built for:
 *
 *  - **Exactly one non-stackable campaign.** Two overlapping sales must not
 *    silently compound into a giveaway, so the highest priority wins and the
 *    rest are ignored unless every one of them is explicitly `stackable`.
 *  - **Never below zero.** A misconfigured 150% campaign clamps at zero and
 *    says so, rather than producing a negative price nobody notices until a
 *    refund. The write path refuses the configuration in the first place.
 */

export type CampaignDiscountKind = "PERCENT" | "FIXED" | "PRICE_OVERRIDE";
export type CampaignScope = "ALL" | "CONTENT_TYPE" | "TERM" | "ENTRY" | "PRICE_LIST";

/** A campaign as the resolver consumes it (the Prisma row satisfies this). */
export interface ResolvedCampaign {
  id: string;
  key: string;
  name: string;
  discountKind: CampaignDiscountKind;
  /** PERCENT → basis points; FIXED/PRICE_OVERRIDE → minor units. */
  value: number;
  currencyCode: string | null;
  scope: CampaignScope;
  targets: string[];
  startsAt: Date | null;
  endsAt: Date | null;
  priority: number;
  stackable: boolean;
  badgeLabel: string | null;
}

/** What the resolver knows about the thing being priced. */
export interface CampaignSubject {
  entryId: string;
  /** The entry's content-type key. */
  typeKey?: string;
  /** Term ids attached to the entry (loaded in one batched query). */
  termIds?: string[];
  /** The price list the price came from, when any. */
  priceListId?: string | undefined;
}

/** What a campaign did to a price — carried on the price, shown on the card. */
export interface CampaignEffect {
  campaignId: string;
  campaignKey: string;
  badgeLabel: string | null;
  /** The price before any campaign — becomes the struck-through `compareAt`. */
  originalMinor: number;
  amountMinor: number;
  endsAt: Date | null;
  /** True when the reduction was capped at zero rather than going negative. */
  clamped: boolean;
  /** Every campaign that contributed, in the order applied. */
  appliedKeys: string[];
}

const BASIS_POINTS = 10_000;

/** In force at `at`; `endsAt` is exclusive so a sale ends cleanly on the hour. */
export function campaignActiveAt(campaign: ResolvedCampaign, at: Date): boolean {
  if (campaign.startsAt && campaign.startsAt.getTime() > at.getTime()) return false;
  if (campaign.endsAt && campaign.endsAt.getTime() <= at.getTime()) return false;
  return true;
}

/** Whether a campaign targets this particular thing. */
export function campaignMatches(
  campaign: ResolvedCampaign,
  subject: CampaignSubject,
  currency: MoneyCurrency,
): boolean {
  // An amount in the wrong currency cannot be subtracted from this price.
  if (campaign.discountKind !== "PERCENT" && campaign.currencyCode !== currency.code) return false;

  switch (campaign.scope) {
    case "ALL":
      return true;
    case "CONTENT_TYPE":
      return subject.typeKey !== undefined && campaign.targets.includes(subject.typeKey);
    case "TERM":
      return (subject.termIds ?? []).some((termId) => campaign.targets.includes(termId));
    case "ENTRY":
      return campaign.targets.includes(subject.entryId);
    case "PRICE_LIST":
      return subject.priceListId !== undefined && campaign.targets.includes(subject.priceListId);
  }
}

/**
 * The campaigns that actually apply, in the order they apply.
 *
 * The winner is the highest priority (ties broken by key, so it is stable). If
 * the winner is not stackable it applies ALONE; otherwise every other stackable
 * match joins it, strongest first.
 */
export function selectCampaigns(
  campaigns: ResolvedCampaign[],
  subject: CampaignSubject,
  currency: MoneyCurrency,
  at: Date,
): ResolvedCampaign[] {
  const matching = campaigns
    .filter((campaign) => campaignActiveAt(campaign, at))
    .filter((campaign) => campaignMatches(campaign, subject, currency))
    .sort((a, b) => b.priority - a.priority || a.key.localeCompare(b.key));

  const winner = matching[0];
  if (!winner) return [];
  if (!winner.stackable) return [winner];
  return matching.filter((campaign) => campaign.stackable);
}

/**
 * One campaign's effect on an amount, in minor units.
 *
 * Stacked campaigns combine **multiplicatively**: each per-cent campaign takes its share of what the
 * previous ones left, so two 60% sales leave 16% of the price (84% off), never 120% off. Every step
 * is clamped to `[0, amount]`, so no combination can push a price above where it started or below
 * zero (F-481, F-482). `overshot` is true when a fixed sum or a per-cent figure over 100% would have
 * gone below zero; `skipped` is true when an override would not lower the price.
 */
function reduce(
  amountMinor: number,
  campaign: ResolvedCampaign,
  currency: MoneyCurrency,
): { amountMinor: number; overshot: boolean; skipped: boolean } {
  const amount = Money.of(amountMinor, currency);
  switch (campaign.discountKind) {
    case "PERCENT": {
      // Basis points keep a 12.5% campaign exact without touching a float.
      const off = amount.times(campaign.value).dividedBy(BASIS_POINTS);
      return {
        amountMinor: Math.max(0, amountMinor - off.amountMinor),
        overshot: off.amountMinor > amountMinor,
        skipped: false,
      };
    }
    case "FIXED":
      return {
        amountMinor: Math.max(0, amountMinor - campaign.value),
        overshot: campaign.value > amountMinor,
        skipped: false,
      };
    case "PRICE_OVERRIDE":
      // An override that does not undercut the price is no sale: it must not raise a price or wear
      // a badge (F-481).
      if (campaign.value >= amountMinor) return { amountMinor, overshot: false, skipped: true };
      return { amountMinor: Math.max(0, campaign.value), overshot: false, skipped: false };
  }
}

/**
 * Apply the selected campaigns to a price. Returns null when none apply, so a
 * caller can tell "no sale" from "a sale that happens to change nothing".
 *
 * A campaign that would go below zero (a fixed sum larger than the price) is not a "free" sale: it
 * leaves the price alone and wears no badge. Only a sale that lands exactly on zero (100%, an
 * override of 0, a sum equal to the price) is a free one, and it says so by doing it on purpose.
 */
export function applyCampaigns(
  amountMinor: number,
  campaigns: ResolvedCampaign[],
  subject: CampaignSubject,
  currency: MoneyCurrency,
  at: Date,
): CampaignEffect | null {
  const selected = selectCampaigns(campaigns, subject, currency, at);

  let current = amountMinor;
  const applied: ResolvedCampaign[] = [];
  for (const campaign of selected) {
    const step = reduce(current, campaign, currency);
    if (step.skipped || step.overshot) continue;
    current = Math.min(current, step.amountMinor);
    applied.push(campaign);
  }
  const leader = applied[0];
  if (!leader) return null;

  return {
    campaignId: leader.id,
    campaignKey: leader.key,
    badgeLabel: leader.badgeLabel,
    originalMinor: amountMinor,
    amountMinor: current,
    endsAt: leader.endsAt,
    clamped: current === 0 && amountMinor > 0,
    appliedKeys: applied.map((campaign) => campaign.key),
  };
}

/** The percentage a PERCENT campaign takes off, for the admin screen. */
export function campaignPercent(campaign: ResolvedCampaign): number | null {
  return campaign.discountKind === "PERCENT" ? campaign.value / 100 : null;
}
