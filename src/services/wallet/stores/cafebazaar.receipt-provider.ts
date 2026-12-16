import { logger } from "../../../lib/logger.js";
import {
  defineReceiptProvider,
  type PurchaseRef,
  type ReceiptRequest,
  type ReceiptVerdict,
} from "../../../modules/wallet/public/receipt-providers.js";
import { notify } from "../../notifications/notify.js";
import { openOperatorSecret } from "../../settings/secret-settings.js";
import { resolveSettingValues } from "../../settings/setting-resolution.js";

/**
 * Cafe Bazaar as a receipt provider (M80 T80.13): the first store a wallet
 * top-up can be bought in.
 *
 * ## What is used of the store's API
 *
 * Read from the store's developer documentation
 * (`developers.cafebazaar.ir/fa/guidelines/in-app-billing/api`, 2026-10-11),
 * the method it calls the new one: a key made per app in the developer panel
 * and sent in the `CAFEBAZAAR-PISHKHAN-API-SECRET` header. Two operations:
 *
 * - `GET /validate/{package}/inapp/{product}/purchases/{token}/`: what the
 *   store says about one purchase. `purchaseState` `0` is a purchase and `1` a
 *   refund; `consumptionState` `0` is CONSUMED and `1` is not, which is the
 *   reverse of the store this API is shaped after. A purchase the store does
 *   not have, a product it does not have and a package that is not this key's
 *   are all a 404.
 * - `POST /consume/{package}/purchases/` with `{ token }`: marks a one-time
 *   product used, so it can be bought again.
 *
 * Not used: the older OAuth method (a client id, a client secret and a refresh
 * token), which the key replaces and which needs a token refreshed on a clock;
 * subscriptions; and the store's own refund call, which gives money back and
 * is an operator's act in the store's panel.
 *
 * ## The purchase token is the purchase's id
 *
 * The answer names no order. The token the client was handed is the only name
 * the store has for a purchase, so it is what `purchaseId` carries and what a
 * later re-check asks about. It is not a credential: it opens nothing without
 * this instance's key, and with the key it only answers this same question.
 *
 * ## 🔒 The egress host is a constant
 *
 * Not a setting. A destination an operator may edit is one the stored key can
 * be sent to.
 */
export const CAFEBAZAAR_API_BASE = "https://pardakht.cafebazaar.ir/devapi/v2/api";
export const CAFEBAZAAR_PROVIDER_KEY = "cafebazaar";
export const CAFEBAZAAR_PACKAGE_NAME_KEY = "wallet_cafebazaar_package_name";
export const CAFEBAZAAR_API_SECRET_KEY = "wallet_cafebazaar_api_secret";

const REQUEST_TIMEOUT_MS = 15_000;

/** An Android application id: dotted segments, each starting with a letter. */
const PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

interface StoreSettings {
  packageName: string;
  apiSecret: string;
}

/** The store's settings, or null while either is missing or the package is not one. */
async function storeSettings(): Promise<StoreSettings | null> {
  const values = await resolveSettingValues([
    CAFEBAZAAR_PACKAGE_NAME_KEY,
    CAFEBAZAAR_API_SECRET_KEY,
  ]);
  const rawName = values.get(CAFEBAZAAR_PACKAGE_NAME_KEY);
  const packageName = typeof rawName === "string" ? rawName.trim() : "";
  const apiSecret = openOperatorSecret(
    values.get(CAFEBAZAAR_API_SECRET_KEY),
    CAFEBAZAAR_API_SECRET_KEY,
  );
  if (!PACKAGE_NAME.test(packageName) || !apiSecret) return null;
  return { packageName, apiSecret };
}

/**
 * A request the store did not answer usefully. It carries the status and the
 * store's error CODE, and never its words, the address asked or the key: this
 * object is what a caller logs.
 */
export class CafebazaarError extends Error {
  constructor(
    readonly httpStatus: number | null,
    readonly code?: string,
  ) {
    super(
      httpStatus === null
        ? "the store could not be reached"
        : `the store answered HTTP ${httpStatus}${code ? ` (${code})` : ""}`,
    );
    this.name = "CafebazaarError";
  }
}

