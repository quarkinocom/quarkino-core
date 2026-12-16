---
id: PUT /me/tax-profile/
auth: user
feature: "—"
test: test/endpoint/account/tax-profile.test.ts
dependsOn:
  - GET /me/tax-profile/
settings: []
i18n: n/a
notes: "🔴 A customer may DECLARE and may not DECIDE. Two mechanisms hold that line: the schema omits taxExempt, and vatIdConfirmed is derived rather than written."
---

# PUT /me/tax-profile/ — scenarios

- **Auth:** user · **Feature:** none (see `GET_me_tax_profile.md`)
- **Test:** `test/endpoint/account/tax-profile.test.ts`

## 🔴 A customer may declare, and may not decide

This is the security shape of the endpoint, and the bundle's acceptance criterion 5 is about exactly
it. A business buyer supplies a VAT number so a cross-border order can be reverse-charged — but
supplying one must not, by itself, stop the shop charging tax.

Two independent mechanisms hold that line, and both are asserted:

1. **The schema does not accept the decision.** `updateMyTaxProfileBodySchema` declares only
   `isBusiness`, `businessName` and `vatId`, with `additionalProperties: false`. `taxExempt` and the
   exemption certificate fields live on `updateCustomerTaxProfileBodySchema`, the admin one. A
   customer naming `taxExempt` gets a **400 for an unknown field** (S7), not a silently dropped key.
2. **Confirmation is derived, never written here.** `vatIdConfirmed` is computed as
   `record.valid && !record.unverified`. With no registry configured a well-formed number is stored
   `unverified`, so it reads back `false` (S2). Confirming a VAT id is an admin action (T30.45).

S7 is the more important of the two and it is the one that would rot. A schema that gained
`additionalProperties: true` would turn that 400 into a silently ignored field, and nothing else in
the suite would notice. **Measured:** flipping it to `true` turns S7 red on its own, with the other
thirteen scenarios in the file still green.

## Clearing the VAT id clears everything derived from it

Not just the number — the country, the validity, the timestamp, the provenance and the registered
name all go with it. A stale `vatIdCountry` beside a null id would be a claim about nothing, and a
stale `vatIdValid: true` would be worse: a downstream tax decision reading it would reverse-charge on
the strength of a number that is gone.

## A partial PUT does not erase what it does not name

Every field is written only when its key is present in the body (`input.x === undefined ? {} : …`).
So a call that renames the company leaves the VAT id alone (S5). The same `undefined`-versus-`null`
distinction as the cart's gift note, and the same failure mode if it were collapsed: a client sending
a partial body would silently wipe the rest.

## 400 and 422 are used for different things and it is not arbitrary

A `businessName` of 201 characters is a **400** — the schema bounds it, and the shape of the request
is wrong. A VAT id of `!!!not-a-vat!!!` is a **422** — the field is well-typed and its _value_ is
unacceptable. Both scenarios exist so a change that collapsed them fails here.

## What the lenses claimed

The **UX lens** argued that a malformed VAT number should be saved-and-flagged rather than refused,
since a customer part-way through typing should not lose the rest of the form. Dismissed: the service
distinguishes them already — a number that is _format-invalid_ is refused, while one that is
well-formed but **unverifiable** is kept and used, with the order simply taxed normally. That is the
behaviour the lens wanted, applied to the case where it is safe.

| #   | Given / When                                                                 | Then                                                                     | Class              |
| --- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------ |
| S1  | `{ isBusiness, businessName }`                                               | 200; persisted on the row                                                | happy + round-trip |
| S2  | 🔴 a well-formed VAT id, no registry configured                              | 200; stored with its country; **`vatIdConfirmed` false**; the row agrees | round-trip         |
| S3  | a second input — `vatId: null`                                               | 200; number, country, validity and provenance **all** cleared            | round-trip         |
| S4  | a malformed VAT id                                                           | **422**; nothing stored                                                  | validation         |
| S5  | a later call naming only `businessName`                                      | the VAT id survives — a partial PUT is not a wipe                        | round-trip         |
| S6  | a 201-character name; a string `isBusiness`                                  | **400** each, naming the field; nothing stored                           | validation         |
| S7  | 🔴 `taxExempt`, `exemptionReference`, `exemptionValidUntil`, `exemptionNote` | **400 for an unknown field** each; no exempt row exists                  | forbidden          |
| S8  | no cookie, then a garbage token                                              | 401 both; nothing written                                                | unauth             |
| S9  | 🔴 two customers each saving their own                                       | two rows, each under its own owner — the session selects the row         | ownership          |

**Not applicable:** `notfound` (no id; an unsaved profile is upserted), `conflict` (a PUT is
last-write-wins and is meant to be), `list`, `feature-gate` (no feature — see the GET document),
`locale` (a business name and a VAT number are the customer's own text), `pii` in the credential
sense (asserted on the GET), `ratelimit` (the `authenticated-write` tier).

S7 is filed under `forbidden` rather than `validation` deliberately. The status code is a 400 and the
question is an authorisation one: _may this actor decide this?_ Reading it as validation is how it
would come to be "fixed" by widening the schema.
