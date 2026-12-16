---
id: PATCH /admin/documents/{key}/versions/{version}
auth: admin
feature:
test: test/endpoint/admin/documents.test.ts
dependsOn:
  - POST /admin/documents/{key}/versions
settings: []
i18n: error messages only
notes: "🔴 M80 T80.15 AC5. A published version is never edited: the write is conditional on the row still being a draft, so a publish that lands between the read and the write wins."
---

# PATCH /admin/documents/{key}/versions/{version} — edit a draft version

- **Tier:** 2 · **Auth:** admin · **Area:** documents
- **Test:** `test/endpoint/admin/documents.test.ts`

A draft's text and date. Gated by `terms_documents.edit`, which the `settings:manage` grant carries.

**A published version cannot be edited, in its text or in its date**: `409
documents.version_published`. That refusal is the reason the record of an acceptance is worth
anything: "accepted version 3" stays a text that can be produced. S3 asserts the row afterwards and
not only the status, because a refusal that still wrote would look the same on the wire.

| #   | Given / When                                           | Then                                                                           | Class                 |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------------------ | --------------------- |
| S1  | a draft: new text and a date                           | 200; both changed; still a draft                                               | happy + round-trip    |
| S2  | a second input: `effectiveAt: null` alone              | 200; the date cleared, the text left alone                                     | happy                 |
| S3  | 🔴 a published version: new text, then a new date      | 409 `documents.version_published` each; the stored text and date are unchanged | conflict              |
| S4  | an empty body; an unknown version; an unknown document | 400; 404 `documents.version_not_found`; 404                                    | validation + notfound |
| S5  | no session; an operator without the grant              | 401; 403                                                                       | unauth + forbidden    |

**Not applicable:** `list`, `locale`, `pii`.
