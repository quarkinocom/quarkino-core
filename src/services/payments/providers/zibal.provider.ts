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
 * Zibal (#157): IPG v1. Protocol and sources:
 * `docs/payments-iran-gateways.md#zibal`.
 *
 * - `POST /v1/request` with the merchant code, the amount in rials and the
 *   return address answers a `trackId`; the payer follows `/start/{trackId}`
 *   and comes back by GET with `trackId`, `success` and `status`.
 * - `POST /v1/verify` with the merchant and `trackId` REPORTS the amount, so
 *   the kit compares it. `201` is "already verified", which is success; its
 *   answer is not relied on for the amount, which `/v1/inquiry` gives.
 * - The sandbox is the fixed merchant code `zibal` on the live host.
 */

export const ZIBAL_PROVIDER_KEY = "zibal";
const HOST = "https://gateway.zibal.ir";
const SANDBOX_MERCHANT = "zibal";

/** Merchant not found, inactive, invalid; IP not registered; callback refused. */
const CONFIGURATION = new Set([102, 103, 104, 106, 115, 140]);

interface ZibalAnswer {
  result?: number;
  trackId?: number | string;
  amount?: number;
  status?: number;
  refNumber?: number | string;
}

const merchantOf = (method: GatewayMethod) =>
  method.sandbox ? SANDBOX_MERCHANT : method.value("merchant");

function call(stage: string, path: string, json: Record<string, unknown>) {
  return callGatewayJson<ZibalAnswer>({
    gateway: ZIBAL_PROVIDER_KEY,
    stage,
    url: `${HOST}${path}`,
    json,
  });
}

export const zibalPaymentProvider = defineIranGateway({
  key: ZIBAL_PROVIDER_KEY,
  label: "Zibal",
  unit: "IRR",
  minAmount: 1_000,
  maxAmount: 4_000_000_000,
  registrations: ["server_ip", "callback_domain"],
  credentialFields: [credential("merchant")],
  hasSandbox: true,

  async request({ method, amount, reference, description }) {
    const body = await call("request", "/v1/request", {
      merchant: merchantOf(method),
      amount,
      callbackUrl: method.callbackUrl,
      description,
      orderId: reference,
    });
    if (body.result !== 100 || body.trackId === undefined || body.trackId === null) {
      const code = typeof body.result === "number" ? body.result : null;
      throw gatewayRefused(
        ZIBAL_PROVIDER_KEY,
        "request",
        code,
        code !== null && CONFIGURATION.has(code),
      );
    }
    const trackId = String(body.trackId);
    return { providerRef: trackId, redirectUrl: `${HOST}/start/${trackId}` };
  },

  referenceOf: (query) => queryValue(query, "trackId", "trackid") || null,

  verify: ask,
  lookup: ask,
});

/** Verify by the track id alone: what a return and a re-check both ask (#174). */
async function ask({ method, providerRef }: LookupContext): Promise<VerifyAnswer> {
  // The ledger's reference, never the query's: the two are the same string,
  // and the one we hold is the one we know we started.
  const trackId = Number(providerRef);
  const merchant = merchantOf(method);
  const body = await call("verify", "/v1/verify", { merchant, trackId });
  const code = typeof body.result === "number" ? body.result : null;

  if (code === 100 || code === 201) {
    // On a repeat, the amount comes from the inquiry, which reports a
    // payment's state without changing it.
    const facts = code === 100 ? body : await call("inquiry", "/v1/inquiry", { merchant, trackId });
    return {
      kind: "paid",
      amount: typeof facts.amount === "number" ? facts.amount : -1,
      status: code === 100 ? "verified" : "already_verified",
      chargeId: providerRef,
      ...(facts.refNumber !== undefined && facts.refNumber !== null
        ? { bankRef: String(facts.refNumber) }
        : {}),
    };
  }
  if (code === 203) return { kind: "unknown" };
  if (code === 202) {
    // Not paid: `status` 3 is the payer's own cancel, anything else a decline.
    return body.status === 3 || body.status === -1
      ? { kind: "cancelled", status: `status_${body.status}` }
      : { kind: "failed", reason: "declined", status: `status_${body.status ?? "unknown"}` };
  }
  return {
    kind: "failed",
    reason: code !== null && CONFIGURATION.has(code) ? "configuration" : "declined",
    ...(code !== null ? { status: String(code) } : {}),
  };
}
