---
id: POST /admin/orders/drafts/customers
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk.test.ts
dependsOn: []
settings: [auth_required_identifiers, auth_default_calling_code]
i18n: error messages only
notes: "The response schema is the disclosure decision: an id, an email and a phone, `additionalProperties: false`. Asserted by enumerating the keys, not by searching for absent ones."
---

# POST /admin/orders/drafts/customers — creating a customer at the desk

- **Tier:** 3 · **Auth:** admin (`order_desk.create`)
- **Test:** `test/endpoint/admin/order-desk.test.ts`

## Asserted by what the body IS, not by what it is missing

The endpoint promises that "no password is set, no session is issued, and nothing resembling a token
comes back". The tempting assertion is `expect(body).not.toContain("token")`, and it is the weak one:
it passes for a body that never had a token whatever the mapper does, and it is the exact shape that
made two shipped credential checks inert in T30.42 and one more in T30.49.

S1 instead enumerates the keys — the envelope is `{ customer }` and the customer is exactly
`{ userId, email, phone }` — and then reads the created user back to assert `passwordHash` is null. A leak
has to add a key, and an enumeration notices a key. A search for a string only notices the string
somebody thought of.

The response schema is `additionalProperties: false`, which means Fastify strips anything undeclared
before it reaches the wire. Worth stating plainly, because it moves where a masking bug can live: on
this surface the schema is the guard and the mapper is not, so a sabotage aimed only at the mapper
would report a guard that does not exist as working.

## A duplicate email returns the account, it does not mint a second

S2 posts the same email twice and asserts **one** user row afterwards. The status is deliberately a
set: 201, 200 and 409 are all defensible answers to "this person is already a customer", and which
one is chosen is not what the scenario is about. What it is about is that the desk never produces a
second person for one email — "a second user-creation path is how an instance ends up with two kinds
of person", and the duplicate is the cheapest way to get there.

## The gate is the desk's create right, shared with opening a draft

S4 refuses `orders:manage`. Pointing `deskCreate` at `orders.create` turns this red and
`POST /admin/orders/drafts` with it — which is how the two are shown to be one gate rather than two
that happen to agree.

| #   | Given / When                                     | Then                                                                                      | Class                    |
| --- | ------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------ |
| S1  | a new email and a first name                     | 201; body is exactly `{customer:{userId,email,phone}}`; `passwordHash` null               | happy + round-trip + pii |
| S2  | the same email twice                             | one user row exists afterwards                                                            | conflict                 |
| S3  | `email: "nope"`; `role: "ADMIN"` added           | 400 naming `email`; 400 for the undeclared property                                       | validation               |
| S4  | no cookie; a garbage token; `orders:manage`      | 401, 401, 403                                                                             | unauth + forbidden       |
| S5  | a shop that requires a phone; `0912 123 4567`    | 201; stored `+98912…`, unproved; the first code finds this account                        | happy + round-trip       |
| S6  | the same number again, written another way       | 409 `order_desk.phone_customer_exists`; in one organisation `…phone_has_account`, audited | conflict                 |
| S7  | what the instance requires is missing; no number | 422 `account.*_required`; 422 `account.phone_invalid`                                     | validation               |

S5 to S7 are in `test/integration/order-desk-phone-customers.test.ts`: they need the sign-in code.

**Not applicable:** `notfound` (nothing is looked up by id), `list`, `ownership`, `feature-gate`,
`locale`, `ratelimit` (the customer LOOKUP is rate-limited, and is T30.86's; creation is not).
