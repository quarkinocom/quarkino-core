import { NO, global_, purgeable, retained, scoped } from "../../data/models/classify.js";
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
    // Whose money it is (#222), which reverses what #703 recorded. The ledger was the
    // instance's then because `relatedType` is polymorphic: an order has an
    // organisation, a wallet's top-up has none, and a column would have needed a guess
    // for the second. Two things changed. Wallets were decided to be the instance's, so
    // a top-up's answer is known: null, the instance's. And every operator of one
    // organisation was found reading every other's payments, which a row that does not
    // say whose it is cannot prevent in a list. The record's kind answers
    // (`PayableKind.organizationOf`, required), once, when the payment is made.
    // The gateway's account and its credentials are still the instance's (`PaymentMethod`).
    scope: scoped(),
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
