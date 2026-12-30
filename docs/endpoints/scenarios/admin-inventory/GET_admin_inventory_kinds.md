---
id: GET /admin/inventory/kinds
auth: admin
feature: "—"
test: test/endpoint/admin/inventory-vocabulary.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Read-only, and the absence of a write route is the acceptance criterion. Six kinds, each declaring the direction its quantity must take."
---

# GET /admin/inventory/kinds — scenarios

- **Auth:** admin · **Permission:** `inventory.view` (expanded from `settings:manage`, `orders:manage`, `order_desk:manage` or `stocktake:manage`)
- **Test:** `test/endpoint/admin/inventory-vocabulary.test.ts`

## 🔴 The acceptance criterion is about a route that does not exist

AC1 is "the kinds endpoint is read-only and there is no way to add one". That cannot be asserted by
calling this endpoint — it is asserted by calling the ones that are not there. S5 drives `POST`, `PUT`,
`PATCH` and `DELETE` at `/admin/inventory/kinds` and at `/admin/inventory/kinds/{key}` and asserts the
application's ordinary 404 for each: no handler, not a handler that refuses.

The distinction matters because the two failure modes look identical from one request and are not. A
route that exists and refuses is one permission change from existing and accepting; a route that does not
exist requires somebody to write it, which is the code change and the conversation the design wanted.

## Why the kinds are code

An unbounded kind vocabulary makes reporting meaningless: "how much did we write off this quarter" stops
having an answer the moment two operators invent two spellings of writing something off. Reasons are rows
because "damaged" and "lost" must be distinguishable without a deploy; kinds are a constant because a
seventh needs the conversation.

Each kind declares the **direction** its quantity must take, which is what stops a written-off movement
quietly increasing stock — the mistake that turns a ledger from an explanation into a second set of
books. `adjustment` is the one kind that may go either way, because a stocktake correction genuinely
does, and it is deliberately the only one. S2 asserts that as a property of the list rather than as a
count, because the count will be wrong the day a seventh kind is added on purpose and the property will
not.

## Not applicable

`round-trip` (a read, of a constant), `conflict`, `list` (a fixed vocabulary, not a collection — exempt
from the pagination contract for the reason a calendar is), `notfound` (no identifier in the route),
`ownership`, `feature-gate`, `pii`, `ratelimit` (tier `authenticated-read`, derived and centrally asserted).

| #   | Given / When                                                                    | Then                                                                                                              | Class              |
| --- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | any operator who may read inventory                                             | 200 with the six kinds, each with `key`, `sign`, `label` and `meaning` (and their keys), in the reader's language | happy              |
| S2  | the list read as data                                                           | every `sign` is `in`, `out` or `either`, and `adjustment` is the ONLY `either`                                    | happy              |
| S3  | the list compared with the reasons list                                         | every reason's `kind` is one of these keys — the two endpoints agree on one vocabulary                            | happy              |
| S4  | two calls                                                                       | byte-identical bodies; nothing about a kind depends on the instance                                               | edge               |
| S5  | `POST` · `PUT` · `PATCH` · `DELETE` on kinds and on a kind key                  | 404 from the application, because no handler exists — a seventh kind is a code change                             | security           |
| S6  | an admin holding none of the four capabilities, then a customer, then no cookie | 403 `FORBIDDEN`, 403, then 401 `UNAUTHORIZED`                                                                     | forbidden · unauth |

## 🔴 S3 is the assertion that would catch a vocabulary split

The kinds are a constant in `movement-kinds.ts` and a reason's `kind` is a string column validated
against it at write time. Nothing keeps rows written BEFORE a kind was renamed in step with the constant,
and nothing would fail loudly if somebody added a kind to the list and a migration filed reasons under a
spelling that did not survive. S3 is cheap and it is the only place the two halves of the vocabulary are
compared to each other.
