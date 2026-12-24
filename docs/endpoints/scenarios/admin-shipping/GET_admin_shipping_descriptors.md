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

| #   | Given / When                                                | Then                                                                                                                     | Class     |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------- |
| S1  | any admin who may view shipping                             | 200; every shipped rule and provider in registry order, with `atLeastOneOf`, the tier fields and the divisor's `minimum` | happy 200 |
| S2  | a rule and a provider that declare nothing                  | `fields: null`, `atLeastOneOf: []`, `credentialFields: null`; the label is the key                                       | happy 200 |
| S5  | a provider that declares settings                           | each with `default`, `multiline` and `currencyKey` where it declares them (`shipping-carrier-settings.test.ts`)          | happy 200 |
| S3  | `Accept-Language: en`, then `fa`                            | the same keys, the labels in each language                                                                               | locale    |
| S4  | no cookie; a customer; an admin without `shipping:manage`   | 401; 403; 403                                                                                                            | 🔒 authz  |
| S6  | the amounts of a fee, a threshold, a range and a price tier | each names its `currencyKey`; a field that is no amount says null                                                        | happy 200 |

**Not applicable:** `validation` (no input), `notfound`, `conflict`, `list` (bounded by the build, never paginated), `ownership` (the registries are the instance's, not an organisation's).

## Lists, currency and carrier settings (#145)

- `lists.productKinds` and `lists.timeZones` are the values a `product_kind` rule and a window's
  `timezone` take; a rule field names its list in `list` (`productKinds` or `entries`).
- An amount field says `currency: "order"`: it is read in the currency the cart is priced in, unless
  the config names another. `currencyKey` is the key beside it that does (#172): `currency` for a fee, a
  `free_over_threshold` and the bounds of `order_value_range`; `upToCurrency` for a price tier's
  `upToMinor`, since a tier's `currency` is its fee's. A threshold is converted at the stored rate as a
  fee is, and without a rate the method is unavailable (`shipping.rate_not_convertible`).
- What a form used to infer from key names is said (#222). `source` is what a field's values are the keys
  of: product kinds, entries, countries, regions, customer groups, carriers or currencies. `list` keeps
  its two values. `bound` says which end of a band a number is (`min`, `max`, or `up_to` for a tier's
  top). `suggested` is a value to start from, today a volumetric divisor of 5000: the rule still requires
  it, because the right divisor is the carrier's.
- `carrierProviders[].configFields` describes the settings a provider takes, in the notification
  providers' shape; once declared, a carrier's `settings` is checked against it (422 at `settings.<name>`).

Test: `test/endpoint/admin/shipping-carrier-settings.test.ts`.
