# Tax rates

How much tax a class of things bears in a zone, from a day until a day. A change of law is a second rate that begins when the first one ends; nothing is overwritten. And a question can be put to the same machinery that prices an order: "what would be charged here, and why?"

## Who, and what must be true first

- **Adding or changing a rate is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Bookkeeper** with `tax.list`, `tax.create`, `tax.edit`.
- A class and a zone ([classes and zones](tax-classes-and-zones.md)).
- The sale rules: `tax_behavior` (`INCLUSIVE` by default: the price already holds the tax), `tax_address_basis`, `tax_origin_country`, `tax_reverse_charge`, `tax_export_zero_rated`, `tax_digital_evidence`, `tax_rounding`, `tax_shipping_basis`, `tax_discount_treatment` ([sale rules](../05-content-model/sale-rules.md)).
- Settings for the warning: `commerce_tax_rate_expiring_alert` (off), `commerce_tax_rate_expiring_days`.
- **Screen.** `tax`.

## The map

```mermaid
stateDiagram-v2
  [*] --> Planned: "validFrom ahead"
  [*] --> InForce: "validFrom now"
  Planned --> InForce: "the clock"
  InForce --> Lapsed: "validTo reached, itself not included"
  InForce --> Off: "isActive false"
  Off --> InForce: "isActive true, no overlap"
  Lapsed --> InForce: "validTo moved"
```

## Journeys

### J1. The rate goes up on the first of January

**Where they are.** Tax → Rates: `GET /admin/tax/rates`, narrowed by `classKey` and `zoneKey`; each with components, `effectivePercent`, dates.

1. Open the present one → `GET /admin/tax/rates/{id}`.
2. End it → `PATCH /admin/tax/rates/{id}` `{validTo: "2027-01-01T00:00:00+01:00"}` → `200`, a receipt. The end is not included.
3. The next → `POST /admin/tax/rates` `{taxClassKey, taxZoneKey, name, components: [{key: "vat", percent: 23, label}], validFrom: the same moment}` → `201`.
4. Ask for that day: J3 with `at`.

**Result.** At that moment, without any job, the next price is worked out with the new one.

**If, and else.**

| What is different                                                           | The answer                                                                                                                                        | What the person sees                                                                                                    | What they can do next                                   |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| step 3 before step 2                                                        | `409` `tax.rate_overlap` with the name of the other                                                                                               | "overlaps with …"                                                                                                       | end the other first, or make this one `isActive: false` |
| **step 2 done, step 3 forgotten**                                           | `200`                                                                                                                                             | from that moment the zone is untaxed for that class: no error anywhere, a line in the log; J4 warns before, if it is on | J4                                                      |
| a gap of a day between them                                                 | `201`                                                                                                                                             | untaxed for a day; J4 warns of it, since a rate that starts after the end is no successor (F-503)                       |                                                         |
| class or zone key unknown                                                   | `404` `tax.class_not_found` / `tax.zone_not_found`, a `404` on a form                                                                             |                                                                                                                         | pick                                                    |
| no component; two of one key; per cent outside 0 to the ceiling; an odd key | `400` for an empty list; `422` `components`: `tax.component_duplicate`, `tax.component_percent_range`, `tax.component_invalid`, `tax.invalid_key` | one field for all rows                                                                                                  |                                                         |
| two taxes, the second on top of the first                                   | two components, the second `compound: true`, `priority` for the order                                                                             | `effectivePercent` shows the sum                                                                                        |                                                         |
| withholding                                                                 | `kind: "WITHHOLDING"`                                                                                                                             |                                                                                                                         |                                                         |
| a date that is none                                                         | `422` `tax.invalid_date`                                                                                                                          |                                                                                                                         |                                                         |
| the end not after the beginning                                             | `422` `validTo`: `tax.window_inverted`                                                                                                            |                                                                                                                         |                                                         |
| `validFrom` left out                                                        | now                                                                                                                                               |                                                                                                                         |                                                         |
| a moment without a zone (`2027-01-01`)                                      | midnight of the universal clock                                                                                                                   | an hour or more off at home                                                                                             | the screen sends the offset                             |
| a rate of 0                                                                 | `201`                                                                                                                                             | the proper way to say "taxed at nothing"                                                                                |                                                         |
| a rate above 0 % for a class of kind `ZERO` or `EXEMPT`                     | `422` `components`: `tax.class_is_untaxed` (F-212)                                                                                                |                                                                                                                         | a rate of 0, or another class                           |
| other class or zone for an existing rate                                    | `400`: not in the body                                                                                                                            |                                                                                                                         | a new one                                               |
| a filter by a key that is not there                                         | `422` `classKey`: `tax.class_filter_unknown` / `zoneKey`: `tax.zone_filter_unknown`, naming the key (F-504)                                       | the filter is wrong                                                                                                     | check the key                                           |
| two people make overlapping rates at once                                   | one `201`, one `409` `tax.rate_overlap`: the look-up and the write run under a lock on the class and zone (F-505)                                 |                                                                                                                         | reload                                                  |
| second click on step 3                                                      | `409`, the overlap with the first                                                                                                                 |                                                                                                                         | reload                                                  |
| lost answer                                                                 | the same                                                                                                                                          |                                                                                                                         |                                                         |

