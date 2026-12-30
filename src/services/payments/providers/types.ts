import type { PaymentTransaction } from "../../../generated/prisma/client.js";

/**
 * The payment-provider port (M29 T29.24) — modelled on Quark's `Gateway`
 * contract, and the twin of the shipping-carrier provider port (T29.23).
 *
 * A provider is the ONLY thing that talks to a real payment gateway. Everything
 * above it — checkout, refunds, wallet top-ups — asks the registry for a
 * provider by key and speaks this interface, so adding PayPal, a domestic bank,
 * or an offline bank-transfer path is a new provider + one `register` call, with
 * nothing in the order flow, the effects, or the admin surface aware of which
 * gateway actually moved the money.
 */

/** IN = money coming to us (a purchase, a wallet top-up); OUT = a payout. */
export type PaymentDirection = "IN" | "OUT";

export interface PaymentStartInput {
  /** The amount in the currency's own minor units. */
  amountMinor: number;
  currencyCode: string;
  /** Our own reference for this attempt (the PaymentTransaction id). */
  reference: string;
  /**
   * What this payment is FOR, travelling to the gateway as metadata so a
   * verification (a webhook, a callback) can find its way back — e.g.
   * `{ orderId }` or `{ depositId }`. Quark's polymorphic `related_models`.
   */
  metadata?: Record<string, string>;
  /** Passed to the gateway so a retried start never charges twice. */
  idempotencyKey?: string;
  /** A short human-readable description shown on some gateways' pages. */
  description?: string;
  /**
   * Ask the gateway to keep the instrument usable off-session (#891).
   *
   * 🔴 Set when the payment STARTS, never afterwards. The customer's agreement
   * to be charged again is recorded by the gateway on the authorisation itself,
   * and it is what the later off-session charge's exemption is claimed under —
   * so a mandate taken from a payment that did not carry this is a token that
   * exists and can never be charged. A provider that cannot express it ignores
   * it, and `authoriseMandate` then answers that there was no mandate to take.
   */
  storeMandate?: boolean;
}

export interface PaymentStartResult {
  /**
   * How the customer completes the payment:
   *   - `client_secret` — a browser SDK finishes it (Stripe);
   *   - `redirect` — send the browser to `redirectUrl` (most bank gateways);
   *   - `none` — nothing to do (an offline path awaiting a receipt);
   *   - `relay` — another party collects it and a module is told (a
   *     messenger's in-chat invoice). `providerRef` is the reference that
   *     party will name, and the module reports it with
   *     `paymentsApi.confirmByRelay` (M81 T81.8).
   */
  kind: "client_secret" | "redirect" | "none" | "relay";
  clientSecret?: string;
  redirectUrl?: string;
  /** The gateway's own id for this payment (Stripe PaymentIntent id, bank token). */
  providerRef: string;
  /** The gateway's raw status string, for the record. */
  status: string;
  /**
   * The payment method whose terminal took it, where the provider chose one
   * itself (#338): kept on an attempt that named none, so it is verified with
   * the same terminal whatever is switched off meanwhile.
   */
  methodKey?: string;
}

export interface PaymentRefundInput {
  providerRef: string;
  /** Omitted ⇒ the whole captured amount; else that many minor units. */
  amountMinor?: number;
  currencyCode: string;
  /**
   * Passed to the gateway so a retried refund never pays twice (#573).
   *
   * Derived from the CLAIM the refund was reserved under, not minted per
   * attempt — see `order/refund-claim.ts`. A per-attempt key would be a
   * different key on every retry and would dedupe nothing.
   */
  idempotencyKey?: string;
}

/**
 * What the gateway called the refund it just made (M68 T68.1, #677).
 *
 * A UNION rather than an optional field, and that is the whole design. An
 * optional `ref?: string` would let a provider that simply forgot to report one
 * look identical to a gateway that genuinely issues none — and the second is a
 * real case, because the offline provider has no gateway behind it at all. With
 * a union the compiler refuses a provider that returns neither branch, so
 * "there is no reference" has to be SAID rather than left as an absence
 * (#677 AC1, AC3).
 *
 * Modelled on {@link MandateChargeOutcome} in this file, for the same reason it
 * is not a boolean: what happened is classified, never inferred from what is
 * missing.
 */
