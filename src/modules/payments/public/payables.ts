import type { Prisma } from "../../../generated/prisma/client.js";
import type { OrgReach } from "../../../services/authz/org-reach.js";
import {
  defineStrategy,
  defineStrategySlot,
  type Strategy,
} from "../../../services/strategies/define.js";
import type { PaymentActor } from "./points.js";

/**
 * What a payment is FOR (M81 T81.8, D81.5).
 *
 * A module says "this record of mine can be paid for" by contributing a
 * payable kind: how to read what is owed from the record, who may pay, and
 * what to do when the money arrived or did not. Payments record the attempt,
 * take the money and settle it once; they know a kind by its key, which is
 * what `PaymentTransaction.relatedType` holds, and nothing of the record.
 *
 * `order` is the shop's kind and `wallet_deposit` is this module's own. They
 * were two branches of an `if` in the settlement until 2.0.0.
 */

/** What is owed for one record, now. */
export interface Payable {
  readonly amountMinor: number;
  readonly currencyCode: string;
  /** Whose it is; null for something a guest may pay for. */
  readonly userId: string | null;
  readonly organizationId: string | null;
  /** One line for a gateway's page and an operator's queue; no personal data. */
  readonly description: string;
  /** After this, a payment is not started and a late confirmation is told to the kind as late. */
  readonly expiresAt?: Date | null;
  /**
   * What travels to the gateway beside the amount, so that the gateway's own
   * records name the record (an order's id, its tax facts). Never personal data.
   */
  readonly metadata?: Readonly<Record<string, string>>;
}

/** Who is asking to pay. */
export interface PayActor {
  readonly userId: string | null;
  /** A service client (T81.13). */
  readonly clientId?: string | null;
  /** A guest's own credential for the record, where the kind knows one. */
  readonly guestToken?: string | null;
}

/** A confirmation, as the kind is told of it. */
export interface ConfirmedPayment {
  readonly transactionId: string;
  readonly providerKey: string;
  /**
   * The gateway's reference for THIS attempt. A record that keeps the
   * reference beside itself for its refund takes it from the attempt that
   * paid, not from the one started last (#9: F-102).
   */
  readonly providerRef: string | null;
  readonly amountMinor: number;
  readonly currencyCode: string;
  readonly confirmedBy: { kind: "gateway" | "operator" | "relay"; userId?: string };
  /**
   * The money arrived after the payable expired (a bank transfer made late).
   * The transaction is confirmed all the same, because the money is here; what
   * it buys now is the kind's to decide.
   */
  readonly late: boolean;
}

/**
 * The money arrived and the record did not take it (review P2): it is paid
 * already by another payment, or it is gone, or it can no longer be paid. A
 * kind ANSWERS this; it does not stay silent. The attempt is then confirmed
 * (the money is here), marked `payments.not_applied` and the operators are
 * told, with `reason`: one English sentence for a person at the desk, naming
 * no personal data.
 */
export interface PaymentNotApplied {
  readonly applied: false;
  readonly reason: string;
}

/** A payment that ended without money. */
export interface ClosedPayment {
  readonly status: "FAILED" | "CANCELLED";
  /** What the payer is shown, where a person refused it. */
  readonly reason?: string;
}

/**
 * One try at a payment that the gateway refused, on an attempt that is still
 * open (review P1): a card declined on a payment the payer may pay again
 * under the same reference. Nothing is settled by it.
 */
export interface DeclinedTry {
  /** The gateway's own word for why, where it gave one (`card_declined`). Never personal data. */
  readonly code?: string;
}

/** What follows a settlement outside its transaction: who settled it, and through what. */
export interface SettlementContext {
  readonly transactionId: string;
  readonly providerKey: string;
  /** The system (a gateway's word) or the operator at the desk, with what they hold. */
  readonly actor: PaymentActor;
  /**
   * On a closure: false where the gateway refused to begin the attempt, so it
   * never had a reference and `onStarted` was never called for it. What the
   * record mirrors of an attempt is then another's, and is to be left alone.
   */
  readonly begun?: boolean;
  /**
   * True where the attempt was confirmed BEFORE this call and what followed
   * that confirmation threw (review P6): the gateway delivered the same
   * confirmation again, or an operator confirmed it again, and the follow-on
   * is given another turn.
   */
  readonly redelivered?: boolean;
}

