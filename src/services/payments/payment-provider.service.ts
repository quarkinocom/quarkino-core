import { resolveSettingValues } from "../settings/setting-resolution.js";
import { getPaymentProvider } from "./providers/index.js";
import type { PaymentProvider } from "./providers/types.js";
import { ServiceUnavailableError } from "../../utils/app-error.js";

/**
 * Choosing WHICH payment provider serves a payment (M29 T29.24).
 *
 * The default is a shop setting (`payments_default_provider`), so an owner can
 * point the store at PayPal or a domestic bank the day one is registered, with
 * no deploy. It falls back to Stripe — the one provider that always exists —
 * whenever the setting is unset or names a provider that is not registered, so
 * the store can never be left with no way to take money.
 */

export const DEFAULT_PAYMENT_PROVIDER = "stripe";
export const PAYMENTS_DEFAULT_PROVIDER_KEY = "payments_default_provider";

/** The configured default provider key, guaranteed to be a registered one. */
export async function resolveDefaultPaymentProviderKey(): Promise<string> {
  const rows = await resolveSettingValues([PAYMENTS_DEFAULT_PROVIDER_KEY]);
  const raw = rows.get(PAYMENTS_DEFAULT_PROVIDER_KEY);
  const configured = typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
  if (configured && getPaymentProvider(configured)) return configured;
  return DEFAULT_PAYMENT_PROVIDER;
}

/**
 * Look a provider up, or 503 — a payment can never fall back to a phantom
 * gateway.
 *
 * Every caller passes a key the SERVER holds — an order's stored provider, a
 * claim's, the configured default — never one the request named, so a missing
 * provider is the instance's fault (#1098): the `stored` side of
 * `api-contract-standards.md` §1. It answered 400, telling a customer they had
 * made a mistake at a payment step where they had typed nothing.
 */
export function requirePaymentProvider(key: string): PaymentProvider {
  const provider = getPaymentProvider(key);
  if (!provider) throw new ServiceUnavailableError({ messageKey: "payment.provider_unknown" });
  return provider;
}

/**
 * Can the gateway that took this payment give it back? (#736)
 *
 * One read, the shape `providerSupportsMandates` already gives the membership
 * surface: a caller asks before it offers the action, rather than offering it
 * and letting the operator discover the answer from a failure.
 *
 * ## The three answers that are all `false`, and why they collapse here
 *
 * - **no provider key** — the order was never settled at a gateway (store
 *   credit covered it, or it is unpaid). There is nothing to reverse.
 * - **an unregistered key** — the shop was reconfigured after the payment. The
 *   refund is unreachable until somebody registers that gateway again.
 * - **a provider declaring `supportsRefund: false`** — ZarinPal today.
 *
 * All three mean the same thing to the caller: *do not offer this*. They are
 * different facts and the one who needs them apart is whoever is fixing the
 * shop, not whoever is looking at an order — and the refusal an attempt
 * produces names its own reason, which is where that distinction belongs.
 *
 * 🔒 It is not the enforcement: `refund` still throws. An order's refund skips
 * the charges it is false for, and leaves them to a person (#79).
 */
export function providerSupportsRefund(providerKey: string | null | undefined): boolean {
  if (!providerKey) return false;
  const provider = getPaymentProvider(providerKey);
  return provider ? providerRefunds(provider) : false;
}

/**
 * Whether a gateway sends money back when asked. Absent means YES: `refund` is
 * mandatory on the port, so every provider written before the flag can do it.
 */
export const providerRefunds = (provider: Pick<PaymentProvider, "supportsRefund">): boolean =>
  provider.supportsRefund !== false;

/** The default provider instance, resolved + validated. */
export async function resolveDefaultPaymentProvider(): Promise<PaymentProvider> {
  return requirePaymentProvider(await resolveDefaultPaymentProviderKey());
}