export type RefundReference =
  | { kind: "gateway"; ref: string }
  | {
      kind: "none";
      /** Why this gateway issues none. Recorded, not discarded — an operator
       *  reading an attempt with no reference is owed the reason. */
      reason: string;
    };

/**
 * A customer coming back from a redirect gateway (M62b T62.4, #2).
 *
 * ## The gap this closes, and why it is a PORT capability
 *
 * The port already anticipated redirect gateways — `PaymentStartResult.kind`
 * has said `"redirect"` since M29, _"most bank gateways"_ — but only half the
 * flow existed. The one inbound route was `POST /webhooks/payment/:providerKey`,
 * which is a PUSH: the gateway posts a signed body and we believe the
 * signature. A redirect gateway does the opposite. The customer's BROWSER comes
 * back carrying unsigned query parameters, and the server then makes its own
 * call to ask what really happened.
 *
 * That is not a ZarinPal peculiarity — it is how PayPal, IDPay, Sadad, Saman
 * and every other redirect integration works — so it belongs here rather than
 * inside one provider. The webhook route could not serve it: it requires a
 * signature that does not exist, and it settles from the payload, which is the
 * one thing a return must never do.
 *
 * 🔒 **The query is attacker-controlled.** Anyone holding an order id can
 * request the return URL with whatever parameters they like, so nothing here
 * may be believed. A provider's `completeReturn` exists to go and ASK, and the
 * outcome it returns is the gateway's answer, never the browser's claim.
 */
export interface PaymentReturnInput {
  /** Exactly what the browser carried back. Untrusted, by construction. */
  query: Readonly<Record<string, string>>;
}

/**
 * What the gateway said when we asked — classified, never a boolean.
 *
 * The same reasoning as {@link MandateChargeOutcome}: the caller behaves
 * differently for each, and collapsing them would settle a payment that failed
 * or fail one the customer merely abandoned. `unattributable` is separate from
 * `failed` on purpose — it means we could not even work out WHICH attempt the
 * caller meant, which is what a forged or truncated return looks like, and it
 * must not be recorded against anybody's order.
 */
export type PaymentReturnOutcome =
  | {
      kind: "confirmed";
      providerRef: string;
      bankRef?: string;
      status: string;
      /**
       * What the gateway says was paid, in the currency's minor units, and in
       * which currency (M81 T81.8, D81.6). Required: the settlement compares
       * them with the attempt and refuses a difference, and a provider that
       * could leave them out would be a confirmation nobody compared.
       *
       * A gateway whose verification is itself given the amount and refuses
       * another (ZarinPal's `verify`) reports the amount it was verified with.
       */
      amountMinor: number;
      currencyCode: string;
      /**
       * The gateway's own id of the charge that paid, where it names one apart
       * from the attempt's reference: a bank's sale reference, an
       * intermediary's tracking number. Settled as `providerChargeId`, which is
       * unique per provider, so one charge confirms one attempt and a return
       * naming somebody else's paid charge confirms nothing (review P3).
       */
      chargeId?: string;
    }
  | {
      kind: "failed";
      providerRef?: string;
      reason: string;
      status?: string;
      /** With `amount_mismatch`: what the gateway took, in the attempt's minor units, where it says. */
      reportedMinor?: number;
      /** With `amount_mismatch`: the money was to be given back and the gateway did not do it. */
      reversalFailed?: true;
    }
  | { kind: "cancelled"; providerRef?: string; status?: string }
  /**
   * Nobody knows yet: the gateway did not answer, or only the browser says the
   * payment was not made and the gateway could not be asked (#338). The
   * attempt is left as it is. `says` is what the browser carried, which its
   * own page is told and nothing else is.
   */
  | { kind: "pending"; providerRef: string; says?: "cancelled" | "failed" }
  | { kind: "unattributable"; reason: string };

/** Where a payer's browser POSTs, and what (#157). */
export interface PaymentRedirectForm {
  /** The gateway's payment page. A compiled-in address, never a setting. */
  action: string;
  fields: Readonly<Record<string, string>>;
}

/** Non-secret front-end config a provider needs the browser to have (a key). */
export interface PaymentPublicConfig {
  provider: string;
  publishableKey?: string;
}

