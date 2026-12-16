---
id: GET /admin/field-metadata/form/{key}
auth: admin
feature: "—"
permission: forms.view
test: test/endpoint/admin/field-metadata-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "Was the only config-bearing surface that did not leak presentation (#1015), and only because its emitter builds config explicitly instead of spreading the stored row. Since W7.20 the rule lives once, in toFieldMetadata, and all five surfaces are asserted."
---

# GET /admin/field-metadata/form/{key} — scenarios

- **Auth:** admin, `forms.view` · **Test:** `test/endpoint/admin/field-metadata-endpoints.test.ts`

## Scenarios

| #   | class     | actor            | expectation                                    |
| --- | --------- | ---------------- | ---------------------------------------------- |
| S1  | happy     | `forms:manage`   | 200; the same field signature as every surface |
| S2  | notfound  | `forms:manage`   | 404 — a slug that is not a form                |
| S3  | forbidden | `content:manage` | 403                                            |
| S4  | unauth    | guest            | 401                                            |

The 5x5 matrix, the 403-before-404 ordering and the one-signature assertion cover this route and are
asserted once in `GET_admin_field-metadata_content_key.md`.

The address is a **slug**, not an id — `findFormBySlug` — which is why S2 names one rather than a uuid.

## 🔴 Clean by accident, not by rule — until W7.20

This surface never served presentation back (#1015), and not by decision: its emitter assembles
config explicitly from the public DTO rather than spreading the stored row, so a `width` or
`cssClass` written into a `FormFieldDefinition` never reached the document. `content`, `setting` and
`profile` spread the row and all three leaked; `spec` was clean by a third mechanism again, the
`readSpecKeyConfig` whitelist.

Three mechanisms for one rule, two of them nobody's decision — which is exactly the shape that reads
as a working rule until somebody rewrites the clean one. Since W7.20 the strip lives once, in
`toFieldMetadata`, and `test/endpoint/admin/field-metadata-endpoints.test.ts` asserts **all five**
surfaces against a poisoned stored config, not the three that were reported.

This surface needs a **per-surface control** in that test, and it is the reason the control exists:
it serves no stored config at all, so a uniform "the document still carries `minLength`" assertion
reported it green while there was nothing there to strip. Its control reads `minLength` from the
definition's own COLUMN, which is where its emitter gets it.
