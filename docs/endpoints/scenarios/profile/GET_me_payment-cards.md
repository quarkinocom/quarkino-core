---
id: GET /me/payment-cards
auth: user
feature: "—"
test: test/endpoint/account/payment-cards.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "✅ #891 wired — a membership purchase authorises a mandate, so this list has rows for a real customer now. Cards are still seeded HERE, deliberately: these are the endpoint's own scenarios."
---

# GET /me/payment-cards — scenarios

- **Auth:** user
- **Test:** `test/endpoint/account/payment-cards.test.ts`

## ✅ The product can put a row in this list now — #891, wired in wave 5

`authoriseMandate` — the only function that creates a `PaymentMandate` — had **no caller anywhere
in `src/`** outside its own module. Three integration tests called it directly; no route, no
service and no worker did. So for a real customer this endpoint answered `{"mandates": []}` and
always had, `DELETE` was always 404, auto-renew was always 409, and `dueForRenewal` had never had a
row — the renewal engine, the dunning schedule and all four outcome classes were reachable only
from tests.

M48 T48.4a AC 1 asks for a mandate authorised during the first membership purchase, and T48.4c's
definition of done lists a customer-present flow to replace a card. Both exist now:
`POST /checkout/{orderId}/pay` takes `storeCard`, and `POST /me/payment-cards/setup` +
`POST /me/payment-cards` are the replace flow.

🔴 **And "just call `authoriseMandate` from the settlement path" would have been wrong.** A gateway
records the customer's agreement to be charged off-session **on the authorisation itself** — Stripe's
`setup_future_usage` — and the renewal claims its exemption under that record.
`createPaymentIntent` never sent it, so a card taken from a completed purchase would have been a
real token that looked right here and was refused on every renewal for ever. The consent is
therefore collected before the gateway is called, and the mandate is stored only for an
authorisation the gateway says carries it.

Tests below still seed `PaymentMandate` rows with Prisma, and that is now a **choice**: these are
the endpoint's own scenarios — ordering, ownership, the token's absence — and building each through
a four-step purchase would make every one of them depend on the settlement path's health. The real
path is driven once, in `test/integration/membership-mandate-flow.test.ts`.

## What is deliberately absent from the response

`describe()` in `mandate.service.ts` maps the row to seven fields and omits `providerToken`. The
token is the whole standing authorisation to charge a person; a response carrying it would be a
credential in a payload, usable by anyone who read a log.

S3 asserts its absence over the **entire serialised body** rather than by checking a key, for the
same reason as every other leak assertion in this suite: the failure that gets shipped is a nested
or renamed field, and key-by-key checks pass those.

Note what this endpoint does **not** promise. `unusableReason` is on the row and is not served, so
a customer cannot see _why_ a card stopped working — only that its status is not ACTIVE. That is a
deliberate reading of "the provider's reason is for support, not for the customer", and it is
recorded here rather than left to be re-derived.

## Revoked cards stay on the list

A revoked card is not deleted; the row keeps its history and reports `status: "REVOKED"`. That is
right — `lastUsedAt` on a revoked card is the answer to "what was I being charged on in March" —
and it means the list is not a list of usable cards. S6 asserts a revoked card is still served,
because a future "tidy the list" change would look harmless and would take the history with it.

| #   | Given / When                                                | Then                                                                                  | Class     |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------- |
| S1  | a membership bought with no card stored                     | `{ "mandates": [] }` — the ordinary negative case (**#891**, wired)                   | list      |
| S2  | two seeded cards                                            | 200; both, newest first, with `providerKey`, `displayBrand`, `displayLast4`, `status` | happy     |
| S3  | 🔴 a seeded card with a real provider token                 | `providerToken` absent from the **whole serialised body** — AC 6                      | pii       |
| S4  | 🔴 customer B lists while customer A holds cards            | B sees only B's; none of A's ids appear — AC 1                                        | ownership |
| S5  | an account with no cards                                    | 200 `{ mandates: [] }`                                                                | list      |
| S6  | a revoked card and an active one                            | both listed; `status` tells them apart, the revoked one is not hidden                 | happy     |
| S7  | 🔴 a card whose brand and last four the provider never gave | `displayBrand: null`, `displayLast4: null` — no invented placeholder — AC 6           | happy     |
| S8  | no cookie, then a garbage token                             | 401 both times, same envelope                                                         | unauth    |

**Not applicable:** `validation` (no body, no query, no path parameter), `round-trip` (read-only),
`forbidden` (any authenticated customer reads their own; no capability to lack), `notfound` (takes
no id), `conflict`, `feature-gate`, `locale` (nothing translatable — a brand and four digits are
the provider's own strings), `ratelimit` (app default).
