import { constants, createCipheriv, createHash, publicEncrypt, randomBytes } from "node:crypto";
import { credential, type GatewayMethod } from "./iran/config.js";
import {
  codeOf,
  defineIranGateway,
  gatewayRefused,
  undecided,
  pickReturnFields,
  queryValue,
  type VerifyAnswer,
  type VerifyContext,
} from "./iran/gateway.js";
import { callGatewayJson } from "./iran/transport.js";

/**
 * Iran Kish (IKC) (#157): REST v3 with an RSA-sealed authentication envelope.
 * Protocol and sources: `docs/payments-iran-gateways.md#iran-kish`.
 *
 * - `tokenization/make` with the request and, beside it, the envelope: the
 *   hex of `terminalId + password + amount (12 digits) + "00"` encrypted with
 *   AES-128-CBC under a fresh key and IV, and the key followed by the SHA-256
 *   of that ciphertext sealed with IKC's RSA public key (PKCS#1 v1.5). The
 *   ciphertext itself is never sent. The token is bound to the amount.
 * - The payer's browser must POST `tokenIdentity` to `iuiv3/IPG/Index/`: the
 *   instance's own page (`GET /payments/redirect/irankish`) sends it.
 * - The bank posts the payer back with `token`, `responseCode` (00 paid; 17
 *   and 5 abandoned), the RRN and the STAN.
 * - `confirmation/purchase` with the token, RRN and STAN confirms AND settles,
 *   and reports the amount; `duplicateVerify` says it was confirmed before.
 *   `confirmation/reversePurchase` gives the money back.
 */

export const IRANKISH_PROVIDER_KEY = "irankish";
const HOST = "https://ikc.shaparak.ir";
const PAYMENT_PAGE = "https://ikc.shaparak.ir/iuiv3/IPG/Index/";

/** Merchant, acceptor or terminal invalid or inactive, IP, envelope, callback. */
const CONFIGURATION = new Set(["3", "909", "912", "914", "915", "916", "918", "922", "63", "907"]);
const ABANDONED = new Set(["17", "5"]);
const INVALID_TOKEN = "920";
const REVERSED = "2";

interface Answer {
  responseCode?: string | number;
  status?: boolean;
  result?: {
    token?: string;
    responseCode?: string | number;
    amount?: string | number;
    retrievalReferenceNumber?: string;
    duplicateVerify?: boolean;
  } | null;
}

const isHex = (value: string) =>
  value.length > 0 && value.length % 2 === 0 && /^[0-9a-f]+$/i.test(value);
const codeText = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
const ok = (value: unknown) => codeText(value) === "00";

/** The envelope IKC checks the token request by. */
function envelope(method: GatewayMethod, amount: number): { data: string; iv: string } {
  const plainHex = `${method.value("terminal_id")}${method.value("password")}${String(amount).padStart(12, "0")}00`;
  if (!isHex(plainHex)) throw gatewayRefused(IRANKISH_PROVIDER_KEY, "envelope", "not_hex", true);
  const key = randomBytes(16);
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  const sealedText = Buffer.concat([cipher.update(Buffer.from(plainHex, "hex")), cipher.final()]);
  const digest = createHash("sha256").update(sealedText).digest();
  let sealed: Buffer;
  try {
    sealed = publicEncrypt(
      { key: method.value("rsa_public_key"), padding: constants.RSA_PKCS1_PADDING },
      Buffer.concat([key, digest]),
    );
  } catch {
    throw gatewayRefused(IRANKISH_PROVIDER_KEY, "envelope", "public_key", true);
  }
  return { data: sealed.toString("hex"), iv: iv.toString("hex") };
}

/** The confirmation body: our token, and the receipt the bank posted back. */
function receiptOf({ method, query, providerRef }: VerifyContext) {
  return {
    terminalId: method.value("terminal_id"),
    retrievalReferenceNumber: queryValue(
      query,
      "retrievalReferenceNumber",
      "RetrievalReferenceNumber",
    ),
    systemTraceAuditNumber: queryValue(query, "systemTraceAuditNumber", "SystemTraceAuditNumber"),
    tokenIdentity: providerRef,
  };
}

