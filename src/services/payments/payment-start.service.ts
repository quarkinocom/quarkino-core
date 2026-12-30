import type { PaymentMethod, PaymentTransaction } from "../../generated/prisma/client.js";
import { findPaymentMethodByKey } from "../../repositories/payments/payment-method.repository.js";
import {
  attachProviderRef,
  createPaymentTransaction,
  findPaymentTransactionById,
} from "../../repositories/payments/payment-transaction.repository.js";
import type { PayActor, Payable, PayableKind } from "../../modules/payments/public/payables.js";
import {
  AppError,
  ConflictError,
  GoneError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { logger } from "../../lib/logger.js";
import { payableKind } from "./payable-registry.js";
import { allowedReturnUrl } from "../settings/storefront-url.js";
import { organizationById } from "../settings/setting-resolution.js";
import { resolveDefaultPaymentProvider } from "./payment-provider.service.js";
import { getPaymentProvider } from "./providers/registry.js";
import { REFUSED_START_SOURCE, settle } from "./payment-settlement.service.js";
import type { PaymentProvider, PaymentStartResult } from "./providers/types.js";

/**
 * Starting a payment for any module's record (M81 T81.8, D81.5).
 *
 * One function behind `POST /me/payments`, the shop's checkout and a wallet
 * top-up: it asks the payable kind what is owed and whether this caller may
 * pay, records one attempt for exactly that amount, asks the provider to begin
 * it, and answers how the payer finishes. The amount never comes from the
 * caller: it is what the record owes when the attempt is written, and it is
 * what every later confirmation is compared with (D81.6).
 */

/** How the payer finishes, by the four shapes a provider can start a payment in. */
export type PaymentNextStep =
  | { kind: "redirect"; redirectUrl: string }
  | { kind: "client_secret"; clientSecret: string; publishableKey: string }
  | { kind: "offline"; instructions: string | null }
  /** Another party will report it (a messenger's invoice): see `confirmByRelay`. */
  | { kind: "relay"; reference: string };

export interface PaymentSession {
  readonly transactionId: string;
  readonly trackingCode: string;
  readonly status: PaymentTransaction["status"];
  readonly amountMinor: number;
  readonly currencyCode: string;
  readonly method: { key: string; label: string };
  readonly next: PaymentNextStep;
}

export interface StartPaymentInput {
  readonly payable: { kind: string; id: string };
  /**
   * The payment method the payer chose. Null for a caller that offers no
   * choice (the checkout's card payment, a top-up of a free amount): the
   * instance's default provider takes it.
   */
  readonly methodKey: string | null;
  readonly actor: PayActor;
  /**
   * One attempt per key: a repeat while the attempt is open answers the same
   * attempt, and a key whose attempt has ended is refused. The caller makes it
   * unique to the payer and the record. Absent: every call is a new attempt.
   */
  readonly idempotencyKey?: string | null;
  /**
   * The calling module has already decided that this actor may pay (a payment
   * link's bearer, whom no kind could recognise), so `mayPay` is not asked.
   * Never set from a request.
   */
  readonly authorised?: boolean;
  /**
   * Where the payer's browser goes after the gateway (#281): a page of the
   * client's, on an origin the payable's organisation allows (its
   * `storefront_url`, or one in `storefront_return_origins`). Another origin is
   * refused, 422 `payments.return_url_not_allowed`. Absent: the kind's page,
   * or the storefront's result page.
   */
  readonly returnUrl?: string | null;
  /** What the caller needs the gateway told beside the amount. */
  readonly gateway?: {
    /** Passed to the gateway so a retried start never charges twice. Default: the attempt's own key. */
    readonly idempotencyKey?: string;
    /** Ask the gateway to keep the instrument usable off-session (#891). */
    readonly storeMandate?: boolean;
  };
}

const notFound = () => new NotFoundError({ messageKey: "payments.payable_not_found" });

/**
 * The kind and what its record owes, for a caller who may pay it. One 404 for
 * an unknown kind, an unknown record, somebody else's record and one that owes
 * nothing: which of them it was is not the caller's to learn.
 */
async function payableFor(
  input: Pick<StartPaymentInput, "payable" | "actor" | "authorised">,
): Promise<{ kind: PayableKind; payable: Payable }> {
  const kind = payableKind(input.payable.kind);
  if (!kind) throw notFound();
  if (!input.authorised && !(await kind.mayPay(input.payable.id, input.actor))) throw notFound();
  const payable = await kind.describe(input.payable.id);
  if (!payable || !Number.isSafeInteger(payable.amountMinor) || payable.amountMinor <= 0) {
    throw notFound();
  }
  if (payable.expiresAt && payable.expiresAt.getTime() < Date.now()) {
    throw new GoneError({ messageKey: "payments.payable_expired" });
  }
  return { kind, payable };
}

const unavailable = () =>
  new ValidationError(
    { methodKey: "payments.method_unavailable" },
    { messageKey: "payments.method_unavailable" },
  );

/**
 * The provider that takes it, and the method that names it. 🔒 Whether it can
 * take the currency is asked BEFORE the attempt row is written, let alone
 * before the gateway is called (T62.4 AC 8).
 */
async function providerFor(
  methodKey: string | null,
  currencyCode: string,
): Promise<{ provider: PaymentProvider; method: PaymentMethod | null }> {
  let provider: PaymentProvider;
  let method: PaymentMethod | null = null;
  if (methodKey === null) {
    provider = await resolveDefaultPaymentProvider();
  } else {
    method = await findPaymentMethodByKey(methodKey.trim());
    if (!method || !method.enabled || method.deletedAt) throw unavailable();
    const registered = getPaymentProvider(method.providerKey);
    if (!registered) throw unavailable();
    provider = registered;
  }
  const listed = !method || method.currencyCodes.length === 0;
  if (
    (!listed && !method?.currencyCodes.includes(currencyCode)) ||
    provider.supportsCurrency?.(currencyCode) === false
  ) {
    throw new ValidationError(
      { methodKey: "payments.currency_not_supported" },
      { messageKey: "payments.currency_not_supported", params: { currency: currencyCode } },
    );
  }
  return { provider, method };
}

function nextStep(
  started: PaymentStartResult,
  provider: PaymentProvider,
  method: PaymentMethod | null,
): PaymentNextStep {
  switch (started.kind) {
    case "redirect":
      return { kind: "redirect", redirectUrl: started.redirectUrl ?? "" };
    case "client_secret":
      return {
        kind: "client_secret",
        clientSecret: started.clientSecret ?? "",
        publishableKey: provider.publicConfig?.().publishableKey ?? "",
      };
    case "relay":
      return { kind: "relay", reference: started.providerRef };
    default:
      // How to pay: the method's description is where an operator writes the
      // bank details the payer is shown.
      return { kind: "offline", instructions: method?.description ?? null };
  }
}

/** The name a payer chose the method by, or the provider's where they chose none. */
export function methodLabel(method: PaymentMethod | null, provider: PaymentProvider | undefined) {
  return method ? (method.displayTitle ?? method.title) : (provider?.label ?? "");
}

/**
 * Whether the gateway, or the instance's setup before it, REFUSED to begin the
 * payment: a 400 of the gateways' own. No answer is a 502, and is not this: a
 * payment may exist there.
 */
export const isRefusedStart = (error: unknown): error is AppError =>
  error instanceof AppError &&
  error.statusCode === 400 &&
  (error.messageKey ?? "").startsWith("payment_gateway.");

/**
 * Nothing is held for a refused start, so its attempt is closed, and what it
 * was opened for alone (a deposit) with it. An attempt that has a reference was
 * begun by an earlier call under the same key: the refusal is not its end.
 */
async function closeRefused(transactionId: string, error: AppError): Promise<void> {
  try {
    const current = await findPaymentTransactionById(transactionId);
    if (!current || current.providerRef) return;
    await settle(transactionId, "FAILED", {
      source: `${REFUSED_START_SOURCE}${current.providerKey}`,
    });
  } catch (fault) {
    // The caller is answered what the gateway said, whatever became of the row.
    logger.error(
      { err: fault, transactionId, key: error.messageKey },
      "payment start: a refused attempt could not be closed",
    );
  }
}

export async function startPayment(input: StartPaymentInput): Promise<PaymentSession> {
  const { kind, payable } = await payableFor(input);
  const returnUrl = input.returnUrl
    ? await allowedReturnUrl(input.returnUrl, organizationById(payable.organizationId))
    : null;
  if (input.returnUrl && !returnUrl) {
    throw new ValidationError(
      { returnUrl: "payments.return_url_not_allowed" },
      { messageKey: "payments.return_url_not_allowed" },
    );
  }
  const { provider, method } = await providerFor(input.methodKey, payable.currencyCode);

  const transaction = await createPaymentTransaction({
    providerKey: provider.key,
    direction: "IN",
    amountMinor: payable.amountMinor,
    currencyCode: payable.currencyCode,
    relatedType: kind.key,
    relatedId: input.payable.id,
    organizationId: await kind.organizationOf(input.payable.id),
    // Whose record it is; a guest's has no account, and the actor's is then
    // nobody's either.
    userId: payable.userId ?? input.actor.userId,
    methodKey: method?.key ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
    returnUrl,
  });

  // The key may name an attempt that already exists, and `createPaymentTransaction`
  // hands that one back. It is answered again only while it is still open, for
  // the same record: a confirmed one is paid, and an ended one is not started
  // a second time under the key that ended it.
  if (transaction.relatedType !== kind.key || transaction.relatedId !== input.payable.id) {
    throw new ConflictError({ messageKey: "payments.attempt_closed" });
  }
  if (transaction.status === "CONFIRMED") {
    throw new ConflictError({ messageKey: "payments.already_paid" });
  }
  if (transaction.status === "FAILED" || transaction.status === "CANCELLED") {
    throw new ConflictError({ messageKey: "payments.attempt_closed" });
  }

  const request = {
    // The attempt's amount, which is the record's unless the attempt is an
    // earlier one answered again: what the gateway is asked for is what the
    // confirmation will be compared with.
    amountMinor: transaction.amountMinor,
    currencyCode: transaction.currencyCode,
    reference: transaction.id,
    ...(payable.metadata ? { metadata: { ...payable.metadata } } : {}),
    idempotencyKey: input.gateway?.idempotencyKey ?? input.idempotencyKey ?? transaction.id,
    ...(input.gateway?.storeMandate ? { storeMandate: true } : {}),
  };
  let started: PaymentStartResult;
  try {
    started = await provider.startPayment(request);
  } catch (error) {
    if (isRefusedStart(error)) await closeRefused(transaction.id, error);
    throw error;
  }

  const withRef =
    transaction.providerRef === started.providerRef
      ? transaction
      : await attachProviderRef(
          transaction.id,
          started.providerRef,
          transaction.methodKey ? undefined : started.methodKey,
        );
  await kind.onStarted?.(input.payable.id, {
    transactionId: withRef.id,
    providerKey: provider.key,
    providerRef: started.providerRef,
    methodKey: method?.key ?? provider.key,
    // A payment link's bearer is whoever holds the link, not the account.
    payerUserId: input.authorised ? null : (input.actor.userId ?? null),
  });

  return {
    transactionId: withRef.id,
    trackingCode: withRef.trackingCode ?? "",
    status: withRef.status,
    amountMinor: withRef.amountMinor,
    currencyCode: withRef.currencyCode,
    method: { key: method?.key ?? provider.key, label: methodLabel(method, provider) },
    next: nextStep(started, provider, method),
  };
}
