import type { PaymentProvider } from "./types.js";

/**
 * A payment gateway, held to the port before anything can select it (M72
 * T72.4 AC6).
 *
 * The composition runs this over every gateway a unit contributes, at boot.
 * Each rule is a mistake that would otherwise surface in front of a customer
 * or a month later in a renewal. M62b found `supportsCurrency` declared on the
 * port since M29 and called by nothing: a check at boot is what makes the port
 * a contract rather than a description.
 *
 * Not frozen, unlike most definitions here: a gateway is an object of methods,
 * and a test spies on them.
 */

const KEY = /^[a-z][a-z0-9_]*$/;

/** What a gateway may leave out, and must be a function when it does not. */
const OPTIONAL_METHODS = [
  "authoriseMandate",
  "startMandateSetup",
  "chargeMandate",
  "revokeMandate",
  "supportsCurrency",
  "resume",
  "cancel",
  "completeReturn",
  "publicConfig",
] as const;

/** Declared, never inferred (`types.ts` says why for each). */
const FLAGS = ["supportsMandates", "supportsRefund", "supportsReturn"] as const;

/** What a gateway that declares mandates must implement: take one, charge it, revoke it. */
const MANDATE_METHODS = ["authoriseMandate", "chargeMandate", "revokeMandate"] as const;

export function definePaymentProvider(provider: PaymentProvider): PaymentProvider {
  const name = `Payment provider "${String(provider.key)}"`;
  if (typeof provider.key !== "string" || !KEY.test(provider.key)) {
    throw new Error(`${name}: its key must be lower snake_case.`);
  }
  if (typeof provider.label !== "string" || !provider.label.trim()) {
    throw new Error(`${name} needs a label: it is what an operator picks the gateway by.`);
  }
  for (const method of ["startPayment", "refund"] as const) {
    if (typeof provider[method] !== "function") {
      throw new Error(`${name} does not implement \`${method}\`, which every gateway must.`);
    }
  }
  for (const method of OPTIONAL_METHODS) {
    if (provider[method] !== undefined && typeof provider[method] !== "function") {
      throw new Error(
        `${name} declares \`${method}\` as a ${typeof provider[method]}: the port calls it, so ` +
          "it must be a function or left out.",
      );
    }
  }
  for (const flag of FLAGS) {
    if (provider[flag] !== undefined && typeof provider[flag] !== "boolean") {
      throw new Error(`${name} declares \`${flag}\` as a ${typeof provider[flag]}, not a boolean.`);
    }
  }
  if (provider.supportsMandates) {
    for (const method of MANDATE_METHODS) {
      if (typeof provider[method] !== "function") {
        throw new Error(
          `${name} declares \`supportsMandates\` and does not implement \`${method}\`. ` +
            "A membership renewal would find out in production; the boot finds out now.",
        );
      }
    }
  }
  if (provider.supportsReturn && typeof provider.completeReturn !== "function") {
    throw new Error(
      `${name} declares \`supportsReturn\` and does not implement \`completeReturn\`: every ` +
        "customer coming back from the gateway would be told nothing happened.",
    );
  }
  return provider;
}
