/**
 * The default order workflow (M29 T29.13) — the pre-M29 `OrderStatus` enum and
 * the `NEXT_STAGE` ladder, expressed as data.
 *
 * This graph is a **parity artifact**: the eight states are the eight enum
 * values, the edges are the four fulfillment rungs plus cancellation and
 * refund, and every effect is what the hand-written service used to do at that
 * step. An instance that never opens the workflow screen behaves exactly as it
 * did before this task.
 *
 *   pending_payment ──pay──▶ paid ──▶ handed_to_courier ──▶ shipped
 *          │                  │                                │
 *          │                  │                                ▼
 *          ├──cancel──────────┤                        out_for_delivery
 *          │                  │                                │
 *          ▼                  ▼                                ▼
 *      cancelled          refunded                        delivered
 *
 * Cancellation is customer-invokable from the two pre-dispatch states; refund
 * is admin-only from `paid`. Everything else is the ladder, one rung at a time,
 * which is what makes a jump (paid → delivered) a 409.
 */

export interface StateSeed {
  key: string;
  name: string;
  nameKey: string;
  category: "PENDING" | "PROCESSING" | "COMPLETED" | "CANCELLED" | "REFUNDED";
  isInitial?: boolean;
  isTerminal?: boolean;
  /** An order may be created directly into this state (M39 T39.1b). */
  isEntry?: boolean;
  sortOrder: number;
  paid?: boolean;
  fulfilled?: boolean;
  stockCommitted?: boolean;
  customerVisible?: boolean;
}

export const ORDER_STATES: StateSeed[] = [
  {
    // M39 T39.1b — where an operator BUILDS an order. A state in the existing
    // graph, deliberately not a fourteenth boolean on the order and not a
    // second state machine beside it. It is invisible to the customer, holds no
    // committed stock (its pieces are RESERVED, not sold), and is a second way
    // INTO the graph rather than a second beginning — hence `isEntry`.
    key: "draft",
    name: "Draft",
    nameKey: "order_state.draft",
    category: "PENDING",
    isEntry: true,
    customerVisible: false,
    sortOrder: 5,
  },
  {
    key: "pending_payment",
    name: "Awaiting payment",
    nameKey: "order_state.pending_payment",
    category: "PENDING",
    isInitial: true,
    sortOrder: 10,
    // The pieces are held, not sold, until the money settles.
    stockCommitted: true,
  },
  {
    key: "paid",
    name: "Paid",
    nameKey: "order_state.paid",
    category: "PROCESSING",
    sortOrder: 20,
    paid: true,
    stockCommitted: true,
  },
  {
    key: "handed_to_courier",
    name: "Handed to the courier",
    nameKey: "order_state.handed_to_courier",
    category: "PROCESSING",
    sortOrder: 30,
    paid: true,
    // From here on the goods have left us, so a customer may no longer cancel.
    fulfilled: true,
    stockCommitted: true,
  },
  {
    key: "shipped",
    name: "Shipped",
    nameKey: "order_state.shipped",
    category: "PROCESSING",
    sortOrder: 40,
    paid: true,
    fulfilled: true,
    stockCommitted: true,
  },
  {
    key: "out_for_delivery",
    name: "Out for delivery",
    nameKey: "order_state.out_for_delivery",
    category: "PROCESSING",
    sortOrder: 50,
    paid: true,
    fulfilled: true,
    stockCommitted: true,
  },
  {
    key: "delivered",
    name: "Delivered",
    nameKey: "order_state.delivered",
    category: "COMPLETED",
    isTerminal: true,
    sortOrder: 60,
    paid: true,
    fulfilled: true,
    stockCommitted: true,
  },
  {
    key: "cancelled",
    name: "Cancelled",
    nameKey: "order_state.cancelled",
    category: "CANCELLED",
    isTerminal: true,
    sortOrder: 70,
  },
  {
    key: "refunded",
    name: "Refunded",
    nameKey: "order_state.refunded",
    category: "REFUNDED",
    isTerminal: true,
    sortOrder: 80,
  },
];

