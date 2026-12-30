import { MONEY_AMOUNT_MAX } from "../../lib/money/amount-ceiling.js";
import { defineSalePanel } from "../commerce/sale-rules/define.js";

/**
 * The order desk's own limits (#1059).
 *
 * 🔴 Every field here was already READ through `resolveSaleRules` and registered
 * on no panel and in no legacy map, so the resolve chain never carried the key:
 * a shop could not set any of them, and every instance — white-label ones
 * included — ran on the reader's code default for ever. Two of them bound MONEY
 * an operator may type onto an order, and one is a backdating window whose own
 * comment says _"an owner who wants it off sets the bound to ZERO"_ — an
 * instruction nobody could follow.
 *
 * ## Why a panel and not a `Setting`
 *
 * The readers already take a `typeKey` and already call
 * `resolveSaleRules(PRODUCT_TYPE_KEY)`. That is the previous author saying these
 * are per-shop selling rules, and the only thing missing was somewhere to write
 * one. The contrast is `order_close_after_days` and
 * `legal_document_retention_years`, which are deliberately flat `Setting`s: an
 * accounting boundary belongs to whoever keeps the books, and an order carries
 * lines from any number of content types so a per-type window could not express
 * it. None of these four is of that kind — they bound a single sale.
 *
 * ## Its own panel, not a wing of `fulfillment`
 *
 * The desk is a different job from the workflow. `fulfillment` chooses which
 * lifecycle an order enters; this is what an operator taking a sale by hand may
 * type into it, and it is guarded by the desk's own capability so a shop can let
 * somebody run the desk without letting them redraw the workflow.
 */
export const orderDeskSalePanel = defineSalePanel({
  key: "order_desk",
  titleKey: "sale_rules.order_desk.title",
  descriptionKey: "sale_rules.order_desk.description",
  group: "fulfillment",
  sortOrder: 6,
  // An assisted sale is still an order, so the desk goes with the cart module
  // exactly as `fulfillment` does.
  featureKey: "cart",
  requiredCapability: "order_desk:manage",
  fields: [
    {
      key: "order_draft_ttl_hours",
      type: "duration_hours",
      labelKey: "sale_rules.order_desk.draft_ttl_hours",
      hintKey: "sale_rules.order_desk.draft_ttl_hours_hint",
      // An hour to a month. A draft holds stock, so "no limit" is not offered:
      // the reader floors at a positive number and a zero would silently mean
      // the default rather than "for ever".
      min: 1,
      max: 720,
    },
    {
      key: "order_free_line_max_unit_cents",
      type: "money",
      labelKey: "sale_rules.order_desk.free_line_max_unit_cents",
      hintKey: "sale_rules.order_desk.free_line_max_unit_cents_hint",
      // Minor units, up to what the columns hold: a currency of large minor
      // amounts passes a million euros' worth of digits on an ordinary order (#368).
      min: 100,
      max: MONEY_AMOUNT_MAX,
    },
    {
      key: "order_free_line_max_total_cents",
      type: "money",
      labelKey: "sale_rules.order_desk.free_line_max_total_cents",
      hintKey: "sale_rules.order_desk.free_line_max_total_cents_hint",
      min: 100,
      max: MONEY_AMOUNT_MAX,
    },
    {
      key: "order_backdate_max_days",
      type: "number",
      labelKey: "sale_rules.order_desk.backdate_max_days",
      hintKey: "sale_rules.order_desk.backdate_max_days_hint",
      // 🔴 `min: 0`, and zero is a VALUE rather than "unset": it is how an owner
      // turns backdating OFF, which is what the reader's own comment has always
      // said and what nothing could do until this field existed. The reader
      // accepts `>= 0` for exactly that reason.
      min: 0,
      max: 3650,
    },
  ],
  // 🔴 The readers' own code defaults, to the number. A panel default WINS over
  // a reader's fallback, so a different figure here would have changed every
  // existing instance's behaviour as a side effect of making the field settable.
  defaults: {
    order_draft_ttl_hours: 72,
    order_free_line_max_unit_cents: 500_000,
    order_free_line_max_total_cents: 2_000_000,
    order_backdate_max_days: 30,
  },
});
