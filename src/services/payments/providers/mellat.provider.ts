import { logger } from "../../../lib/logger.js";
import { mintOrderId } from "./iran/attempt.js";
import { credential, type GatewayMethod } from "./iran/config.js";
import {
  defineIranGateway,
  gatewayRefused,
  undecided,
  pickReturnFields,
  queryValue,
  type VerifyAnswer,
} from "./iran/gateway.js";
import { callSoap, soapValue } from "./iran/soap.js";
import { tehranTime } from "./iran/tehran-time.js";

/**
 * Behpardakht Mellat (#157): the bank's SOAP gateway. Protocol and sources:
 * `docs/payments-iran-gateways.md#mellat`.
 *
 * - `bpPayRequest` with the terminal, user and password, a numeric order id
 *   unique per terminal, the amount in rials, Tehran's date and time and the
 *   return address answers `"0,<RefId>"`.
 * - The payer's browser must POST `RefId` to `startpay.mellat`: the instance's
 *   own page (`GET /payments/redirect/mellat`) sends it.
 * - The bank posts the payer back with `RefId`, `ResCode` (0 paid, 17
 *   cancelled), `SaleOrderId` and `SaleReferenceId`.
 * - Then `bpVerifyRequest` (0, or 43 "already verified") and `bpSettleRequest`
 *   (0, or 45 "already settled"): verify alone does not move the money. A
 *   settle the bank refuses is reversed (`bpReversalRequest`) and failed.
 *
 * ## The reference binds the order id to the RefId
 *
 * The attempt's reference is `<orderId>:<RefId>`, and the return is read back
 * into the same shape. Verify and settle send the order id, and Mellat reports
 * no amount: the RefId was issued for our amount, so a return is only good if
 * BOTH halves are the ones the bank gave this attempt. A return carrying
 * another order's id names no attempt at all.
 */

export const MELLAT_PROVIDER_KEY = "mellat";
const SERVICE = "https://bpm.shaparak.ir/pgwchannel/services/pgw";
const START_PAY = "https://bpm.shaparak.ir/pgwchannel/startpay.mellat";
const NAMESPACE = "http://interfaces.core.sw.bps.com/";

/** Invalid merchant, credentials, merchant IP, callback domain. */
const CONFIGURATION = new Set(["21", "24", "421", "62"]);
const CANCELLED = "17";
const REVERSED = "48";

const splitRef = (providerRef: string) => {
  const at = providerRef.indexOf(":");
  return { orderId: providerRef.slice(0, at), refId: providerRef.slice(at + 1) };
};

function operation(method: GatewayMethod, stage: string, name: string, params: [string, string][]) {
  return callSoap({
    gateway: MELLAT_PROVIDER_KEY,
    stage,
    url: SERVICE,
    namespace: NAMESPACE,
    operation: name,
    soapAction: "",
    qualified: false,
    params: [
      ["terminalId", method.value("terminal_id")],
      ["userName", method.value("username")],
      ["userPassword", method.value("password")],
      ...params,
    ],
  }).then((xml) => (soapValue(xml, "return") ?? "").trim());
}

/** Verify, settle and reverse take the same three identifiers. */
const ids = (orderId: string, saleReferenceId: string): [string, string][] => [
  ["orderId", orderId],
  ["saleOrderId", orderId],
  ["saleReferenceId", saleReferenceId],
];

export const mellatPaymentProvider = defineIranGateway({
  key: MELLAT_PROVIDER_KEY,
  label: "Behpardakht Mellat",
  unit: "IRR",
  minAmount: 1_000,
  registrations: ["server_ip", "callback_domain"],
  credentialFields: [credential("terminal_id"), credential("username"), credential("password")],
  hasSandbox: false,

  async request({ method, amount, description }) {
    const orderId = String(mintOrderId());
    const t = tehranTime();
    const answer = await operation(method, "pay", "bpPayRequest", [
      ["orderId", orderId],
      ["amount", String(amount)],
      ["localDate", `${t.year}${t.month}${t.day}`],
      ["localTime", `${t.hour}${t.minute}${t.second}`],
      ["additionalData", description],
      ["callBackUrl", method.callbackUrl],
      ["payerId", "0"],
    ]);
    const [code, refId] = answer.split(",").map((part) => part.trim());
    if (code !== "0" || !refId) {
      throw gatewayRefused(MELLAT_PROVIDER_KEY, "pay", code ?? null, CONFIGURATION.has(code ?? ""));
    }
    return { providerRef: `${orderId}:${refId}`, postForm: true };
  },

  redirectForm: (providerRef) => ({
    action: START_PAY,
    fields: { RefId: splitRef(providerRef).refId },
  }),

  referenceOf(query) {
    const orderId = queryValue(query, "SaleOrderId", "saleOrderId");
    const refId = queryValue(query, "RefId", "refId", "RefID");
    return orderId && refId ? `${orderId}:${refId}` : null;
  },

  // What verify, settle and inquiry are asked with: the bank's sale reference
  // is in the return and nowhere else (#174).
  keepFromReturn: (query) =>
    pickReturnFields(query, "SaleOrderId", "RefId", "ResCode", "SaleReferenceId"),

  unpaid(query) {
    const resCode = queryValue(query, "ResCode", "resCode");
    if (resCode === "0" && /^\d+$/.test(queryValue(query, "SaleReferenceId", "saleReferenceId"))) {
      return null;
    }
    return resCode === "17" || resCode === "" || resCode === "0" ? "cancelled" : "failed";
  },

  async verify({ method, query, providerRef }): Promise<VerifyAnswer> {
    const saleReferenceId = queryValue(query, "SaleReferenceId", "saleReferenceId");
    const { orderId } = splitRef(providerRef);

    const verified = await operation(
      method,
      "verify",
      "bpVerifyRequest",
      ids(orderId, saleReferenceId),
    );
    if (verified !== "0" && verified !== "43") {
      if (verified === CANCELLED) return { kind: "cancelled", status: verified };
      if (verified === REVERSED) {
        return { kind: "failed", reason: "declined", status: `verify_${verified}` };
      }
      return undecided(`verify_${verified}`, CONFIGURATION.has(verified));
    }

    const settled = await operation(
      method,
      "settle",
      "bpSettleRequest",
      ids(orderId, saleReferenceId),
    );
    if (settled !== "0" && settled !== "45") {
      logger.error(
        { gateway: MELLAT_PROVIDER_KEY, stage: "settle", code: settled },
        "payment gateway: settle refused, reversing",
      );
      const reversed = await operation(
        method,
        "reverse",
        "bpReversalRequest",
        ids(orderId, saleReferenceId),
      );
      // Given back only where the bank says so: else the money may be with it still.
      if (reversed !== "0" && reversed !== REVERSED) return undecided(`reverse_${reversed}`);
      return { kind: "failed", reason: "declined", status: `settle_${settled}` };
    }
    return {
      kind: "paid",
      // The RefId was issued for our amount and both halves of the reference
      // matched: Mellat reports no amount to compare.
      amount: null,
      status: verified === "43" ? "already_verified" : "verified",
      chargeId: saleReferenceId,
      bankRef: saleReferenceId,
    };
  },
});
