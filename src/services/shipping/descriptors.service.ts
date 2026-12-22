import { resolveMessage } from "../../i18n/message-catalog.js";
import { listShippingProviders } from "./carriers/registry.js";
import type { ShippingCredentialField } from "./carriers/types.js";
import { ruleTypeLabelKey } from "./rules/fields.js";
import { listShippingRuleHandlers } from "./rules/registry.js";
import type { ShippingRuleField } from "./rules/types.js";

/**
 * What the registries hold, described for the admin form (#94): every rule type
 * a method's `rules` may name, with the keys of its config, and every carrier
 * provider, with the credentials it asks for. Read from code the process
 * already holds — no database, and the same answer for every reader — so the
 * panel stops copying sets that a module can add to.
 */

type Translate = (key: string) => string;

const describeField = (t: Translate, field: ShippingRuleField): unknown => ({
  key: field.key,
  labelKey: field.labelKey,
  label: t(field.labelKey),
  type: field.type,
  required: field.required,
  unit: field.unit ?? null,
  options: field.options ?? null,
  minimum: field.minimum ?? null,
  maximum: field.maximum ?? null,
  fields: field.fields ? field.fields.map((item) => describeField(t, item)) : null,
});

const describeCredential = (t: Translate, field: ShippingCredentialField) => ({
  key: field.key,
  labelKey: field.labelKey,
  label: t(field.labelKey),
  required: field.required,
});

export function describeShipping(locale: string) {
  const t: Translate = (key) => resolveMessage(key, locale, { fallback: key });
  return {
    ruleTypes: listShippingRuleHandlers().map((rule) => ({
      type: rule.type,
      kind: rule.kind,
      labelKey: ruleTypeLabelKey(rule.type),
      label: t(ruleTypeLabelKey(rule.type)),
      atLeastOneOf: [...(rule.atLeastOneOf ?? [])],
      fields: rule.fields ? rule.fields.map((field) => describeField(t, field)) : null,
    })),
    carrierProviders: listShippingProviders().map((provider) => {
      const labelKey = provider.labelKey ?? `shipping.provider.${provider.key}`;
      return {
        key: provider.key,
        labelKey,
        label: t(labelKey),
        credentialFields: provider.credentialFields
          ? provider.credentialFields.map((field) => describeCredential(t, field))
          : null,
      };
    }),
  };
}
