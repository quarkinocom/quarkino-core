---
id: GET /admin/form-fields/{id}/forms
auth: admin
feature: forms
permission: forms.view
test: test/endpoint/admin/form-field-usage.test.ts
dependsOn:
  - POST /admin/form-fields/
settings: []
i18n: error messages only
perf:
  notBenchable: "one indexed join and a count over the forms carrying one question, bounded at 200 rows; its cost is the number of forms using it, which a fixture sets and the endpoint does not"
notes: "Asked before a question is changed or deleted. The question is the instance's, the forms are an organisation's: a company's operator reads its own forms only."
---

# GET /admin/form-fields/{id}/forms — which forms use this question

- **Auth:** admin · **Permission:** `forms.view` (from `forms:manage`)
- **Test:** `test/endpoint/admin/form-field-usage.test.ts`

A question in use cannot be deleted (409 `form.field_in_use`), and editing one changes every form that
carries it. Until #135 an operator learned that after the refusal. This is the read before it: each
form of the caller's organisation that carries the question, with its `status`, whether the form makes
it `required` and its `sortOrder`. `total` is the real number; `forms` is bounded at 200.

The delete's own count is instance-wide, so for a company's operator the list can be shorter than what
the refusal counts: the other companies' forms are theirs and are not named here.

| #   | Given / When                                            | Then                                                                   | Class       |
| --- | ------------------------------------------------------- | ---------------------------------------------------------------------- | ----------- |
| S1  | 🔴 a question on a published and a draft form           | 200; both named with title, status, `required`, `sortOrder`; `total` 2 | `happy`     |
| S2  | an unused question                                      | 200 `{ forms: [], total: 0 }`                                          | `happy`     |
| S3  | the same question, then `DELETE`                        | the list is non-empty and the delete is `409`                          | `conflict`  |
| S4  | an id that names nothing                                | 404 `form.field_not_found`                                             | `notfound`  |
| S5  | a company's operator, the question on two orgs' forms   | 200 naming its own organisation's form only                            | `ownership` |
| S6  | a guest; a customer; an operator without `forms:manage` | 401; 403; 403                                                          | `unauth`    |

**Not applicable:** `validation` (no body or query), `locale`, `list` (bounded, not paginated),
`feature-gate` (the forms feature gates the whole prefix, see `GET /admin/form-fields/`).
