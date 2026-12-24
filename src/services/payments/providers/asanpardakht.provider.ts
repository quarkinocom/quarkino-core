import { logger } from "../../../lib/logger.js";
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
import { callGateway, unreachable } from "./iran/transport.js";

/**
 * Asan Pardakht (AP) (#157): REST v1, where the HTTP status IS the answer and
 * its meaning depends on the operation. Protocol and sources:
 * `docs/payments-iran-gateways.md#asan-pardakht`.
 *
 * - `POST /v1/Token` (the `usr` and `pwd` headers on every call) with a
 *   numeric invoice id, the amount in rials, Tehran's date and the return
 *   address answers 200 and the `RefId`.
 * - The payer's browser must POST `RefId` to `asan.shaparak.ir`: the
 *   instance's own page (`GET /payments/redirect/asanpardakht`) sends it.
 * - What AP sends back is not documented, so nothing it sends is read. The
 *   return address carries OUR attempt's id, and the attempt holds the rest.
 * - `GET /v1/TranResult` by invoice reports the amount and the RefId; both are
 *   compared BEFORE anything is verified: a payment that is not ours to take
 *   is never verified, and AP returns it. Then `Verify` (472, 473, 475: already
 *   verified) and `Settlement` (474, 476: already settled).
 *
 * The attempt's reference is `<invoiceId>:<RefId>`.
 */

export const ASANPARDAKHT_PROVIDER_KEY = "asanpardakht";
const API = "https://ipgrest.asanpardakht.ir/v1";
const PAYMENT_PAGE = "https://asan.shaparak.ir/";
const ATTEMPT_PARAM = "attempt";

/** Token: bad username or password, machine IP not allowed. */
const CONFIGURATION = new Set([473, 474]);
const VERIFIED_BEFORE = new Set([472, 473, 475]);
const SETTLED_BEFORE = new Set([474, 476]);
const NOT_FOUND = 472;

interface TranResult {
  amount?: number | string;
  refID?: string;
  RefID?: string;
  payGateTranID?: number | string;
  payGateTranId?: number | string;
  rrn?: string;
}

const splitRef = (providerRef: string) => {
  const at = providerRef.indexOf(":");
  return { invoice: providerRef.slice(0, at), refId: providerRef.slice(at + 1) };
};

async function call(
  method: GatewayMethod,
  stage: string,
  path: string,
  init: { get?: Record<string, string>; json?: object },
) {
  const query = init.get ? `?${new URLSearchParams(init.get).toString()}` : "";
  const response = await callGateway({
    gateway: ASANPARDAKHT_PROVIDER_KEY,
    stage,
    url: `${API}${path}${query}`,
    method: init.get ? "GET" : "POST",
    headers: { usr: method.value("username"), pwd: method.value("password") },
    ...(init.json ? { json: init.json } : {}),
  });
  // AP's own words for "the outcome is unknown, ask again".
  if (response.status >= 500) throw unreachable();
  return response;
}

/** The return address, with our attempt's id added. */
function returnAddress(callbackUrl: string, attemptId: string): string {
  const url = new URL(callbackUrl);
  url.searchParams.set(ATTEMPT_PARAM, attemptId);
  return url.toString();
}

export const asanpardakhtPaymentProvider = defineIranGateway({
  key: ASANPARDAKHT_PROVIDER_KEY,
  label: "Asan Pardakht (AP)",
  unit: "IRR",
  minAmount: 1_000,
  registrations: ["server_ip"],
  credentialFields: [
    credential("username"),
    credential("password"),
    credential("merchant_configuration_id"),
  ],
  hasSandbox: false,

  async request({ method, amount, reference }) {
    const invoice = String(mintOrderId());
    const t = tehranTime();
    const response = await call(method, "token", "/Token", {
      json: {
        serviceTypeId: 1,
        merchantConfigurationId: Number(method.value("merchant_configuration_id")),
        localInvoiceId: Number(invoice),
        amountInRials: amount,
        localDate: `${t.year}${t.month}${t.day} ${t.hour}${t.minute}${t.second}`,
        callbackURL: returnAddress(method.callbackUrl, reference),
        paymentId: "0",
        additionalData: "",
      },
    });
    const refId = response.text.trim().replace(/^"|"$/g, "");
    if (response.status !== 200 || !/^[\w-]+$/.test(refId)) {
      throw gatewayRefused(
        ASANPARDAKHT_PROVIDER_KEY,
        "token",
        response.status,
        CONFIGURATION.has(response.status),
      );
    }
    return { providerRef: `${invoice}:${refId}`, postForm: true };
  },

  redirectForm: (providerRef) => ({
    action: PAYMENT_PAGE,
    fields: { RefId: splitRef(providerRef).refId },
  }),

  // AP's return is not documented: nothing in it names the attempt but our own id.
  referenceOf: () => null,
  attemptOf: (query) => queryValue(query, ATTEMPT_PARAM) || null,

  verify: ask,
  lookup: ask,
  // AP settles a payment nobody verified after 12 hours, on its own: it is
  // asked for a day, hourly once the instance's window has passed (#174).
  recheckWindowMs: 24 * 60 * 60 * 1000,
  recheckEveryMs: 60 * 60 * 1000,
});

/** TranResult by our invoice, then Verify and Settlement: what a return and a re-check both ask (#174). */
async function ask({ method, providerRef, amount }: LookupContext): Promise<VerifyAnswer> {
  const { invoice, refId } = splitRef(providerRef);
  const merchantConfigurationId = method.value("merchant_configuration_id");
  const found = await call(method, "result", "/TranResult", {
    get: { merchantConfigurationId, localInvoiceId: invoice },
  });
  // Not found, or not paid: the payer left the bank's page.
  if (found.status === NOT_FOUND) return { kind: "cancelled", status: "not_paid" };
  if (found.status !== 200) {
    return {
      kind: "failed",
      reason: CONFIGURATION.has(found.status) ? "configuration" : "declined",
      status: `result_${found.status}`,
    };
  }
  let result: TranResult;
  try {
    result = JSON.parse(found.text) as TranResult;
  } catch {
    throw unreachable();
  }
  const reported = codeOf(result.amount);
  const payGateTranId = codeOf(result.payGateTranID ?? result.payGateTranId);
  if (reported === null || payGateTranId === null) throw unreachable();
  if ((result.refID ?? result.RefID) !== refId) {
    logger.error(
      { gateway: ASANPARDAKHT_PROVIDER_KEY, stage: "result" },
      "payment gateway: a result for another RefId",
    );
    return { kind: "failed", reason: "declined", status: "ref_mismatch" };
  }
  // Not ours to take: never verified, so AP gives it back.
  if (reported !== amount) return { kind: "failed", reason: "amount_mismatch", status: "result" };

  const ids = { merchantConfigurationId: Number(merchantConfigurationId), payGateTranId };
  const verified = await call(method, "verify", "/Verify", { json: ids });
  if (verified.status !== 200 && !VERIFIED_BEFORE.has(verified.status)) {
    return { kind: "failed", reason: "declined", status: `verify_${verified.status}` };
  }
  const settled = await call(method, "settle", "/Settlement", { json: ids });
  if (settled.status !== 200 && !SETTLED_BEFORE.has(settled.status)) {
    // Verified and not settled: AP has Shaparak settle it within hours. The
    // money is taken either way, so it is not failed; ask again later.
    throw unreachable();
  }
  return {
    kind: "paid",
    amount: reported,
    status: verified.status === 200 ? "verified" : "already_verified",
    chargeId: String(payGateTranId),
    ...(result.rrn ? { bankRef: String(result.rrn) } : {}),
  };
}
