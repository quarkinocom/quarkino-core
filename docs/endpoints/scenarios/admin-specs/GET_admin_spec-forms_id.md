---
id: GET /admin/spec-forms/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/spec-forms.test.ts
dependsOn:
  - POST /admin/spec-forms/
settings: []
i18n: error messages only
notes: "The editor's view of the whole template — INACTIVE groups and keys included, which is the difference between this and the assembled structure the public sheet reads."
---

# GET /admin/spec-forms/{id} — scenarios

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Auth:** admin · **Permission:** `specs.view`
- **Depends on:** `POST /admin/spec-forms/`
- **Test:** `test/endpoint/admin/spec-forms.test.ts`

## Two assemblies of one template, told apart by one boolean

`getSpecFormForAdmin` calls `findAssembledFormById(id, false)` — `activeOnly: false`. The public
sheet's `loadFormStructure` calls `findAssembledFormByKey(formKey, true)`. Same assembler, opposite
answers about a deactivated group or key, and the reason is the same as for a deactivated taxonomy
term: an editor has to be able to see the thing they switched off in order to switch it back on.

The sharp scenario asserts both ends in one test — a deactivated key present here and absent from
`GET /content/{typeKey}/{slug}/specs` — because each on its own is consistent with the wrong rule.

## Order is part of the answer

Groups come back in `sortOrder` and each group's keys in `sortOrder`, because a spec sheet is read
top to bottom and the template is where that order is decided. The scenario asserts the sequence
rather than the set.

## Not applicable

- **round-trip** — a read.
- **conflict**, **feature-gate**, **ratelimit**, **list**, **pii** — no create, no flag, no limiter,
  not a collection, no user.
- **locale** — the editor's detail read shows the base name and description; a form's translated name
  is served by the public spec sheet (#886, repaired), as group and key labels are, and not here.

## Scenarios

| #   | Given / When                                                                                                        | Then                                                                                                                                                     | Class        |
| --- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | A form with two groups, each holding keys                                                                           | 200; groups and keys nested and in `sortOrder`                                                                                                           | `happy`      |
| S2  | A form with no groups                                                                                               | 200 with an empty `groups` array                                                                                                                         | `happy`      |
| S3  | One key deactivated                                                                                                 | 200 and it is **still listed**, while the public sheet omits it                                                                                          | `happy`      |
| S4  | An id that names nothing                                                                                            | 404 `spec.spec_form_not_found`                                                                                                                           | `notfound`   |
| S5  | No cookie, then a garbage token                                                                                     | 401 both                                                                                                                                                 | `unauth`     |
| S6  | An admin holding `media:manage` only                                                                                | 403                                                                                                                                                      | `forbidden`  |
| S7  | 🔴 Translations written for the form, a group and a key (`test/endpoint/admin/spec-form-translations-read.test.ts`) | 200; `translations` (field → locale → text) on the form, each group and each key, and `optionLabels` (locale → option value → label) on a key — **#135** | `round-trip` |
| S8  | Nothing translated                                                                                                  | `translations` and `optionLabels` are `{}`, never absent                                                                                                 | `happy`      |
