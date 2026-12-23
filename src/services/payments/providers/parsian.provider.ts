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
import { callSoap, soapValue, type SoapValue } from "./iran/soap.js";
import { unreachable } from "./iran/transport.js";

/**
 * Parsian (PEC) (#157): the bank's ASMX SOAP services. Protocol and sources:
 * `docs/payments-iran-gateways.md#parsian`.
 *
 * - `SalePaymentRequest` with the merchant PIN (`LoginAccount`), the amount in
 *   rials, a numeric order id and the return address answers `Status` 0 and a
 *   `Token` above zero.
 * - The payer follows `/NewIPG/?Token=` and the bank posts them back with
 *   `Token`, `status` (0 paid, -138 cancelled), `OrderId` and `RRN`.
 * - `ConfirmPayment` with the PIN and OUR token moves the money: `Status` 0
 *   with an `RRN`, or -1533 "already confirmed". It neither takes nor reports
 *   an amount: the token was issued for ours, and the return names the attempt
 *   only through the token the bank gave it.
 *
 * Tokens and order ids are 64-bit: they stay strings and never pass through
 * `Number`.
 */

export const PARSIAN_PROVIDER_KEY = "parsian";
const SERVICES = "https://pec.shaparak.ir/NewIPGServices";
const NAMESPACES = "https://pec.Shaparak.ir/NewIPGServices"; // the capital S is the WSDL's
const START = "https://pec.shaparak.ir/NewIPG/";

/** Invalid credentials, an IP address the bank cannot read. */
const CONFIGURATION = new Set([-101, -128]);
const ALREADY_CONFIRMED = new Set([-1533, 2]);
const CANCELLED = -138;
/** A token the bank does not know. */
const UNKNOWN_TOKEN = new Set([-131]);

function service(
  method: GatewayMethod,
  stage: string,
  path: string,
  namespacePath: string,
  name: string,
  params: [string, SoapValue][],
) {
  const namespace = `${NAMESPACES}/${namespacePath}`;
  return callSoap({
    gateway: PARSIAN_PROVIDER_KEY,
    stage,
    url: `${SERVICES}/${path}`,
    namespace,
    operation: name,
    soapAction: `${namespace}/${name}`,
    wrapper: "requestData",
    qualified: true,
    params: [["LoginAccount", method.value("pin")], ...params],
  });
}

const positiveDigits = (value: string | null): value is string =>
  value !== null && /^\d+$/.test(value) && !/^0+$/.test(value);

export const parsianPaymentProvider = defineIranGateway({
  key: PARSIAN_PROVIDER_KEY,
  label: "Parsian (PEC)",
  unit: "IRR",
  minAmount: 1_000,
  credentialFields: [credential("pin")],
  hasSandbox: false,

  async request({ method, amount, description }) {
    const xml = await service(
      method,
      "sale",
      "Sale/SaleService.asmx",
      "Sale/SaleService",
      "SalePaymentRequest",
      [
        ["Amount", amount],
        ["OrderId", String(mintOrderId())],
        ["CallBackUrl", method.callbackUrl],
        ["AdditionalData", description],
      ],
    );
    const status = codeOf(soapValue(xml, "Status"));
    const token = soapValue(xml, "Token");
    if (status !== 0 || !positiveDigits(token)) {
      throw gatewayRefused(
        PARSIAN_PROVIDER_KEY,
        "sale",
        status,
        status !== null && CONFIGURATION.has(status),
      );
    }
    return { providerRef: token, redirectUrl: `${START}?Token=${token}` };
  },

  referenceOf: (query) => queryValue(query, "Token", "token") || null,

  async verify(context): Promise<VerifyAnswer> {
    const returned = codeOf(queryValue(context.query, "status", "Status"));
    if (returned !== 0) {
      return returned === CANCELLED || returned === null
        ? { kind: "cancelled", status: String(returned ?? "not_paid") }
        : { kind: "failed", reason: "declined", status: String(returned) };
    }
    return ask(context);
  },

  // The same question by our reference alone, for the re-check (#174).
  lookup: ask,
});

/** Confirm by the token alone: what a return and a re-check both ask (#174). */
async function ask({ method, providerRef }: LookupContext): Promise<VerifyAnswer> {
  const xml = await service(
    method,
    "confirm",
    "Confirm/ConfirmService.asmx",
    "Confirm/ConfirmService",
    "ConfirmPayment",
    [["Token", providerRef]],
  );
  const status = codeOf(soapValue(xml, "Status"));
  const rrn = soapValue(xml, "RRN");
  if (status === 0) {
    // A confirmation without its receipt number is not one: ask again later.
    if (!positiveDigits(rrn)) throw unreachable();
    return {
      kind: "paid",
      amount: null,
      status: "confirmed",
      chargeId: providerRef,
      bankRef: rrn,
    };
  }
  if (status !== null && ALREADY_CONFIRMED.has(status)) {
    return {
      kind: "paid",
      amount: null,
      status: "already_confirmed",
      chargeId: providerRef,
      ...(positiveDigits(rrn) ? { bankRef: rrn } : {}),
    };
  }
  if (status !== null && UNKNOWN_TOKEN.has(status)) return { kind: "unknown" };
  return {
    kind: "failed",
    reason: status !== null && CONFIGURATION.has(status) ? "configuration" : "declined",
    ...(status !== null ? { status: String(status) } : {}),
  };
}
