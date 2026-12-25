import { GATEWAY_REGISTRATIONS } from "./types.js";
import type { PaymentProvider, PaymentProviderField } from "./types.js";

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

/** How the panel may draw a configuration field (`PaymentProviderField.type`). */
const FIELD_TYPES = new Set(["text", "multiline", "url", "boolean"]);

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
  "redirectForm",
  "recheck",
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
  const registrations: unknown = provider.registrations;
  if (
    registrations !== undefined &&
    !(
      Array.isArray(registrations) &&
      registrations.every((one) => (GATEWAY_REGISTRATIONS as readonly unknown[]).includes(one))
    )
  ) {
    throw new Error(
      `${name} declares \`registrations\` that are not of ${GATEWAY_REGISTRATIONS.join(", ")}.`,
    );
  }
  for (const list of ["credentialFields", "settingFields"] as const) {
    const fields: unknown = provider[list];
    if (fields === undefined) continue;
    if (!Array.isArray(fields)) throw new Error(`${name} declares \`${list}\` as a non-list.`);
    const seen = new Set<string>();
    for (const field of fields as readonly (PaymentProviderField | null)[]) {
      if (!field || !KEY.test(field.key) || seen.has(field.key)) {
        throw new Error(
          `${name}: every field of \`${list}\` needs a unique lower snake_case key, ` +
            `which "${String(field?.key)}" is not.`,
        );
      }
      seen.add(field.key);
      if (typeof field.labelKey !== "string" || !field.labelKey.trim()) {
        throw new Error(`${name}: the field "${field.key}" needs a labelKey for the panel.`);
      }
      if (typeof field.required !== "boolean" || !FIELD_TYPES.has(field.type)) {
        throw new Error(`${name}: the field "${field.key}" needs \`required\` and a known type.`);
      }
    }
  }
  for (const span of ["recheckWindowMs", "recheckEveryMs"] as const) {
    const value: unknown = provider[span];
    if (
      value !== undefined &&
      !(typeof value === "number" && Number.isInteger(value) && value > 0)
    ) {
      throw new Error(
        `${name} declares \`${span}\` as ${JSON.stringify(value) ?? typeof value}, not a positive whole number.`,
      );
    }
  }
  if (provider.recheckEveryMs !== undefined && provider.recheckWindowMs === undefined) {
    throw new Error(
      `${name} declares \`recheckEveryMs\` without \`recheckWindowMs\`: the pace applies only ` +
        "within a window of its own.",
    );
  }
  if (provider.supportsReturn && typeof provider.completeReturn !== "function") {
    throw new Error(
      `${name} declares \`supportsReturn\` and does not implement \`completeReturn\`: every ` +
        "customer coming back from the gateway would be told nothing happened.",
    );
  }
  return provider;
}
