# Customer tax and VAT numbers

Some customers owe no tax here: a business in another country of the union with a confirmed number, or somebody with a certificate. This file tells the desk's side; what the customer enters is in [their tax profile](../02-people/tax-profile.md). Whoever works here decides who is charged less, and if they are wrong the seller pays the difference.

## Who, and what must be true first

- `users.view`: read a profile, check a number. `users.edit`: write a profile. `users.tax_confirm.create` as well: set or change an exemption (F-490), confirm a number, and see it in full.
- The customer's account, of the caller's reach and not deleted.
- Sale rules `tax_reverse_charge`, `tax_export_zero_rated` (both on by default), `tax_origin_country`.
- **Screen.** `tax`, or the person's own page in `users`.
- **Only for an operator who speaks for the instance** (acting in its own organisation, or holding the permission
  for every organisation): an account is not one organisation's. Anyone else is 403 `user.instance_only`, whatever
  their role grants, and finds their customers at [the people of an organisation](../02-people/people-of-an-organisation.md) ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
stateDiagram-v2
  [*] --> NoNumber
  NoNumber --> FormOnly: "number typed, its form is right"
  FormOnly --> Confirmed: "confirm, valid true"
  FormOnly --> Refuted: "confirm, valid false"
  Refuted --> Confirmed: "confirm, valid true"
  Confirmed --> FormOnly: "another number is saved, or revalidate is sent"
  Refuted --> FormOnly: "the same"
  FormOnly --> NoNumber: "emptied"
  Confirmed --> NoNumber: "emptied"
  Refuted --> NoNumber: "emptied"
