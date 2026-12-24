---
id: GET /admin/shipping/descriptors
auth: admin
feature: "—"
permission: shipping.view
test: test/endpoint/admin/shipping-descriptors.test.ts
dependsOn: []
settings: []
i18n: labels in the request's language
notes: "What the registries hold, described: every shipping rule type with the keys of its config, and every carrier provider with the credentials it asks for (#94). Read from code; no database."
---

# GET /admin/shipping/descriptors — scenarios

- **Auth:** admin · **Permission:** `shipping.view`
- **Test:** `test/endpoint/admin/shipping-descriptors.test.ts`; the declarations are held to the rules' code by `test/contract/shipping-rule-descriptors.test.ts`.

The answer is `{ ruleTypes, carrierProviders }`, in the order the registries hold them (the core's gates and rates, then a module's). A rule type is `{ type, kind, labelKey, label, atLeastOneOf, fields }`; a field is `{ key, labelKey, label, type, required, unit, options, minimum, maximum, fields }`, where `fields` is the item fields of a `list` (the tiers) and `minimum` is stated only where `validate` refuses below it. A provider is `{ key, labelKey, label, credentialFields }`.

`fields: null` is a rule a module contributed without a description, and `credentialFields: null` a provider that declares none; `credentialFields: []` is `manual`, which needs none. `label` is `labelKey` in the request's language, and is the key itself where a module has not translated it.

| #   | Given / When                                              | Then                                                                                                                     | Class     |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------- |
| S1  | any admin who may view shipping                           | 200; every shipped rule and provider in registry order, with `atLeastOneOf`, the tier fields and the divisor's `minimum` | happy 200 |
| S2  | a rule and a provider that declare nothing                | `fields: null`, `atLeastOneOf: []`, `credentialFields: null`; the label is the key                                       | happy 200 |
| S5  | a provider that declares settings                         | each with `default`, `multiline` and `currencyKey` where it declares them (`shipping-carrier-settings.test.ts`)          | happy 200 |
| S3  | `Accept-Language: en`, then `fa`                          | the same keys, the labels in each language                                                                               | locale    |
| S4  | no cookie; a customer; an admin without `shipping:manage` | 401; 403; 403                                                                                                            | 🔒 authz  |

**Not applicable:** `validation` (no input), `notfound`, `conflict`, `list` (bounded by the build, never paginated), `ownership` (the registries are the instance's, not an organisation's).

## Lists, currency and carrier settings (#145)

- `lists.productKinds` and `lists.timeZones` are the values a `product_kind` rule and a window's
  `timezone` take; a rule field names its list in `list` (`productKinds` or `entries`).
- An amount field says `currency: "order"`: it is read in the currency the cart is priced in.
- `carrierProviders[].configFields` describes the settings a provider takes, in the notification
  providers' shape; once declared, a carrier's `settings` is checked against it (422 at `settings.<name>`).

Test: `test/endpoint/admin/shipping-carrier-settings.test.ts`.
