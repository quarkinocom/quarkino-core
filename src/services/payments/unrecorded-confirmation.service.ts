import {
  attachProviderRef,
  createPaymentTransaction,
  findPaymentTransactionByProviderRef,
} from "../../repositories/payments/payment-transaction.repository.js";
import { payableKind } from "./payable-registry.js";
import { settle } from "./payment-settlement.service.js";

/**
 * A gateway's confirmation that names no attempt in the ledger, and is not
 * for what its record owes (M81 T81.8, D81.6).
 *
 * The module that owns the record found it by the gateway's reference and
 * compared what the gateway received with what the record owes. They differ,
 * so nothing may settle. To keep it for an operator "like any other mismatch"
 * there has to be an attempt to mark: one is recorded here, open, for what the
 * record owes, under the gateway's reference, and the gateway's word is then
 * put to the one `settle`, which refuses it, marks the attempt
 * (`payments.amount_mismatch`) and tells ops once.
 *
 * From then on the attempt IS in the ledger: a second delivery of the same
 * event is refused there without a second alert, and a later confirmation for
 * the right amount settles it and tells the record's kind, as every other.
 */
export interface UnrecordedConfirmation {
  readonly providerKey: string;
  /** The gateway's id for the payment: the attempt is recorded under it. */
  readonly providerRef: string;
  readonly payable: { kind: string; id: string };
  /** What the record owes, as its module read it. */
  readonly owed: { amountMinor: number; currencyCode: string; userId: string | null };
  /** What the gateway says it received; null where it said nothing. */
  readonly reported: { amountMinor: number | null; currencyCode: string | null };
  readonly source: string;
}

export async function refuseUnrecordedConfirmation(
  input: UnrecordedConfirmation,
): Promise<{ transactionId: string; mismatch: boolean }> {
  const existing = await findPaymentTransactionByProviderRef(input.providerRef);
  const attempt =
    existing ??
    (await attachProviderRef(
      (
        await createPaymentTransaction({
          providerKey: input.providerKey,
          amountMinor: input.owed.amountMinor,
          currencyCode: input.owed.currencyCode,
          relatedType: input.payable.kind,
          relatedId: input.payable.id,
          organizationId:
            (await payableKind(input.payable.kind)?.organizationOf(input.payable.id)) ?? null,
          userId: input.owed.userId,
          // One attempt per gateway payment, however often it is delivered.
          idempotencyKey: `unrecorded:${input.providerKey}:${input.providerRef}`,
        })
      ).id,
      input.providerRef,
    ));
  const { mismatch } = await settle(attempt.id, "CONFIRMED", {
    by: { kind: "gateway" },
    amountMinor: input.reported.amountMinor,
    currencyCode: input.reported.currencyCode,
    source: input.source,
  });
  return { transactionId: attempt.id, mismatch };
}
