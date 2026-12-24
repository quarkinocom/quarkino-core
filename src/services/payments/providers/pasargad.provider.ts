import { mintOrderId } from "./iran/attempt.js";
import { credential, type GatewayMethod } from "./iran/config.js";
import {
  codeOf,
  defineIranGateway,
  gatewayRefused,
  queryValue,
  type LookupContext,
  type VerifyAnswer,
} from "./iran/gateway.js";
import { tehranTime } from "./iran/tehran-time.js";
import { callGatewayAnswer, unreachable } from "./iran/transport.js";

/**
 * Pasargad (PEP) (#157): the "Dorsa" REST API. Protocol and sources:
 * `docs/payments-iran-gateways.md#pasargad`.
 *
 * - Every call carries a JWT from `token/getToken` (username and password).
 *   One is fetched per payment step rather than cached: a step makes at most
 *   four calls, and a cached token would be one more thing to expire.
 * - `api/payment/purchase` with a numeric invoice, the amount in rials and the
 *   return address answers the payment page's `url`; the payer follows it and
 *   comes back by GET with `invoiceId` and `status`.
 * - `payment-inquiry` by invoice gives the transaction's state, its amount and
 *   its `urlId`. The amount is compared BEFORE anything is verified: a payment
 *   that is not ours to take is simply never verified, and Pasargad returns it
 *   to the payer when the window closes. Then `verify-payment` and
 *   `confirm-transactions` (13029: already confirmed).
 * - The service address is per terminal (`dorsa1`, `dorsa2`, ...): a setting,
 *   defaulting to the first.
 */

export const PASARGAD_PROVIDER_KEY = "pasargad";
const DEFAULT_SERVICE = "https://pep.shaparak.ir/dorsa1";

/** Auth refused (malformed, invalid, empty, expired JWT), bad terminal, user or password, IP, domain. */
const CONFIGURATION = new Set([
  13001, 13002, 13004, 13008, 13099, 13303, 13352, 13422, 13028, 13402,
]);
const SUCCESS = 0;
const ALREADY_CONFIRMED = 13029;
/** Inquiry states: paid but not verified, and verify received. */
const PAID_STATES = new Set([0, 13034]);
const NOT_FOUND = 13016;
/** Failed, reversed. */
const FINAL_REFUSALS = new Set([13025, 13033]);

interface Answer {
  resultCode?: number | string;
  token?: string;
  data?: {
    url?: string;
    urlId?: string;
    status?: number | string;
    amount?: number | string;
    referenceNumber?: string | number;
    trackId?: string | number;
  };
}

const serviceOf = (method: GatewayMethod) =>
  (method.value("service_url") || DEFAULT_SERVICE).replace(/\/+$/, "");

async function call(
  method: GatewayMethod,
  stage: string,
  path: string,
  json: object,
  jwt?: string,
) {
  const { status, body } = await callGatewayAnswer<Answer>({
    gateway: PASARGAD_PROVIDER_KEY,
    stage,
    url: `${serviceOf(method)}${path}`,
    json,
    ...(jwt ? { headers: { authorization: `Bearer ${jwt}` } } : {}),
  });
  if (status >= 500) throw unreachable();
  return { status, body, code: codeOf(body.resultCode) };
}

async function signIn(method: GatewayMethod): Promise<string> {
  const { body, code } = await call(method, "auth", "/token/getToken", {
    username: method.value("username"),
    password: method.value("password"),
  });
  if (code !== SUCCESS || typeof body.token !== "string" || !body.token) {
    throw gatewayRefused(PASARGAD_PROVIDER_KEY, "auth", code, true);
  }
  return body.token;
}

