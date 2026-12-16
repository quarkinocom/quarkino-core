---
id: GET /admin/orders/drafts/lookup/customers
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-lookups.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "🔴 The field list is controlled by the SCHEMA, not the select — proved by widening the select and watching nothing leak, then opening the shape and watching `locale` and `status` appear by name."
---

# GET /admin/orders/drafts/lookup/customers — finding the person on the phone

- **Tier:** 3 · **Auth:** admin (`order_desk.view`) · **Rate limit:** 30/min per operator
- **Test:** `test/endpoint/admin/order-desk-lookups.test.ts`

## 🔴 Which layer controls the field list — the answer is the schema

The acceptance criterion asks for this specifically: the response carries the declared fields and
nothing else, "**asserted by relaxing `additionalProperties` and watching a leaked field appear by
name, so the SCHEMA is proved to be the control rather than the select list**".

There are two candidates, and both are narrow today. `lookupCustomers` selects
`id, email, firstName, lastName, phone`; `deskCustomerLookupResponseSchema` declares those plus the
two derived counts and closes the shape. A key enumeration passes whichever one is doing the work,
so it cannot answer the question the criterion asks.

Two experiments answered it:

| Change                                                    | Result                                        |
| --------------------------------------------------------- | --------------------------------------------- |
| the select **and** the mapper carry `locale` and `status` | **nothing leaks** — the key list is unchanged |
| that, **plus** `additionalProperties: true` on the item   | `locale` and `status` appear **by name**      |

So the schema is the control. The practical consequence is where a masking bug can live: a widening
of the select or the mapper is **invisible** on this endpoint, and only a schema change can put a
field on the wire. Third surface in this programme where that holds — the shipping carriers in
T30.42 and the payment methods in T30.49 were the first two — which is enough to stop treating it as
an incident and start treating it as the rule.

## The audit is the point of the endpoint, and the empty search is the case that matters

Every search is audited with the actor and the query, and S6 asserts it on a search that **found
nobody**. A search of the customer database that returned nothing is still a search of the customer
database, and it leaves no other trace; an audit written only on the hit path would look correct in
every test that searched for someone who exists.

## The refusals are two different numbers and both are deliberate

A one-character query is **422**: the schema permits a one-character string, and the service refuses
it because below a minimum length a search is a table scan with extra steps. A **missing** `q` is
**400**, from the schema. Same endpoint, two layers, and S4 and S5 keep them apart — a test that
accepted either would pass with the service check deleted.

| #   | Given / When                                    | Then                                        | Class              |
| --- | ----------------------------------------------- | ------------------------------------------- | ------------------ |
| S1  | a match by email, then the same person by phone | 200 both times — two different inputs       | happy              |
| S2  | a query matching nobody                         | 200 with `[]`, never a 404                  | happy              |
| S3  | 🔴 a customer with `locale` and `status` set    | exactly the seven declared keys             | pii                |
| S4  | `?q=a`                                          | 422 — a one-character search is refused     | validation         |
| S5  | no `q`; an undeclared `limit`                   | 400 `REQUEST_VALIDATION` both               | validation         |
| S6  | 🔴 a search that found nobody                   | one audit row, with the actor and `hits: 0` | round-trip         |
| S7  | no cookie; a garbage token; `orders:manage`     | 401, 401, 403                               | unauth + forbidden |
| S8  | 🔴 the budget, against the piece search's       | strictly smaller — measured 30 against 60   | ratelimit          |

**Not applicable:** `notfound` (nothing is addressed by id), `conflict`, `ownership`, `feature-gate`,
`locale`, `list` (the response is a bounded page with no paging parameters of its own).
