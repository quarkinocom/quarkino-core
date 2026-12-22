import { CAPABILITIES, type Capability } from "../../authz/capabilities.js";

/**
 * The default return process and reason vocabulary (M40 T40.1a, T40.1b).
 *
 * The precedent's five states — raised, in process, confirmed, rejected,
 * finalised — are the right five, and its expression of them as five TIMESTAMPS
 * beside an integer status is what is refused. They are rows here, so a shop
 * that wants an extra rung between receiving and inspecting adds one without a
 * migration.
 *
 *   raised ──receive──▶ received ──inspect──▶ inspected ──finalise──▶ finalised
 *      │                    │                     │
 *      ├──cancel──▶ cancelled                     └──reject──▶ rejected
 *      │
 *      └──reject──▶ rejected
 *
 * The customer may cancel only from `raised`; once the goods are with us the
 * decision is ours to finish. Everything else is operator-only and behind the
 * `claims:manage` CAPABILITY — see the note on `requiredCapability` below for
 * why that word matters (#1028).
 */

export interface ClaimStateSeed {
  key: string;
  name: string;
  nameKey: string;
  category: "RAISED" | "PROCESSING" | "RESOLVED" | "REJECTED" | "CANCELLED";
  isInitial?: boolean;
  isTerminal?: boolean;
  sortOrder: number;
  customerCancellable?: boolean;
  goodsReceived?: boolean;
  decisionsOpen?: boolean;
}

export const CLAIM_STATES: ClaimStateSeed[] = [
  {
    key: "raised",
    name: "Raised",
    nameKey: "claim.state.raised",
    category: "RAISED",
    isInitial: true,
    sortOrder: 10,
    // The only state the customer may withdraw from. Once we have the goods,
    // finishing the decision is ours.
    customerCancellable: true,
  },
  {
    key: "received",
    name: "Goods received",
    nameKey: "claim.state.received",
    category: "PROCESSING",
    sortOrder: 20,
    goodsReceived: true,
    // Decisions open the moment the goods are here — an operator who can see
    // the piece can decide about it, and forcing a separate "inspecting" step
    // first would be ceremony.
    decisionsOpen: true,
  },
  {
    key: "inspected",
    name: "Inspected",
    nameKey: "claim.state.inspected",
    category: "PROCESSING",
    sortOrder: 30,
    goodsReceived: true,
    decisionsOpen: true,
  },
  {
    key: "finalised",
    name: "Finalised",
    nameKey: "claim.state.finalised",
    category: "RESOLVED",
    isTerminal: true,
    sortOrder: 40,
    goodsReceived: true,
  },
  {
    key: "rejected",
    name: "Rejected",
    nameKey: "claim.state.rejected",
    category: "REJECTED",
    isTerminal: true,
    sortOrder: 50,
  },
  {
    key: "cancelled",
    name: "Cancelled",
    nameKey: "claim.state.cancelled",
    category: "CANCELLED",
    isTerminal: true,
    sortOrder: 60,
  },
];

export interface ClaimTransitionSeed {
  key: string;
  label: string;
  fromKey: string;
  toKey: string;
  /**
   * A CAPABILITY, checked against the actor's coarse set — never a permission.
   *
   * The five transitions below carried `"claims.process"` from M40 until this
   * wave (#1028). That is a route-level PERMISSION; the transition runner asks
   * `actor.capabilities.has(...)`, and a capability set never contains a dotted
   * string, so every admin move was refused — including the developer's, which
   * is why the return queue could not be worked at all rather than only being
   * awkward.
   *
   * The order workflow beside this one stores a capability and validates it
   * where it is written (`workflow-admin.service.ts`). This file had neither
   * the right value nor the check; `assertTransitionCapability` below is the check.
   */
  requiredCapability?: Capability;
  guardKeys?: string[];
  preEffectKeys?: string[];
  effectKeys?: string[];
  postEffectKeys?: string[];
  allowCustomer?: boolean;
  allowAdmin?: boolean;
  sortOrder: number;
}

/**
 * A transition's gate must be a capability the vocabulary declares (#1028).
 *
 * The order workflow checks this where an admin WRITES a transition
 * (`workflow-admin.service.ts`). The claim workflow has no such surface — only
 * the code writes it — so the check runs wherever the code's rows are written,
 * and it fails loudly with the transition's key rather than leaving a row that
 * refuses everybody at runtime.
 */
export function assertTransitionCapability(value: string | undefined, transitionKey: string): void {
  if (value === undefined) return;
  if (!(CAPABILITIES as readonly string[]).includes(value)) {
    throw new Error(
      `Claim transition "${transitionKey}" requires "${value}", which is not a capability. ` +
        "The runner compares it against the actor's capability set, so a permission string " +
        "here refuses every admin including the install tier (#1028).",
    );
  }
}

