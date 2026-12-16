---
id: GET /checkout/payment-methods
auth: public
feature: checkout
test: test/endpoint/checkout/reads.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The empty set is a real answer — a shop that has configured nothing renders a checkout that says so rather than 500ing. A method for another currency is ABSENT, not listed and refused later."
---

# GET /checkout/payment-methods — scenarios

- **Auth:** public · **Feature:** `checkout`
- **Test:** `test/endpoint/checkout/reads.test.ts`

## 🔴 Absent, not listed-and-refused

A method the order's currency cannot use, one the shop has disabled, or one whose provider is not
registered is **not in the list**. The alternative — listing it and refusing at the last step — fails
after the customer has chosen it, which is the worst moment in the flow to discover a method does not
apply.

S3 asserts both directions in one scenario: absent under `USD`, present under `EUR`. Asserting only
the absence would pass against a handler that returned an empty list for everything.

## The empty set is a real answer

A shop that has configured no payment methods yet returns `{ "methods": [] }` and a 200. S1 exists
because the tempting alternative is a 500 from something that assumed at least one method, and the
first thing a new instance does is render a checkout before anybody has set one up.

## 🔴 The public list must never carry provider credentials

`PaymentMethod` rows hold write-only provider credentials — that is what makes the admin creation
path interesting. This endpoint is **public and unauthenticated**, so S6 asserts over the whole
serialised body that no credential-shaped key appears. Over the body rather than key by key, because
the risk is a nested provider config object that nobody re-checked.

Note this is the same class of assertion as `GET_cart.md` S11/S12 and rests on the same mechanism:
Fastify strips what the response schema does not declare. Unlike the cart, there is no service-level
counterpart to pair it with here, so the assertion is the whole-body one alone.

| #   | Given / When                                       | Then                                                           | Class        |
| --- | -------------------------------------------------- | -------------------------------------------------------------- | ------------ |
| S1  | a shop with nothing configured                     | 200 and an **empty list** — not a 500                          | list         |
| S2  | a second input — one enabled offline method, `EUR` | 200; the method is offered                                     | happy        |
| S3  | 🔴 the same method read under `USD`, then `EUR`    | absent, then present — filtered, not listed-and-refused        | happy        |
| S4  | the method disabled                                | absent from the list                                           | feature-gate |
| S5  | an undeclared query parameter                      | 400 — `additionalProperties: false`                            | validation   |
| S6  | 🔴 the serialised body                             | no `secretKey`/`apiKey`/`credentials`/`webhookSecret` anywhere | pii          |

**Not applicable:** `unauth`/`forbidden` (public by design — a customer must see how they may pay
before they have an order), `notfound` (no id; an unconfigured shop is S1's empty list), `conflict`,
`ownership` (the answer is about the shop, not about a caller), `round-trip` (a read),
`locale` (method titles are shop-authored and returned as authored; per-locale method titles would be
a content-model change, not a defect here), `feature-gate` for the `checkout` prefix (asserted once
on `POST /checkout/`; S4 is the per-METHOD toggle, which is a different switch), `ratelimit` (the
`public-unauthenticated` tier).

**Pagination deliberately absent.** A shop has a handful of payment methods, not a collection worth
paging, and the list contract's bounds would add a query surface to a shared-cacheable endpoint for
no benefit. Recorded because `list` is a mandatory class and its absence would otherwise read as an
oversight.
