import { credential, type GatewayMethod } from "./iran/config.js";
import {
  codeOf,
  defineIranGateway,
  gatewayRefused,
  undecided,
  pickReturnFields,
  queryValue,
  type VerifyAnswer,
} from "./iran/gateway.js";
import { callGatewayJson, unreachable } from "./iran/transport.js";

/**
 * BitPay, bitpay.ir (#157): the Iranian rial intermediary, not the crypto
 * processor of the same name. Protocol and sources:
 * `docs/payments-iran-gateways.md#bitpay`.
 *
 * - `POST /payment/gateway-send` (form-encoded) with the API key, the amount
 *   in rials and the return address answers a bare number: above zero it is
 *   the payment's `id_get`, below zero a refusal code.
 * - The payer follows `/payment/gateway-{id_get}-get` and comes back by GET
 *   with `id_get` and `trans_id`.
 * - `POST /payment/gateway-result-second` with `json=1` REPORTS the amount:
 *   `status` 1 is verified, 11 already verified.
 * - The test host is the same paths under `/payment-test/`.
 */

export const BITPAY_IR_PROVIDER_KEY = "bitpay_ir";
const LIVE = "https://bitpay.ir/payment";
const TEST = "https://bitpay.ir/payment-test";

/** Create: an invalid key, a gateway not found or pending approval. */
const CONFIGURATION_CREATE = new Set([-1, -4]);

const base = (method: GatewayMethod) => (method.sandbox ? TEST : LIVE);

export const bitpayIrPaymentProvider = defineIranGateway({
  key: BITPAY_IR_PROVIDER_KEY,
  label: "BitPay (bitpay.ir)",
  unit: "IRR",
  minAmount: 1_000,
  credentialFields: [credential("api_key")],
  hasSandbox: true,

  async request({ method, amount, description }) {
    const answer = await callGatewayJson<unknown>({
      gateway: BITPAY_IR_PROVIDER_KEY,
      stage: "send",
      url: `${base(method)}/gateway-send`,
      form: {
        api: method.value("api_key"),
        amount: String(amount),
        redirect: method.callbackUrl,
        description,
      },
    });
    const idGet = typeof answer === "number" ? answer : Number(answer);
    if (!Number.isSafeInteger(idGet) || idGet <= 0) {
      const code = Number.isFinite(idGet) ? idGet : null;
      throw gatewayRefused(
        BITPAY_IR_PROVIDER_KEY,
        "send",
        code,
        code !== null && CONFIGURATION_CREATE.has(code),
      );
    }
    return { providerRef: String(idGet), redirectUrl: `${base(method)}/gateway-${idGet}-get` };
  },

  referenceOf: (query) => queryValue(query, "id_get") || null,

  // The transaction id verify is asked with exists only in the return (#174).
  keepFromReturn: (query) => pickReturnFields(query, "id_get", "trans_id"),

  unpaid(query) {
    const transId = queryValue(query, "trans_id");
    return /^\d+$/.test(transId) && transId !== "0" ? null : "cancelled";
  },

  async verify({ method, query, providerRef }): Promise<VerifyAnswer> {
    const transId = queryValue(query, "trans_id");
    const body = await callGatewayJson<{ status?: number | string; amount?: number | string }>({
      gateway: BITPAY_IR_PROVIDER_KEY,
      stage: "verify",
      url: `${base(method)}/gateway-result-second`,
      form: { api: method.value("api_key"), trans_id: transId, id_get: providerRef, json: "1" },
    });
    const status = codeOf(body.status);
    if (status === 1 || status === 11) {
      const amount = codeOf(body.amount);
      // An amount it does not report cannot be compared: leave the attempt pending.
      if (amount === null) throw unreachable();
      return {
        kind: "paid",
        amount,
        status: status === 1 ? "verified" : "already_verified",
        chargeId: transId,
        bankRef: transId,
      };
    }
    // -4: no such transaction, or not a successful one. The rest are of the
    // request (the key, a malformed id), and say nothing of the payment.
    if (status === -4) return { kind: "failed", reason: "declined", status: "-4" };
    return undecided(status, status === -1);
  },
});
