import { defineDecoratable } from "../../../services/decoration/define.js";

/**
 * Who is settling a payment, as the module that owns what was paid for is told
 * (M81 T81.7): a gateway's callback, which is the system, or the operator who
 * confirmed or refused a receipt, with the capabilities they hold.
 *
 * Its own type so that payments names no other module's. It is the part of the
 * shop's `TransitionActor` a settlement can be, member for member, so the shop
 * passes one where it takes the other.
 */
export type PaymentActor =
  | {
      kind: "operator";
      adminUserId: string;
      capabilities: ReadonlySet<string>;
      /** Why the move is happening, as `system` carries it. */
      reason: string;
    }
  | { kind: "system"; reason: string };

/**
 * What a gateway said that no attempt in the ledger answers for.
 *
 * `paid` and `failed`: the gateway names a payment this instance recorded no
 * `PaymentTransaction` for, so there is no amount to compare and no payable
 * kind to tell. `refunded`: the gateway gave the money back itself (from its
 * dashboard, or a dispute), which is no attempt of ours either.
 */
export interface UnrecordedGatewayEvent {
  readonly providerKey: string;
  readonly kind: "paid" | "failed" | "refunded";
  /** The gateway's id for the payment the event is about. */
  readonly providerRef: string | null;
  /** What the gateway carried back of what the payment was started with. */
  readonly metadata: Readonly<Record<string, string>>;
  /**
   * What the gateway says it RECEIVED, for `paid`: whoever takes the event
   * compares it with what their record owes before anything settles (D81.6).
   * For `refunded`, what the charge has had refunded IN ALL so far, so a part
   * is told from the whole (#9: F-103). Null where the gateway said nothing,
   * and for `failed`.
   */
  readonly amountMinor: number | null;
  readonly currencyCode: string | null;
}

/**
 * Whether somebody took the event: true stops there, false leaves it to the
 * module's own answer, which is that nobody did.
 */
export type HandleUnrecordedGatewayEvent = (event: UnrecordedGatewayEvent) => Promise<boolean>;

/**
 * A gateway's event that names no attempt this ledger recorded (M81 T81.8).
 *
 * A confirmation is settled against the `PaymentTransaction` it names, and the
 * payable kind in `relatedType` is told (`payables.ts`). Two things a gateway
 * says fit neither: a payment whose attempt was never recorded (an order paid
 * before the ledger existed still carries only the gateway's reference), and a
 * refund the gateway made itself. Payments answer that nobody takes them; the
 * shop answers for its orders, which it finds by the reference they keep.
 *
 * It replaces `payments.settle.order`, which was added for 2.0.0 and never
 * released: an order is a payable kind now, and this is only what a kind
 * cannot be asked.
 */
export const PAYMENTS_UNRECORDED_GATEWAY_EVENT = defineDecoratable<HandleUnrecordedGatewayEvent>({
  id: "payments.gateway.unrecorded",
  since: "2.0.0",
  contractTest: "test/contract/payments-points.test.ts",
  description:
    "What is done with a gateway's event that names no payment attempt in the ledger: a payment whose attempt was never recorded, or a refund the gateway made itself. Payments answer that nobody takes it; commerce answers for an order it finds by the gateway's reference.",
});
