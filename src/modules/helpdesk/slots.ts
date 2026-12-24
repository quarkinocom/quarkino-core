import {
  assertRoutingStrategy,
  type RoutingStrategy,
} from "../../services/helpdesk/routing/strategies.js";
import { declareSlot, type DeclaredSlot } from "../declared-slots.js";

/**
 * The extension points of the `helpdesk` module's own domain (D-011 §2, #182
 * C8): how a department's queue is handed out. Declared where its entries are
 * defined, composed where the module is, and filled by the helpdesk itself
 * (`manual`, `round_robin`, `least_loaded`) and by any module that depends on
 * it.
 */
declare module "../contributions.js" {
  interface Contributions {
    /**
     * How a department routes its queue (`defineRoutingStrategy`): a key a
     * department's settings name, and the pick among the operators available.
     */
    readonly helpdeskRoutingStrategies?: readonly RoutingStrategy[];
  }
}

export const HELPDESK_SLOTS: readonly DeclaredSlot[] = [
  declareSlot<RoutingStrategy>({
    slot: "helpdeskRoutingStrategies",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertRoutingStrategy(entry),
    info: {
      definedIn: "src/services/helpdesk/routing/strategies.ts",
      entry: "RoutingStrategy",
      task: "#182 C8",
      contractTest: "test/contract/helpdesk-routing-strategies.test.ts",
      fromOutside: "test/contract/helpdesk-routing-strategies.test.ts",
    },
  }),
];
