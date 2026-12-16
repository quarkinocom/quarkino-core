import { describe, expect, it } from "vitest";
import type { ModuleDefinition } from "../../src/modules/types.js";
import { composeUnits } from "../../src/modules/composition.js";
import { runInComposition } from "../../src/modules/composed.js";
import { defineModule } from "../../src/modules/define.js";
import { extensionPointCatalogue } from "../../src/modules/extension-points.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  NO_RECEIPT_PROVIDER_KEY,
  WALLET_RECEIPT_PROVIDERS,
  defineReceiptProvider,
  receiptProvider,
  type ReceiptProvider,
} from "../../src/modules/wallet/public/receipt-providers.js";
import { strategiesOf } from "../../src/services/strategies/registry.js";

/**
 * `wallet.topUp.receiptProvider` (M80 T80.5): who verifies the receipt of a
 * top-up bought at a store is what a composed module declares.
 *
 * The wallet's own provider knows nothing and says so of every receipt, and
 * the one store it ships (M80 T80.13) says the same until an operator connects
 * it, so an instance that connected no store credits nothing on a client's
 * word. A project's module adds the store it sells through, and a product
 * names that provider by key. What a confirm does with a verdict is
 * held where one is sent (`test/endpoint/wallet/top-up-products.test.ts`).
 */

const compose = (...modules: (string | ModuleDefinition)[]) =>
  composeUnits(selectModules(modules).units);

const store = (key: string, over: Partial<ReceiptProvider> = {}) =>
  defineReceiptProvider({
    key,
    label: key,
    verifyReceipt: () => Promise.resolve({ state: "purchased", purchaseId: "p-1" }),
    ...over,
  });

const unit = (id: string, ...providers: ReturnType<typeof store>[]) =>
  defineModule({
    id,
    label: id,
    description: `The ${id} probe.`,
    dependsOn: ["wallet"],
    contributes: { strategies: providers },
  });

const declared = (composition: ReturnType<typeof compose>) =>
  runInComposition(composition, () =>
    strategiesOf(WALLET_RECEIPT_PROVIDERS)
      .map((entry) => entry.key)
      .sort(),
  );

describe("wallet.topUp.receiptProvider", () => {
  it("is the wallet's slot, experimental, since 2.0.0, with the empty provider as its default", () => {
    const row = extensionPointCatalogue(compose("wallet")).find(
      (point) => point.id === WALLET_RECEIPT_PROVIDERS.id,
    );
    expect(row).toMatchObject({
      kind: "strategy",
      owner: "wallet",
      stability: "experimental",
      since: "2.0.0",
      contractTest: "test/contract/wallet-receipt-providers.test.ts",
    });
    expect(WALLET_RECEIPT_PROVIDERS.defaultKey).toBe(NO_RECEIPT_PROVIDER_KEY);
  });

  it("has no CONNECTED store in a first-party instance: the wallet's own, and one that ships unconnected", async () => {
    const composition = compose("content", "wallet", "commerce", "engagement");
    expect(declared(composition)).toEqual(["cafebazaar", NO_RECEIPT_PROVIDER_KEY]);
    await runInComposition(composition, async () => {
      const none = receiptProvider(NO_RECEIPT_PROVIDER_KEY);
      await expect(
        none?.verifyReceipt({ productId: "sku", receipt: "anything", payload: "p" }),
      ).resolves.toEqual({ state: "unknown" });
      expect(none?.acknowledgeReceipt).toBeUndefined();
      expect(receiptProvider("probe_store")).toBeUndefined();
    });
  });

  it("takes a store from a module that is not first-party, without the shop composed", async () => {
    const composition = compose("wallet", unit("probe_store_unit", store("probe_store")));
    expect(declared(composition)).toEqual(["cafebazaar", NO_RECEIPT_PROVIDER_KEY, "probe_store"]);
    await runInComposition(composition, async () => {
      await expect(
        receiptProvider("probe_store")?.verifyReceipt({
          productId: "sku",
          receipt: "r",
          payload: "p",
        }),
      ).resolves.toEqual({ state: "purchased", purchaseId: "p-1" });
    });
  });

  it("does not compose two units that declare one store, and names both", () => {
    expect(() =>
      compose(
        "wallet",
        unit("probe_one", store("probe_shared")),
        unit("probe_two", store("probe_shared")),
      ),
    ).toThrow(/probe_one[\s\S]*probe_two|probe_two[\s\S]*probe_one/);
    // The wallet's own key is a key as well: a module cannot become "no store".
    expect(() => compose("wallet", unit("probe_three", store(NO_RECEIPT_PROVIDER_KEY)))).toThrow(
      new RegExp(NO_RECEIPT_PROVIDER_KEY),
    );
  });

  it("refuses a provider that cannot verify, or whose acknowledge is not a function", () => {
    expect(() => store("probe_mute", { verifyReceipt: undefined as never })).toThrow(
      /does not implement wallet\.topUp\.receiptProvider/,
    );
    expect(() => store("probe_bad_ack", { acknowledgeReceipt: "yes" as never })).toThrow(
      /does not implement wallet\.topUp\.receiptProvider/,
    );
    // The two a provider may add (M80 T80.13) are held to the same.
    expect(() => store("probe_bad_ready", { isConfigured: true as never })).toThrow(
      /does not implement wallet\.topUp\.receiptProvider/,
    );
    expect(() => store("probe_bad_recheck", { recheckPurchase: "daily" as never })).toThrow(
      /does not implement wallet\.topUp\.receiptProvider/,
    );
  });
});
