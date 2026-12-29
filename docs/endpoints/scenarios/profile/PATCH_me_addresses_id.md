---
id: PATCH /me/addresses/{id}
auth: user
feature: "—"
test: test/endpoint/account/addresses.test.ts
dependsOn:
  - POST /me/addresses/
settings: []
i18n: n/a
notes: "🔴 A refused edit is compared row-to-row, `updatedAt` included — a rolled-back write still moves it."
---

# PATCH /me/addresses/{id} — scenarios

- **Auth:** user
- **Depends on:** `POST /me/addresses/`
- **Test:** `test/endpoint/account/addresses.test.ts`
- **Named references (#932):** `test/endpoint/admin/named-reference-refusals.test.ts` — the 422-with-its-field rows, beside the 404 control

## 🔴 AC 2 asks for byte-identical, and that word is doing work

The criterion is _"user A cannot read, update or delete user B's address by id, **and the failing
call leaves B's row byte-identical**"_. A test that stops at the 404 proves the first clause only.

`editAddress` looks the row up with `findAddressForUser(id, userId)` — the `userId` in the `where`
**is** the authorization check — and throws before composing the update, so nothing is attempted.
The scenario reads the whole row before and after and compares them with `toEqual`, `updatedAt`
included. That is what separates "refused" from "attempted and rolled back": a write inside a
transaction that then aborts leaves no data change, but a write that succeeded and was corrected
afterwards moves the timestamp. Only the full-row comparison can tell those apart.

It is a **404, never a 403.** A 403 would confirm that the id exists, which turns the endpoint into
a probe for valid address ids.

## The shop's required fields are asked at checkout only

The sale rule `customer_required_fields` (a family name, a phone, a company) is not checked here,
nor on the create: an edit that clears `lastName` is 200 in a shop that requires one. The address
book is the account's, and an account may buy from a shop that does not ask; `POST /checkout/`
refuses an address without a required field with 422 naming it. A storefront that wants to ask
earlier reads the rule and asks on its own form.

## The patch is assembled key by key, so absent and null differ

`editAddress` spreads each field only when `body.<field> !== undefined`. So omitting `label` leaves
it alone and sending `label: null` clears it — a distinction a client editing one field on a form
depends on. `minProperties: 1` on the body means a PATCH naming nothing is a 400: an empty edit is a
mistake in the caller, not a no-op worth a 200.

`isDefault` is passed separately to the repository rather than through the field spread, so
promoting through the patch goes down the same transactional path as the dedicated endpoint. S3
asserts the same one-default invariant here, because two doors to one invariant is two chances to
break it.

| #   | Given / When                                              | Then                                                      | Class      |
| --- | --------------------------------------------------------- | --------------------------------------------------------- | ---------- |
| S1  | `{ city, zip }` on an existing address                    | 200; those change, everything unmentioned is untouched    | round-trip |
| S2  | a **different** input: `{ label: null }`                  | the label is cleared — null is not the same as absent     | round-trip |
| S3  | 🔴 `{ isDefault: true }` on the second address (AC 1)     | exactly one default over the rows                         | round-trip |
| S4  | 🔴 A patches B's address id (AC 2)                        | 404, and B's row compares **equal**, `updatedAt` included | ownership  |
| S5  | an id nobody has                                          | 404 in the standard envelope, never a 500                 | notfound   |
| S6  | `{}`, then an unknown property                            | 400 both — `minProperties: 1` and a closed body           | validation |
| S7  | `{ countryCode: "ZZ" }`                                   | 400; the stored country is unchanged                      | validation |
| S8  | no credentials                                            | 401                                                       | unauth     |
| S9  | `{ lastName: null }`, then `{ lastName: "" }`             | 200, the family name cleared; then 400 naming `lastName`  | round-trip |
| S9d | 🔒 `divisionId` naming a place the instance does not know | 422 naming `divisionId` (#932; was a 400 with no field)   | validation |

## The pin goes with the place (#66)

Held in `test/endpoint/checkout/address-location.test.ts`.

| #   | Given / When                                                              | Then                                                                                    | Class        |
| --- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------ |
| L3  | the pin and the number set, half a pin sent, a label edited, both cleared | 200, 422, 200 and kept, 200 and null; the history names the fields and not their values | `round-trip` |
| L4  | the street changed with no pin sent; then with one                        | the old pin is removed and the second phone kept; the new pin is stored                 | `happy`      |

**Not applicable:** `forbidden` (ownership is expressed as 404 — see above), `conflict` (no unique
field), `feature-gate`, `locale`, `list`, `pii` (the same DTO as the list, asserted there),
`ratelimit` (app default).
