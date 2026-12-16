---
id: PATCH /admin/forms/{id}
auth: admin
feature: forms
test: test/endpoint/admin/forms.test.ts
dependsOn:
  - POST /admin/forms/
  - GET /forms/{slug}
settings: []
i18n: n/a
notes: "Replacing the field set is atomic and destructive of assignments, not of definitions or of stored submissions. Not narrowed by organisation (#846)."
---

# PATCH /admin/forms/{id} — editing a form and replacing its field set

- **Auth:** admin (`forms.edit` ← `forms:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/forms.test.ts`

## `fields` is a replacement, not a patch

When `fields` is present the whole assignment set is deleted and rewritten inside one transaction.
That is the documented behaviour and it is the right one — ordering and visibility conditions are
only checkable as a set — but it means an omitted field is a removed field, and a client that sends
a partial list silently unassigns the rest.

S3 asserts all three consequences that matter: the kept assignment survives with its new `required`,
the omitted one is gone, and **the field definition itself is untouched**. The definition is shared
with every other form, and a replacement that deleted it would be a cross-form failure triggered
from one form's screen.

## AC 4, and the half of it that holds

Changing the field set does not touch a stored submission. S10 asserts `valuesJson` is equal before
and after, including the `label` and `type` each answer was captured under — the snapshot's whole
purpose, and the thing that lets a submission stay readable after the form moves on.

The half that does **not** hold is in the export, not here: the file resolves its columns from the
form's current fields, so an answer to a removed field stays in the row and disappears from every
later export. That is **#849**, and it is documented on the export rather than on this endpoint,
because this endpoint behaves correctly.

## Publishing is a status change with a public consequence

S2 moves a form from `DRAFT` to `PUBLISHED` and asserts the public descriptor goes from 404 to 200.
The pre-check matters: it asserts the form is invisible **before** the change, so the scenario cannot
pass against an endpoint that publishes nothing.

## 🔴 Not narrowed by organisation

`editForm` resolves through the same unscoped `findFormById` as the read, so an administrator acting
in organisation A renames organisation B's form and gets a 200. **#846**, ruled to a 404. S12 is
written to that contract and skipped until the fix lands; the 200 that ships today is not asserted,
because pinning it would pin the defect.

## Not applicable

`ownership` — the axis is the organisation. `list` — not a collection. `locale` — author strings.
`ratelimit` — none on the route.

| #   | Given / When                                                               | Then                                                                      | Class              |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------ |
| S1  | `title` only, on a form with a description and honeypot key                | 200; the title changes and nothing else does                              | happy · round-trip |
| S2  | A DRAFT form, confirmed 404 publicly, is set to `PUBLISHED`                | 200; the row changes and `GET /forms/{slug}` becomes 200                  | round-trip         |
| S3  | A two-field form is patched with a one-field set                           | 200; one assignment left, the other gone, and the **definition** survives | round-trip         |
| S4  | Renaming onto another form's slug                                          | 409 `CONFLICT`; neither row moves                                         | conflict           |
| S5  | `notifyEmails: ["not-an-address"]`                                         | 400; the stored list is untouched                                         | validation         |
| S6  | A well-formed id matching nothing                                          | 404 `NOT_FOUND`                                                           | notfound           |
| S7  | No credentials, then a garbage token                                       | 401 for both, no `error.details` anonymously, and the row unchanged       | unauth             |
| S8  | An admin without `forms:manage` patches title and status                   | 403; both columns unchanged                                               | forbidden          |
| S9  | `forms` disabled                                                           | 404; the row unchanged                                                    | feature-gate       |
| S10 | A submission exists; the field set is then replaced and a label overridden | `valuesJson` is equal before and after, label and type included           | round-trip         |
| S11 | An admin acting in A renames B's form                                      | 404, and B's title unchanged — **skipped until the #846 fix lands**       | forbidden          |
