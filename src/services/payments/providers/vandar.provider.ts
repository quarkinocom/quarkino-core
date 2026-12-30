import { credential } from "./iran/config.js";
import {
  codeOf,
  defineIranGateway,
  gatewayRefused,
  undecided,
  queryValue,
  type VerifyAnswer,
  type LookupContext,
  type VerifyContext,
} from "./iran/gateway.js";
import { callGatewayAnswer, unreachable } from "./iran/transport.js";

/**
 * Vandar (#157): IPG v4. Protocol and sources:
 * `docs/payments-iran-gateways.md#vandar`.
 *
 * - `POST /api/v4/send` with the API key, the amount in rials and the return
 *   address answers a `token`; the payer follows `/v4/{token}` and comes back
 *   by GET with `token` and `payment_status` (`OK` or `FAILED`).
 * - `POST /api/v4/verify` REPORTS the amount, and answers only once per
 *   transaction. A later call is refused, so "already verified" is read from
 *   `POST /api/v4/transaction`, whose `code` 2 says so and whose `amount`
 *   the kit compares.
 * - The amount compared is `amount`, what the payer paid. Where an operator
 *   has Vandar charge its fee to the payer, that includes the fee and the
 *   kit refuses the payment: charge the fee to the merchant.
 * - Refusals come as Persian sentences, not codes, but for the limits: no
 *   sentence is read, only the HTTP status, `status` and a limit's `code`. No sandbox is public.
 */

export const VANDAR_PROVIDER_KEY = "vandar";
const HOST = "https://ipg.vandar.io";
/** `IPG_TRANSACTION_AMOUNT_LIMIT_EXCEEDED` and its two daily siblings. */
const LIMIT_CODE = /^IPG_[A-Z_]+_LIMIT_EXCEEDED$/;

interface VandarAnswer {
  status?: number | string;
  token?: string;
  amount?: string | number;
  transId?: string | number;
  code?: number | string;
}

/** Vandar reports amounts as strings ("1000.00"); one it does not report leaves the attempt pending. */
const amountOf = (value: string | number | undefined): number => {
  const n = typeof value === "number" ? value : Number(value);
  if (value === undefined || value === "" || !Number.isFinite(n)) throw unreachable();
  return n;
};

function call(context: Pick<VerifyContext, "method">, stage: string, path: string, json: object) {
  return callGatewayAnswer<VandarAnswer>({
    gateway: VANDAR_PROVIDER_KEY,
    stage,
    url: `${HOST}${path}`,
    json: { api_key: context.method.value("api_key"), ...json },
  });
}

export const vandarPaymentProvider = defineIranGateway({
  key: VANDAR_PROVIDER_KEY,
  label: "Vandar",
  unit: "IRR",
  minAmount: 1_000,
  registrations: ["server_ip", "callback_domain"],
  credentialFields: [credential("api_key")],
  hasSandbox: false,

  async request({ method, amount, reference, description }) {
    const { status, body } = await call({ method }, "send", "/api/v4/send", {
      amount,
      callback_url: method.callbackUrl,
      factorNumber: reference,
      description: description.slice(0, 255),
    });
    if (
      status !== 200 ||
      codeOf(body.status) !== 1 ||
      typeof body.token !== "string" ||
      !body.token
    ) {
      // Vandar names a refusal in a sentence; an authentication or validation
      // status is the instance's to fix, anything else the gateway's. Its three
      // limits (this amount, and the day's count and total) are a 422 too, and
      // carry a code: they refuse this payment, and the next may pass.
      const overLimit = typeof body.code === "string" && LIMIT_CODE.test(body.code);
      throw gatewayRefused(
        VANDAR_PROVIDER_KEY,
        "send",
        overLimit ? String(body.code) : status,
        !overLimit && (status === 401 || status === 422),
      );
    }
    return { providerRef: body.token, redirectUrl: `${HOST}/v4/${encodeURIComponent(body.token)}` };
  },

  referenceOf: (query) => queryValue(query, "token") || null,

  unpaid: (query) => (queryValue(query, "payment_status") === "OK" ? null : "cancelled"),

  verify: ask,
  // Verify, then the transaction lookup, by the token alone (#174).
  lookup: ask,
});

/** Verify, or what became of the payment: what a return and a re-check both ask (#174). */
async function ask(context: LookupContext): Promise<VerifyAnswer> {
  const token = context.providerRef;
  const verified = await call(context, "verify", "/api/v4/verify", { token });
  if (verified.status === 200 && codeOf(verified.body.status) === 1) {
    return {
      kind: "paid",
      amount: amountOf(verified.body.amount),
      status: "verified",
      chargeId: token,
      ...(verified.body.transId !== undefined ? { bankRef: String(verified.body.transId) } : {}),
    };
  }
  // Verify answers once: ask what became of the payment instead.
  const { body: info } = await call(context, "transaction", "/api/v4/transaction", { token });
  const code = codeOf(info.code);
  switch (code) {
    case 2:
      return {
        kind: "paid",
        amount: amountOf(info.amount),
        status: "already_verified",
        chargeId: token,
        ...(info.transId !== undefined ? { bankRef: String(info.transId) } : {}),
      };
    case 0:
      return { kind: "unknown" };
    case 3:
      return { kind: "failed", reason: "declined", status: "expired" };
    case 4:
      return { kind: "failed", reason: "declined", status: "code_4" };
    default:
      return undecided(`code_${code ?? "none"}`);
  }
}