export interface TransitionSeed {
  key: string;
  label: string;
  fromKey: string;
  toKey: string;
  requiredCapability?: string;
  guardKeys?: string[];
  preEffectKeys?: string[];
  effectKeys?: string[];
  postEffectKeys?: string[];
  allowCustomer?: boolean;
  allowAdmin?: boolean;
  autoAfterMinutes?: number;
  sortOrder: number;
}

export const ORDER_TRANSITIONS: TransitionSeed[] = [
  {
    // The draft becomes a real order (M39 T39.1g). No effects here: the desk
    // service does the composing, the numbering and the slot booking in one
    // transaction before it moves the order, because a half-finalised order is
    // worse than a refused finalisation.
    key: "finalise_draft",
    label: "Order finalised",
    fromKey: "draft",
    toKey: "pending_payment",
    requiredCapability: "order_desk:manage",
    allowAdmin: true,
    sortOrder: 5,
  },
  {
    // The operator gives up on the draft, or the expiry job does it for them.
    // The pieces go straight back on the shelf: they were only ever RESERVED.
    //
    // No `effect.release_coupon_redemptions`, deliberately (#829, W3.10): a
    // draft's codes live in `order_coupons` and no claim is taken until
    // FINALISATION, so there is never anything here to give back. Adding the
    // effect "for safety" would be an effect that can never do anything, which
    // is the kind of line that later reads as evidence a draft does claim.
    key: "abandon_draft",
    label: "Draft abandoned",
    fromKey: "draft",
    toKey: "cancelled",
    requiredCapability: "order_desk:manage",
    effectKeys: ["effect.release_reservations", "effect.record_cancellation"],
    allowAdmin: true,
    sortOrder: 6,
  },
  {
    key: "settle_payment",
    label: "Payment received",
    fromKey: "pending_payment",
    toKey: "paid",
    // Only the Stripe webhook drives this: an admin does not declare an order
    // paid by hand, and a customer certainly does not.
    allowAdmin: false,
    effectKeys: [
      // Settle the wallet hold FIRST, so the store-credit tender is recorded
      // atomically with the order becoming paid (M29 T29.17c). A no-op for an
      // order with no wallet hold.
      "effect.settle_wallet_hold",
      "effect.mark_paid",
      "effect.mark_pieces_sold",
      "effect.count_coupon_usage",
      // The claims taken at checkout become spent (#829, W3.10). Beside the
      // display counter rather than instead of it: one is what the admin shows,
      // the other is what the caps read.
      "effect.confirm_coupon_redemptions",
      // LAST, and in the transaction (M40 T40.2b). Last because it reads the
      // paid-at that `effect.mark_paid` just put in the patch; in the
      // transaction because the document and the state change have to commit
      // together, and because the number it allocates is returned rather than
      // burned if anything after it fails.
      //
      // WHICH transition issues the invoice is data. An owner whose accountant
      // says it belongs at dispatch moves this key to `hand_to_courier` and
      // nothing else changes.
      "effect.issue_invoice",
      // The membership a plan line bought, granted in the SAME transaction as
      // the settlement (M48 T48.1c). After `issue_invoice` because a membership
      // purchase is an ordinary sale that produces an ordinary invoice, and the
      // document is the thing the subscription is evidence for.
      "effect.activate_subscription",
    ],
    postEffectKeys: [
      "post.notify:order.confirmation",
      "post.notify_ops:order.paid.ops",
      // A paid order's files are delivered here (M29 T29.15). Idempotent, so a
      // retried Stripe webhook cannot issue a second grant.
      "post.grant_downloads",
      // The card a membership purchase authorised, stored and attached to what
      // it bought (#891). POST rather than an effect because it is a gateway
      // call: it must not hold the settlement transaction open across the
      // internet, and a mandate stored at the gateway cannot be rolled back
      // anyway. After `activate_subscription`, which is the row it attaches to.
      "post.authorise_mandate",
    ],
    sortOrder: 10,
  },
  {
    key: "hand_to_courier",
    label: "Handed to the courier",
    fromKey: "paid",
    toKey: "handed_to_courier",
    requiredCapability: "orders:manage",
    effectKeys: ["effect.snapshot_tracking"],
    postEffectKeys: ["post.notify:order.handed_to_courier"],
    sortOrder: 20,
  },
  {
    key: "ship",
    label: "Shipped",
    fromKey: "handed_to_courier",
    toKey: "shipped",
    requiredCapability: "orders:manage",
    effectKeys: ["effect.snapshot_tracking"],
    postEffectKeys: ["post.notify:order.shipped"],
    sortOrder: 30,
  },
  {
    key: "out_for_delivery",
    label: "Out for delivery",
    fromKey: "shipped",
    toKey: "out_for_delivery",
    requiredCapability: "orders:manage",
    effectKeys: ["effect.snapshot_tracking"],
    postEffectKeys: ["post.notify:order.out_for_delivery"],
    sortOrder: 40,
  },
  {
    key: "deliver",
    label: "Delivered",
    fromKey: "out_for_delivery",
    toKey: "delivered",
    requiredCapability: "orders:manage",
    // Cashback is credited here by default (the wallet panel's `cashback_state`
    // is "delivered"): a later cancel cannot claw back cash already spent, and
    // the effect self-checks the configured state so an owner can re-point it.
    effectKeys: ["effect.snapshot_tracking", "effect.credit_cashback"],
    postEffectKeys: ["post.notify:order.delivered"],
    sortOrder: 50,
  },
  {
    // 🔴 THE AUTO-CANCEL WAS ALREADY THREE-QUARTERS BUILT (#829, W3.10).
    //
    // `guard.payment_unsettled` was defined in M29 — "No money has settled —
    // what an auto-cancel of an unpaid order needs" — and referenced by
    // nothing. `autoAfterMinutes` was a column no row filled.
    // `runDueAutoTransitions` swept an empty set, and a worker ran it on a
    // schedule. Four pieces of one feature, all present, none joined.
    //
    // What made joining them necessary is the redemption ledger: a HELD claim
    // spends a use the moment the order is created, so an abandoned checkout
    // used to cost nothing and now holds somebody's budget. An order nobody
    // paid for has to end by itself.
    //
    // 🔴 AND IT IS THIS EDGE, NOT A NEW ONE. The first attempt added a separate
    // `expire_unpaid` transition — which would never have run. `transitionOrder`
    // resolves an edge by its TARGET STATE
    // (`options.find(c => c.toKey === toStateKey)`), and `runDueAutoTransitions`
    // invokes a timed transition by passing `transition.toKey`. A second
    // `pending_payment → cancelled` edge is unreachable: the first one wins,
    // every time, and the new edge's guard and effects would silently never
    // fire. `order-workflow-shape.test.ts` now refuses a duplicated pair.
    //
    // 2880 minutes = 48 hours, the same window as `DEFAULT_RESERVE_TTL_HOURS`,
    // because the pieces go back on the shelf then anyway and an order whose
    // holds have lapsed is already dead — it just had no way to say so. It
    // lives on the transition so an operator changes it where they change every
    // other property of this edge.
    key: "cancel_unpaid",
    label: "Order cancelled",
    fromKey: "pending_payment",
    toKey: "cancelled",
    requiredCapability: "orders:manage",
    guardKeys: [
      // A customer must say so explicitly — a one-click cancel is refused. The
      // sweep satisfies it the same way, deliberately: a timed cancellation is
      // the shop's own decision, stated rather than waived.
      "guard.customer_confirmed",
      // And nothing may cancel an order whose money arrived while the request
      // was in flight. Reachable today only through a webhook race — the state
      // would otherwise be `paid` — and the answer it gives is the right one:
      // refuse, so the caller uses the path that refunds.
      "guard.payment_unsettled",
    ],
    autoAfterMinutes: 48 * 60,
    effectKeys: [
      "effect.release_reservations",
      "effect.release_slot_booking",
      // The order never settled, so its wallet hold is still ACTIVE — free it
      // (M29 T29.17c). Idempotent: a second cancel finds nothing to release.
      "effect.release_wallet_hold",
      // And the coupon uses it claimed (#829, W3.10). A HELD claim spends a use
      // from the moment the order exists, so every path OUT of an order has to
      // give it back or a campaign bleeds.
      "effect.release_coupon_redemptions",
      "effect.record_cancellation",
    ],
    postEffectKeys: ["post.notify:order.cancelled"],
    allowCustomer: true,
    sortOrder: 60,
  },
  {
    key: "cancel_paid",
    label: "Order cancelled",
    fromKey: "paid",
    toKey: "cancelled",
    requiredCapability: "orders:manage",
    guardKeys: ["guard.customer_confirmed", "guard.not_dispatched"],
    // Refund FIRST, outside the transaction: a refund failure must never leave
    // a piece back in stock while the customer is still charged.
    preEffectKeys: ["pre.refund_payment"],
    effectKeys: [
      "effect.restock_pieces",
      "effect.release_slot_booking",
      "effect.mark_refunded_if_paid",
      // The store-credit portion goes back to the wallet (M29 T29.17c); the card
      // portion was already refunded by `pre.refund_payment`.
      "effect.refund_to_wallet",
      // The sale is undone, so the coupon use goes back too (#829, W3.10) —
      // CONFIRMED by now, which is why the release covers both live statuses.
      // This is #284's entitlement restoration reaching the automatic path: an
      // operator releasing a code by hand was already covered, a cancelled
      // order was not.
      "effect.release_coupon_redemptions",
      "effect.record_cancellation",
      // The sale is undone, so the files go with it (M29 T29.15 AC5).
      "effect.revoke_downloads",
      // …and so does the membership it bought (M48 T48.1c AC4). Cancelled
      // rather than deleted: the credit note M40 issues cites the invoice, and
      // the subscription is what that invoice was for.
      "effect.cancel_subscription",
    ],
    postEffectKeys: ["post.notify:order.cancelled"],
    allowCustomer: true,
    sortOrder: 70,
  },
  {
    key: "refund",
    label: "Order refunded",
    fromKey: "paid",
    toKey: "refunded",
    requiredCapability: "orders:manage",
    guardKeys: ["guard.payment_settled"],
    preEffectKeys: ["pre.refund_payment"],
    effectKeys: [
      "effect.mark_refunded",
      "effect.release_slot_booking",
      // The wallet-paid portion returns to store credit (M29 T29.17c).
      "effect.refund_to_wallet",
      "effect.revoke_downloads",
      "effect.cancel_subscription",
    ],
    // ⚠️ NO `effect.release_coupon_redemptions` here, and that is a DECISION
    // LEFT OPEN rather than an omission (#829, W3.10).
    //
    // `cancel_paid` returns the use because the sale is undone and the pieces
    // are restocked. A refund is a different act: the order stands, the goods
    // may not come back, and whether the customer also keeps their promotional
    // entitlement is a commercial question nobody has been asked. Both answers
    // are defensible and this branch is not the place to pick one quietly, so
    // it keeps today's behaviour — the use stays spent — and an operator who
    // wants it back has `DELETE /admin/orders/{id}/coupons/{code}` (#284),
    // which is explicit and leaves a change record.
    // `order.refunded` is announced by the code (`post-effects.ts`), not named
    // here: a stored event the release before does not send stops its boot.
    sortOrder: 80,
  },
];
