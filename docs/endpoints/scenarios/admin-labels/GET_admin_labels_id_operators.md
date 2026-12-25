---
id: GET /admin/labels/{id}/operators
auth: admin
feature: "—"
test: test/endpoint/admin/label-operators.test.ts
dependsOn:
  - POST /admin/labels/
settings: []
i18n: n/a
notes: "Ids only. A label screen is a permission surface, not a way to enumerate colleagues."
---

# GET /admin/labels/{id}/operators — the grant list, ids and nothing else

Which operators may use this label (M56 T56.7, #227). Two facts about the answer carry the whole
document.

**An empty list means everybody**, not nobody. That is what keeps the feature off until somebody uses
it: an instance that has never restricted a label behaves exactly as it did before the feature existed,
and no migration made any label invisible. The inversion is the kind of thing a reader assumes the
other way round, so the empty case is asserted on an untouched label rather than on one that was
deliberately cleared.

**It carries ids and nothing else.** A label screen is a permission surface. Resolving those ids into
names and addresses would make it a staff directory readable by anybody holding the labels gate — and
the people on it are colleagues, not records the caller owns.

## 🔴 Declared before the assignment route, and that is not style

`/:id/operators` is registered ahead of `/:key/on/:ownerType/:ownerId` in the router. Fastify would
otherwise be free to read `operators` as an `ownerType` and the id as a label key, and the failure would
be a 400 about an unknown resource rather than anything naming the real problem. The ordering is load
bearing and a reordering would look harmless in a diff.

## Scenarios

| #   | Given / When                                                                   | Then                                                                                          | Class              |
| --- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a label restricted to one operator                                             | 200 `{ userIds: [id] }` — and the body contains no `@`                                        | happy · pii        |
| S2  | a label nobody has touched                                                     | 200 with an empty array, meaning every operator holding the gate                              | happy              |
| S3  | the restricted operator has a first name, a last name and an address           | 200; none of the three appears anywhere in the response **bytes**                             | pii                |
| S4  | a label id that never existed                                                  | 404 in the standard envelope                                                                  | notfound           |
| S5  | a guest, then an operator without `content:manage`                             | 401, then 403                                                                                 | unauth · forbidden |
| S6  | an operator of one organisation of several, with `content:manage` there (#222) | 403 `label.operators_instance_only`, and no id: the list names every organisation's operators | forbidden          |

**Not applicable.** `validation` — the only input is a path id, and an unknown one is S4. `round-trip`,
`conflict` — it is a read. `ownership` — the grants are instance-wide, and who may read them is the
capability. `list` — the array is the operator list of one label, bounded by the number of
administrators; paginating a permission list would let a caller read page one and conclude the wrong
thing about who has access. `locale`, `feature-gate`, `ratelimit` — ids and a capability, at the shared
tier.

## 🔴 Three layers keep the names out, and the one that holds is the least obvious

A staged sabotage was needed to find out which of them S3 is standing on.

| Sabotage                                                       | S3        |
| -------------------------------------------------------------- | --------- |
| the query SELECTS `email`, `firstName`, `lastName`             | green     |
| …and the mapper passes the whole row through instead of the id | **green** |

Breaking both still leaks nothing, and the reason is `labelOperatorsResponseSchema` typing the array as
`items: { type: "string" }`. Fastify does not strip an object there — it **coerces** it — so the
response comes back as:

```json
{ "userIds": ["[object Object]"] }
```

The names and the address never reach the serialised body at all. That makes the schema the strongest
of the three layers rather than the last of them: the `select` and the mapper can both be wrong and the
contract still holds.

It is worth knowing which layer is load bearing, because the two weaker ones defend something the
response cannot show. A widened `select` puts an address into process memory, a query log and the text
of any error raised nearby, and no assertion over a response body will ever see that. The layer that
defends the operator is the schema; the layer that defends the address is the `select`; and they fail
independently.

## What the sharp one is sharp about

**S3 is on the bytes and S1 is on the shape, and both are needed.** `toEqual({ userIds: [...] })` proves
the object has no extra key today; it says nothing about a future mapper that nests the user under the
id, or about a serialiser that includes something the assertion's own shape check happens not to reach.
The claim is that the personal data did not reach the caller, and only the serialised response can
carry that claim. Sentinel values rather than incidental ones, so the assertion cannot pass by luck.
