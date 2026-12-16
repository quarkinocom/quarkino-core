import { NO, global_, purgeable, retained } from "../../data/models/classify.js";
import { defineModel, type ModelDeclaration } from "../../data/models/define.js";

/**
 * The tables the payments module owns, each classified in every registry that
 * governs data (M72 T72.7; moved here with payments in M81 T81.7): who owns a
 * row, whether it is about a person, when it may be deleted, and its export
 * section. The decisions and their reasons are the ones commerce's file held.
 *
 * The registries read these whether or not the module is enabled: its tables
 * exist either way, and hold what they hold.
 */
export const PAYMENTS_MODELS: readonly ModelDeclaration[] = Object.freeze([
  defineModel({
    model: "PaymentTransaction",
    merge: "moves",
    // #703 — it was declared `scoped("Order")` and there is no `Order` to inherit
    // from: no `orderId` column and no relation. `"order"` is one value its
    // POLYMORPHIC `relatedType` takes; a wallet deposit is another, and a wallet
    // deposit has no order at all. So the declaration named a parent that does
    // not exist, which no guard can enforce and no reader can check — the same
    // shape as a read guard filtering a column production never varies.
    //
    // Instance, and not the other repair. Giving it its own `organization_id`
    // would need a backfill rule for every `relatedType`, and for a wallet
    // deposit there is none: the payer is a `User`, itself instance-wide, so
    // there is nothing to inherit an organisation FROM. Inventing one at
    // migration time would put a guess in a money row.
    //
    // 🔴 This does NOT claim money is instance-wide for ever. It records what is
    // true today: one merchant account, one provider configuration, and a ledger
    // whose rows are the instance's. The day a second tenant takes money under
    // its own credentials, this sentence is what has to be revisited — written
    // here so that revisiting it is a decision somebody makes rather than a
    // defect somebody finds.
    scope: global_(
      "the instance's money ledger, and POLYMORPHIC: `relatedType` is `order` for a checkout and " +
        "`wallet_deposit` for a top-up, and those two have no common scope to inherit from — an " +
        "order carries an organisation and a deposit's payer does not. Revisit when a second " +
        "tenant takes money under its own provider credentials (#703).",
    ),
    personalData: {
      holds: "personal",
      link: { by: "column", via: "userId" },
      export: "full",
      erase: "retain",
      reason:
        "the record that money moved, which accounting and chargeback law both reach for. Owner-confirmed 2026-08-26. Exported as a reference and an amount — never instrument data, which this system never stores.",
    },
    retention: retained("money moved. Nothing about a payment expires."),
    exportSection: "payments",
  }),
  defineModel({
    model: "PaymentMethod",
    scope: global_("a gateway integration, with instance credentials."),
    personalData: NO,
    retention: retained(),
  }),
  defineModel({
    model: "WebhookEvent",
    // The payments module's since M81 T81.8, with the Stripe webhook that
    // writes it: a top-up paid through Stripe is confirmed in an instance that
    // has no shop. The decisions are the ones commerce's file held.
    scope: global_("inbound webhook de-duplication, keyed by the provider's id."),
    personalData: {
      holds: "none",
      because:
        "a provider's delivery receipt, kept for replay protection. It references an order or a payment rather than a person.",
    },
    retention: purgeable(
      "the record that an inbound webhook was already processed. It exists to make a redelivery a " +
        "no-op, so it is worth exactly as long as a provider will keep retrying.",
      // The floor is the load-bearing part. Stripe retries a failed webhook for
      // about three days; purge inside that and a redelivered payment event is
      // processed a second time. Thirty days is a wide margin over every provider
      // currently integrated, and an operator cannot configure under it.
      { by: "age", days: 90, floorDays: 30 },
    ),
    purge: {
      key: "webhook_events",
      model: "WebhookEvent",
      column: "createdAt",
      description:
        "The record that an inbound webhook was already handled. It exists to make a redelivery a " +
        "no-op, so it is worth exactly as long as a provider will keep retrying.",
    },
  }),
]);
