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
notes: "The best-guarded write in the bundle — conditions, permissions and computations are all checked against the list this attach WOULD produce. But `sortOrder` is taken verbatim and its append default is `fields.length`, which collides after a detach — #1088."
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

## And one input taken entirely on trust

`sortOrder` is written verbatim: `sortOrder: body.sortOrder ?? type.fields.length`. The default
appends after the current last field, which is right. An explicit value is not checked against
anything — measured, attaching with `sortOrder: 7` to a type with no other fields persists `7`.

The default has the second half of the same problem: `type.fields.length` is the number of siblings,
not one past the highest index, so attach-detach-attach writes a duplicate position. It is the
`count()`-versus-`max+1` shape the wave 6 census records for spec groups, here and named by no issue
until now.

So a type's positions are contiguous only **after** somebody has reordered it. The reorder itself is
total since **#843** — it refuses anything that is not a permutation of the attached set, which is a
question about membership and stays sound over a degenerate set — but nothing makes them contiguous at
create time. S3 pins the current behaviour rather than asserting a rule, because the rule does not
exist yet; it belongs on **#1088**, together with the question of whether an explicit `sortOrder` should
be in the schema at all.

## Lenses

- **operator** — claimed attaching a field an entry already has values for should say so. It does
  not, and here that is defensible: attaching _adds_ an address, so pre-existing values under that key
  become readable rather than orphaned. The reverse case is the detach, which is **#844**.
- **ui** — claimed the panel needs the whole type back to re-render the builder. Served: the response
  is `getContentType(id)`, not the assignment.
- **super-admin** — claimed a field's `readPermission` could name a permission nobody can hold and
  silently hide the field from everyone. Already guarded; S5 asserts the refusal exists.
- **customer / ux** — dismissed. No user object; single call.

| #   | Given / When                                                           | Then                                                                         | Class              |
| --- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------ |
| S1  | a field attached with no options                                       | 200; the join row exists with `sortOrder: 0`, `required: false`              | happy + round-trip |
| S2  | a second field with `required` and `labelOverride` — a different shape | 200; `sortOrder: 1` by the append default, and both options persisted        | happy + round-trip |
| S3  | 🔴 an explicit `sortOrder: 7` on a type with one other field           | 200 and `7` is persisted verbatim — nothing normalises positions (**#1088**) | round-trip         |
| S4  | the same field attached twice                                          | 409 `CONFLICT`; still exactly one assignment                                 | conflict           |
| S5  | 🔴 a `visibleWhen` naming a field that is not on the type              | 422/400 refused at definition time, and no assignment is created             | validation         |
| S6  | a `fieldId` that does not exist                                        | 400 `BAD_REQUEST` `content.field_id_unknown`; no assignment created          | validation         |
| S7  | a missing `fieldId`; then an unknown property                          | 400 `REQUEST_VALIDATION` with `details.fields` naming each                   | validation         |
| S8  | a type id that does not exist                                          | 404 `NOT_FOUND`, never a 500                                                 | notfound           |
| S9  | no cookie; then a garbage token                                        | 401 both times; no assignment created                                        | unauth             |
| S10 | an admin holding `media:manage` instead of `content:manage`            | 403; no assignment created                                                   | forbidden          |

**Not applicable:** `list`, `ownership` (no owner column), `feature-gate` (unflagged), `locale` (the
authored label is echoed; `labelOverride` is not translated here), `pii` (no user object), `ratelimit`
(admin default only).