/** One attempt, once the gateway has a reference for it. */
export interface StartedPayment {
  readonly transactionId: string;
  readonly providerKey: string;
  readonly providerRef: string;
  /**
   * What the payer is paying through, as a session names it (M81 T81.10): the
   * method they chose, or the provider's key where they chose none.
   */
  readonly methodKey: string;
  /**
   * The signed-in account that started it, as the kind's `mayPay` admitted it.
   * Null for a guest, and for the bearer of a payment link, whom nothing proves
   * to be anybody.
   */
  readonly payerUserId?: string | null;
}

/**
 * An operator at the desk, as a kind is shown one: who, with which
 * capabilities, and the organisations a permission of theirs reaches.
 */
export interface PayableReviewer {
  readonly adminUserId: string;
  readonly capabilities: ReadonlySet<string>;
  /** The reach the operator holds this permission with (#1110). */
  reachFor(permission: string): OrgReach;
}

export interface PayableKind {
  /** `<unit>_<record>`: wallet_deposit, order. What `PaymentTransaction.relatedType` holds. */
  readonly key: string;
  readonly label: string;
  /** What is owed NOW, read from the record. Null: there is no such record, or nothing is owed. */
  describe(id: string): Promise<Payable | null>;
  /** Whether this caller may pay for it. A refusal is answered as "not found". */
  mayPay(id: string, actor: PayActor): Promise<boolean>;
  /**
   * The money arrived. Runs in the settle's transaction, so it and the
   * transaction's status are written together or not at all. It writes the
   * module's own rows and nothing else: it holds the transaction's row lock
   * while it runs. Idempotent by `payment.transactionId`.
   *
   * It may be told of money for a record that was closed (the payer cancelled
   * and paid all the same), or that another payment has paid since. Where the
   * record cannot take the money it answers {@link PaymentNotApplied} and
   * writes nothing; it never returns quietly from a payment it did not apply.
   * A throw rolls the confirmation back.
   */
  onConfirmed(
    tx: Prisma.TransactionClient,
    id: string,
    payment: ConfirmedPayment,
  ): Promise<void | PaymentNotApplied>;
  /** It did not: failed, cancelled by the payer, or refused by an operator. Same transaction. */
  onClosed(tx: Prisma.TransactionClient, id: string, outcome: ClosedPayment): Promise<void>;
  /**
   * Where a browser returning from a gateway is sent. Null: the instance's
   * default page. `pending`: the gateway has not answered yet (#338).
   */
  returnUrl?(
    id: string,
    status: "paid" | "failed" | "cancelled" | "pending",
  ): Promise<string | null>;
  /**
   * The organisation the record belongs to, whatever state it is in (#242,
   * #222). It is written on every payment for the record, and decides whose
   * operators read and settle it, whose storefront the payer returns to.
   * Null: the instance's. Required, so that a kind cannot forget to say it.
   */
  organizationOf(id: string): Promise<string | null>;