export const pasargadPaymentProvider = defineIranGateway({
  key: PASARGAD_PROVIDER_KEY,
  label: "Pasargad (PEP)",
  unit: "IRR",
  minAmount: 1_000,
  registrations: ["server_ip", "callback_domain"],
  credentialFields: [credential("username"), credential("password"), credential("terminal_number")],
  hasSandbox: false,
  settingFields: [
    { key: "service_url", labelKey: "payment.setting.service_url", required: false, type: "url" },
  ],

  async request({ method, amount, description }) {
    const jwt = await signIn(method);
    const invoice = String(mintOrderId());
    const t = tehranTime();
    const { body, code } = await call(
      method,
      "purchase",
      "/api/payment/purchase",
      {
        invoice,
        invoiceDate: `${t.year}/${t.month}/${t.day} ${t.hour}:${t.minute}:${t.second}`,
        amount,
        callbackApi: method.callbackUrl,
        description,
        serviceCode: "8",
        serviceType: "PURCHASE",
        terminalNumber: Number(method.value("terminal_number")),
      },
      jwt,
    );
    const url = body.data?.url;
    if (code !== SUCCESS || typeof url !== "string" || !/^https:\/\//.test(url)) {
      throw gatewayRefused(
        PASARGAD_PROVIDER_KEY,
        "purchase",
        code,
        code !== null && CONFIGURATION.has(code),
      );
    }
    return { providerRef: invoice, redirectUrl: url };
  },

  referenceOf: (query) => queryValue(query, "invoiceId", "invoiceid", "InvoiceId") || null,

  async verify(context): Promise<VerifyAnswer> {
    const returned = queryValue(context.query, "status").toLowerCase();
    if (returned === "cancel" || returned === "expire")
      return { kind: "cancelled", status: returned };
    if (returned === "failed") return { kind: "failed", reason: "declined", status: returned };
    return ask(context);
  },

  // The same question by our reference alone, for the re-check (#174).
  lookup: ask,
});

/** Look the payment up by our invoice, then verify and confirm: what a return and a re-check both ask (#174). */
async function ask({ method, providerRef, amount }: LookupContext): Promise<VerifyAnswer> {
  const jwt = await signIn(method);
  const inquiry = await call(
    method,
    "inquiry",
    "/api/payment/payment-inquiry",
    { invoiceId: providerRef },
    jwt,
  );
  const state = codeOf(inquiry.body.data?.status);
  const reported = codeOf(inquiry.body.data?.amount);
  const urlId = inquiry.body.data?.url;
  if (inquiry.code !== SUCCESS || state === null) {
    if (inquiry.code === NOT_FOUND) return { kind: "unknown" };
    if (inquiry.code !== null && CONFIGURATION.has(inquiry.code)) {
      return { kind: "failed", reason: "configuration", status: String(inquiry.code) };
    }
    throw unreachable();
  }
  if (state === NOT_FOUND) return { kind: "unknown" };
  if (FINAL_REFUSALS.has(state))
    return { kind: "failed", reason: "declined", status: String(state) };
  if (reported === null || typeof urlId !== "string" || !urlId) throw unreachable();
  const receipt = inquiry.body.data?.referenceNumber;
  const paid = (status: string): VerifyAnswer => ({
    kind: "paid",
    amount: reported,
    status,
    chargeId: providerRef,
    ...(receipt !== undefined && receipt !== null && receipt !== ""
      ? { bankRef: String(receipt) }
      : {}),
  });

  if (state === ALREADY_CONFIRMED) return paid("already_confirmed");
  if (!PAID_STATES.has(state)) throw unreachable(); // "unknown" (2): ask again later
  // Not ours to take: never verified, so the bank gives it back.
  if (reported !== amount) return { kind: "failed", reason: "amount_mismatch", status: "inquiry" };

  const verified = await call(
    method,
    "verify",
    "/api/payment/verify-payment",
    { invoice: providerRef, urlId },
    jwt,
  );
  if (verified.code !== SUCCESS && verified.code !== ALREADY_CONFIRMED) {
    return {
      kind: "failed",
      reason:
        verified.code !== null && CONFIGURATION.has(verified.code) ? "configuration" : "declined",
      status: `verify_${verified.code ?? "none"}`,
    };
  }
  const confirmed = await call(
    method,
    "confirm",
    "/api/payment/confirm-transactions",
    { invoice: providerRef, urlId },
    jwt,
  );
  if (confirmed.code !== SUCCESS && confirmed.code !== ALREADY_CONFIRMED) {
    // Verified but not confirmed: Pasargad confirms it itself when the window closes.
    throw unreachable();
  }
  return paid("confirmed");
}
