---
id: GET /admin/collections/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/collections.test.ts
dependsOn:
  - POST /admin/collections/
settings: []
i18n: n/a
notes: "The read that must be INDISTINGUISHABLE from a miss when the rail belongs to somebody else — a 403 here would tell a competitor tenant that `black-friday` exists before it runs."
---

# GET /admin/collections/{id} — scenarios

- **Auth:** admin · **Permission:** `collections.view`, reached by `content:manage` · **Tier:** `authenticated-read`, keyed by actor

## Not found rather than forbidden, and why it needs two organisations

A collection of another organisation must be **absent**, not refused. A 403 tells the caller the row
exists, and for a collection that means learning a competitor tenant has a rail called
`black-friday` before it runs. Every read here narrows by organisation **first** and treats the empty
result as absence.

The two answers are only distinguishable with a **real second organisation holding a real
collection**. A test that asked for a made-up id and got a 404 would pass against a service that
answered 403 for a foreign one — which is why the fixture builds two organisations, and why the
assertion is that the two responses are the **same sentence**, not merely the same status.

This is a different rule from the one T52.6 applies to a collection's **members**, and the two must
not be collapsed (R52.2). This one is about the collection: it is absent. That one is about the
items inside a collection the caller may legitimately read: they are **omitted**, and the collection
reads as empty rather than as forbidden.

## Scenarios

| #   | Given / When                                         | Then                                                                   | Class     |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------- | --------- |
| 1   | An operator holding `content:manage`, their own rail | 200 with `key`, `title`, `itemCount`, `version`                        | happy     |
| 2   | A rail with members                                  | `itemCount` is the number of them, and there is still no `items` array | happy     |
| 3   | A made-up id                                         | 404 in the house envelope                                              | notfound  |
| 4   | **Another organisation's** collection                | 404 — the **same status and the same message** as scenario 3           | ownership |
| 5   | The same, by PATCH and by DELETE                     | 404 too, so existence cannot be probed by verb                         | ownership |
| 6   | A deleted collection, read again                     | 404 — gone from the read as well as from the table                     | notfound  |
| 7   | No credentials                                       | 401                                                                    | unauth    |
| 8   | A garbage token                                      | 401, not a 500 from whatever tried to parse it                         | unauth    |
| 9   | An operator without `content:manage`                 | 403                                                                    | forbidden |
| 10  | Any 200                                              | no credential material                                                 | pii       |

**Not applicable:** `round-trip` (a read), `conflict`, `list`, `locale`, `feature-gate`.

## `version` is `updatedAt` wearing a different name

It is exposed as an opaque `date-time` token so a client does not start deriving meaning from it,
and it is the value a reorder must send back to claim the arrangement (D52.3). Two consequences
worth knowing before reading the reorder document:

- it is the **collection's** version, not the arrangement's, so a scalar edit spends it;
- adding or removing a member does **not** bump it, because neither write touches the collection
  row. What actually prevents a blend in that case is the reorder's totality check, not the version
  — see `PATCH /admin/collections/{id}/order`.
