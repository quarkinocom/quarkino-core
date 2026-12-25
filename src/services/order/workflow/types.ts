import type { Prisma } from "../../../generated/prisma/client.js";
import type { OrderStateCategory } from "../../../generated/prisma/enums.js";
import type { OrderWithDetail } from "../../../repositories/order/order.repository.js";

/**
 * The order workflow's vocabulary (M29 T29.13).
 *
 * The split this file exists to state: a **state** and a **transition** are
 * data; an **effect** is code. The workflow may compose behaviour by naming
 * registry keys, and can never invent it — which is what keeps "an owner edits
 * the lifecycle" from meaning "an owner can run arbitrary work on an order".
 */

export interface OrderStateFlags {
  paid: boolean;
  fulfilled: boolean;
  stockCommitted: boolean;
  customerVisible: boolean;
}

export interface ResolvedOrderState extends OrderStateFlags {
  /** The row's id — what the translation store keys a state's name by (#1101). */
  id: string;
  key: string;
  name: string;
  nameKey: string | null;
  category: OrderStateCategory;
  isInitial: boolean;
  isTerminal: boolean;
  /**
   * An order may be CREATED directly into this state (M39 T39.1b). `isInitial`
   * is the single state a storefront order begins in; an entry state is another
   * way IN — a draft an operator builds, and later a quotation — that nothing
   * transitions into and that is therefore not an orphan.
   */
  isEntry: boolean;
  sortOrder: number;
}

/**
 * A state as the GRAPH sees it: everything but the row id. A state proposed by
 * an edit is validated against the graph before it has a row, so the
 * validator asks for no more than this.
 */
export type OrderStateShape = Omit<ResolvedOrderState, "id">;

export interface ResolvedOrderTransition {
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
  autoAfterMinutes: number | null;
  sortOrder: number;
}

/** The whole graph, resolved once and indexed for lookup. */
export interface OrderWorkflow {
  version: number;
  states: ResolvedOrderState[];
  transitions: ResolvedOrderTransition[];
  stateByKey: Map<string, ResolvedOrderState>;
  transitionsFrom: Map<string, ResolvedOrderTransition[]>;
}

/**
 * Who is asking for the move — decides which transitions are even offered.
 *
 * ## The two questions a transition row asks, and why there are FOUR kinds
 *
 * `allowAdmin`/`allowCustomer` and `requiredCapability` are not the same
 * question wearing two hats:
 *
 * - `allowAdmin` answers **may this party HAND-PICK this move?** It is a
 *   statement about a destination somebody chose off a list.
 * - `requiredCapability` answers **what authority does making this move
 *   require?** It is a statement about the move itself, whoever caused it.
 *
 * Three kinds answered both at once and left a gap in the middle. `system`
 * means "nobody chose it and nobody is answerable", so `permitted()` skips both
 * — right for a Stripe callback and an expiry job. `admin` means "a person
 * picked this off a list", so both apply. Neither describes an operator
 * confirming a bank receipt: the person chose to confirm **the receipt**, and
 * the workflow chose the state (`resolvePaidTargetState` reads it off the
 * graph). Made `system` — which is what every such caller did until #987 — a
 * named person drove a money transition with the workflow's own gate never
 * consulted, and the order's event said the system did it.
 *
 * `operator` is that middle: **an automatic move a named person caused.**
 * `allowAdmin` does not apply, because nothing was hand-picked;
 * `requiredCapability` does, because there is a person to ask it of.
 *
 * 🔒 `operator` must never become the new `system`. It is not a general "admin
 * that gets through" — the target state must come from the workflow and not
 * from the request, or `allowAdmin: false` means nothing. Which files may build
 * one is pinned by `test/endpoint/_meta/transition-actor-sites.test.ts`.
 */
export type TransitionActor =
  | { kind: "admin"; adminUserId: string; capabilities: ReadonlySet<string> }
  // A GUEST order has no account behind it, so the customer acting on one has no
  // id to give. Nothing in the workflow reads this — `permitted()` decides a
  // customer transition from `allowCustomer` alone — so requiring it only made
  // the guest case unexpressible (#543).
  | { kind: "customer"; userId?: string | null }
  | {
      kind: "operator";
      adminUserId: string;
      capabilities: ReadonlySet<string>;
      /** Why the move is happening — the same string `system` carries. */
      reason: string;
    }
  | { kind: "system"; reason: string };

