import {
  defineStrategy,
  defineStrategySlot,
  type Strategy,
} from "../../../services/strategies/define.js";
import { strategiesOf, strategyFor } from "../../../services/strategies/registry.js";

/**
 * Who says whether a top-up was really bought (M80 T80.5).
 *
 * A top-up product is sold somewhere the server does not control: an app
 * store, a carrier, a voucher desk. The client comes back with a receipt, and
 * a client's word is not a payment. So the wallet asks the seller: a receipt
 * provider takes the receipt to the store's own API and says what the store
 * says about it. A product names the provider that verifies it.
 *
 * It is the wallet's own slot and not a capability of a payment provider. The
 * payment providers are the shop's, and a project that sells nothing through a
 * basket still tops a wallet up.
 */

/** What the seller says about one purchase. */
export interface ReceiptVerdict {
  /**
   * `purchased`: paid for and not yet used. `consumed`: paid for and already
   * marked used at the store (a second confirm of a credit that happened).
   * `refunded`: the money went back. `unknown`: the store does not know it,
   * or could not be asked; nothing is credited and the client may try again.
   */
  readonly state: "purchased" | "consumed" | "refunded" | "unknown";
  /** When the store says it was bought. */
  readonly purchasedAt?: Date | null;
  /** The store's own id for the purchase: what makes one purchase one credit. */
  readonly purchaseId?: string | null;
  /** The store's product id the receipt is for. Compared with the deposit's product. */
  readonly productId?: string | null;
  /** The opaque value the client handed the store with the purchase. Compared with the deposit's. */
  readonly payload?: string | null;
}

export interface ReceiptRequest {
  /** The store's product id the deposit was opened for. */
  readonly productId: string;
  /** What the client was given by the store. Never logged, never stored. */
  readonly receipt: string;
  /** The opaque value the deposit was opened with. */
  readonly payload: string;
}

/** A purchase already credited, named the way the provider's verdict named it. */
export interface PurchaseRef {
  /** The store's product id the top-up was sold as. */
  readonly productId: string;
  /** {@link ReceiptVerdict.purchaseId}, as the provider gave it at the confirm. */
  readonly purchaseId: string;
}

export interface ReceiptProvider {
  verifyReceipt(request: ReceiptRequest): Promise<ReceiptVerdict>;
  /**
   * Whether the provider has what it needs to ask its store (M80 T80.13).
   *
   * A provider that ships with the core is declared in every instance and
   * connected in few. While this answers false a product on it cannot be
   * switched on, is listed to nobody, and no deposit starts with it. A
   * provider without it is always ready.
   */
  isConfigured?(): Promise<boolean>;
  /**
   * Ask the store about a purchase the wallet already credited (M80 T80.13).
   *
   * For a store that reports a refund only when asked. The wallet asks about
   * recent top-ups on its own schedule, and a `refunded` answer takes the
   * credit back, once. `unknown` and a rejection change nothing.
   */
  recheckPurchase?(purchase: PurchaseRef): Promise<ReceiptVerdict>;
  /**
   * Tell the store the purchase was used, where the store asks for that
   * (a consumable that is not acknowledged is refunded by some stores).
   * Called after the credit, and a failure here does not undo the credit.
   */
  acknowledgeReceipt?(request: ReceiptRequest): Promise<void>;
}

function isReceiptProvider(candidate: unknown): boolean {
  const provider = candidate as Partial<ReceiptProvider> | null;
  return (
    typeof provider === "object" &&
    provider !== null &&
    typeof provider.verifyReceipt === "function" &&
    (provider.acknowledgeReceipt === undefined ||
      typeof provider.acknowledgeReceipt === "function") &&
    (provider.isConfigured === undefined || typeof provider.isConfigured === "function") &&
    (provider.recheckPurchase === undefined || typeof provider.recheckPurchase === "function")
  );
}

/** The key of the provider that knows no store: every receipt is `unknown`. */
export const NO_RECEIPT_PROVIDER_KEY = "none";

export const WALLET_RECEIPT_PROVIDERS = defineStrategySlot<ReceiptProvider>({
  id: "wallet.topUp.receiptProvider",
  since: "2.0.0",
  contractTest: "test/contract/wallet-receipt-providers.test.ts",
  description:
    "Who verifies the receipt of a top-up bought outside the server: given a store's product id, the receipt and the deposit's payload, it answers what the store says (purchased, consumed, refunded or unknown). A top-up product names its provider by key. The wallet's own answers unknown to everything.",
  defaultKey: NO_RECEIPT_PROVIDER_KEY,
  implements: isReceiptProvider,
});

/** A receipt provider, for a module's `strategies`. */
export function defineReceiptProvider(
  provider: { key: string; label: string } & ReceiptProvider,
): Strategy<ReceiptProvider> {
  const { key, label, ...implementation } = provider;
  return defineStrategy(WALLET_RECEIPT_PROVIDERS, {
    key,
    label,
    implementation: Object.freeze(implementation),
  });
}

/**
 * The wallet's own: no store is connected. A product cannot be enabled on it,
 * and a receipt sent to it is `unknown`, so nothing is ever credited on a
 * client's word alone.
 */
export const NO_RECEIPT_PROVIDER = defineReceiptProvider({
  key: NO_RECEIPT_PROVIDER_KEY,
  label: "No store connected",
  verifyReceipt: () => Promise.resolve({ state: "unknown" }),
});

/** Every store a composed unit declares, the wallet's own empty one left out. */
export function receiptProviders(): readonly { key: string; label: string }[] {
  return strategiesOf(WALLET_RECEIPT_PROVIDERS)
    .filter((one) => one.key !== NO_RECEIPT_PROVIDER_KEY)
    .map(({ key, label }) => ({ key, label }));
}

/** The provider a key names, where a composed unit declares it. */
export function receiptProvider(key: string): ReceiptProvider | undefined {
  return strategyFor(WALLET_RECEIPT_PROVIDERS, key);
}