export const CLAIM_TRANSITIONS: ClaimTransitionSeed[] = [
  {
    key: "receive_goods",
    label: "Goods received",
    fromKey: "raised",
    toKey: "received",
    requiredCapability: "claims:manage",
    effectKeys: ["effect.record_received"],
    postEffectKeys: ["post.notify:claim.received"],
    sortOrder: 10,
  },
  {
    key: "inspect",
    label: "Inspection complete",
    fromKey: "received",
    toKey: "inspected",
    requiredCapability: "claims:manage",
    sortOrder: 20,
  },
  {
    key: "finalise",
    label: "Finalise the return",
    fromKey: "inspected",
    toKey: "finalised",
    requiredCapability: "claims:manage",
    // The guard is what stops a half-inspected return being finalised, and it
    // names the item that is still undecided rather than saying "some item is".
    guardKeys: ["guard.every_item_decided"],
    // The provider call FIRST, outside the transaction, exactly as the order's
    // own refund does it — so a refund failure never leaves a piece back in
    // stock while the customer is still charged.
    preEffectKeys: ["pre.refund_claim"],
    effectKeys: [
      "effect.restock_accepted",
      // What the returned lines granted goes with them (#9: F-195).
      "effect.revoke_returned_lines",
      "effect.issue_credit_note",
      "effect.refund_claim_to_wallet",
      "effect.record_resolved",
    ],
    postEffectKeys: ["post.notify:claim.finalised"],
    sortOrder: 30,
  },
  {
    key: "reject_from_raised",
    label: "Reject the claim",
    fromKey: "raised",
    toKey: "rejected",
    requiredCapability: "claims:manage",
    guardKeys: ["guard.rejection_reason_given"],
    effectKeys: ["effect.record_resolved"],
    postEffectKeys: ["post.notify:claim.rejected"],
    sortOrder: 40,
  },
  {
    key: "reject_after_inspection",
    label: "Reject after inspection",
    fromKey: "inspected",
    toKey: "rejected",
    requiredCapability: "claims:manage",
    guardKeys: ["guard.rejection_reason_given"],
    effectKeys: ["effect.record_resolved"],
    postEffectKeys: ["post.notify:claim.rejected"],
    sortOrder: 50,
  },
  {
    key: "cancel_claim",
    label: "Withdraw the return",
    fromKey: "raised",
    toKey: "cancelled",
    // The one move a CUSTOMER may make, and only before we have the goods.
    allowCustomer: true,
    // 🔴 STATED, not defaulted (#1030). `allowAdmin ?? true` below meant "an
    // operator may withdraw a return" was never a decision anybody recorded —
    // and since the guard demanded a field the admin route's body schema
    // forbade, the permission it granted could not be exercised. It is a
    // decision now: an operator who cannot withdraw a return has to ask the
    // customer to do it, and the guard is a protection against a ONE-CLICK
    // cancel rather than against an operator, so the operator gets the same
    // explicit confirmation instead of a closed door.
    allowAdmin: true,
    guardKeys: ["guard.customer_confirmed"],
    effectKeys: ["effect.record_resolved"],
    sortOrder: 60,
  },
];

export interface ClaimReasonSeed {
  key: string;
  name: string;
  nameKey: string;
  deadlineDays: number | null;
  requiresEvidence?: boolean;
  restocks?: boolean;
  refundsShipping?: boolean;
  sortOrder: number;
}

/**
 * The five reasons, each carrying its own rules.
 *
 * `withdrawal` reproduces today's behaviour EXACTLY — fourteen days from the
 * delivery event — which is the regression guard T40.1b AC7 asks for. The other
 * four express what the constant could not: an authenticity claim has no
 * deadline, and a damaged return does not go back on the shelf.
 */
export const CLAIM_REASONS: ClaimReasonSeed[] = [
  {
    key: "withdrawal",
    name: "Right of withdrawal",
    nameKey: "claim.reason.withdrawal",
    // The figure `WITHDRAWAL_WINDOW_DAYS` held. Moving it into data is the
    // whole task; changing it is now an owner's edit rather than a deploy.
    deadlineDays: 14,
    // The customer simply changed their mind, so the piece is sellable and the
    // outbound carriage is not ours to refund.
    restocks: true,
    refundsShipping: false,
    sortOrder: 10,
  },
  {
    key: "damaged",
    name: "Arrived damaged",
    nameKey: "claim.reason.damaged",
    deadlineDays: 30,
    requiresEvidence: true,
    // D40.3, and it is a decision rather than a default: a damaged return is
    // WITHDRAWN from stock with its reason. There is no "returned, reduced"
    // channel, and introducing one would be a product line rather than a return
    // reason.
    restocks: false,
    refundsShipping: true,
    sortOrder: 20,
  },
  {
    key: "not_as_described",
    name: "Not as described",
    nameKey: "claim.reason.not_as_described",
    deadlineDays: 30,
    requiresEvidence: true,
    // The piece is fine; our description was not. It goes back on the shelf and
    // the carriage is ours because the fault was.
    restocks: true,
    refundsShipping: true,
    sortOrder: 30,
  },
  {
    key: "authenticity",
    name: "Authenticity in question",
    nameKey: "claim.reason.authenticity",
    // NO deadline, and this is the case the old constant could not express: a
    // piece does not become authentic because a fortnight passed.
    deadlineDays: null,
    requiresEvidence: true,
    restocks: false,
    refundsShipping: true,
    sortOrder: 40,
  },
  {
    key: "wrong_item",
    name: "Wrong item sent",
    nameKey: "claim.reason.wrong_item",
    deadlineDays: 30,
    restocks: true,
    refundsShipping: true,
    sortOrder: 50,
  },
];
