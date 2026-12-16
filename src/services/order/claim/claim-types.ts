import type { Prisma } from "../../../generated/prisma/client.js";
import type { ClaimStateCategory } from "../../../generated/prisma/enums.js";
import type { GuardOutcome } from "../../workflow/effect-registry.js";
import type { OrgScope } from "../../authz/scope.js";

/**
 * The claim workflow's vocabulary (M40 T40.1a).
 *
 * The same split the order workflow states: a **state** and a **transition** are
 * data; an **effect** is code. The workflow may compose behaviour by naming
 * registry keys and can never invent it — which is what keeps "an owner edits
 * the return process" from meaning "an owner can run arbitrary work on an
 * order's money and stock".
 */

export interface ClaimStateFlags {
  /** The customer may still withdraw the claim. */
  customerCancellable: boolean;
  /** The pieces are physically with us. */
  goodsReceived: boolean;
  /** An operator may still record an outcome per item. */
  decisionsOpen: boolean;
  /** The state may be shown outside the back office. */
  customerVisible: boolean;
}

export interface ResolvedClaimState extends ClaimStateFlags {
  key: string;
  name: string;
  nameKey: string | null;
  category: ClaimStateCategory;
  isInitial: boolean;
  isTerminal: boolean;
  sortOrder: number;
}

export interface ResolvedClaimTransition {
  key: string;
  label: string;
  fromKey: string;
  toKey: string;
  requiredCapability: string | null;
  guardKeys: string[];
  preEffectKeys: string[];
  effectKeys: string[];
  postEffectKeys: string[];
  allowCustomer: boolean;
  allowAdmin: boolean;
  sortOrder: number;
}

/** The whole graph, resolved once and indexed for lookup. */
export interface ClaimWorkflow {
  version: number;
  states: ResolvedClaimState[];
  transitions: ResolvedClaimTransition[];
  stateByKey: Map<string, ResolvedClaimState>;
  transitionsFrom: Map<string, ResolvedClaimTransition[]>;
}

/** The claim as an effect sees it — with its items and its order's lines. */
export type ClaimWithDetail = Prisma.ClaimGetPayload<{
  include: {
    items: { include: { orderLine: true; inventoryItem: true } };
    reason: true;
    order: { include: { lines: true } };
  };
}>;

/** Who is asking for the move. */
export type ClaimActor =
  // An admin carries the ORGANISATION they are acting in as well as what they
  // may do, because those answer different questions and #692 was what happens
  // when only the second one is asked: every capability check on the claim
  // workflow passed while the claim itself was somebody else's.
  | {
      kind: "admin";
      adminUserId: string;
      capabilities: ReadonlySet<string>;
      organizationId: string;
      orgScope: OrgScope;
    }
  // A GUEST order's claim has no account behind it, so the customer acting on
  // one has no id to give — `allowCustomer` alone decides a customer move, the
  // same ruling #543 made for orders.
  | { kind: "customer"; userId?: string | null }
  | { kind: "system"; reason: string };

/** What the caller supplied with the move. */
export interface ClaimTransitionInput {
  note?: string | null;
  /** Explicit intent, where a transition guards on it. */
  confirm?: boolean;
  /** Suppress the transition's customer-facing notifications. */
  notifyUser?: boolean;
  /**
   * Effect keys to skip, for the case where the world already did the work.
   * Trusted callers only — never populated from a request body.
   */
  skipEffectKeys?: string[];
}

export interface ClaimEffectContext {
  claim: ClaimWithDetail;
  transition: ResolvedClaimTransition;
  fromState: ResolvedClaimState;
  toState: ResolvedClaimState;
  input: ClaimTransitionInput;
  actor: ClaimActor;
  /**
   * The transaction the state change is running in. Present for `effect`
   * handlers ONLY — that is what makes "an effect failed ⇒ nothing happened"
   * true. `pre` and `post` handlers run outside it and receive `undefined`.
   */
  tx?: Prisma.TransactionClient;
  /** Patch applied to the claim in the SAME statement as the state change. */
  patch: Prisma.ClaimUpdateInput;
}

export type { GuardOutcome };
