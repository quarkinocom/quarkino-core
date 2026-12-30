import { createHmac, timingSafeEqual } from "node:crypto";
import { StripeError } from "./error.js";

/**
 * A thin, dependency-free Stripe client (direct REST calls). Card data NEVER
 * touches our server — we only create/inspect PaymentIntents and hold the
 * intent id + status. Kept in one module so tests mock exactly this surface.
 */

const STRIPE_API = "https://api.stripe.com/v1";

function secretKey(): string {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) {
    // As Stripe answers a key it does not know: the instance's to put right.
    throw new StripeError("Stripe is not configured (STRIPE_SECRET_KEY is unset).", 401);
  }
  return key;
}

export function getPublishableKey(): string {
  const key = process.env.STRIPE_PUBLISHABLE_KEY?.trim();
  if (!key)
    throw new StripeError("Stripe is not configured (STRIPE_PUBLISHABLE_KEY is unset).", 401);
  return key;
}

/** POST/GET the Stripe API with form-encoded params + Bearer auth. */
async function stripeRequest(
  method: "GET" | "POST",
  path: string,
  params?: Record<string, string>,
  idempotencyKey?: string,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${secretKey()}`,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  let res: Response;
  let json: Record<string, unknown>;
  try {
    res = await fetch(`${STRIPE_API}${path}`, {
      method,
      headers,
      body: params ? new URLSearchParams(params).toString() : undefined,
    });
    json = (await res.json()) as Record<string, unknown>;
  } catch (cause) {
    throw new StripeError("Stripe gave no answer that can be read.", null, null, { cause });
  }
  if (!res.ok) {
    const refusal = json.error as { message?: string; code?: string } | undefined;
    throw new StripeError(
      refusal?.message ?? `Stripe error (${res.status})`,
      res.status,
      refusal?.code ?? null,
    );
  }
  return json;
}

export interface StripePaymentIntent {
  id: string;
  clientSecret: string;
  status: string;
}

export interface CreatePaymentIntentInput {
  /**
   * The amount in the currency's own MINOR units — which is exactly what
   * Stripe's `amount` field expects, for every currency. A ¥1,920 order sends
   * `1920`, not `192000`: JPY has no minor unit, so its minor unit IS the yen.
   * That equivalence is why no conversion happens here (M29 T29.14 AC4).
   */
  amountCents: number;
  currency: string;
  /** What the payment is for; sent as `metadata[orderId]` when present. */
  orderId?: string;
  /** Extra gateway metadata (e.g. `{ depositId }`) — a payment's way home. */
  metadata?: Record<string, string>;
  idempotencyKey?: string;
  /** `inclusive` | `exclusive` | `none`, from the order's frozen rules. */
  taxBehavior?: string;
  /** The tax total in minor units, for reconciliation against our books. */
  taxAmountMinor?: number;
  /** A short human-readable component summary, e.g. `vat 22%`. */
  taxSummary?: string;
  /**
   * Ask Stripe to keep the instrument usable when nobody is present (#891).
   *
   * 🔴 This has to be decided HERE, when the intent is created, and not after
   * the payment: `setup_future_usage` is what makes Stripe record the
   * customer's agreement to be charged off-session, and it is the thing
   * `chargeOffSession`'s exemption is claimed under. Taking the payment method
   * off a completed intent that never carried it stores a token that answers
   * `authentication_required` on every renewal — a stored card that looks
   * right on the account screen and can never be charged.
   */
  setupFutureUsage?: "off_session";
}

export async function createPaymentIntent(
  input: CreatePaymentIntentInput,
): Promise<StripePaymentIntent> {
  const json = await stripeRequest(
    "POST",
    "/payment_intents",
    {
      amount: String(input.amountCents),
      currency: input.currency.toLowerCase(),
      "automatic_payment_methods[enabled]": "true",
      "payment_method_options[card][request_three_d_secure]": "automatic",
      ...(input.orderId ? { "metadata[orderId]": input.orderId } : {}),
      ...Object.fromEntries(
        Object.entries(input.metadata ?? {}).map(([k, v]) => [`metadata[${k}]`, v]),
      ),
      // The tax facts travel as metadata so a Stripe-side reconciliation shows
      // the same split our invoice does (M29 T29.14). They are metadata rather
      // than Stripe Tax fields because WE computed the tax, not Stripe.
      ...(input.taxBehavior ? { "metadata[taxBehavior]": input.taxBehavior } : {}),
      ...(input.taxAmountMinor !== undefined
        ? { "metadata[taxAmountMinor]": String(input.taxAmountMinor) }
        : {}),
      ...(input.taxSummary ? { "metadata[taxSummary]": input.taxSummary } : {}),
      ...(input.setupFutureUsage ? { setup_future_usage: input.setupFutureUsage } : {}),
    },
    input.idempotencyKey,
  );
  return {
    id: String(json.id),
    clientSecret: String(json.client_secret),
    status: String(json.status),
  };
}

/**
 * The stored payment method a completed intent used, and how Stripe describes
 * it (M48 T48.4a).
 *
 * Read back from the intent rather than sent by the browser, which is the whole
 * point: the card was entered on Stripe's side, the token is Stripe's, and the
 * brand and last four are whatever Stripe says they are. Nothing here composes
 * a description of a card, because nothing here has seen one.
 */
export async function retrievePaymentMethodFromIntent(paymentIntentId: string): Promise<{
  id: string;
  brand?: string;
  last4?: string;
  status: string;
  /**
   * What the intent was created with (#891) — `null` when it was an ordinary
   * one-off payment. The caller refuses to store a mandate without it: the
   * token would be real and unchargeable.
   */
  setupFutureUsage: string | null;
}> {
  const json = await stripeRequest("GET", `/payment_intents/${paymentIntentId}`);
  const paymentMethod = json.payment_method;
  if (typeof paymentMethod !== "string" || paymentMethod.length === 0) {
    throw new Error("payment intent has no stored payment method to take a mandate from");
  }
  const pm = await stripeRequest("GET", `/payment_methods/${paymentMethod}`);
  const card = (pm.card ?? {}) as Record<string, unknown>;
  return {
    id: String(pm.id),
    ...(typeof card.brand === "string" ? { brand: card.brand } : {}),
    ...(typeof card.last4 === "string" ? { last4: card.last4 } : {}),
    status: String(json.status),
    setupFutureUsage: typeof json.setup_future_usage === "string" ? json.setup_future_usage : null,
  };
}

/**
 * Begin a customer-present flow whose only purpose is to STORE a card (#891).
 *
 * A SetupIntent and not a PaymentIntent for zero: replacing a card must not
 * take money, and a nominal charge-and-refund is both a real fee and a line on
 * somebody's statement they have to ring about. `usage=off_session` is the same
 * agreement `setup_future_usage` records on a payment.
 */
export async function createSetupIntent(input: {
  metadata?: Record<string, string>;
  idempotencyKey?: string;
}): Promise<StripePaymentIntent> {
  const json = await stripeRequest(
    "POST",
    "/setup_intents",
    {
      usage: "off_session",
      "automatic_payment_methods[enabled]": "true",
      ...Object.fromEntries(
        Object.entries(input.metadata ?? {}).map(([k, v]) => [`metadata[${k}]`, v]),
      ),
    },
    input.idempotencyKey,
  );
  return {
    id: String(json.id),
    clientSecret: String(json.client_secret),
    status: String(json.status),
  };
}

/** The card a completed SetupIntent stored, described the way Stripe describes it. */
export async function retrievePaymentMethodFromSetupIntent(
  setupIntentId: string,
): Promise<{ id: string; brand?: string; last4?: string; status: string }> {
  const json = await stripeRequest("GET", `/setup_intents/${setupIntentId}`);
  const paymentMethod = json.payment_method;
  if (typeof paymentMethod !== "string" || paymentMethod.length === 0) {
    throw new Error("setup intent has no stored payment method to take a mandate from");
  }
  const pm = await stripeRequest("GET", `/payment_methods/${paymentMethod}`);
  const card = (pm.card ?? {}) as Record<string, unknown>;
  return {
    id: String(pm.id),
    ...(typeof card.brand === "string" ? { brand: card.brand } : {}),
    ...(typeof card.last4 === "string" ? { last4: card.last4 } : {}),
    status: String(json.status),
  };
}

/**
 * Charge a stored payment method with nobody present (M48 T48.4a).
 *
 * `off_session=true` and `confirm=true` are what tell Stripe this is a merchant-
 * initiated charge: it applies the exemption the mandate was taken under, and
 * when the bank refuses that exemption it returns
 * `authentication_required` rather than simply declining — which is the outcome
 * class T48.4a AC6 exists to keep separate from a failure.
 */
export async function chargeOffSession(input: {
  paymentMethodId: string;
  amountCents: number;
  currency: string;
  idempotencyKey: string;
  metadata?: Record<string, string>;
}): Promise<{
  id: string;
  status: string;
  clientSecret?: string;
  declineCode?: string;
  errorCode?: string;
}> {
  const json = await stripeRequest(
    "POST",
    "/payment_intents",
    {
      amount: String(input.amountCents),
      currency: input.currency.toLowerCase(),
      payment_method: input.paymentMethodId,
      off_session: "true",
      confirm: "true",
      ...Object.fromEntries(
        Object.entries(input.metadata ?? {}).map(([k, v]) => [`metadata[${k}]`, v]),
      ),
    },
    input.idempotencyKey,
  );
  const error = (json.last_payment_error ?? {}) as Record<string, unknown>;
  return {
    id: String(json.id),
    status: String(json.status),
    ...(typeof json.client_secret === "string" ? { clientSecret: json.client_secret } : {}),
    ...(typeof error.decline_code === "string" ? { declineCode: error.decline_code } : {}),
    ...(typeof error.code === "string" ? { errorCode: error.code } : {}),
  };
}

/** Detach a stored payment method, so the token stops being chargeable. */
export async function detachPaymentMethod(paymentMethodId: string): Promise<void> {
  await stripeRequest("POST", `/payment_methods/${paymentMethodId}/detach`, {});
}

/**
 * Cancels a payment intent, so its client secret can no longer pay (#9: F-106).
 * Stripe refuses an intent that has succeeded or is processing, and the refusal
 * is thrown: a payment already being taken is not withdrawn behind its back.
 */
export async function cancelPaymentIntent(id: string): Promise<void> {
  await stripeRequest("POST", `/payment_intents/${id}/cancel`, {});
}

export async function retrievePaymentIntent(id: string): Promise<StripePaymentIntent> {
  const json = await stripeRequest("GET", `/payment_intents/${id}`);
  return {
    id: String(json.id),
    clientSecret: String(json.client_secret),
    status: String(json.status),
  };
}

/**
 * Refunds a payment. With no amount the whole captured sum goes back; with one,
 * that many MINOR units do — which is how a partial refund reaches Stripe.
 *
 * Returns the REFUND's own id (`re_…`), which is not the payment intent's and is
 * what a Stripe statement lists a refund under (M68 T68.1, #677). The response
 * was already being parsed and thrown away; the id is the field a reconciliation
 * joins on and the one Stripe's own support desk recognises.
 */
export async function refundPaymentIntent(
  paymentIntentId: string,
  amountMinor?: number,
  idempotencyKey?: string,
): Promise<string> {
  const json = await stripeRequest(
    "POST",
    "/refunds",
    {
      payment_intent: paymentIntentId,
      ...(amountMinor !== undefined ? { amount: String(amountMinor) } : {}),
    },
    // Stripe answers a repeated key from its first response instead of paying
    // again (#573). The key is the refund CLAIM's, so a retry of the same claim
    // is deduped there even when our own release-and-retry cannot tell whether
    // the first call arrived.
    idempotencyKey,
  );
  // Stripe always issues one, so an absent id is a response we do not
  // understand rather than a gateway declining to name its own refund. Failing
  // here is better than recording an empty reference that looks like a fact.
  const id = json.id;
  if (typeof id !== "string" || id === "") {
    throw new Error("Stripe returned a refund with no id");
  }
  return id;
}

/**
 * Verifies a Stripe webhook signature (the `Stripe-Signature` header) against
 * the raw request body and the endpoint secret, and returns the parsed event.
 * Throws on any mismatch — the caller rejects with 400 and processes nothing.
 * (Implements Stripe's scheme: signed payload = `${t}.${rawBody}`,
 * HMAC-SHA256 with the secret, compared to the `v1=` signature.)
 */
export function constructWebhookEvent(
  rawBody: string,
  signatureHeader: string,
  secret: string,
  toleranceSeconds = 300,
): { id: string; type: string; data: { object: Record<string, unknown> } } {
  const parts = signatureHeader.split(",").reduce<Record<string, string>>((acc, part) => {
    const [k, v] = part.split("=");
    if (k && v) acc[k] = v;
    return acc;
  }, {});
  const timestamp = parts.t;
  const signature = parts.v1;
  if (!timestamp || !signature) throw new Error("Invalid Stripe signature header.");

  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSeconds) {
    throw new Error("Stripe signature timestamp outside tolerance.");
  }

  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new Error("Stripe signature mismatch.");
  }

  return JSON.parse(rawBody) as {
    id: string;
    type: string;
    data: { object: Record<string, unknown> };
  };
}