async function storeRequest(
  settings: StoreSettings,
  path: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  let response: Response;
  try {
    response = await fetch(`${CAFEBAZAAR_API_BASE}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        "CAFEBAZAAR-PISHKHAN-API-SECRET": settings.apiSecret,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // The cause is dropped: it can name the address, and the address holds the token.
    throw new CafebazaarError(null);
  }
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (typeof parsed === "object" && parsed !== null) payload = parsed as Record<string, unknown>;
  } catch {
    // A body that is not JSON says nothing more than the status does.
  }
  if (response.status === 401 || response.status === 403) {
    await tellOpsTheKeyIsRefused(response.status);
  }
  return { status: response.status, payload };
}

/**
 * The store refused the key: revoked in its panel, or made for another app.
 * Nothing can be verified until an operator replaces it, so they are told, once
 * a day and not once a purchase.
 */
async function tellOpsTheKeyIsRefused(httpStatus: number): Promise<void> {
  logger.error(
    { providerKey: CAFEBAZAAR_PROVIDER_KEY, httpStatus },
    "the store refused this instance's key; no top-up can be verified until it is replaced",
  );
  try {
    await notify(
      "wallet.receipt_provider_refused",
      { providerKey: CAFEBAZAAR_PROVIDER_KEY, httpStatus: String(httpStatus) },
      {
        dedupeKey: `wallet-receipt-provider-refused:${CAFEBAZAAR_PROVIDER_KEY}:${new Date().toISOString().slice(0, 10)}`,
      },
    );
  } catch (error) {
    logger.error({ err: error }, "the refused store key could not be reported");
  }
}

/** The error codes the store documents. Only these travel: a body can echo anything back. */
const STORE_ERROR_CODES: ReadonlySet<string> = new Set([
  "not_found",
  "invalid_value",
  "already_consumed",
  "is_subscription",
  "is_refunded",
  "bad_request",
]);

const errorCodeOf = (payload: Record<string, unknown>): string | undefined =>
  typeof payload.error === "string" && STORE_ERROR_CODES.has(payload.error)
    ? payload.error
    : undefined;

/** What the store says about one purchase token of one product. */
async function lookUp(productId: string, token: string): Promise<ReceiptVerdict> {
  const settings = await storeSettings();
  // Not connected: nothing is known, and nothing is credited on a client's word.
  if (!settings || !productId || !token) return { state: "unknown" };

  const { status, payload } = await storeRequest(
    settings,
    `/validate/${encodeURIComponent(settings.packageName)}/inapp/${encodeURIComponent(productId)}/purchases/${encodeURIComponent(token)}/`,
  );
  // The store does not have this purchase, this product, or this package under
  // this key. The first can be a forged receipt, and every one of them is "no".
  if (status === 404) return { state: "unknown" };
  // A refused key says nothing about the purchase. Ops was told above.
  if (status === 401 || status === 403) return { state: "unknown" };
  if (status !== 200) throw new CafebazaarError(status, errorCodeOf(payload));

  const purchaseState = Number(payload.purchaseState);
  const consumptionState = Number(payload.consumptionState);
  // An answer without the two fields that carry it is not an answer.
  if (![0, 1].includes(purchaseState) || ![0, 1].includes(consumptionState)) {
    throw new CafebazaarError(status, "unreadable_answer");
  }
  const purchaseTime = Number(payload.purchaseTime);
  return {
    state: purchaseState === 1 ? "refunded" : consumptionState === 0 ? "consumed" : "purchased",
    purchaseId: token,
    // The address named the product, and the store answered for that product.
    productId,
    payload: typeof payload.developerPayload === "string" ? payload.developerPayload : null,
    purchasedAt: Number.isFinite(purchaseTime) && purchaseTime > 0 ? new Date(purchaseTime) : null,
  };
}

export const cafebazaarReceiptProvider = defineReceiptProvider({
  key: CAFEBAZAAR_PROVIDER_KEY,
  label: "Cafe Bazaar",

  isConfigured: async () => (await storeSettings()) !== null,

  verifyReceipt: (request: ReceiptRequest) => lookUp(request.productId, request.receipt.trim()),

  /** Marks the product used at the store, so the same person can buy it again. */
  async acknowledgeReceipt(request: ReceiptRequest): Promise<void> {
    const settings = await storeSettings();
    if (!settings) return;
    const { status, payload } = await storeRequest(
      settings,
      `/consume/${encodeURIComponent(settings.packageName)}/purchases/`,
      { token: request.receipt.trim() },
    );
    if (status === 200) return;
    // Used already, by the client's own SDK or by an earlier confirm: what was wanted.
    if (status === 400 && payload.error === "already_consumed") return;
    throw new CafebazaarError(status, errorCodeOf(payload));
  },

  recheckPurchase: (purchase: PurchaseRef) => lookUp(purchase.productId, purchase.purchaseId),
});
