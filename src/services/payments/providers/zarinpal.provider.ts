import type { PaymentTransaction } from "../../../generated/prisma/client.js";
import { AppError, BadRequestError } from "../../../utils/app-error.js";
import { logger } from "../../../lib/logger.js";
import { findAttemptById, findGatewayAttempt } from "./iran/attempt.js";
import {
  CALLBACK_URL_FIELD,
  SANDBOX_FIELD,
  credential,
  resolveGatewayMethod,
  startedMethod,
  type GatewayMethod,
} from "./iran/config.js";
import { unreachable } from "./iran/transport.js";
import type {
  PaymentProvider,
  PaymentRefundInput,
  PaymentReturnInput,
  PaymentReturnOutcome,
  PaymentStartInput,
  PaymentStartResult,
  RefundReference,
} from "./types.js";

/**
 * ZarinPal (M62b T62.4, #2) — the second gateway that really charges, and
 * therefore the experiment that says whether M29's provider seam is a seam or a
 * hypothesis. Protocol reference: `docs/payments-zarinpal.md`.
 *
 * ## What it is NOT: an SDK wrapper
 *
 * `stripe.provider.ts` is a thin adapter over `lib/stripe`, because Stripe's
 * SDK is a real dependency with its own configuration. ZarinPal is two JSON
 * endpoints and no SDK, so the HTTP lives here rather than in a `lib/zarinpal`
 * that would hold twenty lines and one more import boundary. That is also what
 * keeps T62.4 AC 7 answerable: apart from the port capability the seam was
 * genuinely missing, this gateway is one file and one registry line.
 *
 * ## Configuration comes from the PaymentMethod, never from the environment
 *
 * `merchant_id` is a credential and lives in `PaymentMethod.credentials`,
 * encrypted by the M10 secret-box — the mechanism `payment-method.service.ts`
 * already built and, until now, nothing called. `callback_url` and `sandbox`
 * are not secrets and live in `PaymentMethod.settings`. No new environment
 * variable, no new setting key, no migration: a white-label instance
 * provisions this from the panel like any other method, which is the whole
 * point of a white-label core.
 *
 * ## Three things about the protocol that are not obvious
 *
 * **`code: 101` means SUCCESS.** Verify answers `100` once and `101` on every
 * later call for the same transaction — _"already verified"_. Reading `101` as
 * an error is the classic ZarinPal bug and it turns a double-click into a
 * customer who paid and has no order. It is also a gift: the gateway itself
 * distinguishes first-verify from re-verify, so idempotence (AC 3) is
 * implemented rather than invented.
 *
 * **One unit, pinned here.** `request` accepts a `currency` of `IRR` or `IRT`;
 * `verify` specifies rials. Mixing them yields `-50`, _"amounts values is not
 * the same"_, which reads like tampering and is a unit bug. So this provider
 * sends **rials to both calls, always**, and `toRials` is the single place the
 * conversion happens.
 *
 * **The return is unsigned.** See {@link PaymentReturnInput} for why that is a
 * port capability, and `completeReturn` below for the rule it obeys.
 *
 * ## 🔒 What is deliberately dropped
 *
 * `verify` returns `card_pan` and `card_hash`. `PaymentTransaction` has no card
 * column and this provider does not create one: a masked PAN or a card hash is
 * personal data with a classification and a retention, and storing it is a
 * decision somebody takes deliberately, not a field that arrives because a
 * gateway offered it. `ref_id` → `bankRef` is the mapping that already exists.
 *
 * None of the gateway's own message strings reaches a log, an alert or a ledger
 * row either (the M45 rule): what is recorded is the CODE and our own class,
 * because a provider's error text is exactly the kind that can carry a
 * credential or a customer identifier back out.
 */

export const ZARINPAL_PROVIDER_KEY = "zarinpal";

const LIVE_HOST = "https://payment.zarinpal.com";
const SANDBOX_HOST = "https://sandbox.zarinpal.com";

/** The two currencies the gateway settles in. `IRT` (toman) is not an ISO code. */
const SUPPORTED_CURRENCIES = new Set(["IRR", "IRT"]);

/** `-41` — the gateway refuses above 100,000,000 toman, which is this in rials. */
export const MAX_AMOUNT_RIALS = 1_000_000_000;

/** `-9` — `description` is capped at 500 characters. */
const MAX_DESCRIPTION = 500;

/** Ten seconds. A gateway that has not answered by then has not answered. */
const TIMEOUT_MS = 10_000;

