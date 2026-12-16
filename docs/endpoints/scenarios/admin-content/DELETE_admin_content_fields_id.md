---
id: DELETE /admin/content-fields/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/content-fields.test.ts
dependsOn:
  - POST /admin/content-fields/
  - POST /admin/content-types/{id}/fields
  - DELETE /admin/content-types/{id}/fields/{fieldId}
settings: []
i18n: error messages only
notes: "Refused while any content type attaches it — but ATTACHMENT is what is counted, never stored entry values."
perf:
  notBenchable: "destructive — the row is gone after the first request and every one after it measures a 404"
---

# DELETE /admin/content-fields/{id} — scenarios

- **Auth:** admin · **Permission:** `content_types.destroy`
- **Depends on:** `POST /admin/content-fields/`, `POST /admin/content-types/{id}/fields`, `DELETE /admin/content-types/{id}/fields/{fieldId}`
- **Test:** `test/endpoint/admin/content-fields.test.ts`

## What the 409 is counting, and what it is not

`removeContentFieldDef` refuses when `countAssignmentsForField(id) > 0` — the number of
`ContentTypeField` join rows. The database agrees independently: the relation is `Restrict`, so even
a caller who reached Prisma directly would be refused. Two guards, one rule, and the second is the
one that will still be there after somebody refactors the first.

The rule is about **attachment**, not about content. Detach the field from its last content type and
the delete succeeds — including when entries of that type still hold values under the field's key,
because nothing consults `entries.data` on this path. That is not the same defect as the rename in
`PATCH`: here the operator has performed two deliberate destructive acts in sequence and the second
one says `DELETE`. It is recorded because a reader comparing the two endpoints will assume the delete
is the more careful of the pair, and it is the less careful.

The safe alternative is `POST /{id}/deactivate`, and the pairing is the point of the two endpoints
existing: delete is for a field that was a mistake, deactivate is for a field that had a life.

## Idempotency, deliberately absent

A second `DELETE` returns **404**, not another 204. `removeContentFieldDef` reads the row first and
throws `NotFoundError` when it is gone. That is the opposite choice from
`DELETE /admin/shipping/methods/{methodId}/window`, which is idempotent through `deleteMany` — and
the difference is worth pinning, because two deletes in one product that disagree about the second
click is exactly the pair an operator gets wrong. Here the id addresses one row that either exists or
does not; there the target is a configuration block that may simply be absent.

## Lenses

- **operator** — claimed the 409 should name which content types are blocking it. It does not; the
  message is `content.field_in_use` with no params. Recorded as a usability gap, not filed: nothing is
  at risk and the operator can find the attachments from the type builder.
- **super-admin** — claimed a delete could strand another tenant's content. Checked against the
  leakage matrix: `ContentFieldDefinition` has no organisation column, so there is one catalogue and
  the blast radius is the instance. Design, not defect.
- **ui / customer / ux** — dismissed. 204 has no body.

| #   | Given / When                                                | Then                                                                 | Class              |
| --- | ----------------------------------------------------------- | -------------------------------------------------------------------- | ------------------ |
| S1  | a field no content type attaches                            | 204; the row is really gone, and `GET /{id}` afterwards is 404       | happy + round-trip |
| S2  | a field attached to a content type                          | 409 `CONFLICT`; the row and the join row both still exist            | conflict           |
| S3  | 🔴 the same field, after detaching it from the type         | 204 — the refusal was about attachment, and detaching lifts it       | happy + round-trip |
| S4  | DELETE the same id twice                                    | 204 then **404** — not idempotent, unlike the shipping-window delete | conflict           |
| S5  | an id that does not exist; then an id that is not a cuid    | 404 both times, standard envelope, never a 500                       | notfound           |
| S6  | no cookie; then a garbage token                             | 401 both times, **and the row still exists** afterwards              | unauth             |
| S7  | an admin holding `media:manage` instead of `content:manage` | 403, and the row still exists                                        | forbidden          |

**Not applicable:** `validation` (no body, no query), `list`, `ownership` (no owner column),
`feature-gate` (unflagged), `locale` (204 has no body), `pii` (204 has no body), `ratelimit`
(admin default only).