  /**
   * The gateway took the attempt and named it. For a record that keeps the
   * gateway's reference beside itself (an order does, for its refund).
   */
  onStarted?(id: string, attempt: StartedPayment): Promise<void>;
  /**
   * What a confirmation sets off that cannot run inside a transaction: a
   * workflow with transactions of its own, a message to a person. Called
   * once, after the commit, by the caller that moved the status. If it
   * THROWS, the attempt is marked `payments.follow_up_failed`, the operators
   * are told, and it is called again, with `context.redelivered`, by the next
   * delivery of the same confirmation (review P6); so it looks at the record
   * and does what is still owed, or nothing. A process that dies between the
   * commit and this call leaves it uncalled and unmarked, so a kind keeps
   * here only what it can afford to repair by hand; what must not be lost
   * goes in
   * `onConfirmed`. Not called where `onConfirmed` answered that it did not
   * apply the payment. It may answer {@link PaymentNotApplied} itself, where
   * what it drives finds the record paid or past paying.
   */
  afterConfirmed?(
    id: string,
    payment: ConfirmedPayment,
    context: SettlementContext,
  ): Promise<void | PaymentNotApplied>;
  /** The same, for a payment that ended without money. */
  afterClosed?(id: string, outcome: ClosedPayment, context: SettlementContext): Promise<void>;
  /**
   * A gateway refused one try and the attempt is STILL OPEN: the payer may
   * pay again under the same reference, and a later confirmation settles it
   * (review P1). For a record that keeps a history of what happened to it.
   * Outside any transaction, and it closes nothing: `onClosed` is not called.
   */
  onDeclined?(id: string, decline: DeclinedTry, context: SettlementContext): Promise<void>;
  /**
   * True where the kind tells the payer itself that the money arrived (an
   * order's confirmation, a wallet's credit notice), so payments do not say it
   * a second time. A refused receipt is always told by payments.
   */
  readonly tellsPayerOfConfirmation?: boolean;
  /**
   * The operator's desk, for a kind whose records are guarded by a permission
   * of its own. Without it a payment of this kind is confirmed and refused by
   * a holder of `payments:review`, anywhere in the instance.
   */
  readonly review?: {
    /** The permission that confirms or refuses a payment of this kind, in place of `payments:review`. */
    readonly permission: string;
    /** The permission that lists the queue for this kind's operators. Default: `permission`. */
    readonly listPermission?: string;
    /** Whether the record is one this reach covers (#1110). */
    inReach(id: string | null, access: OrgReach): Promise<boolean>;
    /**
     * Throws where the confirmation would be refused to this operator, and is
     * asked before any money is written (#987).
     */
    assertMayConfirm?(id: string | null, actor: PaymentActor): Promise<void>;
  };
}

const KEY = /^[a-z][a-z0-9_]*$/;

const REQUIRED = ["describe", "mayPay", "organizationOf", "onConfirmed", "onClosed"] as const;
const OPTIONAL = ["returnUrl", "onStarted", "afterConfirmed", "afterClosed", "onDeclined"] as const;

function isPayableKind(candidate: unknown): boolean {
  const kind = candidate as Partial<PayableKind> | null;
  if (typeof kind !== "object" || kind === null) return false;
  if (REQUIRED.some((method) => typeof kind[method] !== "function")) return false;
  if (OPTIONAL.some((m) => kind[m] !== undefined && typeof kind[m] !== "function")) return false;
  if (kind.review === undefined) return true;
  return (
    typeof kind.review === "object" &&
    kind.review !== null &&
    typeof kind.review.permission === "string" &&
    (kind.review.listPermission === undefined || typeof kind.review.listPermission === "string") &&
    typeof kind.review.inReach === "function" &&
    (kind.review.assertMayConfirm === undefined ||
      typeof kind.review.assertMayConfirm === "function")
  );
}

/** `PaymentTransaction.relatedType` of a wallet top-up: the kind this module declares itself. */
export const WALLET_DEPOSIT_KIND = "wallet_deposit";

export const PAYABLE_KINDS = defineStrategySlot<PayableKind>({
  // Three segments, as every strategy slot's id is: `payments.payable` names
  // the subject, and what a module contributes to it is a kind.
  id: "payments.payable.kind",
  since: "2.0.0",
  contractTest: "test/contract/payable-kinds.test.ts",
  description:
    "What a payment can be for. A kind reads what is owed from its module's record, says who may pay, and is told when the money arrived or did not, in the same database transaction as the payment's status. A transaction names its kind in `relatedType`. Payments declare `wallet_deposit`; the shop declares `order`.",
  defaultKey: WALLET_DEPOSIT_KIND,
  implements: isPayableKind,
});

/** A payable kind, for a module's `strategies`. */
export function definePayableKind(kind: PayableKind): Strategy<PayableKind> {
  if (typeof kind?.key !== "string" || !KEY.test(kind.key)) {
    throw new Error(
      `Payable kind "${String(kind?.key)}": its key must be lower snake_case, <unit>_<record>.`,
    );
  }
  return defineStrategy(PAYABLE_KINDS, {
    key: kind.key,
    label: kind.label,
    implementation: Object.freeze({ ...kind }),
  });
}