/**
 * The amount ZarinPal is given, in rials, from our own minor units.
 *
 * Both currencies are held with `minorUnit: 0` in this system — neither the
 * rial nor the toman has a circulating subunit — so `amountMinor` is rials for
 * `IRR` and tomans for `IRT`, and one toman is ten rials. Exported because the
 * unit trap deserves a test of its own with a number that is not round.
 */
export function toRials(amountMinor: number, currencyCode: string): number {
  return currencyCode.toUpperCase() === "IRT" ? amountMinor * 10 : amountMinor;
}

/** The gateway's response envelope. `data` on success, `errors` on refusal. */
interface ZarinpalEnvelope {
  data?: {
    code?: number;
    authority?: string;
    ref_id?: number | string;
    /** The inquiry's answer: a payment's state. */
    status?: string;
    message?: string;
  } | null;
  errors?: { code?: number; message?: string; validations?: unknown } | unknown[] | null;
}

/**
 * The one code the gateway sent, whichever half of the envelope carried it.
 *
 * ZarinPal answers `errors` as an object on a refusal and as an EMPTY ARRAY on
 * success, so `errors` being present says nothing at all — a reader that
 * branched on its presence would classify every successful call as an error.
 */
function codeOf(body: ZarinpalEnvelope): number | null {
  const fromData = body.data?.code;
  if (typeof fromData === "number") return fromData;
  const errors = body.errors;
  if (errors && !Array.isArray(errors) && typeof (errors as { code?: unknown }).code === "number") {
    return (errors as { code: number }).code;
  }
  return null;
}

/**
 * Codes that mean the transaction is settled.
 *
 * 🔴 `101` is in here and that is the whole point — see the module comment.
 */
const VERIFY_SUCCESS = new Set([100, 101]);

/**
 * Codes an operator must be told about, because the fix is configuration and
 * not a retry. Their MEANING is ours; the gateway's wording never travels.
 */
const CONFIGURATION_CODES: Readonly<Record<number, string>> = {
  [-9]: "a request field the gateway rejected — merchant id, callback, description or amount",
  [-10]: "the merchant id is wrong, or this server's address is not allow-listed",
  [-11]: "the terminal is inactive",
  [-12]: "too many attempts; the gateway is rate-limiting this terminal",
  [-14]: "the callback URL's domain does not match the registered terminal",
  [-53]: "this session belongs to another merchant",
};

/** A field was refused: which one, `validations` says. The amount is one of them. */
const VALIDATION_CODE = -9;
/** Asked too often: true of this minute, and not of the setup. */
const RATE_LIMITED_CODE = -12;

/** Codes that mean "no money moved, and none was going to". */
const ABANDONED_CODE = -51;
const INVALID_AUTHORITY_CODE = -54;
const AMOUNT_MISMATCH_CODE = -50;

interface ZarinpalConfig {
  merchantId: string;
  callbackUrl: string;
  host: string;
}

const DECLARED = {
  key: ZARINPAL_PROVIDER_KEY,
  credentialFields: [credential("merchant_id")],
  // The gateway requires a `callback_url` in every request, and `configOf` always
  // sends one: the method's own, or this instance's return route. So the setting
  // is optional, as its label says and as every other gateway's is (#349).
  settingFields: [CALLBACK_URL_FIELD, SANDBOX_FIELD],
};

/** What a call needs of the method, read as every redirect gateway's is (`iran/config.ts`). */
function configOf(method: GatewayMethod): ZarinpalConfig {
  return {
    merchantId: method.value("merchant_id"),
    callbackUrl: method.callbackUrl,
    host: method.sandbox ? SANDBOX_HOST : LIVE_HOST,
  };
}