/**
 * The admin behind a move, or null when there is no individual (#987).
 *
 * Attribution asks a different question than authorisation does, and the two
 * sites that answered it with `actor.kind === "admin"` were written when that
 * was the only kind with a person behind it. One helper so the next kind is
 * added in one place rather than found by whoever reads an unsigned row.
 */
export function actorAdminId(actor: TransitionActor): string | null {
  return actor.kind === "admin" || actor.kind === "operator" ? actor.adminUserId : null;
}

/** What the caller supplied with the move. */
export interface TransitionInput {
  /**
   * What a PERSON typed on the move, for operators: kept in the event's `note`,
   * never made its text and never shown to the customer (F-065, #312). A
   * sentence the system says goes in `messageKey`.
   */
  note?: string | null;
  /**
   * What the order's history says about the move, as a catalogue key made into
   * text when it is read (#312). Left out, the history names the transition by
   * the workflow's own label.
   */
  messageKey?: string;
  /** The values `messageKey`'s text names. */
  params?: Record<string, string | number>;
  /** Explicit intent, required by `guard.customer_confirmed`. */
  confirm?: boolean;
  reason?: string | null;
  /**
   * The ready reason a cancellation is told to its customer by, from
   * `ORDER_CANCELLATION_REASONS`, recorded on the move's timeline entry. An
   * operator's `reason` stays theirs; this is the one the customer reads.
   */
  cancellationReasonKey?: string;
  /**
   * The state the caller read the order in (#132). A move from any other state
   * is refused 409 `common.changed_since_read`, whether the order had moved
   * before the request or moves between its read and its claim. Omitted, the
   * move is judged as it always was.
   */
  expectedState?: string;
  /**
   * A partial refund, in minor units. Omitted, the whole remaining balance goes
   * back. Always clamped to what is actually left — `Σrefunds ≤ captured` is an
   * invariant, not a hope (M29 T29.14 AC5).
   */
  refundAmountMinor?: number;
  trackingCode?: string | null;
  estimatedDeliveryAt?: string | null;
  /** Suppress the transition's customer-facing notifications (bulk actions). */
  notifyUser?: boolean;
  /**
   * Effect keys to skip, for the case where the world already did the work:
   * a `charge.refunded` webhook means Stripe has ALREADY returned the money,
   * so re-running `pre.refund_payment` would refund it twice. Trusted callers
   * only — never populated from a request body.
   */
  skipEffectKeys?: string[];
}

export interface OrderEffectContext {
  order: OrderWithDetail;
  transition: ResolvedOrderTransition;
  fromState: ResolvedOrderState;
  toState: ResolvedOrderState;
  input: TransitionInput;
  actor: TransitionActor;
  /**
   * The transaction the state change is running in. Present for `effect`
   * handlers ONLY — that is what makes "an effect failed ⇒ nothing happened"
   * true. `pre` and `post` handlers run outside it and receive `undefined`.
   */
  tx?: Prisma.TransactionClient;
  /**
   * Patch to apply to the order in the SAME statement as the state change.
   * An effect writes here rather than issuing its own update, so one row-write
   * carries the state and everything that moved with it.
   */
  patch: Prisma.OrderUpdateInput;
  /**
   * Work an `effect` leaves for after the commit: a message about what it found,
   * which must not go out for a state change that rolled back, nor hold the
   * transaction open. Run before the post-effects; a failure is logged.
   */
  afterCommit: (() => Promise<unknown>)[];
}

export interface GuardOutcome {
  ok: boolean;
  /** i18n catalog key for the refusal; the error layer localizes it. */
  reasonKey?: string;
  reasonParams?: Record<string, string | number>;
}

/**
 * When a handler runs, relative to the state-change transaction:
 *
 *  - `guard` — before anything. Read-only; may refuse with a reason (422).
 *  - `pre` — before the transaction, for a call to the OUTSIDE WORLD that must
 *    succeed first and cannot be rolled back (a Stripe refund). Throwing aborts
 *    the transition with nothing written.
 *  - `effect` — inside the transaction, alongside the state change.
 *  - `post` — after commit. A failure is logged, never rolled back.
 */
export type OrderEffectKind = "guard" | "pre" | "effect" | "post";

export interface OrderEffectDefinition {
  key: string;
  kind: OrderEffectKind;
  description: string;
  /** Guards return an outcome; the other kinds return nothing. */
  run(ctx: OrderEffectContext, arg?: string): Promise<GuardOutcome | void>;
}
