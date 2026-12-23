import { randomInt } from "node:crypto";
import type { PaymentTransaction } from "../../../../generated/prisma/client.js";

/**
 * Our own attempt, as a gateway's return or start needs it (#157).
 *
 * Imported lazily, as ZarinPal's lookup is, so a provider module stays loadable
 * in a unit test that only exercises its code table: the repository pulls in
 * Prisma.
 */

async function repository() {
  return import("../../../../repositories/payments/payment-transaction.repository.js");
}

/**
 * The attempt this provider started under `providerRef`, or `null`.
 *
 * 🔒 An attempt of another provider is `null` too. References are unique across
 * the whole ledger, and a bank's short numeric order id is exactly the kind of
 * value two gateways could both have minted: a return to one gateway's route
 * must never reach an attempt the other started.
 */
export async function findGatewayAttempt(
  providerKey: string,
  providerRef: string,
): Promise<PaymentTransaction | null> {
  const row = await (await repository()).findPaymentTransactionByProviderRef(providerRef);
  return row && row.providerKey === providerKey ? row : null;
}

/**
 * Whether another attempt already holds this charge (#157). A verified charge
 * that some other attempt was confirmed by is somebody's money, and is never
 * reversed on behalf of the attempt that merely named it.
 */
export async function chargeHeldElsewhere(
  providerKey: string,
  chargeId: string,
  attemptId: string,
): Promise<boolean> {
  const holder = await (await repository()).findPaymentTransactionByCharge(providerKey, chargeId);
  return holder !== null && holder.id !== attemptId;
}

/** The attempt a start is for: `PaymentStartInput.reference` is its id. */
export async function findAttemptById(id: string): Promise<PaymentTransaction | null> {
  return (await repository()).findPaymentTransactionById(id);
}

/**
 * A numeric order id for a bank that will take nothing else (#157).
 *
 * Mellat, Sadad, Parsian and their peers want a positive integer, unique per
 * terminal, where our attempt's id is a cuid. The id is the millisecond clock
 * times a thousand plus three random digits: a safe integer (16 digits, below
 * 2^53) until the year 2255, increasing, and unique unless two starts land in
 * the same millisecond with the same three digits. Even then nothing is paid
 * twice: the gateway refuses a repeated order id, and the ledger's unique
 * reference refuses to attach it to a second attempt.
 */
export function mintOrderId(now: number = Date.now()): number {
  return now * 1000 + randomInt(1000);
}

/** Keep the fields a re-check needs from a return that named a waiting attempt (#174). */
export async function keepReturnFields(
  id: string,
  fields: Readonly<Record<string, string>>,
): Promise<void> {
  await (await repository()).keepReturnFields(id, fields);
}
