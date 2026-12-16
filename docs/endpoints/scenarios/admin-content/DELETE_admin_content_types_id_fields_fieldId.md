---
id: DELETE /admin/content-types/{id}/fields/{fieldId}
auth: admin
feature: "—"
test: test/endpoint/admin/content-types.test.ts
dependsOn:
  - POST /admin/content-types/{id}/fields
settings: []
i18n: error messages only
notes: "#844 closed — the detach reports `orphanedValues`, the count of THIS type's entries still holding a value at the departing key, and a field that was never attached is a 404."
perf:
  notBenchable: "destructive — the assignment is gone after the first request and every one after it measures the no-op"
---

# DELETE /admin/content-types/{id}/fields/{fieldId} — scenarios

- **Auth:** admin · **Permission:** `content_types.destroy`
- **Depends on:** `POST /admin/content-types/{id}/fields`
- **Test:** `test/endpoint/admin/content-types.test.ts`

## One guard, about the wrong subject

This endpoint has exactly one refusal, and it is a good one: if another field's `visibleWhen`
condition names the field being detached, the request is a 409 listing the dependants (T58.2 AC5).
The reasoning on the service is worth reading — removing a field is how a condition comes to name a
field that does not exist _without anybody editing a condition_, so the write-time check on conditions
could not have caught it.

What it did **not** do was say anything about `entries.data`. Detaching a field whose type has an
entry holding a value under it returns 200, and the entry keeps `{"alpha":"value here"}` addressed by
a key no declaration claims any more.

## It reports, and the reason it does not refuse

**#844 is deliberately not #825, because the operator asked for this one.** A rename is a label change
that turns out to be a schema migration; a detach is somebody removing a field from a type on purpose.
Refusing an act for having the consequence it obviously has is paternalistic, and the values are not
destroyed — they are **unreferenced**, and a re-attach reaches them again.

What was missing was not a guard. It was the sentence. The behaviour was indistinguishable from
nobody having considered it, which is the only thing that made it a defect.

So the response carries **`orphanedValues`**: how many of this type's entries still hold a value at
the departing field's address. Counted before the delete, because afterwards the assignment is gone
and the key it addressed would have to be remembered from somewhere else. **Reported as `0` rather
than omitted** when nothing is orphaned — a count that appears only when it is interesting is one a
client has to guess about.

🔴 **Scoped to this type.** A field definition is shared, and detaching it here changes nothing for
any other type that uses it. A count over every entry would report a consequence this act does not
have, which is worse than no count: an operator told "400 entries" when twelve are theirs has been
told something false. S4b is the scenario that separates the two, with three entries on a second type
that must not be counted.

From there #825 still applies to what happens next: the next entry save that carries `data` drops the
unreferenced key. That is the same delayed loss, and it is now preceded by a number.

## `deleteMany` is why a wrong id is reassuring

`detachField` is `deleteMany({ where: { contentTypeId, fieldId } })`, which succeeds having matched
nothing. So detaching a field that was never attached was a **200** carrying a content type that never
held it, and a caller with the wrong id was told the same thing as a caller with the right one. The
type's own 404 always worked — it is checked before the delete — so the miss was specifically on the
`fieldId` half of the pair, which is why it looked covered.

The assignment is looked up before the dependant check now, and its absence is a 404. That also
removes a quieter oddity: with no assignment the dependant list was empty by construction, so the one
guard this endpoint had could not have fired for a request it should never have accepted.

`DELETE /admin/content-fields/{id}` (T30.29) reads the row first and 404s on the second call. The two
deletes in this area agree about a missing target now.

## Lenses

- **operator** — claimed the response should say what happens to the content when a detach succeeds.
  It said nothing at all. **Served: `orphanedValues`.** The lens survived review and became the
  contract, which is the outcome a lens is for.
- **ui** — claimed the panel needs the type back without a re-fetch. Served: the response is the full
  type minus the field. S1 asserts it.
- **customer** — claimed a detached field's value could still be served publicly. Dismissed: the
  public read resolves `data[f.key]` over the type's declared fields, so an undeclared key is not
  rendered. It is unreachable, not exposed — which is the loss, not a leak.
- **super-admin / ux** — dismissed. No tenant column, no multi-step flow.

| #   | Given / When                                                                | Then                                                                                   | Class              |
| --- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------ |
| S1  | a field attached to a type, nothing depending on it                         | 200; the join row is gone and the response no longer lists the field                   | happy + round-trip |
| S2  | a second field on the same type                                             | 200; the first detach is not disturbed — a different subject                           | happy + round-trip |
| S3  | a field another field's `visibleWhen` names                                 | 409 naming the dependant; **both** join rows still exist                               | conflict           |
| S4  | a field whose type has entries holding values under it                      | 200 with `orphanedValues: 2` — and a third entry that never answered it is not counted | round-trip         |
| S4b | 🔴 the same field also attached to a second type                            | the count is **1**, this type's own; the other type keeps its attachment               | round-trip         |
| S4c | a detach with nothing stored under the key                                  | 200 with `orphanedValues: 0` — reported, not omitted                                   | round-trip         |
| S5  | a field that was never attached to this type; then an id that names nothing | 404 both times — a `deleteMany` that matched nothing used to answer 200                | notfound           |
| S6  | a type id that does not exist                                               | 404 `NOT_FOUND` — the type half of the pair is checked                                 | notfound           |
| S7  | no cookie; then a garbage token                                             | 401 both times, and the assignment still exists afterwards                             | unauth             |
| S8  | an admin holding `media:manage` instead of `content:manage`                 | 403, and the assignment still exists                                                   | forbidden          |

**Not applicable:** `validation` (no body, no query), `list`, `ownership` (no owner column),
`feature-gate` (unflagged), `locale`, `pii` (no user object), `ratelimit` (admin default only).