**What else changes.** Audit `tax_rate.write`, no percent in it: what it was before is only in the older rate, if one was made and not typed over.

**Order and time.** The moment an order is **made** decides, not when it is paid: a basket of the 31st ordered on the 1st bears the new rate and, with `expectedTotalMinor`, the buyer is asked again.

**Can it be taken back.** J2.

### J2. A rate was typed wrong

1. `PATCH /admin/tax/rates/{id}` `{components}` → `200`. It is as if it had always been so: reports read orders, and those keep the wrong one.
2. A rate that should not be → `{isActive: false}`, or for good → `DELETE /admin/tax/rates/{id}` (`tax.edit`) → `204`. Orders keep the rules they were taxed under; the next checkout finds the zone's other rates, or none. Audit `tax_rate.delete` with the name, class and zone. A zone or class that had only this rate can then be deleted ([classes and zones](tax-classes-and-zones.md), F-213).

**If, and else.** Switching an old one on again into an overlap: `409` `tax.rate_overlap`. Gone between look and write (a recipe taken back): `404` or a bare `500` (_unverified_). Two people: last wins. The delete: the caller speaks for one organisation only, `403` `tax.rates_are_the_instances`; unknown id or a second click, `404` `tax.rate_not_found`. The route is experimental.

**What else changes.** Orders placed with the wrong rate are to be put right by hand, one by one: nothing lists them.

**Can it be taken back.** Type it again; a deleted rate is made again as a new one.

### J3. "What would be charged?"

**Where they are.** A customer writes: "why did I pay tax?". Tax → Check.

