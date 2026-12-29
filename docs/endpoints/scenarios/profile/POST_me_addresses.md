---
id: POST /me/addresses/
auth: user
feature: "—"
test: test/endpoint/account/addresses.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "A postcode is free text and is deliberately NOT checked against its country (#879, wave 6 §6.7); the money path behind it closed at the shipping matcher instead."
---

# POST /me/addresses/ — scenarios

- **Auth:** user
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/account/addresses.test.ts`
- **Named references (#932):** `test/endpoint/admin/named-reference-refusals.test.ts` — the 422-with-its-field rows, beside the 404 control

## What this endpoint is really writing

An address is the input to shipping-zone resolution and to tax place-of-supply. A row saved here
decides what a customer is charged to receive a parcel and which country's VAT applies, so the
scenarios are written against the **rows**, not the response.

## A family name is optional

A person may go by one name, and the address book is theirs: `lastName` may be left out, or cleared
with `null` on an edit. A shop that needs a family name on its orders says so with the sale rule
`customer_required_fields` (`last_name`), and checkout asks for it, by `last_name` in
`details.fields`, whichever address the buyer sends. The rule is checkout's and not the book's: the
book is the account's, and an account may buy from a shop that does not ask. So every field of
`customer_required_fields` (a family name, a phone, a company) is asked at checkout only, never on
this create or on the edit, and the route's description says so; a storefront that wants to ask
earlier reads the rule and asks on its own form.

## The first address is always the default, whatever the body says

`addAddress` computes `makeDefault = body.isDefault === true || existingCount === 0`. That is not a
convenience: checkout prefills from the default, and a book whose only entry is not the default
would prefill nothing. S2 sends `isDefault: false` explicitly and asserts it is overridden.

When an address does become the default, `createAddress` clears the previous one **inside the same
transaction** as the insert. AC 1 is asserted as a count over the rows — exactly one — rather than
as a flag on the response, because the failure this shape has is two rows both claiming it, and the
response only ever shows one of them.

## AC 4's postcode half: a decision, not a gap (#879)

The criterion asks for _"EU country/postcode validation"_. The country half is real: `assertCountry`
reads the ISO reference table, so a shape-valid code that no zone or tax rule could ever match is
refused with a 400. **The postcode half is deliberately not built.** `zip` is `minLength: 1,
maxLength: 20`, and the service never compares it to the country — and the route's `description` now
says so rather than leaving it to be discovered.

That half was only ever interesting because of what sat downstream, and that is what got fixed:
`zone-match.ts` matched a zone's postcode patterns **without** checking the country, and a postcode
match outranks every other level, while `tax/zone-resolver.ts` did the opposite and said so in a
comment (_"A zone that names countries only applies inside them, whatever else matches"_). Two
implementations of one question, disagreeing, with no validation stopping a customer typing the input
that separated them — so a Paris zone priced an Italian address in Matera while its VAT came from the
Italian zone.

**#879 closed it at the matcher**, where one condition covers every route into it, rather than here,
where it would have to be repeated on every surface that accepts an address. Per-country postcode
formats are reference data this instance does not carry, and a format table that is wrong in one row
refuses real addresses — a worse failure than the one it prevents (§6.7). `test/unit/zone-answer-parity.test.ts`
holds both resolvers to one answer over a shared corpus.

S8 is rewritten rather than deleted: the 201 stands, and it is now a decision with its reasoning
beside it.

| #   | Given / When                                                                                                        | Then                                                                                                                                           | Class      |
| --- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | a full address with every optional filled                                                                           | 201; every field on the row, under the caller's id                                                                                             | round-trip |
| S2  | the first address, sent with `isDefault: false`                                                                     | stored as the default anyway — checkout must have something to prefill                                                                         | round-trip |
| S3  | 🔴 a second address asking to be default (AC 1)                                                                     | exactly one default over the rows; the first is cleared                                                                                        | round-trip |
| S4  | each required field omitted in turn (`firstName`, `address1`, `city`, `countryCode`, `zip`; `lastName` is optional) | 400 naming that field, five times                                                                                                              | validation |
| S5  | `countryCode: "ZZ"` — shape-valid, not in the table                                                                 | 400; nothing written                                                                                                                           | validation |
| S6  | `"it"`, then `"ITA"`                                                                                                | 400 from the pattern, before the table is read                                                                                                 | validation |
| S7  | a non-E.164 phone, then an unknown property                                                                         | 400 both; nothing written                                                                                                                      | validation |
| S8  | `countryCode: "IT"` with `zip: "SW1A 1AA"`                                                                          | **201** — a postcode is free text by decision (§6.7); the money path closed at the matcher                                                     | validation |
| S9  | no credentials, with a body that is not an address                                                                  | 401 and **no** `details.fields`                                                                                                                | unauth     |
| S10 | a **different** input: the minimum body                                                                             | 201; optionals come back as nulls, and the key set is exact                                                                                    | happy      |
| S11 | an address with no `lastName`                                                                                       | 201; `lastName` null. A shop that requires one asks at checkout (`customer_required_fields`, `test/endpoint/checkout/required-fields.test.ts`) | happy      |
| S9d | 🔒 `divisionId` naming a place the instance does not know                                                           | 422 naming `divisionId` (#932; was a 400 with no field)                                                                                        | validation |

## A map pin and a second phone (#66)

Held in `test/endpoint/checkout/address-location.test.ts`.

| #   | Given / When                                                         | Then                                                                                   | Class        |
| --- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------ |
| L1  | a pin and a landline typed the national way; an address with neither | 201, the number in E.164; all three null                                               | `happy`      |
| L2  | half a pin, a pin off the globe, a number that is not one; `0, 0`    | 422 by the missing half, 400, 422 by `secondPhone`, nothing written; `0, 0` is a place | `validation` |
| L5  | the person's own export                                              | has all three                                                                          | `pii`        |

**Not applicable:** `forbidden` (no capability above a person's own book), `notfound` (nothing is
addressed by id), `conflict` (nothing here is unique — two identical addresses are a legitimate
thing to save, one for the office), `ownership` (there is no other person's row to reach; the
id-bearing verbs carry that class), `feature-gate`, `locale`, `list`, `ratelimit` (app default).
