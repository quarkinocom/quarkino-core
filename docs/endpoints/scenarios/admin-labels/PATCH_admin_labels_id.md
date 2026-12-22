---
id: PATCH /admin/labels/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/labels-read-and-rename.test.ts
dependsOn:
  - POST /admin/labels/
settings: []
perf:
  notBenchable: "renames one row and writes at most a few translation rows; no volume to measure"
i18n: "the name in each enabled language"
notes: "Rename a label and name it in other languages; nothing else of it. Audited. Experimental (#133)."
---

# PATCH /admin/labels/{id} — renaming a label

- **Auth:** admin · **Gate:** the labels gate, as create and delete have
- **Test:** `test/endpoint/admin/labels-read-and-rename.test.ts`

There was `createLabel` and `deleteLabel` and no way to change a name short of deleting the label and every
mark it made. The body is `name` and `translations` (locale → `{ name }`) and nothing else, at least one:
the key is what saved filters point at and never changes, and where a label may go and who may use it have
their own writes. A language that is not enabled is 422 and leaves the name as it was (all are checked
before any is written). Names in other languages live in the translation store (`label` / `name`) and are
read back by the list and by a record's labels as `displayName`; deleting the label deletes them.

Audited as `label.write` with `operation: "update"`, the name before and after, and the locales written.

## Not applicable

- **conflict** — a name is not unique; **list**, **ownership**, **ratelimit**, **feature-gate**, **pii**.

## Scenarios

| #   | Given / When                                | Then                                                                    | Class                               |
| --- | ------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------- |
| S1  | A name and a Persian translation            | 200; key unchanged, translation read back in `?locale=fa`, an audit row | `happy` · `round-trip`              |
| S2  | A name with a language that is not enabled  | 422; the name is as it was                                              | `validation`                        |
| S3  | A `key`, then an empty body                 | 400, 400                                                                | `validation`                        |
| S4  | An unknown label; no labels gate; no cookie | 404, 403, 401                                                           | `notfound` · `forbidden` · `unauth` |
| S5  | A label with a translation, deleted         | the translation rows are gone                                           | `round-trip`                        |
