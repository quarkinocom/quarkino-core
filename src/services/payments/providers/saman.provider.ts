import { logger } from "../../../lib/logger.js";
import { credential } from "./iran/config.js";
import {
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
 * Saman Electronic Payment, SEP (#63, #157): the OnlinePG REST API.
 * Protocol and sources: `docs/payments-iran-gateways.md#saman`.
 *
 * - Token: `POST /onlinepg/onlinepg` with `action: "token"`, the terminal, the
 *   amount in rials, our attempt's id as `ResNum` and the return address.
 * - The payer follows `GET /OnlinePG/SendToken?token=…`; SEP then POSTs the
 *   payer back with `Token`, `RefNum`, `State` and `Status` (2 = paid, 1 =
 *   cancelled).
 * - Verify: `POST /verifyTxnRandomSessionkey/ipg/VerifyTransaction` with the
 *   receipt (`RefNum`) and the terminal. It REPORTS the amount rather than
 *   being given it, so the kit compares it, and a verified amount that is not
 *   the attempt's is reversed (`ReverseTransaction`, within 50 minutes).
 *
 * 🔒 SEP verifies the same receipt as often as asked, so a receipt is only
 * worth one attempt because the settlement holds it as the charge id, unique
 * per provider. A return naming a receipt that already paid another attempt
 * settles nothing.
 *
 * No sandbox exists; the terminal's server address must be registered with SEP
 * (token code 8, verify code -106).
 */

export const SAMAN_PROVIDER_KEY = "saman";
const HOST = "https://sep.shaparak.ir";

/** Verify's codes: 0 verified now, 2 verified by an earlier call. */
const VERIFIED = new Set([0, 2]);
/** Asked over 30 minutes after the payment: SEP has given it back. */
const REVERSED = -6;
/** Codes that are the instance's to fix, not the payer's. */
const CONFIGURATION = new Set([8, 12, -104, -105, -106]);
/** Callback `Status` values: 1 cancelled by the payer, 4 timed out. */
const PAYER_LEFT = new Set(["1", "4"]);

interface VerifyResponse {
  ResultCode?: number;
  Success?: boolean;
  TransactionDetail?: {
    RefNum?: string;
    RRN?: string | number;
    TerminalNumber?: number | string;
    OrginalAmount?: number;
    AffectiveAmount?: number;
  } | null;
}

function receiptCall(context: VerifyContext, path: string, stage: string) {
  return callGatewayJson<VerifyResponse>({
    gateway: SAMAN_PROVIDER_KEY,
    stage,
    url: `${HOST}/verifyTxnRandomSessionkey/ipg/${path}`,
    json: {
      RefNum: queryValue(context.query, "RefNum", "refnum", "REFNUM"),
      TerminalNumber: Number(context.method.value("terminal_id")),
    },
  });
}

export const samanPaymentProvider = defineIranGateway({
  key: SAMAN_PROVIDER_KEY,
  label: "Saman (SEP)",
  unit: "IRR",
  minAmount: 1_000,
  registrations: ["server_ip"],
  credentialFields: [credential("terminal_id")],
  hasSandbox: false,

  async request({ method, amount, reference }) {
    const body = await callGatewayJson<{ status?: number; token?: string; errorCode?: string }>({
      gateway: SAMAN_PROVIDER_KEY,
      stage: "token",
      url: `${HOST}/onlinepg/onlinepg`,
      json: {
        action: "token",
        TerminalId: method.value("terminal_id"),
        Amount: amount,
        // Our attempt's id: unique, and within SEP's 50 characters.
        ResNum: reference,
        RedirectUrl: method.callbackUrl,
      },
    });
    if (body.status !== 1 || typeof body.token !== "string" || !body.token) {
      const code = body.errorCode !== undefined ? Number(body.errorCode) : null;
      throw gatewayRefused(
        SAMAN_PROVIDER_KEY,
        "token",
        code,
        code !== null && CONFIGURATION.has(code),
      );
    }
    return {
      providerRef: body.token,
      redirectUrl: `${HOST}/OnlinePG/SendToken?token=${encodeURIComponent(body.token)}`,
    };
  },

  referenceOf: (query) => queryValue(query, "Token", "token") || null,

  // The receipt number verify is asked with exists only in the return (#174).
  keepFromReturn: (query) => pickReturnFields(query, "RefNum", "Status"),

  // SEP sends an empty RefNum for every payment that did not go through, and
  // there is nothing to verify.
  unpaid(query) {
    if (queryValue(query, "RefNum", "refnum", "REFNUM")) return null;
    return PAYER_LEFT.has(queryValue(query, "Status", "status")) ? "cancelled" : "failed";
  },

  async verify(context): Promise<VerifyAnswer> {
    const refNum = queryValue(context.query, "RefNum", "refnum", "REFNUM");
    const body = await receiptCall(context, "VerifyTransaction", "verify");
    const code = typeof body.ResultCode === "number" ? body.ResultCode : null;
    const detail = body.TransactionDetail ?? null;
    if (code === null || !VERIFIED.has(code) || !detail) {
      if (code === -2) return { kind: "unknown" };
      if (code === REVERSED) return { kind: "failed", reason: "declined", status: String(code) };
      return undecided(code, code !== null && CONFIGURATION.has(code));
    }
    // 🔒 The receipt verified must be the one asked about, on our terminal.
    if (
      detail.RefNum !== refNum ||
      String(detail.TerminalNumber) !== context.method.value("terminal_id")
    ) {
      logger.error({ gateway: SAMAN_PROVIDER_KEY }, "saman: verify answered about another receipt");
      return { kind: "unknown" };
    }
    const paid = detail.AffectiveAmount ?? detail.OrginalAmount;
    // No amount to compare is not another amount: neither confirmed nor given back.
    if (typeof paid !== "number") return undecided("no_amount");
    return {
      kind: "paid",
      amount: paid,
      status: code === 0 ? "verified" : "already_verified",
      chargeId: refNum,
      ...(detail.RRN !== undefined ? { bankRef: String(detail.RRN) } : {}),
    };
  },

  async reverse(context) {
    const body = await receiptCall(context, "ReverseTransaction", "reverse");
    if (body.ResultCode !== 0) throw new Error(`saman: reverse refused (${body.ResultCode})`);
  },
});