/**
 * A stored authorisation to charge somebody who is not present (M48 T48.4a).
 *
 * ## What this is NOT
 *
 * It is not a card. The standing client rule is that card data never touches
 * this system, and a mandate does not soften it: what we hold is the
 * PROVIDER'S OWN TOKEN and a display hint the provider gave us. No PAN, no
 * expiry, no security code, ever — asserted by a test over the model's columns
 * rather than by review, so it keeps holding when somebody later adds a field
 * "just for the receipt".
 *
 * ## Why it is a capability rather than an assumption
 *
 * Not every gateway can do this, and the offline provider certainly cannot —
 * there is no gateway behind it at all. A provider that cannot hold a mandate
 * SAYS SO and refuses; it never returns a mandate that cannot be charged,
 * because the failure would then surface a month later as a renewal that
 * silently did not happen.
 */
export interface MandateAuthorisationInput {
  /**
   * The customer-present payment this mandate rides on.
   *
   * A mandate is taken DURING a payment the customer is completing, never in a
   * second checkout of its own (T48.4a AC1): asking somebody to enter their
   * card twice to buy one thing is how a renewal opt-in gets abandoned.
   */
  providerRef: string;
  /**
   * Which kind of authorisation `providerRef` names (#891).
   *
   * `payment` is the one T48.4a describes — the mandate rides on a purchase the
   * customer is completing. `setup` is the customer-present flow that exists
   * only to store or replace a card, where there is nothing to buy: a nominal
   * charge and refund would be a real fee and a line on a statement somebody
   * has to ring about.
   */
  source?: "payment" | "setup";
  /** Our own reference for the attempt, for the provider's records. */
  reference: string;
  currencyCode: string;
  metadata?: Record<string, string>;
}

/** Where a customer goes to store a card when they are not buying anything (#891). */
export interface MandateSetupResult {
  /** The gateway's own id for the setup, handed back to `authoriseMandate`. */
  providerRef: string;
  /** How the browser completes it, for a client-secret gateway. */
  clientSecret?: string;
  status: string;
}

export interface AuthorisedMandate {
  /**
   * The gateway's own identifier for the stored instrument. Opaque to us, and
   * the ONLY thing that can be used to charge it.
   */
  providerToken: string;
  /**
   * How the PROVIDER describes the instrument — "visa", "4242". Copied from
   * what the gateway returned and never assembled here, which is the line
   * between a display hint and the beginning of a card record.
   */
  displayBrand?: string;
  displayLast4?: string;
  /** The gateway's raw status string, for the record. */
  status: string;
}

export interface MandateChargeInput {
  providerToken: string;
  amountMinor: number;
  currencyCode: string;
  /** Our own reference for this attempt. */
  reference: string;
  /**
   * Required, unlike on `startPayment`. An off-session charge is retried by a
   * worker rather than by a person, so the key is what stands between a
   * redelivered job and charging somebody twice.
   */
  idempotencyKey: string;
  metadata?: Record<string, string>;
}

/**
 * What happened, classified — never a boolean (T48.4a AC4).
 *
 * Dunning behaves differently for each of these and a boolean would collapse
 * them into one, which is how a customer whose card is closed gets retried for
 * a fortnight and a customer whose bank wants a 3-D Secure challenge gets
 * treated as a failure and dropped. The four are the smallest set that keeps
 * those apart:
 *
 *   - `succeeded` — money moved.
 *   - `soft_decline` — it might work later (insufficient funds, a temporary
 *     block). Retry on the configured schedule.
 *   - `hard_decline` — it will not work later (closed account, stolen card).
 *     Do NOT retry; ask for a new mandate.
 *   - `authentication_required` — the bank wants the customer present. Not a
 *     failure to back off from: the customer is asked to re-authenticate.
 */
export type MandateChargeOutcome =
  | { kind: "succeeded"; providerRef: string; status: string }
  | { kind: "soft_decline"; providerRef?: string; reason: string; status?: string }
  | { kind: "hard_decline"; providerRef?: string; reason: string; status?: string }
  | {
      kind: "authentication_required";
      providerRef: string;
      /** How the customer finishes the challenge, when the gateway offers one. */
      clientSecret?: string;
      status?: string;
    };

/**
 * One field of a payment method's configuration, as the admin panel draws it
 * (#157). The shipping carriers' `credentialFields`, with a type, because a
 * gateway's settings are not all text.
 *
 * `required` is what decides whether a method is offered at all: a method whose
 * provider declares a required field it does not hold is not configured, and
 * neither the checkout nor a payer is shown it.
 */
