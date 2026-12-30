---
id: GET /admin/spec-forms/
auth: admin
feature: "—"
test: test/endpoint/admin/spec-forms.test.ts
dependsOn:
  - POST /admin/spec-forms/
settings: []
i18n: error messages only
notes: "A flat paginated list of the templates themselves — the group→key tree is the detail read's. `SpecForm` is instance-wide, not organisation-scoped (T33.5a), which is the one thing about it worth knowing."
---

# GET /admin/spec-forms/ — scenarios

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Auth:** admin · **Permission:** `specs.list` (expanded from `specs:manage`)
- **Depends on:** `POST /admin/spec-forms/`
- **Test:** `test/endpoint/admin/spec-forms.test.ts`

## A template is instance-wide, and that is a decision with a comment on it

`listSpecFormsForAdmin` calls a different `listFormsPage` from the one in `form.repository.ts`, and
the service says why: a `SpecForm` is a **template** and is not organisation-scoped (T33.5a), while
the form-builder's `Form` is. Two functions of the same name in one codebase, one scoped and one
not, is the sort of thing that gets "fixed" into consistency by somebody who has not read the
comment.

It is **not** asserted here, deliberately. Which models are organisation-scoped is a fail-closed
registry — `test/endpoint/_meta/organization-leakage-matrix.test.ts` and the `scoped-tables.ts`
declaration it reads — and a scenario in this file asserting "a template is visible across
organisations" would be a second, weaker statement of a rule that already has a mechanical one. The
fact is recorded here so a reader of this endpoint knows where the rule lives.

## What the list contract will take

`key` and `createdAt` are sortable and nothing else; direction is the `-` prefix and there is no
`order` parameter (#544). Inactive forms are listed — deactivating a template is how you retire it
without breaking the entries that still resolve it, so hiding it from the list would hide the only
way to bring it back.

## Not applicable

- **round-trip** — a read.
- **conflict**, **feature-gate**, **ratelimit**, **pii** — no create, no flag, no limiter, no user.
- **locale** — a form's name is translatable, and the public spec sheet now serves the translated
  name and description in the locale asked for (#886, repaired). This admin list is the editor's
  view and shows the base record, whatever the locale. Error messages only.

## Scenarios

| #   | Given / When                                       | Then                                                                                  | Class                 |
| --- | -------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------- |
| S1  | Two forms exist                                    | 200, both rows, with `key`, `name`, `isActive`                                        | `happy`               |
| S2  | A form with groups and keys                        | 200, and the row carries **no** group tree                                            | `happy`               |
| S3  | No forms at all                                    | 200 with an empty array and `total: 0`                                                | `list`                |
| S4  | Three forms, `?page=2&pageSize=2`                  | 200, one row, `total: 3`                                                              | `list`                |
| S5  | `?sort=-key`, then `?sort=nope`, then `?order=asc` | 200 descending, then 400 naming `sort` and the permitted set, then 400 naming `order` | `list` · `validation` |
| S6  | A deactivated form                                 | 200 and **present** — deactivation is retirement, not deletion                        | `happy`               |
| S7  | No cookie, then a garbage token                    | 401 both                                                                              | `unauth`              |
| S8  | An admin holding `media:manage` only               | 403                                                                                   | `forbidden`           |
