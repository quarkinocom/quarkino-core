---
id: POST /admin/content-types/{id}/fields
auth: admin
feature: "—"
test: test/endpoint/admin/content-types.test.ts
dependsOn:
  - POST /admin/content-fields/
  - POST /admin/content-types/
settings: []
i18n: error messages only
notes: "The best-guarded write in the bundle — conditions, permissions and computations are all checked against the list this attach WOULD produce. `sortOrder` is checked against the stored positions: a taken one lands after the last, and the default is one past the highest (#1088)."
perf:
  notBenchable: "a (type, field) pair is unique, so a load test either measures 409s or needs a distinct field per request"
---

# POST /admin/content-types/{id}/fields — scenarios

- **Auth:** admin · **Permission:** `content_types.edit`
- **Depends on:** `POST /admin/content-fields/`, `POST /admin/content-types/`
- **Test:** `test/endpoint/admin/content-types.test.ts`

## `content_types.edit`, not `.create` (#865's sweep)

Attaching creates a join row, which is why this declared `.create`. But the row this request changes
is the **content type** — that is what the response returns — and composing an existing type is the
maintenance verb, not the creation one. It now matches `PATCH /{id}/fields/reorder`, which is the
same kind of change to the same field set.

`DELETE /{id}/fields/{fieldId}` deliberately stays `.destroy` rather than being swept into `.edit`
for symmetry: it is the one operation in the group that repeating the opposite one does not undo,
because the entry data keyed on the removed field does not come back.

Latent, like the rest of #865: all five `content_types` actions expand from `content:manage` today.

## Three write-time guards, all built on the same argument

`attachFieldToType` refuses more than any other write in this bundle, and each refusal carries the
same reasoning: a definition problem found at **render** time is somebody else's request failing for a
reason they did not cause and cannot fix, so it is found here, while an operator is looking at the
whole field list.

- **`visibleWhen` resolvability** (T58.2 AC5) — checked against the field list this attach _would_
  produce, so a condition naming the field being attached is accepted and one naming nothing is
  refused. A cycle found while validating a record is a request that hangs.
- **`readPermission` / `writePermission` grantability** (T58.3 AC5) — a field may only name a
  permission somebody can hold. #691 is what the other answer costs: a permission no capability
  expands to refuses everybody including a super-admin, and every "an unauthorised actor is refused"
  test still passes.
- **`computed` validity** (T58.5 AC4/AC7) — an input that does not exist, a self-reference, a cycle,
  and a `sum` over a non-numeric field are all refused at definition time.

The `(contentTypeId, fieldId)` pair is unique in the database, so a second attach is a clean 409
rather than a duplicate assignment. That one works.

## `sortOrder` is checked against the positions, not taken on trust (#1088, repaired)

`attachFieldAtFreePosition` chooses the position inside the transaction that inserts, under the lock
every writer of this type's positions takes (F-345). An explicit `sortOrder` that is **free** is
written as asked: attaching with `sortOrder: 7` to a type holding only position 0 stores `7`, and
contiguity is still not promised (S3). One that is **already taken** is not refused (a 409 over an
ordinal the operator cannot see is a wall): the field lands after the last one (S3b). With no
`sortOrder` the default is one past the **highest** position, not `fields.length`, so attach, detach,
attach no longer writes a duplicate position (S3c). The reorder endpoint stays the way to place a
field precisely; it refuses anything that is not a permutation of the attached set (#843).

## Lenses

- **operator** — claimed attaching a field an entry already has values for should say so. It does
  not, and here that is defensible: attaching _adds_ an address, so pre-existing values under that key
  become readable rather than orphaned. The reverse case is the detach, which is **#844**.
- **ui** — claimed the panel needs the whole type back to re-render the builder. Served: the response
  is `getContentType(id)`, not the assignment.
- **super-admin** — claimed a field's `readPermission` could name a permission nobody can hold and
  silently hide the field from everyone. Already guarded; S5 asserts the refusal exists.
- **customer / ux** — dismissed. No user object; single call.

| #   | Given / When                                                           | Then                                                                                                                                | Class              |
| --- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a field attached with no options                                       | 200; the join row exists with `sortOrder: 0`, `required: false`                                                                     | happy + round-trip |
| S2  | a second field with `required` and `labelOverride` — a different shape | 200; `sortOrder: 1` by the append default, and both options persisted                                                               | happy + round-trip |
| S3  | an explicit `sortOrder: 7` on a type with one other field              | 200 and `7` is persisted as asked — a free position is not normalised                                                               | round-trip         |
| S3b | 🔴 an explicit `sortOrder` another field already holds                 | 200; the field lands after the last one — positions `[0, 1, 2]`, no duplicate                                                       | round-trip         |
| S3c | 🔴 the default after a detach from the middle of `0, 1, 2`             | lands at `3`, not on the count: positions `[0, 2, 3]`                                                                               | round-trip         |
| S4  | the same field attached twice                                          | 409 `CONFLICT`; still exactly one assignment                                                                                        | conflict           |
| S5  | 🔴 a `visibleWhen` naming a field that is not on the type              | 422/400 refused at definition time, and no assignment is created                                                                    | validation         |
| S6  | a `fieldId` that does not exist                                        | 422 `VALIDATION_FAILED` with `details.fields` naming `fieldId`; no assignment created (an absent `fieldId` is the schema's 400, S7) | validation         |
| S7  | a missing `fieldId`; then an unknown property                          | 400 `REQUEST_VALIDATION` with `details.fields` naming each                                                                          | validation         |
| S8  | a type id that does not exist                                          | 404 `NOT_FOUND`, never a 500                                                                                                        | notfound           |
| S9  | no cookie; then a garbage token                                        | 401 both times; no assignment created                                                                                               | unauth             |
| S10 | an admin holding `media:manage` instead of `content:manage`            | 403; no assignment created                                                                                                          | forbidden          |

**Not applicable:** `list`, `ownership` (no owner column), `feature-gate` (unflagged), `locale` (the
authored label is echoed; `labelOverride` is not translated here), `pii` (no user object), `ratelimit`
(admin default only).
