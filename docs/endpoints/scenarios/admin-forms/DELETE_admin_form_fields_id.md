---
id: DELETE /admin/form-fields/{id}
auth: admin
feature: forms
test: test/endpoint/admin/form-fields.test.ts
dependsOn:
  - POST /admin/form-fields/
  - GET /forms/{slug}
  - POST /forms/{slug}/submissions
settings: []
i18n: n/a
notes: "A hard delete, refused with 409 while any form still uses the field. The published form is asserted to still render and still accept a submission after the refusal."
perf:
  notBenchable: "the row is gone after the first request, so every later one takes the 404 path and the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/form-fields/{id} — retiring a definition

- **Auth:** admin (`forms.destroy` ← `forms:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/form-fields.test.ts`

## This is a hard delete, and the database is the one refusing

`FormField.field` is declared `onDelete: Restrict` with the reason on the model: "a field
definition in use by any form can't be hard-deleted — deactivate it instead. Protects the integrity
of published forms." The service checks `countAssignmentsForField` first and answers a clean 409, so
the constraint is a backstop rather than the error path.

There is no soft delete here. `isActive` is the retirement mechanism, and it exists precisely so
that a field can leave the picker without any row being removed — deleting a definition a
submission was recorded against would strand that submission's own snapshot.

## The half of the rule that is worth asserting

The bundle's second acceptance criterion is that deleting a field used by a published form "follows
the documented rule **and does not break the public form descriptor**". The 409 is the cheap half.
S2 asserts the expensive one: after the refusal, `GET /forms/{slug}` still renders the field and
`POST /forms/{slug}/submissions` still accepts a submission. A delete that half-succeeded — the
definition gone, the assignment orphaned — would satisfy a status-only assertion and take a
published form down with it.

## The 409 must be about the assignment, not about deleting

S3 is the non-vacuity guard, and it is the scenario most likely to be skipped by somebody in a
hurry. The same field that was refused is deleted successfully once the form releases it. Without
it, the rule passes against a handler that refuses _every_ delete, which is a state this endpoint
could reach through a one-character change and which nothing else here would notice.

## Idempotency

A repeated delete is a 404, not a 500 and not a second 204. That is the honest answer for a hard
delete — the row is gone, so the id matches nothing — and it is what a panel retrying a timed-out
request receives.

## The lenses

- **operator** — the 409 tells them the field is in use; it does not yet tell them _which_ forms
  use it. Recorded as a gap rather than filed, because `countAssignmentsForField` returns a count
  and naming the forms is a change to the error payload, which is T30.54's surface as much as this
  one. Worth revisiting when the two bundles are both merged.
- **security** — S6 and S7 assert the refusal and the row's survival together; a delete that fired
  before its guard would pass on the status alone.
- **super-admin** — the catalogue is instance-wide, so an operator in one organisation can delete a
  definition no form of theirs uses but another organisation's does. The 409 counts assignments
  across every organisation, so the refusal is instance-wide too and the integrity holds. Dismissed
  after checking, and worth recording: the protection here comes from the count being unscoped, which
  is the same property that would be a leak on a read.
- **ux** — the 404 on a repeat is the right answer for a retry.

## Not applicable

`validation` — no body. `ownership` — no owner column. `list` — not a collection. `locale` — no
translatable content in the response. `ratelimit` — no `config.rateLimit` on the route.

| #   | Given / When                                                                                     | Then                                                                                                                                                      | Class                 |
| --- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | A field no form uses                                                                             | 204, and the row is gone for good — a hard delete, not a tombstone                                                                                        | happy · round-trip    |
| S2  | A field a published form uses                                                                    | 409 `CONFLICT`; the row survives, `GET /forms/{slug}` still renders the field, and a submission still succeeds                                            | conflict · round-trip |
| S3  | The same field, after the form's assignment is removed                                           | 204 and the row is gone — the 409 was about the assignment, not about deleting                                                                            | happy · round-trip    |
| S4  | A well-formed id matching no row                                                                 | 404 `NOT_FOUND`                                                                                                                                           | notfound              |
| S5  | The same delete sent twice                                                                       | 204 then 404 — never a 500, never a second 204                                                                                                            | notfound              |
| S6  | No credentials, then a garbage token                                                             | 401 for both, and the row survives                                                                                                                        | unauth                |
| S7  | An admin without `forms:manage`                                                                  | 403 `FORBIDDEN`, and the row survives                                                                                                                     | forbidden             |
| S8  | `forms` disabled                                                                                 | 404 `NOT_FOUND`, and the row survives                                                                                                                     | feature-gate          |
| S9  | An operator of another organisation (a tenant) who holds the permission, writing a form question | 403 `FORBIDDEN`, key `form.questions_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | forbidden             |
