import { NO, global_, purgeable, retained, scoped } from "../../data/models/classify.js";
import { defineModel, type ModelDeclaration } from "../../data/models/define.js";
import { HistoryTargetType } from "../../services/history/constants.js";
import { claimItemsVisibleAmong, ordersVisibleAmong } from "../../services/order/history-reach.js";
import { subscriptionsVisibleAmong } from "../../services/membership/history-reach.js";

/**
 * Why a column does not move when two accounts are merged (M81 T81.12), where
 * the reason is the same for many models.
 */
const MERGE_ACTED =
  "names the operator who acted, not whose the row is: who did a thing does not change when their account is absorbed.";

/**
 * The tables the commerce module owns, each classified in every registry that
 * governs data (M72 T72.7): who owns a row, whether it is about a person, when
 * it may be deleted, and, where those decide so, its export section, its purge
 * job and its change history. `defineModel` refuses a declaration whose parts
 * disagree.
 *
 * The registries read these whether or not the module is enabled: its tables
 * exist either way, and hold what they hold. The comments are each registry's
 * reasoning, moved here with the decision it explains.
 */
export const COMMERCE_MODELS: readonly ModelDeclaration[] = Object.freeze([
  defineModel({
    model: "Cart",
    merge: { step: "commerce.carts" },
    mergeBecause:
      "one cart per organisation: the absorbed account's moves where the survivor has none there, and where it has one the survivor's is kept and the other is left to be abandoned.",
    scope: scoped(),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "delete",
      note: "an unfinished basket is not an accounting record — nothing compels keeping it.",
    },
    retention: retained(
      "an abandoned cart is a candidate for a window and does not have one yet. It is left retained " +
        "on the rule this file is built on: adding a model to the purgeable half later is one entry, " +
        "and deleting a cart a customer was about to return to is not undoable.",
    ),
    exportSection: "carts",
  }),
  defineModel({
    model: "CartCoupon",
    scope: scoped("Cart"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Cart", through: "cart" },
      export: "full",
      erase: "delete",
    },
    retention: retained("goes with its cart."),
    exportSection: "carts",
  }),
  defineModel({
    model: "CartGiftPackaging",
    scope: scoped("Cart"),
    // Which wrapping a person's basket chose: theirs as the basket is.
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Cart", through: "cart" },
      export: "full",
      erase: "delete",
    },
    retention: retained("goes with its cart."),
    exportSection: "carts",
  }),
  defineModel({
    model: "GiftPackagingOption",
    scope: scoped(),
    // A shop's wrapping catalogue: a box and its picture, nobody's data.
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "GiftPackagingPrice",
    scope: scoped("GiftPackagingOption"),
    personalData: NO,
    retention: retained("goes with its option."),
  }),
  defineModel({
    model: "CartLine",
    scope: scoped("Cart"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Cart", through: "cart" },
      export: "full",
      erase: "delete",
    },
    retention: retained("goes with its cart."),
    exportSection: "carts",
  }),
  defineModel({
    model: "Coupon",
    scope: scoped(),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "CouponRedemption",
    merge: "moves",
    scope: scoped(),
    /// One order's claim on one coupon's budget (#829, W3.10).
    ///
    /// Personal, and `retain` on `MembershipTrial`'s reasoning: this row is what
    /// REFUSES a second use of a once-per-customer code, and a refusal that
    /// erased itself with the account would be no refusal at all — deleting it
    /// hands the entitlement back. The holder is scrubbed to a tombstone by
    /// `User`, which leaves the row naming an id and no person.
    ///
    /// Exported, and folded under `orders` rather than given a section of its
    /// own. The test is the one `MembershipTrial` paid for — does the row OUTLIVE
    /// its parent? — and here it does not: `order_id` is `Cascade`, so a
    /// redemption cannot be left behind by the order it was spent on. What it
    /// adds beside the order's own `couponCode` is the thing the order cannot
    /// say: whether the use was given back.
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "retain",
      reason:
        "the evidence that one order spent one use of a coupon, and whether it was given back. Retained for a correctness reason rather than a fiscal one: erasing it restores the entitlement it exists to spend, which is the same rule `MembershipTrial` follows. Null for a guest checkout, which is why every per-customer cap refuses a guest outright rather than counting one.",
    },
    // #829 — retained for a correctness reason, not a fiscal one, and the same
    // one `MembershipTrial` carries. The row IS the claim on a budget: purging it
    // by age hands the use back, and a cap of "at most N, ever" with a retention
    // window is not a cap. It has no lifetime of its own either — `order_id` is
    // `Cascade`, so it goes when the order does and needs no sweep.
    retention: retained(
      "one order's claim on a coupon's budget. Purging it would restore the use it exists to spend, and a cap counted over a window is not the cap the operator set.",
    ),
    // #829 — which code an order spent, and whether the use came back. Folded
    // under `orders` rather than given a section of its own, and the test is the
    // one `MembershipTrial` paid for: does the row outlive its parent? `order_id`
    // is `Cascade`, so it cannot. It is rendered beside the order it was spent
    // on, which is where "why can I not use this code again" is legible.
    exportSection: "orders",
  }),
  defineModel({
    model: "CouponRulebook",
    scope: scoped(),
    // A promotion's rules are the shop's, not a person's — including the frozen
    // audience query, which names a SEGMENT and never a member of one (M55
    // T55.4a AC7). If an audience ever becomes able to name an individual, this
    // classification changes and the export-bundle obligation comes with it.
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "CouponRulebookVersion",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped(),
    personalData: {
      // T55.4a AC7 expected `holds: "none"` for both, and the schema-derived
      // guard refused it — `publishedByUserId` names a person. The AC said to
      // check rather than assume, and this is what checking found.
      holds: "personal",
      link: { by: "column", via: "publishedByUserId" },
      export: "none",
      erase: "detach",
      reason:
        "the OPERATOR who published a set of promotion rules — staff activity rather than a fact " +
        "about a customer, which is the `AuditLog` ruling applied to the one record that explains " +
        "what a code was worth. The rules and the audience it freezes name a segment, never a " +
        "member of one.",
      note: "The FK is SET NULL, so erasing the person leaves the version saying the rules were published, without the name. The row itself must survive: an order placed under it is only explainable while it exists (T55.4a AC11).",
    },
    retention: retained(
      "a published version is what makes an old order explainable — deleting one would break the " +
        "freeze a redemption points at, and there is no way to reconstruct what a code was worth.",
    ),
  }),
  defineModel({
    model: "Campaign",
    scope: global_(
      "a marketing campaign the SHOP runs. Prices are the shop's, like the price lists and customer " +
        "groups the same ruling kept instance-wide — a campaign that applied in one organisation only " +
        "would mean two prices for one product on one storefront.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "CustomerGroup",
    scope: global_(
      "owner decision (2026-08-24): instance-wide customer tiers (VIP, wholesale) that every organisation shares, rather than per-seller segmentation.",
    ),
    personalData: {
      holds: "none",
      because: "a segment definition; membership of one is `UserCustomerGroup`.",
    },
    retention: retained(),
  }),
  defineModel({
    model: "EntryPrice",
    scope: scoped("Entry"),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "EntryPriceHistory",
    // M55 T55.1a — a price belongs to the organisation the entry does. Through
    // the parent rather than with a column of its own, on `EntryVisitDaily`'s
    // precedent (content's `models.ts`): the bar has exactly one entry and cannot outlive
    // it, so a second copy of the organisation would be a second thing to keep
    // in step.
    scope: scoped("Entry"),
    /**
     * A daily price bar (M55 T55.1a). It records what the SHOP charged, not who
     * asked: there is no actor column and no reader column, by design — the
     * audit question is `ChangeRecord`'s and this table deliberately does not
     * restate it.
     *
     * `holds: "none"` therefore also means it must appear in NEITHER `sectionOf()`
     * nor `DEFERRED_SECTIONS` in `test/integration/export-bundle.test.ts`. That
     * absence is the obligation this classification carries, and it is asserted
     * rather than assumed.
     */
    personalData: {
      holds: "none",
      because:
        "one day's open/high/low/close for one entry in one currency. It is a fact about the price of a thing, and it names nobody — not the person who changed the price, which `ChangeRecord` answers, and not anybody who saw it.",
    },
    retention: retained(
      "the price series itself (M55 T55.1a, #556). It is retained for the reason `ExchangeRate` is " +
        "and `EntryVisitDaily` is: a figure that explains a past decision has to still exist when " +
        "somebody asks about that decision. It also cannot be rebuilt — a purged bar is a hole in " +
        "every chart drawn afterwards, because the price it recorded was overwritten in place — and " +
        "it is bounded by one row per entry per currency per day, so there is no growth argument " +
        "for deleting it either. It names nobody, so no privacy argument reaches it.",
    ),
  }),
  defineModel({
    model: "MembershipPlan",
    // M48 T48.1a — what a company sells a membership as. Organisation-scoped
    // rather than global, unlike the navigation (the kernel's): a plan carries a price,
    // a tax treatment and a set of entitlements over that organisation's own
    // content, none of which another organisation has any business inheriting.
    scope: scoped(),
    // M48 T48.1a — the plan CATALOGUE, not who holds one. A plan says what is
    // sold and for how long; the person is on the `Subscription` that points at
    // it, which is classified separately. Widening this to "personal" because it
    // is adjacent to a subscription would put every plan definition into every
    // subscriber's export.
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "MembershipPlanCategory",
    scope: scoped(),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "Subscription",
    merge: { step: "commerce.memberships" },
    mergeBecause:
      "a membership moves with its mandate; two ACTIVE in one plan category cannot be one account's (a unique index), so the merge is blocked until one is ended.",
    // M48 T48.1b — a subscription belongs to the organisation whose plan it is
    // on, and inherits it through that plan rather than carrying its own column.
    // A second copy could disagree with the plan's, and a query that filtered on
    // the wrong one would be wrong in a way no test would notice — the
    // `cart_lines` reasoning at the top of `scoped-tables.ts`.
    //
    // Note this is NOT the same denormalisation the category is: `plan_category_id`
    // is on the row because a partial unique index cannot join. Nothing indexes
    // the organisation here, so nothing needs it duplicated.
    scope: scoped("MembershipPlan"),
    // M48 T48.1b — WHO holds a membership, from when, until when, and what they
    // paid for it. Personal, and `retain` on the `Order` precedent: it is the
    // evidence behind an invoice, so it inherits M40's fiscal retention rather
    // than a shorter default picked for it in isolation. The person becomes a
    // tombstone; the record of what was sold does not move.
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "retain",
      reason:
        "the evidence behind an invoice for a membership — what was bought, for which term, and what was paid. Retained on the `Order` precedent (owner-confirmed 2026-08-26): an accounting record the instance is legally required to keep. The holder is scrubbed to a tombstone by `User`.",
    },
    // M48 T48.1b — the evidence behind an invoice, so it inherits M40's fiscal
    // retention (ten years) rather than any shorter window somebody might pick
    // for it in isolation on the grounds that a lapsed membership looks like
    // stale data. Purging one would leave an issued invoice with nothing behind
    // it explaining what the customer was charged for.
    retention: retained(
      "a membership is the evidence behind an invoice. It inherits the fiscal retention `LegalDocument` carries, for the reason `Order` does.",
    ),
    // M48 T48.1b — the memberships they hold. Its own section rather than folded
    // into `orders`: a membership can be GRANTED as well as bought, so filing it
    // under purchases would hide exactly the ones nobody paid for — and those are
    // the ones a person is least likely to know about and most entitled to see.
    exportSection: "memberships",
    history: {
      type: HistoryTargetType.Subscription,
      // Who sees this record's history, answered by the module that owns it (F-037).
      visibleAmong: subscriptionsVisibleAmong,
      model: "Subscription",
      // `orders:manage`, on the `ClaimItem` precedent in this file. A
      // membership is a purchase, and reading the history of one is the same
      // right as reading the history of the order that bought it. The GRANT
      // power is gated separately on `subscriptions.process` in the permission
      // catalog; being able to read what happened and being able to hand
      // somebody free access are different rights and stay apart.
      capability: "orders:manage",
      reason:
        "what a customer is entitled to, and until when. Every transition here either starts or stops somebody's access to paid-for content, and two of them do it without any money moving — an operator grant and an operator revoke. 'Who extended this, and on whose authority' is the question asked when a member complains they lost access, and when an auditor asks why somebody had it. T48.1b AC5 requires every transition to be recorded with its actor, and the sweep's transitions are attributed to the SYSTEM actor rather than left null.",
      // Not restorable, and the reason is the same shape as the claim decision's:
      // these fields have consequences that have already run.
      restorable: false,
      notRestorableBecause:
        "putting a status or an end date back would re-grant access that a sweep has already " +
        "revoked, or un-expire a membership whose grace has already been notified — and it would " +
        "do so without the payment or the grant that justified it the first time. The correction " +
        "for a wrong transition is a new one, made deliberately.",
      fields: {
        status: "values",
        startsAt: "values",
        endsAt: "values",
        paidAt: "values",
        graceEndsAt: "values",
        cancelledAt: "values",
        // The plan, because moving somebody between tiers changes what they can
        // reach and is not otherwise visible in the dates.
        planId: "values",
      },
      excluded: {
        grantReason:
          "an operator's free-text note about ONE named customer — why they were given something for nothing. It is recorded on the row and in the audit entry, both of which are read by people entitled to it; a change-history row would put the same sentence on a surface with a wider readership, and this is the one field here that is prose about a person rather than a fact about a contract.",
        userId:
          "who holds a subscription is not a field that changes. Recording it would put a person's id in the history of every unrelated transition, and a subscription that somehow moved between accounts would be a bug to refuse rather than a change to log.",
      },
      identify: (row) => String(row.id),
    },
  }),
  defineModel({
    model: "SubscriptionChargeAttempt",
    // M48 T48.4b — one attempt to charge one subscription's renewal. It inherits
    // the organisation through the subscription, which inherits it through the
    // plan. Its own column would be a third copy of the same fact.
    scope: scoped("Subscription"),
    // M48 T48.3a — what a named person actually used of what they bought.
    // Reached through the subscription, which already names them; a second
    // person column would be a source of truth that could disagree with it.
    // `retain` for the reason the subscription is: it is the evidence behind a
    // charge, and a balance whose ledger was erased cannot be explained.
    // M48 T48.4b — every attempt to take money from a named person, successful
    // or not. Personal, and `retain` for the reason the subscription is: it is
    // the record of what was charged and when, and a person disputing a renewal a
    // year later is answered from these rows. Reached through the subscription,
    // which already names them.
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Subscription", through: "subscription" },
      export: "full",
      erase: "retain",
      reason:
        "the record of every attempt to charge this person for a renewal — see `Subscription`. A charge with no trace cannot be disputed or explained.",
    },
    // M48 T48.1a — configuration, and configuration a subscription points AT.
    // A purged plan would leave every subscription on it unable to say what was
    // bought, which is the question an invoice's evidence has to answer.
    // M48 T48.3a — the ledger a derived balance is computed FROM. Purging it by
    // age would not tidy anything: it would change the balance, silently, for
    // every subscription old enough. This is the one table here whose retention
    // is a correctness question rather than a disk one.
    // M48 T48.4b — a failed charge that leaves no trace cannot be supported, and
    // a successful one is the evidence behind an invoice. Both directions point
    // the same way: retained.
    retention: retained(
      "every attempt to take somebody's money, successful or not. 'How many times did you try my card' has to stay answerable.",
    ),
    // M48 T48.4b — every attempt to take this person's money, successful or not.
    // Beside the membership it renewed rather than in a section of its own: a
    // charge is meaningless without the thing it was for, and a person asking
    // "how many times did you try my card" is asking about one membership.
    exportSection: "memberships",
  }),
  defineModel({
    model: "SubscriptionCycle",
    // F-159 — one renewal cycle of one membership. It inherits the organisation
    // through the subscription, as the attempts that point at it do.
    scope: scoped("Subscription"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Subscription", through: "subscription" },
      export: "full",
      erase: "retain",
      reason:
        "what this person was asked to pay for each renewal of a membership, and whether they did — see `Subscription`. The invoice issued for a paid cycle is fiscal, and the cycle is what it was issued for.",
    },
    retention: retained(
      "a paid cycle is the evidence behind an invoice, and a failed one explains why a membership lapsed. It inherits the retention of the membership it belongs to.",
    ),
    // Beside the membership it renewed, as its attempts are.
    exportSection: "memberships",
  }),
  defineModel({
    model: "MembershipUsage",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    // M48 T48.3a — a movement of one subscription's allowance. It inherits the
    // organisation through the subscription, which inherits it through the plan.
    scope: scoped("Subscription"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Subscription", through: "subscription" },
      export: "full",
      erase: "retain",
      reason: "the accounting trail behind a membership's allowance — see `Subscription`.",
    },
    retention: retained(
      "the balance is derived from these rows. Deleting one changes the answer rather than freeing space.",
    ),
    // M48 T48.3a — what they actually USED of what they bought, rendered beside
    // the membership it belongs to rather than in a section of its own: a
    // consumption is meaningless without the allowance it came out of.
    exportSection: "memberships",
  }),
  defineModel({
    model: "MembershipTrial",
    merge: { step: "commerce.memberships" },
    mergeBecause:
      "one trial of a plan per person: the absorbed account's moves unless the survivor has used that plan's trial, and then stays, so a merge grants no second one.",
    // M63 T63.4 — one account took one plan's trial, once. It inherits the
    // organisation through the plan, on `Subscription`'s reasoning in this
    // file: the trial is a fact about a plan's offer, and the plan already
    // knows whose offer it is. A second copy could disagree with it.
    scope: scoped("MembershipPlan"),
    /// One person took one plan's trial, once (M63 T63.4).
    ///
    /// Personal, and `retain` on `Subscription`'s reasoning taken one step
    /// further: this row exists to REFUSE a second trial, and a refusal that
    /// erased itself with the account would be no refusal at all — deleting it
    /// hands back the eligibility. It is exported, because "you used your trial
    /// on 4 March" is a fact about the person and one they may reasonably want.
    /// The holder is scrubbed to a tombstone by `User`, which leaves the row
    /// naming an id and no person, and the uniqueness intact.
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "retain",
      reason:
        "the evidence behind a refusal. Erasing it would hand the account back its trial eligibility, which is the repeat-eligibility hole the row exists to close; the holder is scrubbed to a tombstone by `User`.",
    },
    // M63 T63.4 — retained for a correctness reason, not a fiscal one. The row
    // IS the refusal: purging it by age hands the account its trial back, which
    // is precisely the repeat-eligibility hole the table exists to close. Age is
    // the one axis that must never apply here, because eligibility is "once
    // ever" and an "ever" with a window is not one.
    retention: retained(
      "the evidence behind a refusal. Purging it would restore the eligibility it exists to spend — 'once ever' cannot have a retention window.",
    ),
    // M63 T63.4 — the trials they have already taken. Its OWN section rather
    // than folded into `memberships`, and for a reason the other three do not
    // have: `subscription_id` is `SetNull`, so a trial OUTLIVES the subscription
    // it was taken on. Filing it under one would render exactly the rows a
    // person would not ask about and hide the ones they would — a spent
    // eligibility with no membership left beside it is the whole answer to "why
    // can I not have the free month again".
    exportSection: "membershipTrials",
  }),
  defineModel({
    model: "Order",
    merge: "moves",
    scope: scoped(),
    // Owner-confirmed 2026-08-26. An order and its payment are an accounting
    // record the instance is required to keep, and the right to erasure does not
    // reach a record another law compels. What makes that lawful rather than
    // convenient is that the ACCOUNT stops being the person: the `User` scrub
    // (`src/services/privacy/personal-data.ts`) empties the identity, and `actor.ts`
    // renders the tombstone. The order row keeps its own contact snapshot (email,
    // delivery address, recipient's name): an invoice has to say whom it was for.
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId", and: "email", verifiedPhone: "phone" },
      export: "full",
      erase: "retain",
      reason:
        "an invoice is an accounting record the instance is legally required to keep. Owner-confirmed 2026-08-26. The order keeps its own frozen snapshot; the person it belonged to becomes a tombstone.",
      // `retain` enumerates nothing — the row survives whole — so the EXPORT
      // engine needs the per-column answer and this is it (M42 T42.3b).
      //
      // What identifies the buyer is the address, the contact details and the
      // account link. What does NOT is the money: `net_cents`, `vat_cents`,
      // `total_cents`, the currency, the state and the tax breakdown are the
      // shop's own accounting figures, and they are the whole of the finance
      // reconciliation export. Without this list the fail-closed default would
      // treat every column as a person's and gate the tax reconciliation behind
      // the personal-data capability — which would mean an accountant needed the
      // right to read customer addresses in order to add up VAT.
      personalColumns: [
        "userId",
        "email",
        "phone",
        "shipTo",
        "deliveryRequest",
        "deliveryFormAnswers",
        "trackingCode",
        // M50 T50.7 (#280 AC 5) — who physically received the goods. A free-text
        // person's name, and frequently a THIRD PARTY's: an assistant, a partner,
        // a concierge. Listed here, so the finance exports do not carry it and
        // reaching it needs `personal_data:export` — the same gate the address is
        // behind, for the same reason.
        //
        // `handedOverAt` and `handedOverByUserId` are deliberately NOT listed.
        // A timestamp identifies nobody, and the operator id is the shop's own
        // staff attribution, which is the cut `createdByAdminId` beside it
        // already makes.
        "handedOverTo",
      ],
      note: "`handedOverTo` names somebody who is usually NOT the customer, so it answers to two people and the answers differ. To the CUSTOMER's erasure it is retained with the rest of the order, on the same accounting-record grounds — and it is not rendered in their export either, because a third party's name is not a fact they are entitled to a copy of (D50.7 makes the same cut on the order read). To the RECIPIENT, it is their own personal datum on somebody else's invoice; there is no link to reach it by, so an erasure cannot find it automatically and the disposition is a manual scrub of this one column, which leaves the invoice intact because nothing is computed from it. Written down rather than defaulted, because a free-text name is exactly the column that gets forgotten.",
    },
    retention: retained("a fiscal record. Statutory retention runs to years, not days."),
    exportSection: "orders",
    history: {
      type: HistoryTargetType.Order,
      // Who sees this record's history, answered by the module that owns it (F-037).
      visibleAmong: ordersVisibleAmong,
      model: "Order",
      capability: "orders:manage",
      reason:
        "money and an obligation. `order_events` records what the WORKFLOW did; this records what somebody edited, which is the half a dispute turns on.",
      // Money is recorded in full. An order is a fiscal record whose amounts are
      // already the customer's own data and already on their invoice, so
      // withholding them here would protect nothing and would make the one
      // question a dispute asks — what did this total used to be — unanswerable.
      fields: {
        // `stateKey` is NOT here, and its absence is a decision (#756).
        //
        // It is written in exactly one place — `workflow/transition.service.ts` —
        // and in the SAME transaction that writes an `OrderEvent` carrying the
        // transition key, the from-state, the to-state, the actor and the
        // operator's note. That record answers strictly more than a change record
        // could, so tracking the column would file a second, poorer row beside
        // it and give an operator two places to look for one fact. It is the line
        // this entry's own reason draws: `order_events` records what the WORKFLOW
        // did, and this records what somebody EDITED.
        //
        // It was declared tracked and nothing captured it, which is the worst of
        // both — the registry claimed a guarantee no code kept.
        paymentStatus: "values",
        totalCents: "values",
        subtotalCents: "values",
        discountCents: "values",
        shippingCents: "values",
        vatCents: "values",
        couponCode: "values",
        currency: "values",
        deliveryType: "values",
        shippingMethodTitle: "values",
        shippingCourier: "values",
        // An address snapshot and a free-text request are about a person, and
        // `Order` survives an erasure as a fiscal record — so the same rule as
        // `User` applies: record that they changed, not what they were.
        shipTo: "changed",
        deliveryRequest: "changed",
        email: "changed",
        phone: "changed",
        // M50 T50.7 (#280) — the handover. Tracked so that amending one leaves a
        // record rather than silently overwriting it (AC 4): a chain-of-custody
        // fact that can be rewritten without trace is not a chain of custody.
        //
        // The WHEN and the WHO-GAVE-IT record their values, because the whole
        // point is that "it said Tuesday and now it says Thursday" is answerable.
        // The RECIPIENT records only that it changed, on the `shipTo` rule
        // just before it, and for the same reason: it is a person's name, often a
        // third party's, and `Order` survives an erasure as a fiscal record —
        // so keeping old values here would preserve a name the erasure removed
        // from the column beside it.
        handedOverAt: "values",
        handedOverByUserId: "values",
        handedOverTo: "changed",
      },
      restorable: false,
      notRestorableBecause:
        "rewinding a total does not rewind the payment taken against it. An order whose amounts " +
        "disagree with its ledger is worse than one with a wrong total, because the disagreement " +
        "is silent — and money is corrected by a refund or an adjustment, both of which leave " +
        "their own record.",
      excluded: {
        paymentIntentId:
          "a gateway handle. It is not a secret, but it addresses a live payment object and belongs in the payment ledger that already holds it, not in a second table with a different read gate.",
      },
      identify: (row) => String(row.id),
    },
  }),
  defineModel({
    model: "OrderCoupon",
    scope: scoped("Order"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Order", through: "order" },
      export: "none",
      reason:
        "a code attached to a DRAFT an operator is building (M39 T39.1f). It is a working note on an order that does not exist yet, not a fact about the person — what a code was actually worth ends up on the finalised order's frozen rules snapshot, which IS exported.",
      erase: "delete",
    },
    retention: retained(
      "which codes were on the order — for a draft while it is being built, and for a finalised " +
        "one the record of what was claimed. It has no lifetime of its own: it cascades with the " +
        "order, so an abandoned draft takes its codes with it and a kept order keeps them, which " +
        "is the same rule `OrderLine` follows and needs no sweep to enforce.",
    ),
  }),
  defineModel({
    model: "PaymentLink",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped("Order"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Order", through: "order" },
      export: "none",
      reason:
        "a bearer capability to pay ONE order (M39 T39.5a), not a fact about the person. Only a hash of the token is stored — there is nothing here they could be shown that would mean anything, and a link's existence is already visible as the order it belongs to.",
      erase: "delete",
    },
    retention: purgeable(
      "a bearer capability to pay one order (M39 T39.5a). Past its expiry it confers nothing — the " +
        "resolver refuses it before anything else happens — so what is left is a hashed token and a " +
        'date, kept only long enough that "why did my link stop working" is still answerable. The ' +
        "PAYMENT it led to is a `PaymentTransaction` and is retained with the order.",
      { by: "age", days: 90, floorDays: 7 },
    ),
    purge: {
      key: "payment_links",
      model: "PaymentLink",
      column: "createdAt",
      description:
        "Bearer capabilities to pay one order (M39 T39.5a). Past expiry the resolver refuses them " +
        "before anything else happens, so what is left is a hashed token and a date — kept only " +
        'long enough that "why did my link stop working" is still answerable. The PAYMENT is a ' +
        "`PaymentTransaction` and is retained with the order.",
    },
  }),
  defineModel({
    model: "OrderEvent",
    scope: scoped("Order"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Order", through: "order" },
      // Each event as its tracker's label, never its stored message: a transition
      // kept an operator's note there (F-065, #312).
      export: "summary",
      erase: "retain",
      reason: "the order's own history — see `Order`.",
    },
    retention: retained("the order's timeline."),
    exportSection: "orders",
  }),
  defineModel({
    model: "OrderEffectRun",
    scope: scoped("Order"),
    // M50 T50.4 (#285) — which workflow effects ran against an order. The
    // classification is stated explicitly even though the answer is "nothing
    // about a person", because `personal-data.test.ts` treats "not listed" as a
    // failure rather than a silent no, and a reader deserves the reason rather
    // than an absence.
    //
    // The row holds an effect key, a transition key, an outcome and two
    // timestamps. None of it describes the buyer; all of it describes what the
    // SHOP did. It is reached through the order for erasure purposes only, so
    // that a purged order takes its operational history with it — which is what
    // `Cascade` on the relation already arranges.
    personalData: {
      holds: "none",
      because:
        "an effect key, a transition key, an outcome, a detail string and two timestamps — what the SHOP did to an order, never who it was done for. Nothing to export and nothing to scrub; it goes with the order it describes.",
    },
    // M50 T50.4 (#285) — retained, and for a correctness reason rather than a
    // disk one. AC 6 answers "has this order's stock been consumed" FROM these
    // rows, so purging one does not free space, it changes the answer. Same
    // argument `MembershipUsage` carries.
    retention: retained(
      "the answer to 'which effects have run against this order' is derived from these rows. Deleting one changes the answer rather than freeing space.",
    ),
  }),
  defineModel({
    model: "OrderRefundAttempt",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped("Order"),
    // M50 T50.3 (#667) — every attempt to send this person's money back,
    // successful, refused or never answered. Reached through the order, which
    // already names them; no person column of its own, because a second source
    // for "whose money is this" is a second thing that can disagree.
    //
    // `retain` on the `Order` precedent, and for a stronger reason than most of
    // its satellites: this is the evidence behind a credit note and the answer to
    // "how many times did you try to refund me". A refund a person disputes a
    // year later is answered from these rows, and there is nothing here that
    // identifies them anyway — the amounts, the outcome and the gateway's own
    // words are the shop's accounting figures.
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Order", through: "order" },
      export: "full",
      erase: "retain",
      reason:
        "the record of every attempt to send this person's money back — see `Order`. A refund with no trace cannot be disputed, reconciled or explained, which is the pair of defects (#573, #665) this table exists to make visible.",
    },
    // M50 T50.3 (#667) — NOT the default a satellite of an order would get. An
    // attempt is FINANCIAL EVIDENCE: it is what a credit note rests on and what
    // answers "how many times did you try to refund me", so it inherits the
    // fiscal window `LegalDocument` carries — ten years — for the same reason
    // `Order` and `Subscription` do, rather than a shorter one picked for it in
    // isolation on the grounds that a settled refund looks like stale data.
    // Purging one would leave an issued credit note with nothing behind it.
    retention: retained(
      "every attempt to send somebody's money back, successful or not. It is the evidence behind a credit note and the answer to 'how many times did you try', so it outlives the order's lighter satellites and keeps the fiscal window.",
    ),
    // M50 T50.3 (#667) — every attempt to send this person's money back. Beside
    // the order for the reason the documents and the returns are: somebody asking
    // what is held about them is asking about the refund as much as about the
    // purchase, and "we tried twice and the second one failed" is exactly the
    // fact they would otherwise have to write in to get.
    exportSection: "orders",
  }),
  defineModel({
    model: "OrderReopen",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped("Order"),
    // M50 T50.5a (#278). On the `AuditLog` precedent and not the `OrderLine` one:
    // this row names an OPERATOR, not the buyer. `link` follows `actorId`, so an
    // operator's erasure reaches it and `actor.ts` renders them as a tombstone —
    // the row survives, because the record that a settled period was reopened has
    // to, and it survives without naming anybody.
    //
    // The customer is not in it at all, which is why it is not reached through
    // the order the way its neighbours are: erasing a BUYER must not delete the
    // evidence that their order's period was restated.
    personalData: {
      holds: "personal",
      link: { by: "column", via: "actorId" },
      // NONE, and it is a decision rather than the lazy answer. Every reopen
      // writes an `AuditAction.OrderReopen` entry carrying the same actor, the
      // same moment and the same reason, and `AuditLog` IS exported — so the
      // operator's own file already answers "you reopened this order, then, for
      // this reason". Rendering the row as well would put the same act in the
      // bundle twice, and it would have to be filed under the person's ORDERS,
      // where everything else describes what was done TO their purchases rather
      // than what they did to somebody else's. `export-bundle.ts` refuses that
      // conflation in as many words, and it is right to.
      export: "none",
      erase: "retain",
      reason:
        "the instance's record of who reopened a settled accounting period and why — the explanation behind a restated figure. It names the operator, never the buyer, and survives their erasure as a tombstone on the `AuditLog` precedent.",
    },
    // M50 T50.5a (#278) — the record that a settled period was reopened, which is
    // exactly what an auditor asking why a restated figure changed goes looking
    // for. Purging it would leave the restatement with no explanation, and the
    // order it hangs off keeps the fiscal window anyway.
    retention: retained(
      "who reopened a closed accounting period and why. It is the explanation behind a restated figure, so it keeps the order's fiscal window.",
    ),
  }),
  defineModel({
    model: "OrderLine",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped("Order"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Order", through: "order" },
      export: "full",
      erase: "retain",
      reason: "part of the invoice it belongs to — see `Order`.",
      // EMPTY, and that is a statement rather than an omission: a line carries a
      // title, a reference, a quantity and money. Nothing on it identifies
      // anybody — the identification is entirely on the parent order, which is
      // why this row is reached `by: "parent"` in the first place.
      personalColumns: [],
    },
    retention: retained("part of the fiscal record."),
    exportSection: "orders",
  }),
  defineModel({
    model: "PriceList",
    scope: global_(
      "owner decision (2026-08-24): instance-wide, and it hangs off `CustomerGroup` — the two must agree or a price list would be scoped to a tier that is not.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "ProductUnit",
    // M38 T38.1b, rebound by D38.5 — the sellable unit belongs to a translation
    // GROUP, and a group is not a table. There is no parent row to inherit from,
    // so this is one of the cases the opening argument allows a column for:
    // `EntryFieldClaim` has exactly the same shape, for exactly the same reason.
    scope: scoped(),
    // M38 T38.1b — a sellable unit of a product: a code, a size, a shelf figure.
    // Which PERSON bought one is on the order line, which is classified in this file.
    personalData: NO,
    // M38 T38.1b — the thing an order line, a reservation and every movement
    // point at. Purging one by age would orphan the history that explains it.
    retention: retained(),
  }),
  defineModel({
    model: "ProductUnitOfferChange",
    // #295: a unit whose offer moved and was not told yet. It is the unit's.
    scope: scoped("ProductUnit"),
    // A unit, a word and a moment: whose basket held it is on the reservation.
    personalData: NO,
    // One row for a unit at most, removed when it is told and with its unit, so
    // it cannot grow and a window over it would only lose a change.
    retention: retained("at most one row for a unit, removed by the run that tells it."),
  }),
  defineModel({
    model: "ProductOptionMedia",
    // #1347 — keyed by translation group like `ProductUnit`, for its reason: a
    // group is not a table, so there is no parent row to inherit from.
    scope: scoped(),
    // #1347 — "colour = red" of one product, and the photographs it carries.
    personalData: NO,
    // #1347 — a product's images last as long as an operator keeps them. A row
    // whose images are all removed stays, empty: deleting it would race a write
    // that is filling it again.
    retention: retained(),
  }),
  defineModel({
    model: "InventoryItem",
    // M38 T38.2a — one physical piece. It carries an `organization_id` of its own
    // only so the serial's uniqueness can be an INDEX; the column is a copy of
    // the unit's and the service is what keeps them equal.
    scope: scoped(),
    // M38 T38.2a — one physical object: a serial, a condition, what it cost to
    // acquire. WHO bought it is on the order line, which is classified in this file.
    personalData: NO,
    // M38 T38.3a/b — the ledger and the vocabulary it is filed under. Purging a
    // movement by age would make the balance it explains unreconcilable, which is
    // the one thing a ledger must never become; purging a reason would leave the
    // movements citing it unable to say why.
    // M38 T38.2a — the record of a physical thing and where it came from.
    // Purging it by age would answer "which piece was in that order" with
    // silence, which is the question serial tracking exists for.
    retention: retained(),
  }),
  defineModel({
    model: "UnitComponent",
    // M38 T38.5a — a line of a set's bill of materials. It belongs to the
    // organisation its PARENT unit does; a column of its own could disagree with
    // the two units it joins, which is worse than a join.
    scope: scoped("ProductUnit"),
    // M38 T38.5a — what a gift set is made of. A recipe, not a person.
    personalData: NO,
    // M38 T38.5a — a set's bill of materials. Purging it by age would leave a
    // composite whose availability cannot be derived at all.
    retention: retained(),
  }),
  defineModel({
    model: "StockWaitlistEntry",
    merge: "moves",
    mergeColumns: ["userId"],
    // M38 T38.6a — somebody waiting for one product. It belongs to the
    // organisation that product does; a column of its own could disagree.
    scope: scoped("ProductUnit"),
    personalData: {
      holds: "personal",
      // Reached by ADDRESS as well as by account, on the `NewsletterSubscriber`
      // precedent: somebody may ask to be told about a handbag without ever
      // registering, and an erasure that followed only `userId` would leave their
      // address behind (M38 T38.6a AC4).
      link: { by: "email", via: "email", and: "userId" },
      export: "full",
      erase: "delete",
      note: "an address, the language it was given in, and a consent timestamp. Nothing survives the erasure: unlike an order there is no business record here to keep — the row IS the promise, and a promise to somebody who has asked to be forgotten is not one to hold on to.",
    },
    // M38 T38.6a — a standing request to be told about a product. Purgeable, and
    // this is the one inventory table where that is the RIGHT answer: holding an
    // address for years against a restock nobody is waiting for any more is the
    // kind of quiet accumulation retention policy exists to stop. A year is long
    // enough for a seasonal product to come back.
    retention: purgeable(
      "a standing request to be told a product returned. Somebody who asked eighteen months ago " +
        "has moved on, and keeping their address against that is holding personal data for a " +
        "purpose that has expired.",
      { by: "age", days: 365, floorDays: 30 },
    ),
    // M38 T38.6a — a standing request to be told a product returned. It belongs
    // beside the newsletter for the reason both are there: the row IS a consent,
    // and what a person is owed is the list of things they agreed to.
    exportSection: "consents",
    purge: {
      key: "stock_waitlist_entries",
      model: "StockWaitlistEntry",
      column: "createdAt",
      description:
        "Standing requests to be told a product returned. Somebody who asked eighteen months ago " +
        "has moved on, and keeping their address against that is holding personal data for a " +
        "purpose that has expired.",
    },
  }),
  defineModel({
    model: "StockMovement",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    // M38 T38.3b — a movement belongs to the organisation its UNIT does, by
    // construction (D38.3). A column of its own could disagree with its parent,
    // which is the failure mode the note at the top of `scoped-tables.ts` describes; the
    // ledger's own `stockLocationId` is a different axis and does not scope it.
    scope: scoped("ProductUnit"),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "actorId" },
      export: "none",
      reason:
        "the instance's stock journal (M38 T38.3b). It names the OPERATOR who moved stock, which is staff activity rather than a fact about a customer — the `AuditLog` ruling, applied to the one record that explains a stock figure. It is also append-only and financial, so it is exported as nothing and erased as nothing.",
      erase: "detach",
      note: "The FK is SET NULL, so erasing the person leaves the movement saying stock moved, without the name. The row itself must survive: it is what a balance reconciles against.",
    },
    retention: retained(),
  }),
  defineModel({
    model: "InventoryCostingPolicy",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    // M67 T67.1 — the costing method in force for an organisation, from a date.
    // Its own column, because the organisation IS what it is about: the root
    // row is the instance's policy and any other row overrides it for that
    // organisation alone. There is no parent to inherit from, and inheriting
    // would defeat the point.
    scope: scoped(),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "actorId" },
      export: "none",
      reason:
        "the record that an accounting policy changed, and who changed it (M67 T67.1). It names the OPERATOR, which is staff activity rather than a fact about a customer — the `StockMovement` ruling, applied to the one row that says what every margin figure since means.",
      erase: "detach",
      note: "The FK is SET NULL, so erasing the person leaves the policy standing without the name. The row itself must survive: delete it and every movement after its date silently reverts to an earlier method's answer, which is a restatement nobody asked for and nobody can see.",
    },
    // M67 T67.1 — the costing method in force, from a date. Purging by age would
    // delete the row governing the oldest movements, and every figure computed
    // from them would silently fall back to a later method's answer. An
    // accounting policy has no expiry; the periods it governs are permanent.
    retention: retained(),
  }),
  defineModel({
    model: "WarrantyRegistration",
    merge: "moves",
    // M67 T67.4 — one count of one organisation's shelf. Its own column, because
    // a count may span several units and locations and there is no single parent
    // to inherit from.
    // M67 T67.6 — a warranty somebody registered on a piece. Its own column: the
    // organisation is what the serial is unique within, and that uniqueness is
    // the whole of the model's #533 reasoning.
    scope: scoped(),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId", and: "email" },
      export: "summary",
      reason:
        "cover a named person registered on something they bought (M67 T67.6). Unlike the rest of this milestone it is a fact about a CUSTOMER rather than staff activity — they gave their address to claim it, and it is exactly the kind of record a person asks to see.",
      erase: "retain",
      note: "The commitment outlives the account: a shop that erased the registration would have quietly ended cover it still owes. The user FK is SET NULL and the email is redacted by the erase sweep, leaving a row that says a piece is covered until a date and names nobody.",
    },
    // M67 T67.4 — "why did stock drop by 40 in March" is asked in September, and
    // the count is the only thing that answers it. Purging by age would leave the
    // adjusting movements standing with nothing to explain them.
    // M67 T67.6 — cover a customer was promised. Purging it by age would end a
    // warranty the shop is still on the hook for, silently, at exactly the moment
    // somebody comes to claim it. It expires by its own `endsAt`, which is a
    // different thing from being deleted.
    retention: retained(),
    // T547.2b — what they did rather than who they are.
    // M67 T67.6 — cover a person registered on something they bought. Its own
    // section rather than folded under `orders`: the registration OUTLIVES the
    // order in a way the order's own record does not describe, and the question a
    // person asks is "what am I still covered for" rather than "what did I buy in
    // 2024". A row that outlives its parent needs its own section, which is the
    // rule `MembershipTrial` paid for.
    exportSection: "warranties",
  }),
  defineModel({
    model: "Stocktake",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped(),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "openedById", and: "closedById" },
      export: "none",
      reason:
        "who counted the shelf and who signed the count off (M67 T67.4). Staff activity, the `StockMovement` ruling applied to the document its adjusting movements cite — and the two columns are two different people on purpose, because completing a count can write off any quantity.",
      erase: "detach",
      note: "Both FKs are SET NULL, so erasing the person leaves the count and its reconciliation standing without the names. The document itself must survive: it is what explains a stock adjustment somebody will ask about in September.",
    },
    retention: retained(),
  }),
  defineModel({
    model: "StocktakeLine",
    // A line belongs to the organisation its STOCKTAKE does. A column of its own
    // could disagree with the document it is part of, which is the failure the
    // note at the top of `scoped-tables.ts` describes.
    scope: scoped("Stocktake"),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "StockLocation",
    // M38, D38.3 — a place belongs to the organisation whose stock it holds, and
    // says so with its own column because there is no parent to inherit from.
    scope: scoped(),
    // M38, D38.3 — a place, not a person.
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "Reservation",
    scope: scoped("Cart"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Cart", through: "cart" },
      export: "none",
      reason:
        "a short-lived stock hold, not a fact about the person — it says a piece was reserved, and it expires on its own within hours.",
      erase: "delete",
    },
    retention: retained(
      "goes with its cart; the release worker changes a status rather than deleting a row.",
    ),
  }),
  defineModel({
    model: "Shipment",
    scope: scoped("Order"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Order", through: "order" },
      export: "full",
      erase: "retain",
      reason: "part of fulfilling the order it belongs to — see `Order`.",
    },
    retention: retained("part of the order record."),
    exportSection: "orders",
  }),
  defineModel({
    model: "ShipmentItem",
    scope: scoped("Shipment"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Shipment", through: "shipment" },
      export: "full",
      erase: "retain",
      reason: "part of the shipment it belongs to — see `Order`.",
    },
    retention: retained(),
    exportSection: "orders",
  }),
  defineModel({
    model: "TrackingEvent",
    scope: scoped("Shipment"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Shipment", through: "shipment" },
      export: "full",
      erase: "retain",
      reason: "where the parcel went — part of the shipment record, see `Order`.",
    },
    retention: retained("the shipment's timeline."),
    exportSection: "orders",
  }),
  defineModel({
    model: "UserCustomerGroup",
    merge: "stays",
    mergeBecause:
      "a customer group is a price tier an operator gave ONE account: the survivor keeps the groups it was given and gains none by absorbing another.",
    scope: global_("owner decision (2026-08-24): membership of an instance-wide tier."),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "delete",
    },
    retention: retained(),
    exportSection: "customerGroups",
  }),
  defineModel({
    model: "CustomerTaxProfile",
    merge: { step: "commerce.customer_records" },
    mergeBecause:
      "one tax profile per account: the absorbed account's moves where the survivor has none, and the survivor's stands where it has.",
    scope: global_(
      "recorded in T33.4a: a VAT id given as a private buyer stays personal. An organisation's own tax identity lives on `organizations`.",
    ),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "delete",
      note: "a VAT id, a trading name and an exemption certificate are personal data; the orders they were used on keep their own frozen snapshot.",
    },
    retention: retained(),
    exportSection: "taxProfile",
  }),
  defineModel({
    model: "OrderState",
    scope: global_(
      "the workflow GRAPH. Orders are scoped; the states they move through are the instance's process.",
    ),
    personalData: NO,
    retention: retained("workflow configuration."),
  }),
  defineModel({
    model: "OrderTransition",
    scope: global_("part of the workflow graph."),
    personalData: NO,
    retention: retained("workflow configuration."),
  }),
  defineModel({
    model: "ShippingCarrier",
    scope: global_(
      "a carrier integration, with instance credentials — and so is everything built on top of it.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "ShippingZone",
    scope: global_(
      "shipping configuration is the SHOP's logistics, not a tenant's (owner, 2026-08-25). T33.5a " +
        "had scoped it; the ruling that organisations own content and not commerce moved it here, " +
        "beside the carrier whose credentials every zone quotes against.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "ShippingMethod",
    scope: global_("a shipping method the shop offers — see ShippingZone."),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "ShippingRate",
    scope: global_("a rate on an instance-wide zone and method."),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "ShippingWindowConfig",
    scope: global_("delivery-window configuration for an instance-wide method."),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "ShippingSlot",
    scope: global_("a delivery slot on an instance-wide method."),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "SlotBooking",
    scope: global_("a booking against an instance-wide slot."),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Order", through: "order" },
      export: "full",
      erase: "retain",
      reason: "the delivery window the order was given — see `Order`.",
    },
    retention: retained("a delivery a customer chose — part of what was agreed."),
    exportSection: "orders",
  }),
  defineModel({
    model: "UnitOfMeasure",
    // M38 T38.1a — reference data, on the `Currency` / `ExchangeRate` ruling
    // (the kernel's since M76 T76.2, in `scoped-tables.ts`): a unit of measure
    // is a fact about the world, not about a tenant. Scoping it is the failure mode the reference-data rule at the top
    // of `scoped-tables.ts` names — it does not fail loudly, it just lets one
    // organisation's kilogram quietly stop being another's.
    scope: global_(
      "reference data. A kilogram is 1000 grams in every organisation, and a per-tenant unit table would let two of them disagree about a conversion the ledger reconciles against.",
    ),
    // M38 T38.1a — reference data about measurement. A gram is a gram whoever is
    // counting, so there is nobody in it to export or erase.
    personalData: NO,
    // M38 T38.1a — reference data. A unit is what the ledger's quantities MEAN,
    // so purging one by age would leave movements counted in a unit nobody can
    // resolve. Retained for the same reason `Currency` is.
    retention: retained(),
  }),
  defineModel({
    model: "StockReason",
    // M38 T38.3a — the vocabulary, not the movements. One instance, one set of
    // reasons, on the `Taxonomy` / `Label` ruling: the rows are scoped, the
    // vocabulary they are filed under is not — and a report that groups by reason
    // across organisations has to be able to.
    scope: global_(
      "the reason vocabulary a stock movement is filed under. Per-tenant reasons would fork the vocabulary and make a cross-organisation stock report incomparable, the same way per-tenant roles would fork `assertOutranks`.",
    ),
    // M38 T38.3a — the reason vocabulary. Words about stock, not about anybody.
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "NumberingSeries",
    // M40 T40.4a — the numbering CONFIGURATION, on the `TaxRate` ruling rather
    // than the `StockMovement` one. A document series is the instance's fiscal
    // identity: two organisations issuing invoices from one series is a numbering
    // arrangement somebody has to declare, and per-tenant series would let them
    // arrive at it by accident. When multi-entity billing is asked for it is a
    // series per entity, which this already expresses — series are rows.
    scope: global_(
      "the instance's fiscal numbering. Which sequence a document draws from is a declared arrangement, not a per-tenant preference, and a silently forked series is how two documents come to share a number.",
    ),
    personalData: {
      holds: "none",
      because: "a counter and a format. It names no person and reaches none.",
    },
    // M40 T40.4a/T40.4b — fiscal. The series carries the counter every issued
    // document was numbered from, and a void is the ANSWER to "why is there a
    // hole here" — deleting either by age would make the numbering audit
    // unanswerable exactly when an authority asks it.
    retention: retained(),
  }),
  defineModel({
    model: "NumberVoid",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    // M40 T40.4b — a void belongs to the series it retires a number from, so it
    // is scoped exactly as the series is. Scoping it per tenant would let one
    // organisation's audit report another's number as unaccounted.
    scope: global_(
      "a retired number in an instance-wide series. It is only meaningful beside the series it belongs to, and the audit that reads both has to see all of it or it reports holes that are not there.",
    ),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "actorId" },
      export: "none",
      reason:
        "the record that a document number was retired (M40 T40.4b). It names the OPERATOR who retired it, which is staff activity rather than a fact about a customer — the `StockMovement` ruling, applied to the record that explains a gap in a fiscal sequence.",
      erase: "detach",
      note: "The FK is SET NULL, so erasing the person leaves the void still answering the audit's question, without the name. The row itself must survive: without it the gap it explains becomes unaccounted, which reads as a deleted invoice.",
    },
    retention: retained(),
  }),
  defineModel({
    model: "LegalDocument",
    scope: scoped("Order"),
    personalData: {
      holds: "personal",
      // Through the ORDER, on the `OrderLine` pattern — NOT `by: "column", via:
      // "orderId"`, which reads as "reached through the order" and actually builds
      // `{ orderId: <the person's id> }`. That matched nothing, and nothing
      // noticed while `retain` meant the map was never queried for this model.
      // Deferred erasure queries it, which is how it surfaced.
      link: { by: "parent", via: "Order", through: "order" },
      export: "full",
      // RETAINED, and the exemption is DECLARED rather than incidental (M40
      // T40.0a 12.5). A stored invoice carries the buyer's name and address
      // because Art. 226(5) requires them; GDPR Art. 17(3)(b) exempts processing
      // necessary for compliance with a legal obligation, and the VAT retention
      // obligation is that obligation. So the document stands and the erasure
      // clears everything else.
      erase: "retain",
      reason:
        "a fiscal document under a legal retention obligation (M40 T40.0a). It cannot be anonymised in place either: it is immutable at the database level, and the buyer identity is MANDATORY content rather than incidental metadata — scrubbing it would leave a document that no longer satisfies the statute it was issued under. A correction to a fiscal document is a credit note, never an edit.",
      // The retention POSTPONES the request; it does not cancel it. Art. 17(3)(b)
      // is bounded by the obligation it exempts, so the erasure is recorded
      // against the document and carried out when the obligation expires.
      deferUntilRetentionLapses: { from: "issuedAt" },
      note: "Reached through the order — which also finds a GUEST order's document, since `Order` is reached by address as well as by account. `User` is scrubbed to a tombstone rather than deleted, so the provenance keeps pointing at a row that identifies nobody.",
    },
    retention: retained(),
    // M40 T40.2a — an invoice is part of the record of an order, so it is
    // rendered beside it rather than in a section of its own. The person's own
    // documents, and the ones they would otherwise write in to ask for.
    exportSection: "orders",
  }),
  defineModel({
    model: "LegalDocumentLine",
    scope: scoped("LegalDocument"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "LegalDocument", through: "document" },
      export: "full",
      erase: "retain",
      reason: "part of the document above, and retained on the same legal obligation.",
    },
    retention: retained(),
    exportSection: "orders",
  }),
  defineModel({
    model: "InvoiceOverdueNotice",
    scope: scoped("LegalDocument"),
    personalData: {
      holds: "none",
      because:
        "an invoice's id and the time its buyer was told that it is overdue; no address and no text.",
    },
    retention: retained(
      "kept as long as its invoice: without it the buyer would be told a second time.",
    ),
  }),
  defineModel({
    model: "LegalDocumentRender",
    scope: scoped("LegalDocument"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "LegalDocument", through: "document" },
      // The ROW holds no personal column, but the artefact it points at is the
      // document's page — buyer name and address included — so it is classified
      // with its content, not its schema (T62.5 #316).
      export: "none",
      // Retained WITH the document while the document is; unlike the document,
      // a render is a deletable cache — the render sweep removes artefact and
      // row on its own clock, and an erasure that finally discharges the
      // document takes the renders with it through this parent link.
      erase: "retain",
      reason:
        "a rendered projection of the fiscal document above; it exists only while its document does and is swept on its own retention regardless.",
    },
    // M62a T62.5 — a rendered PDF of the document above: a deterministic cache,
    // re-creatable byte-identically on demand. RETAINED here means only that
    // `purgeJobs()` must not touch it — its lifecycle belongs to the
    // invoice-render sweep, which deletes artefact and row at
    // RENDER_RETENTION_DAYS, exactly as the transfer-file sweep owns
    // `TransferJob`'s files.
    retention: retained(),
  }),
  defineModel({
    model: "Claim",
    merge: "moves",
    // M40 T40.1a — a claim is about an ORDER, so it is scoped through it exactly
    // as `OrderLine` is. No organisation column of its own: the order already
    // answers whose sale it was, and a second copy of that answer is a copy that
    // can disagree.
    scope: scoped("Order"),
    // ORDER MATTERS between these two, and the erasure applies `deletionOrder` to
    // the detach pass for exactly this reason: `Claim`'s detach nulls the
    // `userId` that `ClaimItem` is reached THROUGH, so detaching the parent first
    // would leave every child untouched — the customer's own words surviving an
    // erasure that reported success.
    personalData: {
      holds: "personal",
      // Reached by EMAIL as well as by account, because a guest order's claim has
      // no `userId` at all — the address is how that person is identified, and an
      // erasure that followed only the column would leave every guest return
      // behind.
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "detach",
      // The phone goes: the tombstone address beside it keeps the claim's
      // contact present (`claims_contact_present`).
      columns: ["note", "locale", "phone"],
      // `email` may be the claim's only contact, so it is REPLACED rather than nulled — the awkward
      // case `personal-data.ts`'s own `replace` comment describes, and the one that makes
      // an erasure throw and take the whole run down with it if it is pretended
      // away. The tombstone is the same id-derived, non-routable address the
      // account row gets.
      replace: { email: "@tombstone" },
      note: "The claim SURVIVES the person: it is the record of stock that came back and money that went out, which a credit note cites and a stock movement explains. What goes is the link, the routable address and the free text the customer wrote in their own words.",
    },
    // M40 T40.1a — a return is the record of money going back and stock coming
    // in, and both are things somebody is asked about years later. It is also
    // what a credit note cites as its reason, so purging it would leave a fiscal
    // document explaining itself with a dangling reference.
    retention: retained(),
    // M40 T40.1a — a return is part of the record of an order too, and a customer
    // asking what is held about them is asking about the return as much as about
    // the purchase. Rendered beside the order for the same reason the documents
    // are.
    exportSection: "orders",
  }),
  defineModel({
    model: "ClaimItem",
    merge: "stays",
    mergeBecause: MERGE_ACTED,
    scope: scoped("Claim"),
    personalData: {
      holds: "personal",
      link: { by: "parent", via: "Claim", through: "claim" },
      export: "full",
      // DETACH rather than scrub, and the distinction is structural rather than
      // stylistic: `scrub` is the account row's own disposition — the erasure
      // applies it by id — so a child row reached through a parent has to be a
      // detach even when what it does is clear columns. There is no link column
      // here to null, so the detach is exactly the column clearing.
      erase: "detach",
      // The customer's own words go; the INSPECTOR's finding stays. The inspector
      // is staff, the finding is why a decision went the way it did, and it is
      // the half of the record that answers a dispute.
      columns: ["claimedReason"],
      note: "`inspectedReason` and `rejectedReason` are deliberately kept: they are staff statements about goods, not statements about a person, and erasing them would leave a decision nobody can account for.",
    },
    retention: retained(),
    exportSection: "orders",
    history: {
      type: HistoryTargetType.ClaimItem,
      // Who sees this record's history, answered by the module that owns it (F-037).
      visibleAmong: claimItemsVisibleAmong,
      model: "ClaimItem",
      // `orders:manage`, not a claims capability of its own. Reading the HISTORY
      // of a return decision is the same right as reading the history of the
      // order it belongs to, and the queue itself is gated separately on
      // `claims.process` — the two answer different questions. Adding a legacy
      // `claims:manage` alias just for this read would widen the legacy
      // vocabulary for no power anybody needs.
      capability: "orders:manage",
      reason:
        "the decision on one returned item — accept or reject, how much, and why. It moves stock and money, and it is the record two parties disagree about afterwards: the customer says what they sent back, the inspector says what arrived, and 'who decided this and on what grounds' is exactly the question a dispute asks. The claim itself is not tracked separately; its state moves are the workflow's own record, and the DECISION is where the judgement is.",
      // Values in full, and that is deliberate. Every field here is a statement
      // about GOODS rather than about a person — what condition a piece arrived
      // in, how many were accepted, why one was refused — so keeping the values
      // is safe under an erasure. `claimedReason` is the customer's own words and
      // is excluded for exactly that reason: `personal-data.ts` clears it on the
      // item, and a history row holding the old text would be the copy the
      // erasure missed.
      restorable: false,
      notRestorableBecause:
        "a decision on a return is not a field to put back: reversing an acceptance after its " +
        "effects have run would have to un-restock a piece and un-issue a credit note, and neither " +
        "is a thing this system does. The correction for a wrong decision is a new claim.",
      fields: {
        outcome: "values",
        acceptedQty: "values",
        damaged: "values",
        condition: "values",
        inspectedReason: "values",
        rejectedReason: "values",
      },
      excluded: {
        claimedReason:
          "the CUSTOMER's own words about their own return. `personal-data.ts` clears it on erasure, so a history row keeping the old text would be the copy the erasure missed.",
      },
      identify: (row) => String(row.id),
    },
  }),
  defineModel({
    model: "ClaimAgeingAlert",
    scope: scoped("Claim"),
    personalData: {
      holds: "none",
      because:
        "that a return sat in one state past its threshold, with the state, the reason, the " +
        "threshold and the age it reached (M51 T51.8a). It reaches a person only through the claim " +
        "it names, which is classified above, and deliberately holds no address or name of its own " +
        "— the operational fact is how long the queue took, not who was waiting.",
    },
    // RETAINED, like the claim it describes. It is the answer to "how long do
    // returns take, by reason" (#317 AC8), and a service-level record that is
    // purged after ninety days can answer that question about this quarter and
    // not about last year — which is the comparison it exists for.
    retention: retained(),
  }),
  defineModel({
    model: "ClaimState",
    // The return PROCESS and its vocabulary, on the `StockReason` ruling: the
    // claims are scoped, the states and reasons they are filed under are not.
    // Per-tenant reasons would fork the vocabulary and make "which pieces come
    // back and why" incomparable across organisations.
    scope: global_(
      "the return process itself. Per-tenant states would fork the workflow and make a claim's state mean different things in two organisations.",
    ),
    personalData: { holds: "none", because: "a state in the return process." },
    retention: retained(),
  }),
  defineModel({
    model: "ClaimTransition",
    scope: global_("an edge in the instance-wide return process above."),
    personalData: { holds: "none", because: "an edge in the return process." },
    retention: retained(),
  }),
  defineModel({
    model: "ClaimReason",
    scope: global_(
      "the reason vocabulary a return is filed under, on the `StockReason` ruling. A per-tenant vocabulary would make a cross-organisation return-rate report incomparable.",
    ),
    personalData: { holds: "none", because: "the reason vocabulary a return is filed under." },
    retention: retained(),
  }),
  defineModel({
    model: "TaxClass",
    scope: global_(
      "statutory. A tax class scoped per tenant would let two organisations disagree about the law.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "TaxRate",
    scope: global_("statutory, and the AC names it: scoping it is a silent functional regression."),
    personalData: NO,
    retention: retained("a rate that applied on a date. An old order must stay explainable."),
  }),
  defineModel({
    model: "TaxZone",
    scope: global_(
      "statutory. Which territory a rate applies to is the law's answer, not a tenant's.",
    ),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "PaymentMandate",
    merge: "moves",
    // M48 T48.4a — permission to charge a person when they are not present. A
    // CREDENTIAL, on `WebAuthnCredential`'s reasoning (the kernel's `scoped-tables.ts`): it belongs
    // to the person, not to whichever organisation they last bought from. Scoping
    // it would mean a customer of two shops on one instance storing the same card
    // twice, and revoking it in one place leaving it live in the other.
    scope: global_("a stored payment credential belongs to the person, like any other."),
    // M48 T48.4a — a stored payment credential. `summary` and `delete`, on
    // `WebAuthnCredential`'s reasoning (the kernel's `personal-data.ts`): what is exported is the
    // brand and last four the GATEWAY reported plus the dates, and the provider
    // token — the thing that can actually charge them — never leaves. Erasure
    // deletes it, and the revoke path detaches it at the gateway first, because a
    // row we forgot is still a live authorisation to take somebody's money.
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "summary",
      erase: "delete",
      note: "permission to charge this person when they are not present. Exported as the gateway's own display hint and the dates; the provider token never leaves.",
    },
    // M48 T48.4a — a stored payment credential, kept while it exists. Retained
    // rather than purgeable because it is the evidence for every charge made
    // against it: a renewal disputed a year later has to be answerable with which
    // authorisation it was taken under. Revoking it is a STATUS change, not a
    // delete, so a revoked mandate keeps explaining the charges it made.
    retention: retained(),
    // M48 T48.4a — the cards they authorised us to charge. Its own section, not
    // folded into `memberships`: a stored card outlives the membership it was
    // taken for, and somebody reviewing what can charge them should not have to
    // read a membership history to find it.
    exportSection: "storedCards",
  }),
]);
