---
id: PUT /admin/i18n/translatable/{entityType}/{id}
auth: admin
feature: n/a
test: test/endpoint/admin/i18n-workbench.test.ts
dependsOn:
  - GET /admin/i18n/translatable/{entityType}/{id}
settings: []
i18n: writes one locale at a time; only enabled locales are accepted
notes: "🔴 The atomicity here comes from validate-before-write, NOT from the transaction — measured, and the test says so rather than crediting the wrong mechanism."
---

# PUT /admin/i18n/translatable/{entityType}/{id} — writing a locale

- **Auth:** admin (the entityType's own capability) · **Feature:** none
- **Test:** `test/endpoint/admin/i18n-workbench.test.ts`

## Already covered elsewhere

M28 T28.9 proves the multi-field upsert reflected on re-read, the 422 on an unregistered field, the
422 on option-value parity for a json-labels field, and the 422 on a write to a disabled locale.
Referenced.

## Rows, not a re-read

S1 asserts the `Translation` rows directly — two fields, two rows, keyed the way the unique index is
— rather than reading back through the same endpoint. S2 then writes the same field twice and asserts
the count is still one: the index is `(entityType, entityId, field, locale)`, and an upsert that
inserted instead would leave two rows for one field, after which the read picks whichever the query
orders first. The symptom would be a translation that changes back on its own.

## 🔴 What S3 proves, and what it does not

S3 sends one valid field and one canonical (non-translatable) one, gets the 422, and asserts nothing
landed — including the valid field that travelled in the same request.

That atomicity comes from **validate-before-write**: every field is checked against the registry
before `upsertTranslations` is called at all. It does **not** come from the transaction inside that
function. Measured: replacing `prisma.$transaction` with a plain `Promise.all` reddens nothing in
this file, because no scenario reaches a write that fails halfway.

So the transaction is real defence against a mid-write database failure and this bundle does not
cover it. Exercising it needs an injected failure between two upserts, which is a unit concern rather
than an endpoint one. Stated here and in the test rather than left implied, because a comment that
credits the transaction for S3's pass is how the transaction gets deleted as unused.

## Scenarios

| #   | Class              | Expect                                                          |
| --- | ------------------ | --------------------------------------------------------------- |
| S1  | happy · round-trip | 200 — one row per field, in the translation table               |
| S2  | round-trip         | 200 — a second write updates in place, one row                  |
| S3  | validation 🔴      | 422 — a non-translatable field, and the valid one does not land |
| S4  | notfound           | 404 — an entityType the registry does not declare               |
| S5  | unauth             | 401 — nothing written                                           |

## A row behind its own capability (F-045)

A row the surface's `allows` refuses is **404** `translation.entity_not_found`, and nothing is
written: a setting in a developer-only group cannot be relabelled by an operator who could not read
it.

## A row every organisation shares (F-041)

A type whose rows have no organisation declares `instancePermission` on its surface: content types and
fields, vocabularies and terms, spec forms, groups and keys, form questions and settings. Writing their
translations is **403** `translation.rows_are_the_instances` unless the caller acts in the root
organisation or holds that permission with `:all_orgs`, as the type's own translation endpoints answer.