1. Country, postcode, the kind of supply, the content type, perhaps the customer → `GET /admin/tax/resolve?country=XX&typeKey=…&userId=…&supplyKind=PHYSICAL&at=…`. An operator of one organisation names [its own people](../02-people/people-of-an-organisation.md); anybody else's customer is 404 `user.not_found`, as an id nobody has (#348).
2. `200`: the rate (id, name, components, dates), the `treatment` (`standard`, `domestic`, `reverse_charge`, `export`, `exempt_customer`), whether it is zero, the reason a reverse charge was **not** given (`reverseChargeDenied`, among them `vat_id_country_mismatch` when the confirmed number is not of the destination's country, F-491), the `place` and which rule chose it, the `evidence` of where the customer is, `behavior`, and the buyer with the VAT number masked.
3. Read it in that order: is it zero-rated? then the rate is only what is taken out of the price.

**Result.** The same working-out as at an order, not a copy of it [src/services/commerce/tax/tax-context.service.ts].

**If, and else.**

| What is different                                                   | The answer                                             | What the person sees          | What they can do next                   |
| ------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------- | --------------------------------------- |
| no `typeKey`                                                        | the instance's defaults, which may be no shop's        | an answer to another question | always send it                          |
| no `userId`                                                         | a private buyer; `buyer: null`                         |                               |                                         |
| a `userId` that is nobody                                           | `404` `user.not_found` (F-507)                         |                               | pick from the list                      |
| a class that is none                                                | `404` `tax.class_not_found`                            |                               |                                         |
| a zone without a rate                                               | `200`, `rate: null`, no components                     | "nothing is charged here"     | J1                                      |
| `tax_behavior: NONE`                                                | `200`, `behavior: "NONE"`, nothing, though rates exist |                               | the sale rule                           |
| an export out of prices that hold the tax                           | the **seller's** rate, and the zone of the buyer       | two places in one answer      | it is taken out of the price            |
| `at` that is no date                                                | `400` `list.invalid_date` naming `at` (F-506)          |                               | a date picker                           |
| a country of three letters, an odd `supplyKind`, an extra parameter | `400`                                                  |                               |                                         |
| a certificate that has lapsed                                       | `certificateExpired: true`, taxed                      |                               | [renew it](customer-tax-and-vat-ids.md) |

**What else changes.** Nothing, and nobody is asked outside. **Order and time.** Today's rules at a past `at`: rates are dated, sale rules and the customer's profile are not, so it does not tell what **was** charged; the order's own frozen record does. **Can it be taken back.** A read.

### J4. Being warned in time

1. Switch on `commerce_tax_rate_expiring_alert`.
2. Every six hours a sweep looks for active rates ending within the days set and without a successor (an active rate that starts no later than the end and is still in force after it); operators get `commerce.tax_rate.expiring` by e-mail, once per rate per day, until it is too late or a successor is made [src/services/commerce/ops-alerts.service.ts:100-130].

**If, and else.** A rate that begins a month after the end is no successor: the gap raises the alert (F-503). A rate that has already lapsed is no longer warned of. The `catalog` feature off: the event is off with it.

## Seen as a product

1. **Fixed (F-503):** a successor is an active rate that starts no later than the expiring one ends and is still in force after it, so a gap raises the alert (`src/repositories/commerce/tax.repository.ts`, `countSuccessorRates`). Nothing tells after the fact.
2. **Fixed (F-504):** an unknown `classKey` or `zoneKey` is `422` naming the field (`tax.class_filter_unknown`, `tax.zone_filter_unknown`) (`src/services/commerce/tax/tax-admin.service.ts`, `listTaxRatesForAdmin`).
3. **Fixed (F-505):** the overlap look-up and the write of a create or a change run under an advisory lock on the (class, zone) pair; the second of two overlapping creates is `409` `tax.rate_overlap` (`src/services/commerce/tax/tax-admin.service.ts`, `withTaxRatePairLocked`).
4. **Fixed (F-506):** an `at` that is not a date is `400` `list.invalid_date` (`src/controllers/commerce/admin-tax.controller.ts`, `getTaxResolution`).
5. **Fixed (F-507):** a `userId` that names no customer is `404` `user.not_found` (`src/controllers/commerce/admin-tax.controller.ts`, `getTaxResolution`).
6. "No rate" means "no tax". For a seller it is the dangerous side; a switch "refuse to sell where nothing is configured" does not exist.
7. The percent is in no audit row, before or after: the one figure an auditor asks for.
8. Open: should a rate that has been used be editable at all, or only ended?

## Operations told here

| Operation                      | Where  | Scenario                                                                     |
| ------------------------------ | ------ | ---------------------------------------------------------------------------- |
| `GET /admin/tax/rates`         | J1     | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_rates.md)       |
| `POST /admin/tax/rates`        | J1     | [scenario](../../endpoints/scenarios/admin-tax/POST_admin_tax_rates.md)      |
| `GET /admin/tax/rates/{id}`    | J1     | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_rates_id.md)    |
| `PATCH /admin/tax/rates/{id}`  | J1, J2 | [scenario](../../endpoints/scenarios/admin-tax/PATCH_admin_tax_rates_id.md)  |
| `DELETE /admin/tax/rates/{id}` | J2     | [scenario](../../endpoints/scenarios/admin-tax/DELETE_admin_tax_rates_id.md) |
| `GET /admin/tax/resolve`       | J3     | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_resolve.md)     |
