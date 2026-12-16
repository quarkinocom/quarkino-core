---
id: GET /admin/documents/
auth: admin
feature:
test: test/endpoint/admin/documents.test.ts
dependsOn:
  - POST /admin/documents/
settings: []
i18n: error messages only
notes: "M80 T80.15. The index: no version's text travels in it."
---

# GET /admin/documents/ — list the documents

- **Tier:** 2 · **Auth:** admin · **Area:** documents
- **Test:** `test/endpoint/admin/documents.test.ts`

Every document by key, each with the version in force now (`currentVersion`, null where
none is) and how many versions it has. Paged by page number. Gated by `terms_documents.list`, which the `settings:manage` grant carries.

| #   | Given / When                                            | Then                                                                                   | Class              |
| --- | ------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------ |
| S1  | two documents, one with a published version and a draft | 200; ordered by key; `currentVersion` 1 and null; `versionCount` 2 and 0; no body text | happy + list       |
| S2  | three documents, `page=2&pageSize=2`                    | 200; the third; `total` 3                                                              | list               |
| S3  | an unknown query parameter                              | 400                                                                                    | validation         |
| S4  | no session; an operator without the grant               | 401; 403                                                                               | unauth + forbidden |

**Not applicable:** `notfound`, `conflict`, `locale`, `pii` (documents name nobody).
