---
id: POST /admin/documents/{key}/versions
auth: admin
feature:
test: test/endpoint/admin/documents.test.ts
dependsOn:
  - POST /admin/documents/
settings: []
i18n: error messages only
notes: "M80 T80.15. A draft asks nobody anything. Two drafts added at once compute the same number; the unique index lets one in and the other is 409 `documents.version_conflict`."
---

# POST /admin/documents/{key}/versions — add a draft version

- **Tier:** 2 · **Auth:** admin · **Area:** documents
- **Test:** `test/endpoint/admin/documents.test.ts`

The next number of the document, as a draft, with its text per locale (`bodies`) and
optionally the date it should take effect. Gated by `terms_documents.edit`, which the `settings:manage` grant carries.

The text is checked twice, and the two refusals differ on purpose. The schema refuses what is not
a text at all (no `bodies`, an empty map, an empty string): 400. The service refuses what is a
string and still not a version (a locale that is not a language code, a text of spaces):
`422 documents.invalid_version`, naming each field.

| #   | Given / When                                                                         | Then                                                                                         | Class              |
| --- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------ |
| S1  | the first draft, in two locales                                                      | 201; version 1, `draft`, not current, both bodies; the document still has no current version | happy + round-trip |
| S2  | a second draft with a date                                                           | 201; version 2 with that `effectiveAt`                                                       | happy              |
| S3  | no `bodies`; an empty map; an empty text; a locale that is not one; a text of spaces | 400, 400, 400, 422, 422; nothing written                                                     | validation         |
| S4  | an unknown document                                                                  | 404                                                                                          | notfound           |
| S5  | no session; an operator without the grant                                            | 401; 403                                                                                     | unauth + forbidden |

**Not applicable:** `list`, `locale` (the body IS the locales), `pii`.
