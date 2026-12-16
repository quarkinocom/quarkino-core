import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The "Reserve the Piece" sale-rule panel — the screen's `رزرو کالا` section.
 *
 * Co-located with the module that owns the behaviour (M29 convention, mirroring
 * `*.features.ts`), and the first panel to take over keys that used to be flat
 * global settings: `reserve_enabled` / `reserve_ttl_hours` still fall back to
 * those rows for an instance that never opened the Sale Rules screen, so nothing
 * changes until an owner actually sets a per-shop rule.
 *
 * The TTL depends on the hold being enabled at all, which is a `dependsOn` rather
 * than a comment: the descriptor marks it disabled AND the write path rejects it,
 * so the two can never disagree.
 */
export const reservationSalePanel = defineSalePanel({
  key: "reservation",
  titleKey: "sale_rules.reservation.title",
  descriptionKey: "sale_rules.reservation.description",
  group: "fulfillment",
  sortOrder: 10,
  // Reservations are a cart behaviour; with the cart module off there is nothing
  // to reserve, so the panel disappears with it.
  featureKey: "cart",
  requiredCapability: "settings:manage",
  fields: [
    {
      key: "reserve_enabled",
      type: "boolean",
      labelKey: "sale_rules.reservation.enabled",
      hintKey: "sale_rules.reservation.enabled_hint",
    },
    {
      key: "reserve_ttl_hours",
      type: "duration_hours",
      labelKey: "sale_rules.reservation.ttl_hours",
      hintKey: "sale_rules.reservation.ttl_hours_hint",
      // A hold shorter than an hour is a mistake; longer than a month is a sale.
      min: 1,
      max: 720,
      dependsOn: { field: "reserve_enabled", equals: true },
    },
    // 🔴 #1059. These three were read by `commerce-settings.ts` through
    // `resolveSaleRules` and registered on no panel and in no legacy map, so the
    // resolver never carried them: every instance — white-label ones included —
    // was stuck on the reader's own code default, and nothing could change it.
    // The readers already took a `typeKey`, which is the author saying these are
    // per-shop rules; only the panel was missing.
    {
      key: "reserve_max_extension_hours",
      type: "duration_hours",
      labelKey: "sale_rules.reservation.max_extension_hours",
      hintKey: "sale_rules.reservation.max_extension_hours_hint",
      // One hour to a month, the same band the hold itself uses.
      min: 1,
      max: 720,
      dependsOn: { field: "reserve_enabled", equals: true },
    },
    {
      key: "reserve_max_lifetime_hours",
      type: "duration_hours",
      labelKey: "sale_rules.reservation.max_lifetime_hours",
      hintKey: "sale_rules.reservation.max_lifetime_hours_hint",
      // The bound that matters: an indefinitely extendable hold on a one-of-one
      // piece blocks every other customer for ever. Up to a quarter.
      min: 1,
      max: 2160,
      dependsOn: { field: "reserve_enabled", equals: true },
    },
    {
      key: "reserve_expiry_notice_hours",
      type: "duration_hours",
      labelKey: "sale_rules.reservation.expiry_notice_hours",
      hintKey: "sale_rules.reservation.expiry_notice_hours_hint",
      // 🔴 `min: 0`, and zero is a VALUE here rather than "unset": a shop that
      // does not want to chase sets it to zero and the notice is off. The
      // reader accepts `>= 0` for exactly that reason.
      min: 0,
      max: 168,
      dependsOn: { field: "reserve_enabled", equals: true },
    },
  ],
  // 🔴 The defaults are the readers' own code defaults, to the number. A panel
  // default WINS over a reader's fallback, so a different figure here would have
  // changed behaviour on every existing instance as a side effect of making the
  // field settable.
  defaults: {
    reserve_enabled: true,
    reserve_ttl_hours: 48,
    reserve_max_extension_hours: 72,
    reserve_max_lifetime_hours: 336,
    reserve_expiry_notice_hours: 6,
  },
});
