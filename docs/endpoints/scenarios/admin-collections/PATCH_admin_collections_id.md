---
id: PATCH /admin/collections/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/collections.test.ts
dependsOn:
  - GET /admin/collections/{id}
settings: []
i18n: n/a
notes: "Renames a rail. `key` is deliberately absent from the body — a surface addresses the collection by it, so changing it breaks the render with nothing on the server knowing which surfaces those were."
---

# PATCH /admin/collections/{id} — scenarios

- **Auth:** admin · **Permission:** `collections.edit`, reached by `content:manage` · **Tier:** `authenticated-write`, keyed by actor

## The interesting thing about this endpoint is what it refuses to do

`updateCollectionBodySchema` has no `key` property and `additionalProperties: false`. So a PATCH
carrying one is **refused by the schema**, naming the field — not ignored.

The difference matters more than it looks. An ignored `key` is a request that answered 200 and did
not do what it said; the operator believes the handle changed, the surface still renders the old
one, and the discovery is somebody else's bug report. A refusal is a sentence. Renaming is `title`;
a new handle is a new collection.

## `null` is a value here

`purpose` is typed `["string", "null"]` so an editor can take an editorial note back **off**. The
round-trip therefore reads the column back in both directions — set, then cleared — because a
nullable column silently dropped by a mapper is invisible in a response that never promised to carry
it.

## Scenarios

| #   | Given / When                         | Then                                                                          | Class              |
| --- | ------------------------------------ | ----------------------------------------------------------------------------- | ------------------ |
| 1   | `{ title }`                          | 200, and the row carries the new title with `purpose` untouched               | happy · round-trip |
| 2   | `{ purpose: null }`                  | 200, and the column is cleared — a second, different input                    | happy · round-trip |
| 3   | `{ key: "new-key" }`                 | 400 `REQUEST_VALIDATION`, `details.fields` naming `key`; the row is unchanged | validation         |
| 4   | `{ title: "" }`                      | 400, `details.fields` naming `title`                                          | validation         |
| 5   | A made-up id                         | 404                                                                           | notfound           |
| 6   | Another organisation's collection    | 404 — the same answer a made-up id gets, and the row is untouched             | ownership          |
| 7   | No credentials                       | 401                                                                           | unauth             |
| 8   | An operator without `content:manage` | 403, and the row is unchanged                                                 | forbidden          |
| 9   | Any 200                              | no credential material, no `items` array                                      | pii                |

**Not applicable:** `conflict` (nothing here is uniquely keyed — `key` is the unique column and it is
not editable, which is the same fact stated from the other side), `list`, `locale`, `feature-gate`,
`ratelimit` (asserted once for the area on the write tier, in the reorder document — every write
here shares `authenticated-write` keyed by actor, and one scenario per endpoint would be one
assertion about the same limiter five times).

## A rename spends a reorder's version claim

`updatedAt` is `@updatedAt`, so this endpoint bumps it, so a reorder read before the rename gets a 409. That is **conservative in the safe direction** and the message is true — _"This collection
changed since you read it"_, not _"the order changed"_. Considered and not filed: a version scoped
to the arrangement would need a second column and would answer a question nobody has asked. What
would be a defect is a message claiming the order changed, and the reorder file asserts that it does
not.