export const irankishPaymentProvider = defineIranGateway({
  key: IRANKISH_PROVIDER_KEY,
  label: "Iran Kish (IKC)",
  unit: "IRR",
  minAmount: 1_000,
  maxAmount: 999_999_999_999,
  registrations: ["server_ip"],
  credentialFields: [
    credential("terminal_id"),
    credential("password"),
    credential("acceptor_id"),
    credential("rsa_public_key", "multiline"),
  ],
  hasSandbox: false,

  async request({ method, amount }) {
    const authenticationEnvelope = envelope(method, amount);
    const body = await callGatewayJson<Answer>({
      gateway: IRANKISH_PROVIDER_KEY,
      stage: "token",
      url: `${HOST}/api/v3/tokenization/make`,
      json: {
        request: {
          acceptorId: method.value("acceptor_id"),
          amount,
          billInfo: null,
          paymentId: null,
          requestId: randomBytes(10).toString("hex"),
          requestTimestamp: Math.floor(Date.now() / 1000),
          revertUri: method.callbackUrl,
          terminalId: method.value("terminal_id"),
          transactionType: "Purchase",
        },
        authenticationEnvelope,
      },
    });
    const token = body.result?.token;
    if (!ok(body.responseCode) || body.status !== true || typeof token !== "string" || !token) {
      const code = codeText(body.responseCode) || null;
      throw gatewayRefused(
        IRANKISH_PROVIDER_KEY,
        "token",
        code,
        code !== null && CONFIGURATION.has(code),
      );
    }
    return { providerRef: token, postForm: true };
  },

  redirectForm: (providerRef) => ({ action: PAYMENT_PAGE, fields: { tokenIdentity: providerRef } }),

  referenceOf: (query) => queryValue(query, "token", "Token", "tokenIdentity") || null,

  // The receipt the confirmation is asked with exists only in the return (#174).
  keepFromReturn: (query) =>
    pickReturnFields(
      query,
      "token",
      "responseCode",
      "retrievalReferenceNumber",
      "systemTraceAuditNumber",
    ),

  unpaid(query) {
    const returned = codeText(queryValue(query, "responseCode", "ResponseCode"));
    if (returned === "00") return null;
    return returned === "" || ABANDONED.has(returned) ? "cancelled" : "failed";
  },

  async verify(context): Promise<VerifyAnswer> {
    const body = await callGatewayJson<Answer>({
      gateway: IRANKISH_PROVIDER_KEY,
      stage: "confirm",
      url: `${HOST}/api/v3/confirmation/purchase`,
      json: receiptOf(context),
    });
    const result = body.result ?? null;
    if (ok(body.responseCode) && body.status !== false && result && ok(result.responseCode)) {
      const amount = codeOf(result.amount);
      const rrn = result.retrievalReferenceNumber || receiptOf(context).retrievalReferenceNumber;
      return {
        kind: "paid",
        // The token was sealed to our amount. Where IKC reports one, the kit
        // compares it too, and reverses a difference if IKC still allows it.
        amount,
        status: result.duplicateVerify ? "already_confirmed" : "confirmed",
        chargeId: context.providerRef,
        ...(rrn ? { bankRef: rrn } : {}),
      };
    }
    const code = codeText(result?.responseCode) || codeText(body.responseCode);
    if (code === INVALID_TOKEN) return { kind: "unknown" };
    if (ABANDONED.has(code)) return { kind: "cancelled", status: code };
    if (code === REVERSED) return { kind: "failed", reason: "declined", status: code };
    return undecided(code, CONFIGURATION.has(code));
  },

  async reverse(context) {
    await callGatewayJson<Answer>({
      gateway: IRANKISH_PROVIDER_KEY,
      stage: "reverse",
      url: `${HOST}/api/v3/confirmation/reversePurchase`,
      json: receiptOf(context),
    });
  },
});
