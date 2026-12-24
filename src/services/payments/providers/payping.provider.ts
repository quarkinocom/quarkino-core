import { credential, type GatewayMethod } from "./iran/config.js";
import {
  defineIranGateway,
  gatewayRefused,
  queryValue,
  type VerifyAnswer,
  type VerifyContext,
} from "./iran/gateway.js";
import { callGatewayAnswer } from "./iran/transport.js";
import { unreachable } from "./iran/transport.js";

/**
 * PayPing (#157): Payment v3. Protocol and sources:
 * `docs/payments-iran-gateways.md#payping`.
 *
 * - `POST /v3/pay` (Bearer token) with the amount in TOMANS answers a
 *   `paymentCode`; the payer follows `/v3/pay/start/{paymentCode}`.
 * - PayPing POSTs the payer back with `status` (1 paid, 0 not) and `data`, a
 *   JSON object holding `paymentCode` and, when paid, `paymentRefId`. Its key
 *   casing varies in PayPing's own documents, so it is read case-blind.
 * - `POST /v3/pay/verify` is GIVEN the amount (137 for another) and reports it
 *   too. 409 with code 110 or 123 is "already verified"; 202 and 502 are "still
 *   processing" and are an error here, so the attempt stays pending.
 * - A payment is created reversible, so a verified amount that is not the
 *   attempt's can be given back (`/v3/pay/reverse`, within 30 minutes).
 *
 * The unit is the toman, per PayPing's own note on every service; one report
 * schema says rial, and a live test payment is what settles that (see the doc).
 */

export const PAYPING_PROVIDER_KEY = "payping";
const HOST = "https://api.payping.ir";

/** No active gateway, token refused, return address refused, account blocked, IP not allowed. */
const CONFIGURATION = new Set([102, 103, 105, 111, 166, 168]);
const ALREADY_VERIFIED = new Set([110, 123]);

interface PaypingError {
  metaData?: { code?: number };
}

const auth = (method: GatewayMethod) => ({ authorization: `Bearer ${method.value("token")}` });

const codeOf = (body: unknown): number | null => {
  const code = (body as PaypingError | null)?.metaData?.code;
  return typeof code === "number" ? code : null;
};

/** The callback's `data`, its keys lower-cased. */
function callbackData(query: Readonly<Record<string, string>>): Record<string, string> {
  const raw = queryValue(query, "data", "Data");
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value !== null && value !== undefined) out[key.toLowerCase()] = String(value);
    }
    return out;
  } catch {
    return {};
  }
}

async function reverse(context: VerifyContext): Promise<void> {
  const { status } = await callGatewayAnswer<unknown>({
    gateway: PAYPING_PROVIDER_KEY,
    stage: "reverse",
    url: `${HOST}/v3/pay/reverse`,
    headers: auth(context.method),
    json: {
      paymentRefId: Number(callbackData(context.query)["paymentrefid"]),
      paymentCode: context.providerRef,
    },
  });
  if (status !== 200) throw new Error(`payping: reverse refused (${status})`);
}

export const paypingPaymentProvider = defineIranGateway({
  key: PAYPING_PROVIDER_KEY,
  label: "PayPing",
  unit: "IRT",
  registrations: ["server_ip"],
  credentialFields: [credential("token")],
  hasSandbox: false,

  async request({ method, amount, reference, description }) {
    const { status, body } = await callGatewayAnswer<{ paymentCode?: string } & PaypingError>({
      gateway: PAYPING_PROVIDER_KEY,
      stage: "request",
      url: `${HOST}/v3/pay`,
      headers: auth(method),
      json: {
        amount,
        returnUrl: method.callbackUrl,
        clientRefId: reference,
        description,
        isReversible: true,
      },
    });
    if (status !== 200 || typeof body.paymentCode !== "string" || !body.paymentCode) {
      const code = codeOf(body);
      const configuration =
        status === 401 || status === 403 || (code !== null && CONFIGURATION.has(code));
      throw gatewayRefused(PAYPING_PROVIDER_KEY, "request", code ?? status, configuration);
    }
    return {
      providerRef: body.paymentCode,
      redirectUrl: `${HOST}/v3/pay/start/${encodeURIComponent(body.paymentCode)}`,
    };
  },

  referenceOf: (query) => callbackData(query)["paymentcode"] || null,

  // The payment's reference id verify is asked with exists only in the return,
  // inside its `data`; only the two ids are kept, never the card (#174).
  keepFromReturn(query): Record<string, string> {
    const data = callbackData(query);
    if (!data["paymentrefid"]) return {};
    return {
      status: queryValue(query, "status"),
      data: JSON.stringify({
        paymentRefId: data["paymentrefid"],
        paymentCode: data["paymentcode"],
      }),
    };
  },

  async verify(context): Promise<VerifyAnswer> {
    const paymentRefId = callbackData(context.query)["paymentrefid"];
    if (queryValue(context.query, "status") !== "1" || !paymentRefId) {
      // No receipt: nothing was paid. PayPing voids an unverified payment by
      // itself after ten minutes, so a payer who did pay is refunded either way.
      return { kind: "cancelled", status: "not_paid" };
    }
    const { status, body } = await callGatewayAnswer<{ amount?: number } & PaypingError>({
      gateway: PAYPING_PROVIDER_KEY,
      stage: "verify",
      url: `${HOST}/v3/pay/verify`,
      headers: auth(context.method),
      json: {
        paymentRefId: Number(paymentRefId),
        // Ours, never the callback's: the code we minted is bound to our amount.
        paymentCode: context.providerRef,
        amount: context.amount,
      },
    });
    // Still being processed: neither yes nor no, so the attempt stays pending.
    if (status === 202 || status === 502) throw unreachable();
    const code = codeOf(body);
    if (status === 200) {
      return {
        kind: "paid",
        amount: typeof body.amount === "number" ? body.amount : null,
        status: "verified",
        chargeId: paymentRefId,
        bankRef: paymentRefId,
      };
    }
    if (status === 409 && code !== null && ALREADY_VERIFIED.has(code)) {
      // Verified by an earlier call. Verify was given our amount then too.
      return { kind: "paid", amount: null, status: "already_verified", chargeId: paymentRefId };
    }
    if (code === 122) return { kind: "unknown" };
    if (code === 137) return { kind: "failed", reason: "amount_mismatch", status: "137" };
    if (code === 121 || code === 127) return { kind: "cancelled", status: String(code) };
    return {
      kind: "failed",
      reason:
        status === 401 || status === 403 || (code !== null && CONFIGURATION.has(code))
          ? "configuration"
          : "declined",
      status: String(code ?? status),
    };
  },

  reverse,
});
