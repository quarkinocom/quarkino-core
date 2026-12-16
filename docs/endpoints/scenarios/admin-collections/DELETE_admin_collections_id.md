---
id: DELETE /admin/collections/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/collections.test.ts
dependsOn:
  - GET /admin/collections/{id}
settings: []
i18n: n/a
notes: "Takes the arrangement and nothing that was arranged. A rail is an arrangement OF things, never an owner of them — and the audit records how much curation was discarded, so the question can be answered without the rows back."
---

# DELETE /admin/collections/{id} — scenarios

- **Auth:** admin · **Permission:** `collections.destroy`, reached by `content:manage` · **Tier:** `authenticated-write`, keyed by actor

## What goes and what stays

The collection's `CollectionItem` rows go with it by foreign key. The **entries, terms and users
they pointed at do not**. That is the whole claim of the endpoint, and it is the one a test has to
make positively: asserting that the collection is gone says nothing about whether it took an entry
with it, and a cascade pointed at the wrong side would pass every "the rail is gone" assertion in
this file.

A hard delete rather than a soft one, and that is the right call for this object: a rail is a
composition, not a record of anything that happened. There is nothing to audit _about the rail_ once
it is gone — which is why the audit entry records `items`, the count of what was discarded. That
number cannot be recovered afterwards and is the only thing anybody would want.

## Scenarios

| #   | Given / When                                         | Then                                                           | Class      |
| --- | ---------------------------------------------------- | -------------------------------------------------------------- | ---------- |
| 1   | An operator holding `content:manage`, their own rail | 204                                                            | happy      |
| 2   | A rail holding an entry, a term and a user           | 204, the items are gone, and **all three members still exist** | round-trip |
| 3   | The same id again                                    | 404 — not a 500 from the missing row                           | notfound   |
| 4   | `GET` after the delete                               | 404, so the read agrees with the table                         | round-trip |
| 5   | A made-up id                                         | 404                                                            | notfound   |
| 6   | Another organisation's collection                    | 404, and their row is untouched afterwards                     | ownership  |
| 7   | No credentials                                       | 401                                                            | unauth     |
| 8   | An operator without `content:manage`                 | 403, and the collection count is unchanged                     | forbidden  |

**Not applicable:** `validation` (no body, and the id is a path parameter the schema bounds),
`conflict`, `list`, `locale` (the 404 message is shared and its locale is asserted once in the area),
`pii` (204 has no body), `feature-gate`.

## Scenario 4 is not a restatement of scenario 2

Reading the row count proves the table. Reading the endpoint proves what a client sees. They come
apart exactly when something caches — a delete that left the read answering 200 passes a row count
and fails a user, and it is the kind of thing that is introduced by a change three modules away.
Both halves, deliberately.