export interface PaymentProviderField {
  key: string;
  /** Message-catalogue key for the label, in the payments module's catalogue. */
  labelKey: string;
  required: boolean;
  /**
   * How the panel draws it: `text` (one line), `multiline` (a PEM key),
   * `url`, `boolean`. A credential is always write-only, whatever its type.
   */
  type: "text" | "multiline" | "url" | "boolean";
}

/**
 * What a shop must have told a gateway before it takes a payment (#172): the
 * address this server calls it from, or the domain the payer comes back to.
 */
export const GATEWAY_REGISTRATIONS = ["server_ip", "callback_domain"] as const;
export type GatewayRegistration = (typeof GATEWAY_REGISTRATIONS)[number];

export interface PaymentProvider {
  key: string;
  label: string;
  /**
   * Message-catalogue key for the provider's name, for the admin panel. Without
   * one the admin API answers the convention, `payment.provider.<key>`.
   */
  labelKey?: string;
  /**
   * What the gateway's own documentation or refusals say must be registered with
   * it first (`docs/payments-iran-gateways.md` cites them). Leave it out where
   * nothing says so: the admin API answers `null`, "not known", and an empty
   * list says there is nothing to register.
   */
  registrations?: readonly GatewayRegistration[];
  /**
   * The secrets a method of this provider holds, encrypted by the secret box
   * and never read back (#157). Leaving it out says nothing, and the admin API
   * answers `null`; an empty list says the provider needs none.
   */
  credentialFields?: readonly PaymentProviderField[];
  /**
   * The non-secret settings a method of this provider holds in `settings`
   * (#157): a callback address, a sandbox switch, a terminal number. A
   * secret-shaped key is refused there, so a secret is a credential.
   */
  settingFields?: readonly PaymentProviderField[];
  /**
   * Whether this provider can hold a mandate and charge it off-session
   * (M48 T48.4a).
   *
   * Declared rather than inferred from whether the methods happen to be
   * defined, so a provider that means to support mandates and forgot to
   * implement one fails loudly instead of looking like a provider that never
   * offered them.
   */
  supportsMandates?: boolean;
  /**
   * Authorise a mandate during a flow the customer IS present for.
   *
   * 🔴 Returns `null` when the authorisation offered NO mandate to take — a
   * payment the customer did not agree to have stored. That is an answer and
   * not an error: the settlement path asks every membership payment, and most
   * of them will have been ordinary one-off purchases. Making it throw would
   * mean every caller catching a typed error to express "nothing to do", and a
   * caught-and-ignored error is how a genuinely broken gateway call becomes
   * invisible.
   */
  authoriseMandate?(input: MandateAuthorisationInput): Promise<AuthorisedMandate | null>;
  /**
   * Begin a customer-present flow whose only purpose is to store a card (#891).
   *
   * Optional and separate from `authoriseMandate`: a gateway can be able to
   * take a mandate during a purchase and have no way to open a bare one.
   */
  startMandateSetup?(input: {
    reference: string;
    metadata?: Record<string, string>;
    idempotencyKey?: string;
  }): Promise<MandateSetupResult>;
  /** Charge a stored mandate off-session. Returns a classified outcome. */
  chargeMandate?(input: MandateChargeInput): Promise<MandateChargeOutcome>;
  /**
   * Revoke the mandate AT THE GATEWAY.
   *
   * Separate from forgetting it locally, and that is the point (AC7): a token
   * we deleted our copy of is still a live authorisation to charge somebody.
   */
  revokeMandate?(providerToken: string): Promise<void>;
  /** True when this provider can settle in the given currency (default: any). */
  supportsCurrency?(code: string): boolean;
  /**
   * Whether this provider can reverse a settled payment (#736).
   *
   * 🔴 Default **true**, unlike every other flag on this port. `refund` is
   * MANDATORY here, so every provider that ever existed could do it and an
   * absent flag has to keep meaning yes; `supportsMandates` and
   * `supportsReturn` are optional capabilities where absent means no. The
   * asymmetry is the honest one — a default that quietly turned every existing
   * gateway's refund off would be a far worse failure than the one this closes.
   *
   * Declared and never inferred from whether `refund` happens to be defined,
   * for the reason `supportsMandates` is not: `refund` is on the port for
   * everybody, so its presence says nothing at all here.
   *
   * 🔒 **It is a courtesy to the CALLER, never the enforcement.** A provider
   * declaring `false` must still throw its typed error from `refund`, and a
   * refund attempted anyway must still be refused. What the flag buys is that an
   * operator is not offered an action the shop's gateway has never been able to
   * perform: see `providerSupportsRefund` and `AdminOrderDTO.refundSupported`.
   * An order's refund reads it too and does not ask (#79): what such a gateway
   * took is a person's to give back and record (`money-by-hand.ts`).
   */
  supportsRefund?: boolean;
  /** Begin a payment; returns how the customer completes it + the gateway ref. */
  startPayment(input: PaymentStartInput): Promise<PaymentStartResult>;
  /** Resume an already-started payment (fetch a fresh client secret / status). */
  resume?(providerRef: string): Promise<{ clientSecret?: string; status: string }>;
  /**
   * Withdraw a started payment at the gateway, so nothing can be paid through
   * it any longer (#9: F-106). A provider that RESUMES a payment must offer it:
   * an attempt that is no longer resumed is withdrawn here before a new one is
   * started, or the payer still holding the old page could pay the old amount.
   * Throws where the gateway refuses (the payment is already being taken).
   */
  cancel?(providerRef: string): Promise<void>;
  /**
   * Whether this provider finishes a payment on a browser RETURN rather than on
   * a signed callback (M62b T62.4).
   *
   * Declared rather than inferred from whether `completeReturn` happens to be
   * defined, for the reason `supportsMandates` is: a provider that means to
   * serve returns and forgot to implement one must fail loudly instead of
   * looking like a provider that never offered them.
   */
  supportsReturn?: boolean;
  /**
   * Ask the gateway what happened, for a customer who has just come back.
   *
   * 🔒 The implementation must make a server-to-server call and answer from
   * ITS response. Reading a status out of `input.query` would be believing the
   * browser, which is the classic exploit of this integration style and is
   * trivially reachable by anyone holding an order id.
   */
  completeReturn?(input: PaymentReturnInput): Promise<PaymentReturnOutcome>;
  /**
   * Ask the gateway again about an attempt still PENDING, with no payer
   * present (#174): the scheduled re-check's one question. It answers as
   * `completeReturn` does, from the gateway's own response, and `null` where
   * this provider has nothing to ask with for this attempt (its return never
   * came back and the gateway has no lookup by our reference).
   *
   * A provider without it is never re-checked, and never failed by the
   * re-check either: its attempts wait on whatever settles them today.
   *
   * 🔒 Never a status read from anything the browser sent: what the return
   * named is used only to find the payment at the gateway.
   */
  recheck?(attempt: PaymentTransaction): Promise<PaymentReturnOutcome | null>;
  /**
   * How long after the start the re-check keeps asking (#174), where this
   * gateway needs longer than the instance's window: Asan Pardakht settles a
   * payment it was never told about after 12 hours, so it is asked for 24.
   */
  recheckWindowMs?: number;
  /**
   * How often it is asked once the instance's window has passed, within its own
   * longer one (#174). Inside the instance's window it is asked on every tick.
   */
  recheckEveryMs?: number;
  /**
   * The form a payer's browser must POST to the gateway's page, for a gateway
   * that takes no plain link (#157): Behpardakht Mellat, Iran Kish, Asan
   * Pardakht. Such a gateway's `startPayment` answers a `redirectUrl` on the
   * instance's own `GET /payments/redirect/{providerKey}`, which asks this and
   * sends the browser on, so no client has to learn a second way to redirect.
   *
   * `null` for a reference this provider did not start, or one no longer
   * waiting for a payment.
   */
  redirectForm?(providerRef: string): Promise<PaymentRedirectForm | null>;
  /**
   * Send money back for a captured payment, and report what the gateway called
   * it (#677).
   *
   * The return is not optional: a reconciliation joins on the gateway's own id,
   * and a port that let a provider answer nothing would put us back to matching
   * a statement by amount and timestamp.
   */
  refund(input: PaymentRefundInput): Promise<RefundReference>;
  /** Non-secret config the browser needs to finish a `client_secret` payment. */
  publicConfig?(): PaymentPublicConfig;
}
