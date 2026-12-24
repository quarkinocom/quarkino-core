import { defineFeature } from "./define.js";
import type { FeatureDefinition } from "./types.js";

/**
 * The payments module's feature (M81 T81.8): paying for any record a module
 * declares payable.
 *
 * It gates the routes this task added (`/payments/*`, `/me/payments/*`) and
 * nothing that existed before it. The payment methods an operator configures,
 * the gateways' webhooks, the operator's queue and the shop's own `/checkout`
 * routes were never behind a switch of this module and stay as they were: a
 * shop that takes payments keeps taking them whatever this says.
 */
export const paymentsFeatures: FeatureDefinition[] = [
  defineFeature({
    key: "payments",
    label: "Payments for any record",
    labelKey: "payments_feature.payments.label",
    description:
      "A person pays for a record a module declares payable, by a gateway or by a transfer and a receipt: the payment methods on offer, a person's own payments, and the gateway's return. The shop's checkout and the operator's payment queue do not depend on it.",
    descriptionKey: "payments_feature.payments.description",
    group: "payments",
    // Off by default, as the wallet is: an opt-in money surface. Turning it
    // off 404s /payments and /me/payments and changes nothing else.
    defaultEnabled: false,
    capability: "settings:manage",
    public: true,
  }),
];