```

Only `Confirmed` on a business takes the tax off, and only when the number is of the destination's country and not of the seller's (F-491). The working-out asks in this order: export, reverse charge, exemption, standard [src/services/commerce/tax/treatment.ts].

## Journeys

### J1. A business asks to be billed without tax

**Where they are.** A mail with a VAT number; the operator has the person's page open.

1. Check the typed number → `POST /admin/tax/vat-id/validate` `{vatId}` → `200`: the number tidied, country, `valid` (of its form), `checksumVerified`, `source: "format"`, `unverified`, `confirmed`. Nothing is stored.
2. See what there is → `GET /admin/tax/customers/{userId}/tax-profile` → `200`; all empty if they never had one. The number is masked unless the reader may confirm.
3. Write it → `PUT /admin/tax/customers/{userId}/tax-profile` `{isBusiness: true, businessName, vatId}` → `200`. Keys left out stay, although it is a `PUT`.
4. Somebody with the right to vouch looks the number up in the registry themselves, outside, and confirms → `POST /admin/tax/customers/{userId}/vat-id/confirm` `{valid: true, note: "…"}` → `200`, `vatIdConfirmed: true`, `vatIdValidationSource: "manual"`.
5. Check the effect: [resolve](tax-rates.md) with this `userId`.

**Result.** From the next basket: 0 %, with the sentence for the invoice, for sales to the country of the number. Domestic sales, and sales to any other country, stay taxed.

**If, and else.**

| What is different                                                                                     | The answer                                                                                         | What the person sees                  | What they can do next                     |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------- |
| a wrong form at step 1                                                                                | `200`, `valid: false`, `reason`                                                                    | the reason                            |                                           |
| the same at step 3                                                                                    | `422` `vatId`: `tax.vat_id_` and the reason; nothing stored                                        |                                       |                                           |
| **the screen saves the whole form with the masked number in it**                                      | `422` on `vatId`                                                                                   | an error on a field nobody touched    | never send the number unless it was typed |
| `isBusiness` not set                                                                                  | `200`; denied with `not_business`                                                                  | taxed though confirmed                | tick it                                   |
| confirm, and there is no number                                                                       | `422` `vatId`: `tax.vat_id_empty`                                                                  |                                       | step 3                                    |
| confirm without `valid`                                                                               | `400`                                                                                              |                                       |                                           |
| `valid: false`                                                                                        | `200`, refuted; taxed                                                                              |                                       | confirm again                             |
| no right to vouch                                                                                     | `403`                                                                                              | hide the button                       | ask                                       |
| the customer presses Save on their own form afterwards, the number unchanged                          | their `200`; the number is not checked again and keeps its confirmation (F-145)                    |                                       |                                           |
| a colleague sends `revalidate: true`                                                                  | `200`; the number is asked again and the confirmation is gone                                      | taxed again, nobody told              | confirm again                             |
| unknown or deleted person                                                                             | `404` `user.not_found`                                                                             |                                       |                                           |
| the seller's own country                                                                              | `domestic`: the reverse charge is not for it                                                       |                                       |                                           |
| the number is of one country and the parcel goes to another, or the number is of the seller's country | taxed; `reverseChargeDenied: vat_id_country_mismatch`, also when the record has no country (F-491) | the reason in [resolve](tax-rates.md) | a number of the destination's country     |
| second click on confirm                                                                               | `200`, a new date and a second audit row                                                           |                                       |                                           |
| right to left                                                                                         | the number and its mask stay left to right                                                         |                                       |                                           |
| they change the number                                                                                | confirmation cleared with it, as it must be                                                        |                                       |                                           |

**What else changes.** Audit `customer_tax_profile.write` (masked number, the exemption flag) and `vat_id.confirm` (masked number, yes or no). The note is kept beside it, for operators. Nobody is written to: the customer learns from the price.

**Order and time.** An order made before stays taxed, also if unpaid. A draft changes at its next working-out. Checked numbers are remembered in the process for a day (five minutes for a no), unless `force` is sent; with no registry chosen there is nothing to remember.

**Can it be taken back.** `valid: false`, or empty the number. Orders made meanwhile stay tax-free.

### J2. A customer shows an exemption certificate

1. `PUT …/tax-profile` `{taxExempt: true, exemptionReference: "…", exemptionValidUntil: "2027-06-30", exemptionNote}` → `200`. The caller needs `users.tax_confirm.create` besides `users.edit` (F-490).
2. The day it ends, they are taxed again by the clock; the flag on the record stays on. The screen must show "lapsed", not "exempt".

**If, and else.**

| What is different                                                        | The answer                                                                      | What the person sees                | What they can do next          |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------ |
| no `users.tax_confirm.create`                                            | `403` `tax.exemption_needs_confirm_capability`; nothing stored                  | hide the fields                     | ask who may                    |
| **the whole form saved, exemption fields unchanged, without that right** | the same `403`: any exemption field sent counts, changed or not                 | an error for a field nobody touched | leave the exemption fields out |
| no reference; or the reference cleared while exempt                      | `422` `exemptionReference`: `tax.exemption_reference_required`                  |                                     | untick as well                 |
| a date that is none                                                      | `422` `exemptionValidUntil`: `tax.invalid_date`                                 |                                     |                                |
| no end                                                                   | open for good                                                                   |                                     |                                |
| a date without an hour                                                   | midnight of the universal clock at its **start**: the last day is already taxed | a day short                         | send the end of the day        |
| a date in the past                                                       | `200`, exempt and taxed at once                                                 |                                     |                                |
| two people                                                               | by key, the later                                                               |                                     |                                |

**What else changes.** Audit, with the flag and not the reference. Nobody is warned that a certificate is about to lapse.

**Can it be taken back.** `taxExempt: false`; orders keep.

### J3. A group that pays no tax

Set on the [customer group](../09-catalogue/customer-groups.md), not here. A person with neither certificate nor number may therefore be untaxed; the profile does not say so, only [resolve](tax-rates.md) does.

## Seen as a product

1. **Fixed (F-209):** the setting `vat_id_provider` chooses the registry: `none` (by default) or `vies`. With a registry chosen a number is asked about when it is saved; when it does not answer, the number is kept as unconfirmed and the sale is taxed.
2. **Fixed (F-145):** saving a profile with the same number keeps what was found out about it, a hand-made confirmation included. A forced re-check still asks again.
3. **Fixed (F-146):** the note of a confirmation is `vatIdConfirmationNote`, served to operators only. The registered name is what a registry returned.
4. **Fixed (F-490):** setting or changing an exemption needs `users.tax_confirm.create` as well as `users.edit`; without it the write is `403` `tax.exemption_needs_confirm_capability` and nothing is stored (`src/controllers/commerce/customer-tax.controller.ts`, `putCustomerTaxProfileForAdmin`).
5. **Fixed (F-491):** a reverse charge needs the confirmed number to be of the destination's country and not of the seller's; otherwise the sale is taxed with `reverseChargeDenied: vat_id_country_mismatch`, and a record with no country fails closed (`src/services/commerce/tax/treatment.ts`).
6. No list "who is exempt, whose certificate lapses, who is confirmed and by whom".
7. Stale: the scenarios still name `users.create` for confirming and a read of the number in full; the code asks `users.tax_confirm.create` and masks [src/controllers/commerce/customer-tax.controller.ts:107].
8. Open: should losing a confirmation be told to the customer before they pay tax?
9. **Found:** src/controllers/commerce/customer-tax.controller.ts:133-140 asks whether an exemption field is present, not whether it changed, so an operator with `users.edit` alone who saves the whole form, the exemption unchanged, is refused with `403` `tax.exemption_needs_confirm_capability`.

## Operations told here

| Operation                                           | Where  | Scenario                                                                                          |
| --------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------- |
| `POST /admin/tax/vat-id/validate`                   | J1     | [scenario](../../endpoints/scenarios/admin-tax/POST_admin_tax_vat-id_validate.md)                 |
| `GET /admin/tax/customers/{userId}/tax-profile`     | J1     | [scenario](../../endpoints/scenarios/admin-tax/GET_admin_tax_customers_userId_tax-profile.md)     |
| `PUT /admin/tax/customers/{userId}/tax-profile`     | J1, J2 | [scenario](../../endpoints/scenarios/admin-tax/PUT_admin_tax_customers_userId_tax-profile.md)     |
| `POST /admin/tax/customers/{userId}/vat-id/confirm` | J1     | [scenario](../../endpoints/scenarios/admin-tax/POST_admin_tax_customers_userId_vat-id_confirm.md) |
