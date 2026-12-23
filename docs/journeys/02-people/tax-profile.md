# Tax profile

A business that buys says so once, with its VAT id, and the checkout taxes it accordingly. The person
declares; whether the declaration counts is decided by the registry or by an operator with a right of
their own.

## Who, and what must be true first

- Any signed-in person, over their own profile, also in an acting support visit. No feature switch of its
  own: it is the commerce module's.
- A registry of VAT ids may be configured. Without one an id is checked for its form only, and is then not
  confirmed.
- The operator's side (exemptions, confirming by hand) is in `10-promotions-tax-shipping`.

## The map

```mermaid
stateDiagram-v2
  [*] --> Empty
  Empty --> Declared: PUT isBusiness, businessName
  Declared --> Unconfirmed: PUT vatId, form is right
  Declared --> Confirmed: PUT vatId, registry says yes
  Unconfirmed --> Confirmed: an operator confirms, or a later answer
  Confirmed --> Unconfirmed: the same id saved again
  Unconfirmed --> Declared: PUT vatId empty
  Confirmed --> Declared: PUT vatId empty
```

## Journeys

### J1. A company's buyer enters the VAT id

**Where they are.** "My account", "Business"; or the checkout, which sends them here.

1. → `GET /me/tax-profile/` → every key, also for somebody who never saved: null and false. Their own id in
   full, whether it is valid, when and by whom it was checked (`vatIdValidationSource`), `vatIdConfirmed`,
   the registered name, and the exemption an operator gave, if any. Reading creates nothing.
2. They fill it → `PUT /me/tax-profile/` `{ isBusiness, businessName, vatId }` → 200, the same shape.
3. The page shows one of three: confirmed, "accepted, not yet confirmed", or the mistake.

**Result.** The next tax calculation reads it. Only a confirmed id changes what is charged
[src/services/commerce/tax/customer-tax.service.ts].

**If, and else.**

| What is different                                           | The answer                                                              | What the person sees        | What next                                                      |
| ----------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------- |
| The id has the wrong form                                   | 422 `tax.vat_id_<reason>` on `vatId`; nothing is stored                 | By the field                | —                                                              |
| The registry says no                                        | 200, stored, `vatIdValid: false`                                        | "Not found in the registry" | They are taxed as a private buyer                              |
| The registry does not answer                                | 200, stored, unconfirmed                                                | "We could not check it now" | Save again later; nothing checks by itself here (_unverified_) |
| `vatId` empty or null                                       | 200, number, country, validity, source and name all cleared             | —                           | —                                                              |
| A key left out                                              | It keeps its value, although this is a `PUT`                            | —                           | —                                                              |
| `taxExempt` or any exemption key                            | 400: unknown field                                                      | —                           | Ask the desk                                                   |
| A name over 200 letters, a text for `isBusiness`            | 400 naming it                                                           | —                           | —                                                              |
| `isBusiness` without a name or id                           | 200                                                                     | A business without anything | The form may ask more than the API                             |
| The whole form saved again after an operator's confirmation | 200; the number on file is not checked again and keeps its confirmation | Nothing changes             | —                                                              |
| A different number after a confirmation                     | Validated afresh; the confirmation and its note are cleared             | Taxed as the registry says  | The desk confirms again                                        |
| A second click                                              | 200, the same                                                           | —                           | —                                                              |
| An order already placed                                     | Keeps its tax                                                           | —                           | `11-order-desk`                                                |
| Right to left                                               | The id left to right                                                    | —                           | —                                                              |

**What else changes.** The registry is asked with the id. No audit, no history, nobody told: neither the
person when an operator decides, nor the operator when the person changes a confirmed id.

**Order and time.** A slow registry is a slow save. Two saves: the later stands, by key.

**Can it be taken back.** Empty the id; a lost confirmation only by an operator.

## Seen as a product

1. **Fixed (F-145):** `saveCustomerTaxProfile` (`src/services/commerce/tax/customer-tax.service.ts`) leaves the stored validation alone when the number sent back is the one on file.
2. **Fixed (F-146):** an operator's note on a manual confirmation is kept apart from the registered name,
   and the person is not served it.
3. The person reads the operator's exemption note and reference as they were written. Decide whether the
   note is for them. Checked.
4. `PUT` merges; a client that takes it at its word believes it cleared something.
5. No trace of a changed VAT id on either side, for a field that decides tax.
6. `vatIdValid: true` with `vatIdConfirmed: false` is a pair that a page will get wrong: one word for the
   state would be better.

## Operations told here

| Operation              | Journey | Scenario document                                                   |
| ---------------------- | ------- | ------------------------------------------------------------------- |
| `GET /me/tax-profile/` | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_tax_profile.md) |
| `PUT /me/tax-profile/` | J1      | [scenario](../../endpoints/scenarios/profile/PUT_me_tax_profile.md) |