/** One JSON call. A transport failure is an error, never a silent refusal. */
async function call(
  host: string,
  path: string,
  payload: Record<string, unknown>,
): Promise<ZarinpalEnvelope> {
  let body: unknown;
  try {
    const response = await fetch(`${host}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // A non-2xx still carries the envelope on this gateway, so the body is read
    // either way; only an unparseable one is a transport failure.
    body = await response.json();
  } catch (error) {
    logger.warn(
      { path, timeout: error instanceof Error && error.name === "TimeoutError" },
      "zarinpal: no answer",
    );
    throw unreachable();
  }
  if (typeof body !== "object" || body === null) throw unreachable();
  return body;
}

export const zarinpalPaymentProvider: PaymentProvider = {
  key: ZARINPAL_PROVIDER_KEY,
  label: "ZarinPal",
  labelKey: "payment.provider.zarinpal",
  registrations: ["server_ip", "callback_domain"],
  credentialFields: DECLARED.credentialFields,
  settingFields: DECLARED.settingFields,

  /**
   * No mandates (AC 6). Nothing in the protocol holds an off-session
   * authorisation, so a subscription refuses at sign-up with a typed error
   * naming this provider rather than failing a month later at charge time.
   */
  supportsMandates: false,

  /** The customer finishes on a browser redirect and comes back to us. */
  supportsReturn: true,

  supportsCurrency(code: string): boolean {
    return SUPPORTED_CURRENCIES.has(code.toUpperCase());
  },

  async startPayment(input: PaymentStartInput): Promise<PaymentStartResult> {
    if (!SUPPORTED_CURRENCIES.has(input.currencyCode.toUpperCase())) {
      throw new BadRequestError({
        messageKey: "payment_gateway.currency_not_supported",
        params: { currency: input.currencyCode },
      });
    }
    const amount = toRials(input.amountMinor, input.currencyCode);
    // `-41` refused BEFORE the call rather than after it: an amount the gateway
    // will never accept is our error, and a customer should meet it at the
    // checkout rather than on somebody else's error page.
    if (amount <= 0 || amount > MAX_AMOUNT_RIALS) {
      throw new BadRequestError({ messageKey: "payment_gateway.amount_out_of_range" });
    }

    const started = await findAttemptById(input.reference);
    const method = await resolveGatewayMethod(DECLARED, started?.methodKey);
    const config = configOf(method);
    const body = await call(config.host, "/pg/v4/payment/request.json", {
      merchant_id: config.merchantId,
      amount,
      // Always rials, to both calls. See the module comment.
      currency: "IRR",
      description: (input.description ?? input.reference).slice(0, MAX_DESCRIPTION),
      callback_url: config.callbackUrl,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });

    const code = codeOf(body);
    const authority = body.data?.authority;
    if (code !== 100 || typeof authority !== "string" || !authority) {
      throw startRefusal(code, body);
    }
    return {
      kind: "redirect",
      redirectUrl: `${config.host}/pg/StartPay/${authority}`,
      providerRef: authority,
      status: "pending",
      methodKey: method.key,
    };
  },

  /**
   * 🔒 The customer is back. Ask the gateway; believe nothing they carried.
   *
   * `Status=OK` in the query is not a payment and is not consulted here even to
   * short-circuit — a forged return would then differ from a real one only in
   * how far it got, and the cheapest way to be sure the parameters are never
   * trusted is for the code never to read them except as an identifier to ask
   * ABOUT.
   *
   * The amount is re-derived from the attempt we started, not taken from the
   * caller, because `verify` compares it: an attacker who could name the amount
   * could verify a 1-rial payment against a 10,000,000-rial order.
   */
  async completeReturn(input: PaymentReturnInput): Promise<PaymentReturnOutcome> {
    const authority = (input.query["Authority"] ?? input.query["authority"] ?? "").trim();
    if (!authority) {
      return { kind: "unattributable", reason: "the return carried no authority" };
    }

    const attempt = await findGatewayAttempt(ZARINPAL_PROVIDER_KEY, authority);
    if (!attempt) {
      // Not "failed": we do not know whose payment this is, so nothing may be
      // recorded against anybody. The route answers the same either way, so a
      // caller cannot tell a forged authority from an unknown one.
      return { kind: "unattributable", reason: "no attempt matches that authority" };
    }
    try {
      return await verify(attempt, authority);
    } catch (error) {
      // No answer, or no method left to ask with: nobody knows yet, and the
      // re-check asks again (#338). A fault of ours goes on.
      if (!(error instanceof AppError)) throw error;
      logger.warn(
        { transactionId: attempt.id, key: error.messageKey },
        "zarinpal: a return left for the re-check",
      );
      return { kind: "pending", providerRef: authority };
    }
  },

  /**
   * Ask again about a payer who never came back (#338).
   *
   * 🔒 The inquiry first, and `verify` only for a payment it reports as made.
   * ZarinPal documents both rules: the inquiry only answers a state and must
   * never be taken as the verification, and `verify` is for a payment that was
   * paid. The states are its own list (`docs/payments-zarinpal.md`, "Inquiry").
   */
  async recheck(attempt: PaymentTransaction): Promise<PaymentReturnOutcome | null> {
    const authority = attempt.providerRef;
    if (attempt.providerKey !== ZARINPAL_PROVIDER_KEY || !authority) return null;
    if (attempt.status !== "PENDING") return null;
    const config = configOf(await startedMethod(DECLARED, attempt.methodKey));
    const body = await call(config.host, "/pg/v4/payment/inquiry.json", {
      merchant_id: config.merchantId,
      authority,
    });
    const state = body.data?.status;
    switch (state) {
      case "PAID":
      case "VERIFIED":
        return verify(attempt, authority);
      case "IN_BANK":
        return { kind: "pending", providerRef: authority };
      case "FAILED":
      case "REVERSED":
        return { kind: "failed", providerRef: authority, reason: "declined", status: state };
      default: {
        const code = codeOf(body);
        if (code === INVALID_AUTHORITY_CODE) {
          return { kind: "unattributable", reason: "the gateway does not know that authority" };
        }
        logger.error({ code }, "zarinpal: the inquiry answered no state");
        throw unreachable();
      }
    }
  },

  /**
   * 🔴 It cannot refund, and now it SAYS so before it is asked (#736).
   *
   * T62.4 deliberately left this flag off, and the reason was right: a
   * capability flag with no caller is the defect, not the fix — the same task
   * found `supportsCurrency` declared on this port since M29 and read by
   * nothing. The flag arrives with `providerSupportsRefund` and with the order
   * desk reading it, so an operator is told before the click rather than by the
   * failure.
   *
   * It changes nothing about the refusal below, and that is the contract:
   * `refund` still throws, and a refund attempted anyway is still refused. An
   * order's refund does not attempt it (#79). See the port's own note on
   * `supportsRefund`.
   */
  supportsRefund: false,

  /**
   * 🔴 ZarinPal documents no refund, and this is T62.4 AC 7's real finding.
   *
   * What the protocol has is a **reverse**: `-63` says the thirty-minute window
   * for reversing a session has expired, and `-61` that the session must still
   * be in success status and not already reversed. A thirty-minute window on
   * the same transaction is a CANCELLATION, not a refund. A customer returning
   * a product a week later cannot be paid back through this provider at all.
   *
   * `refund` is not optional on the port and neither is its return, because a
   * reconciliation joins on the gateway's own id (#677). So this takes option 1
   * of the three in `docs/payments-zarinpal.md`: an explicit, classified
   * failure.
   *
   * **Why not `{ kind: "none" }`**, which the offline provider returns and
   * which would compile. That branch means _"the refund happened and the
   * gateway issues no reference"_ — it is a SUCCESS, and `refund-claim.ts`
   * records the attempt as `SUCCEEDED`. Returning it here would write a row
   * saying the customer had been paid back when nobody had sent them anything.
   * The union exists to stop a provider that forgot from looking like one that
   * genuinely issues none; it must not be used to make a provider that CANNOT
   * refund look like either.
   *
   * Throwing an `AppError` is what the claim machinery already understands:
   * `classifyRefundFailure` reads it as `FAILED`, so the attempt is recorded
   * with this reason and the claim is RELEASED — the money stays refundable,
   * by hand, through whatever channel the shop actually uses. An `ERROR`
   * classification would have held the claim, which is right when the gateway
   * may have paid out and wrong here, where it certainly did not.
   *
   * **Why `reverse` is not being added to the port.** It would be a member
   * nothing calls, on a window so short that no order-desk workflow could
   * reach it — the declared-but-unenforced shape this repository keeps
   * removing. Option 2 stays available and is cheap once an order desk has
   * somewhere to put "this can still be cancelled for 22 more minutes".
   */
  refund(_input: PaymentRefundInput): Promise<RefundReference> {
    return Promise.reject(
      new BadRequestError({
        messageKey: "payment_gateway.refund_not_supported",
        params: { provider: "ZarinPal" },
      }),
    );
  },
};

/** Verify one attempt with the amount it was started for, on the terminal that started it. */
async function verify(
  attempt: PaymentTransaction,
  authority: string,
): Promise<PaymentReturnOutcome> {
  const config = configOf(await startedMethod(DECLARED, attempt.methodKey));
  const body = await call(config.host, "/pg/v4/payment/verify.json", {
    merchant_id: config.merchantId,
    amount: toRials(attempt.amountMinor, attempt.currencyCode),
    authority,
  });

  const code = codeOf(body);
  if (code !== null && VERIFY_SUCCESS.has(code)) {
    const refId = body.data?.ref_id;
    return {
      kind: "confirmed",
      providerRef: authority,
      // 100 = settled now, 101 = settled by an earlier call. Both are money
      // in the account, and the ledger records which so a support question
      // about a double-click has an answer.
      status: code === 100 ? "verified" : "already_verified",
      // `verify` was GIVEN the attempt's amount and answers 100 only where
      // the gateway took exactly that (`-50` otherwise, below), so the
      // comparison is the gateway's own and this is what it confirmed.
      amountMinor: attempt.amountMinor,
      currencyCode: attempt.currencyCode,
      ...(refId !== undefined && refId !== null ? { bankRef: String(refId) } : {}),
    };
  }

  if (code === ABANDONED_CODE) {
    return { kind: "cancelled", providerRef: authority, status: "not_paid" };
  }
  if (code === AMOUNT_MISMATCH_CODE) {
    // 🔒 Never settle. Either the unit is wrong or somebody moved the amount,
    // and both are things an operator must see rather than absorb.
    logger.error({ authority, code }, "zarinpal: verify reported an amount mismatch");
    return { kind: "failed", providerRef: authority, reason: "amount_mismatch", status: "-50" };
  }
  if (code === INVALID_AUTHORITY_CODE) {
    return { kind: "unattributable", reason: "the gateway does not know that authority" };
  }
  // Nothing else says "not paid": a rate limit, the setup refused, an error of
  // theirs, a code we do not know. The payer may have paid, so the attempt is
  // left open. A rate limit is as no answer: the re-check stops asking for now.
  const meaning = code === null ? undefined : CONFIGURATION_CODES[code];
  logger[meaning ? "error" : "warn"](
    { transactionId: attempt.id, code, ...(meaning ? { meaning } : {}) },
    "zarinpal: verify did not say whether it was paid; left for the re-check",
  );
  if (code === RATE_LIMITED_CODE) throw unreachable();
  return { kind: "pending", providerRef: authority };
}

/**
 * The fields `validations` names, as an object of them or a list of such objects.
 *
 * ZarinPal's error list documents what `-9` covers and not how the answer names
 * the field; no public page of theirs shows a refusal's body (read 2026-12-30).
 * So this reads either shape, and takes an answer it cannot read for a refusal
 * of the payment, never for the setup's.
 */
function refusedFields(body: ZarinpalEnvelope): string[] {
  const errors = body.errors;
  if (!errors || Array.isArray(errors)) return [];
  const named = Array.isArray(errors.validations) ? errors.validations : [errors.validations];
  return named.flatMap((one: unknown) =>
    typeof one === "object" && one !== null ? Object.keys(one) : [],
  );
}

/**
 * Why a payment could not be begun, by ZarinPal's own error list
 * (https://www.zarinpal.com/docs/paymentGateway/errorList). Two of the codes an operator must hear of
 * are not always the setup's, and a payer told "this method is not available"
 * for one of them is told something false:
 *
 * - `-9`, "validation error", covers a missing merchant id, return address or
 *   description, a wrong `referrer_id`, AND an amount below or above the limit. It is
 *   the setup's only where the answer names the fields and the amount is not
 *   among them; otherwise it is this payment that was refused.
 * - `-12`, "too many attempts, please try again later", passes by itself: the payer is to try again, as for no answer at all.
 */
function startRefusal(code: number | null, body: ZarinpalEnvelope): AppError {
  if (code === RATE_LIMITED_CODE) {
    logger.error({ stage: "start", code }, "zarinpal: the gateway is rate-limiting this terminal");
    return unreachable();
  }
  if (code === VALIDATION_CODE) {
    const fields = refusedFields(body);
    if (fields.length === 0 || fields.includes("amount")) {
      logger.error({ stage: "start", code, fields }, "zarinpal: a request field was refused");
      return new BadRequestError({ messageKey: "payment_gateway.gateway_refused" });
    }
  }
  return refusal("start", code);
}

/**
 * A refusal, classified by us and never quoting the gateway (M45).
 *
 * The code travels because it is a number an operator can look up; the
 * gateway's message does not, because a provider's error text is where a
 * credential or a customer identifier leaks back out of an integration.
 */
function refusal(stage: string, code: number | null): BadRequestError {
  if (code !== null && code in CONFIGURATION_CODES) {
    logger.error(
      { stage, code, meaning: CONFIGURATION_CODES[code] },
      "zarinpal: the gateway refused for a configuration reason",
    );
    return new BadRequestError({ messageKey: "payment_gateway.gateway_unavailable" });
  }
  logger.warn({ stage, code }, "zarinpal: the gateway refused");
  return new BadRequestError({ messageKey: "payment_gateway.gateway_refused" });
}
