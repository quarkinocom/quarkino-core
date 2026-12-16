---
id: DELETE /admin/forms/{id}
auth: admin
feature: forms
test: test/endpoint/admin/forms.test.ts
dependsOn:
  - POST /admin/forms/
  - POST /forms/{slug}/submissions
settings: []
i18n: n/a
notes: "🔴 A hard delete that cascades to every submission the form ever received (#847), reachable across organisations (#846)."
perf:
  notBenchable: "the row is gone after the first request, so every later one takes the 404 path and the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/forms/{id} — removing a form

- **Auth:** admin (`forms.destroy` ← `forms:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/forms.test.ts`

## 🔴 It destroys the submissions, and says nothing

```
POST   /forms/apply/submissions   -> 201     formSubmission.count() = 1
DELETE /admin/forms/{id}          -> 204     formSubmission.count() = 0
```

`FormSubmission.form` is `onDelete: Cascade`, and `removeForm` checks only that the row exists. The
lead records go — the submitter's name, email address, phone number, every answer, and any reply
thread hanging off them. There is no refusal, no soft delete, no count in the response and no
confirmation step.

The bundle's third acceptance criterion asks for "refused or soft-deletes per contract — submissions
are never orphaned". It is neither. Filed as **#847**, and **ruled**: the answer is a **409 when
submissions exist**, not a soft delete and not a confirmation parameter.

The reasoning behind the ruling is worth keeping, because it is about cost rather than taste. A soft
delete means a `deletedAt` column, a migration, and a new obligation on every read in this surface to
remember to exclude it — work imposed on code nobody is touching. A confirmation parameter still
destroys the data and only moves the blame for it. The 409 is additive, needs no migration, and
matches its own neighbour.

The retire path does not need inventing either: `FormStatus.DISABLED` already exists, and
`form-submission.service.ts` already refuses a submission to anything that is not `PUBLISHED`. So an
operator who wants a form to stop collecting disables it, and deletion stays for forms that never
collected anything.

S7 is written to that contract and is **skipped until the fix lands**. The 204 that ships today is
deliberately **not** asserted: pinning it would pin the defect, and it would go red at the rebase and
read as breakage. The regression from the inside is the coordinator's, in
`test/integration/form-admin-tenancy.test.ts`.

## The contrast is the argument

`DELETE /admin/form-fields/{id}` — the next endpoint along, in the sibling bundle — counts
assignments, answers 409 `form.field_in_use`, and is backed by `onDelete: Restrict` with the reason
on the model: a definition in use "can't be hard-deleted — deactivate it instead. Protects the
integrity of published forms."

So the field **vocabulary** is protected by a count check and a database constraint, and the customer
**data** is protected by nothing. That is the wrong way round. A deleted field definition is an
inconvenience; a deleted submission is a lead and a subject-access record that no longer exists.

`Form.status = DISABLED` already exists as the "stop accepting submissions" mechanism, which is what
most callers of this endpoint probably want.

## What it correctly does destroy

The assignments. S1 asserts the `FormField` rows go with the form and the shared **definitions** do
not — the definitions belong to the instance, not to the form that happened to use them.

## 🔴 And it is reachable across organisations

The two defects compose: an administrator acting in organisation A deletes organisation B's form and
every lead it ever captured, in one request, with a 204. That composition is the reason **#846**
carries `priority::critical` rather than being filed as an information disclosure. Both are now with
the owner and both are being fixed, so this document describes the contract they are being fixed to
rather than the behaviour shipping today.

## Idempotency

A repeat of a successful delete is a 404 — the honest answer for a hard delete, and what a panel
retrying a timed-out request receives.

## Not applicable

`validation` — no body. `ownership` — the axis is the organisation. `list` — not a collection.
`locale` — nothing translatable in the response. `ratelimit` — none on the route.

| #   | Given / When                                                 | Then                                                                                      | Class              |
| --- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------ |
| S1  | A form with one assignment and no submissions                | 204; the form and its assignment are gone, the field **definition** survives              | happy · round-trip |
| S2  | An id matching nothing, then a repeat of a successful delete | 404 both times, never a 500 and never a second 204                                        | notfound           |
| S3  | No credentials, then a garbage token                         | 401 for both; the form still stands                                                       | unauth             |
| S4  | An admin without `forms:manage`                              | 403; the form still stands                                                                | forbidden          |
| S5  | `forms` disabled                                             | 404; the form still stands                                                                | feature-gate       |
| S6  | A form with one submission                                   | 409 `CONFLICT`, form and submission both surviving — **skipped until the #847 fix lands** | conflict           |
