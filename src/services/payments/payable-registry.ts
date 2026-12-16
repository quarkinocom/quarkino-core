import {
  PAYABLE_KINDS,
  WALLET_DEPOSIT_KIND,
  type PayableKind,
} from "../../modules/payments/public/payables.js";
import { strategiesOf, strategyFor } from "../strategies/registry.js";
import { walletDepositKind } from "./wallet-deposit.payable.js";

/**
 * The payable kinds composed where this runs (M81 T81.8, D81.5): what a
 * `PaymentTransaction.relatedType` names.
 *
 * The module's own kind answers without the composition being asked, as an
 * owner's own strategy does everywhere: a script or a test with nothing
 * composed still credits a top-up. Every other kind is one an enabled module
 * declares, and a key nobody declares here is undefined, which the settlement
 * treats as a fact to flag and never as a reason to drop a payment.
 */
export function payableKind(key: string | null | undefined): PayableKind | undefined {
  if (!key) return undefined;
  return (
    strategyFor(PAYABLE_KINDS, key) ??
    (key === WALLET_DEPOSIT_KIND ? walletDepositKind.implementation : undefined)
  );
}

/** Every kind declared here, in key order. */
export function payableKinds(): readonly PayableKind[] {
  const composed = strategiesOf(PAYABLE_KINDS).map((entry) => entry.implementation);
  const kinds = composed.some((kind) => kind.key === WALLET_DEPOSIT_KIND)
    ? composed
    : [...composed, walletDepositKind.implementation];
  return [...kinds].sort((a, b) => a.key.localeCompare(b.key));
}
