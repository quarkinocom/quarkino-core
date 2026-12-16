import { definePaymentProvider } from "../../services/payments/providers/define.js";
import type { PaymentProvider } from "../../services/payments/providers/types.js";
import { declareSlot, type DeclaredSlot } from "../declared-slots.js";

/**
 * The extension point of the payments module's own domain (M76 D76.8; here
 * since M81 T81.7): declared where its entries are defined. It is composed
 * where payments are, after the kernel's slots; a module that fills it depends
 * on payments, which a module that depends on commerce does through it.
 *
 * Commerce declared it until 2.0.0. Its key in `contributes` is the one it
 * had, so a module that contributed a gateway under it still does.
 */
declare module "../contributions.js" {
  interface Contributions {
    /**
     * Payment gateways (`definePaymentProvider`), held to the whole port at boot:
     * a capability a gateway declares is one it implements.
     */
    readonly paymentProviders?: readonly PaymentProvider[];
  }
}

export const PAYMENTS_SLOTS: readonly DeclaredSlot[] = [
  declareSlot<PaymentProvider>({
    slot: "paymentProviders",
    keyOf: (entry) => entry.key,
    validate: (entry) => definePaymentProvider(entry),
    info: {
      definedIn: "src/services/payments/providers/define.ts",
      entry: "PaymentProvider",
      task: "M72 T72.4",
      contractTest: "test/contract/provider-slots.test.ts",
      // The fixture module fills it from outside the core (M72 T72.10).
      fromOutside: "test/contract/extension-slots.test.ts",
    },
  }),
];
