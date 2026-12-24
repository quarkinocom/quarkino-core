import { credential, type GatewayMethod } from "./iran/config.js";
import {
  defineIranGateway,
  gatewayRefused,
  queryValue,
  type LookupContext,
  type VerifyAnswer,
} from "./iran/gateway.js";
import { callGatewayJson } from "./iran/transport.js";

/**
 * Aqayepardakht (#157): API v2. Protocol and sources:
 * `docs/payments-iran-gateways.md#aqayepardakht`.
 *
 * - `POST /api/v2/create` with the PIN, the amount in TOMANS and the return
 *   address answers a `transid`; the payer follows `/startpay/{transid}` and,
 *   asked for GET as Aqayepardakht recommends, comes back with `transid` and
 *   `status` (1 paid, 0 not).
 * - `POST /api/v2/verify` is GIVEN the amount (-10 for another) and answers
 *   `code` "1", or "2" for "already verified"; it reports no amount and no
 *   reference. Codes are strings.
 * - The sandbox is the PIN `sandbox` and the `/startpay/sandbox/` page.
 */

export const AQAYEPARDAKHT_PROVIDER_KEY = "aqayepardakht";
const HOST = "https://panel.aqayepardakht.ir";
const SANDBOX_PIN = "sandbox";

/** Wrong PIN, another gateway's PIN, inactive, not allowed, bound to another site, callback domain. */
const CONFIGURATION = new Set(["-6", "-9", "-11", "-12", "-14", "-15", "-16"]);

interface Answer {
  status?: string;
  code?: string | number;
  transid?: string;
}

const pinOf = (method: GatewayMethod) => (method.sandbox ? SANDBOX_PIN : method.value("pin"));

/** Verify with our amount: what a return and a re-check both ask (#174). */
async function ask({ method, providerRef, amount }: LookupContext): Promise<VerifyAnswer> {
  const body = await callGatewayJson<Answer>({
    gateway: AQAYEPARDAKHT_PROVIDER_KEY,
    stage: "verify",
    url: `${HOST}/api/v2/verify`,
    json: { pin: pinOf(method), amount, transid: providerRef },
  });
  const code = body.code !== undefined ? String(body.code) : null;
  if (code === "1" || code === "2") {
    // Verify was given our amount and compares it (-10 otherwise).
    return {
      kind: "paid",
      amount: null,
      status: code === "1" ? "verified" : "already_verified",
      chargeId: providerRef,
    };
  }
  if (code === "0") return { kind: "cancelled", status: "0" };
  if (code === "-8") return { kind: "unknown" };
  if (code === "-10") return { kind: "failed", reason: "amount_mismatch", status: code };
  return {
    kind: "failed",
    reason: code !== null && CONFIGURATION.has(code) ? "configuration" : "declined",
    ...(code !== null ? { status: code } : {}),
  };
}

export const aqayepardakhtPaymentProvider = defineIranGateway({
  key: AQAYEPARDAKHT_PROVIDER_KEY,
  label: "Aqayepardakht",
  unit: "IRT",
  minAmount: 1_000,
  maxAmount: 400_000_000,
  registrations: ["callback_domain"],
  credentialFields: [credential("pin")],
  hasSandbox: true,

  async request({ method, amount, reference, description }) {
    const body = await callGatewayJson<Answer>({
      gateway: AQAYEPARDAKHT_PROVIDER_KEY,
      stage: "create",
      url: `${HOST}/api/v2/create`,
      json: {
        pin: pinOf(method),
        amount,
        callback: method.callbackUrl,
        callback_method: "GET",
        invoice_id: reference,
        description,
      },
    });
    if (body.status !== "success" || typeof body.transid !== "string" || !body.transid) {
      const code = body.code !== undefined ? String(body.code) : null;
      throw gatewayRefused(
        AQAYEPARDAKHT_PROVIDER_KEY,
        "create",
        code,
        code !== null && CONFIGURATION.has(code),
      );
    }
    const page = method.sandbox ? "startpay/sandbox" : "startpay";
    return {
      providerRef: body.transid,
      redirectUrl: `${HOST}/${page}/${encodeURIComponent(body.transid)}`,
    };
  },

  referenceOf: (query) => queryValue(query, "transid") || null,

  async verify(context): Promise<VerifyAnswer> {
    if (queryValue(context.query, "status") !== "1")
      return { kind: "cancelled", status: "not_paid" };
    return ask(context);
  },

  // Verify is asked by our reference and amount alone (#174).
  lookup: ask,
});
