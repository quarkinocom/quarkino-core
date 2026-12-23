import { credential } from "./iran/config.js";
import {
  codeOf,
  defineIranGateway,
  gatewayRefused,
  queryValue,
  type LookupContext,
  type VerifyAnswer,
} from "./iran/gateway.js";
import { callGatewayJson, unreachable } from "./iran/transport.js";

/**
 * NextPay (#157): the "nx" API. Protocol and sources:
 * `docs/payments-iran-gateways.md#nextpay`.
 *
 * ⚠️ Built from NextPay's documentation as archived on 2025-01-08: its site
 * could not be reached from outside Iran when this was written, so the live
 * service is unconfirmed. The maintainer decides whether to offer it.
 *
 * - `POST /nx/gateway/token` (form-encoded) with `currency=IRR`, so the amount
 *   is in rials both ways; `code` -1 is success, with a `trans_id`.
 * - The payer follows `/nx/gateway/payment/{trans_id}` and comes back by GET
 *   with `trans_id` and no status: whether it was paid is verify's to say.
 * - `POST /nx/gateway/verify` is GIVEN the amount; `code` 0 is verified.
 *   "Already verified" is not documented: -25 and -49 are left PENDING for a
 *   person to reconcile rather than guessed at.
 */

export const NEXTPAY_PROVIDER_KEY = "nextpay";
const HOST = "https://nextpay.org/nx/gateway";

/** Key missing, invalid, malformed, absent, blocked, deleted; account not approved; disabled. */
const CONFIGURATION = new Set([-20, -33, -35, -39, -40, -45, -47, -52, -32]);

interface Answer {
  code?: number | string;
  trans_id?: string;
  amount?: number | string;
  Shaparak_Ref_Id?: string | number;
}

export const nextpayPaymentProvider = defineIranGateway({
  key: NEXTPAY_PROVIDER_KEY,
  label: "NextPay",
  unit: "IRR",
  credentialFields: [credential("api_key")],
  hasSandbox: false,

  async request({ method, amount, reference }) {
    const body = await callGatewayJson<Answer>({
      gateway: NEXTPAY_PROVIDER_KEY,
      stage: "token",
      url: `${HOST}/token`,
      form: {
        api_key: method.value("api_key"),
        order_id: reference,
        amount: String(amount),
        currency: "IRR",
        callback_uri: method.callbackUrl,
      },
    });
    const code = codeOf(body.code);
    if (code !== -1 || typeof body.trans_id !== "string" || !body.trans_id) {
      throw gatewayRefused(
        NEXTPAY_PROVIDER_KEY,
        "token",
        code,
        code !== null && CONFIGURATION.has(code),
      );
    }
    return {
      providerRef: body.trans_id,
      redirectUrl: `${HOST}/payment/${encodeURIComponent(body.trans_id)}`,
    };
  },

  referenceOf: (query) => queryValue(query, "trans_id") || null,

  verify: ask,
  lookup: ask,
});

/** Verify by our reference and amount alone: what a return and a re-check both ask (#174). */
async function ask({ method, providerRef, amount }: LookupContext): Promise<VerifyAnswer> {
  const body = await callGatewayJson<Answer>({
    gateway: NEXTPAY_PROVIDER_KEY,
    stage: "verify",
    url: `${HOST}/verify`,
    form: {
      api_key: method.value("api_key"),
      trans_id: providerRef,
      amount: String(amount),
      currency: "IRR",
    },
  });
  const code = codeOf(body.code);
  if (code === 0) {
    const ref = body.Shaparak_Ref_Id;
    return {
      kind: "paid",
      // Given our amount; NextPay reports it too, in the unit it was asked in.
      amount: codeOf(body.amount),
      status: "verified",
      chargeId: providerRef,
      ...(ref !== undefined && ref !== null ? { bankRef: String(ref) } : {}),
    };
  }
  // Undocumented repeat codes, and "awaiting the bank": neither yes nor no.
  if (code === -25 || code === -49 || code === -3) throw unreachable();
  if (code === -2 || code === -4) return { kind: "cancelled", status: String(code) };
  if (code === -34 || code === -37 || code === -38) return { kind: "unknown" };
  if (code === -24) return { kind: "failed", reason: "amount_mismatch", status: "-24" };
  return {
    kind: "failed",
    reason: code !== null && CONFIGURATION.has(code) ? "configuration" : "declined",
    ...(code !== null ? { status: String(code) } : {}),
  };
}
