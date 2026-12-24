import { createCipheriv } from "node:crypto";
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
import { callGatewayJson, unreachable } from "./iran/transport.js";

/**
 * Sadad, Bank Melli's gateway (#157): the "VPG" REST API. Protocol and sources:
 * `docs/payments-iran-gateways.md#sadad`.
 *
 * - `PaymentRequest` with the merchant and terminal, a numeric order id, the
 *   amount in rials, Tehran's local time, the return address and `SignData`,
 *   the TripleDES of `"{TerminalId};{OrderId};{Amount}"` under the terminal
 *   key, answers `ResCode` 0 and a `Token`.
 * - The payer follows `/VPG/Purchase?Token=` and the bank posts them back with
 *   `token`, `OrderId` and `ResCode` (0 paid).
 * - `Advice/Verify` with the token and its TripleDES REPORTS the amount and the
 *   order id; both are compared with the attempt. There is no settle step.
 *
 * ## What is not known, and how it is handled
 *
 * Sadad documents no "already verified" code and no reverse. A replayed return
 * is answered from our own confirmed row, but a verify that timed out AFTER
 * Sadad verified would be answered, the next time, with a refusal we cannot
 * tell from a real one. So a code that is not a known, final refusal leaves
 * the attempt PENDING (502) for a person to reconcile, rather than failing a
 * payment the payer may have made.
 */

export const SADAD_PROVIDER_KEY = "sadad";
const HOST = "https://sadad.shaparak.ir/VPG";

/** Invalid SignData, IP not declared (two codes), domain not declared, invalid return URL. */
const CONFIGURATION = new Set([1025, 1003, 1029, 1030, 1023]);
/** Final refusals: the token unknown, or reversed after its deadline. */
const INVALID_TOKEN = 1103;
const REVERSED = 1105;

interface Answer {
  ResCode?: number | string;
  Token?: string;
  Amount?: number | string;
  OrderId?: number | string;
  RetrivalRefNo?: string;
  SystemTraceNo?: string;
}

/** TripleDES (ECB, PKCS#7) under the base64 terminal key, as Sadad signs. */
function sign(method: GatewayMethod, text: string): string {
  const key = Buffer.from(method.value("terminal_key"), "base64");
  const algorithm = key.length === 24 ? "des-ede3" : key.length === 16 ? "des-ede" : null;
  if (!algorithm) throw gatewayRefused(SADAD_PROVIDER_KEY, "sign", "key_length", true);
  const cipher = createCipheriv(algorithm, key, null);
  return Buffer.concat([cipher.update(text, "utf8"), cipher.final()]).toString("base64");
}

/**
 * `MM/DD/YYYY h:mm:ss am`, Tehran time: PHP's `m/d/Y g:i:s a`, the form the
 * drivers that work send (the hour unpadded, the meridiem in lower case).
 * The drivers disagree and Sadad appears to read it leniently; this is the
 * one most of them agree on.
 */
function localDateTime(now: Date): string {
  const t = tehranTime(now);
  const hour24 = Number(t.hour);
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${t.month}/${t.day}/${t.year} ${hour12}:${t.minute}:${t.second} ${hour24 < 12 ? "am" : "pm"}`;
}

const splitRef = (providerRef: string) => {
  const at = providerRef.indexOf(":");
  return { orderId: providerRef.slice(0, at), token: providerRef.slice(at + 1) };
};

export const sadadPaymentProvider = defineIranGateway({
  key: SADAD_PROVIDER_KEY,
  label: "Sadad (Bank Melli)",
  unit: "IRR",
  minAmount: 1_000,
  registrations: ["server_ip", "callback_domain"],
  credentialFields: [
    credential("merchant_id"),
    credential("terminal_id"),
    credential("terminal_key"),
  ],
  hasSandbox: false,

  async request({ method, amount }) {
    const orderId = String(mintOrderId());
    const terminalId = method.value("terminal_id");
    const body = await callGatewayJson<Answer>({
      gateway: SADAD_PROVIDER_KEY,
      stage: "request",
      url: `${HOST}/api/v0/Request/PaymentRequest`,
      json: {
        MerchantId: method.value("merchant_id"),
        TerminalId: terminalId,
        Amount: amount,
        OrderId: Number(orderId),
        LocalDateTime: localDateTime(new Date()),
        ReturnUrl: method.callbackUrl,
        SignData: sign(method, `${terminalId};${orderId};${amount}`),
      },
    });
    const code = codeOf(body.ResCode);
    if (code !== 0 || typeof body.Token !== "string" || !body.Token) {
      throw gatewayRefused(
        SADAD_PROVIDER_KEY,
        "request",
        code,
        code !== null && CONFIGURATION.has(code),
      );
    }
    return {
      providerRef: `${orderId}:${body.Token}`,
      redirectUrl: `${HOST}/Purchase?Token=${encodeURIComponent(body.Token)}`,
    };
  },

  referenceOf(query) {
    const orderId = queryValue(query, "OrderId", "orderId", "orderid");
    const token = queryValue(query, "token", "Token");
    return orderId && token ? `${orderId}:${token}` : null;
  },

  async verify(context): Promise<VerifyAnswer> {
    const returned = codeOf(queryValue(context.query, "ResCode", "rescode", "resCode"));
    if (returned !== 0) return { kind: "cancelled", status: String(returned ?? "not_paid") };
    return ask(context);
  },

  // The same question by our reference alone, for the re-check (#174).
  lookup: ask,
});

/** Verify by the token alone: what a return and a re-check both ask (#174). */
async function ask({ method, providerRef }: LookupContext): Promise<VerifyAnswer> {
  const { orderId, token } = splitRef(providerRef);
  const body = await callGatewayJson<Answer>({
    gateway: SADAD_PROVIDER_KEY,
    stage: "verify",
    url: `${HOST}/api/v0/Advice/Verify`,
    json: { Token: token, SignData: sign(method, token) },
  });
  const code = codeOf(body.ResCode);
  if (code === 0) {
    const amount = codeOf(body.Amount);
    if (amount === null) throw unreachable();
    if (String(codeOf(body.OrderId)) !== orderId) {
      logger.error(
        { gateway: SADAD_PROVIDER_KEY, stage: "verify" },
        "payment gateway: verified a token for another order",
      );
      return { kind: "failed", reason: "declined", status: "order_mismatch" };
    }
    const receipt = body.RetrivalRefNo ? String(body.RetrivalRefNo) : token;
    return {
      kind: "paid",
      amount,
      status: "verified",
      chargeId: receipt,
      bankRef: receipt,
    };
  }
  if (code === INVALID_TOKEN) return { kind: "unknown" };
  if (code === REVERSED) return { kind: "failed", reason: "declined", status: String(code) };
  if (code !== null && CONFIGURATION.has(code)) {
    return { kind: "failed", reason: "configuration", status: String(code) };
  }
  // Neither a yes nor a refusal we can call final: see the note above.
  logger.warn(
    { gateway: SADAD_PROVIDER_KEY, stage: "verify", code },
    "payment gateway: an answer left for reconciliation",
  );
  throw unreachable();
}
