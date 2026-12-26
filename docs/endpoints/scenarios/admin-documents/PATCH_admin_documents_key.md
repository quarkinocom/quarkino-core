---
id: PATCH /admin/documents/{key}
auth: admin
feature:
test: test/endpoint/admin/documents.test.ts
dependsOn:
  - POST /admin/documents/
settings: []
i18n: error messages only
notes: "M80 T80.15. `isRequired: false` opens every route guarded by the document to everybody at once, so the audit entry records what it was set to."
---

# PATCH /admin/documents/{key} — rename a document, or change whether it is required

- **Tier:** 2 · **Auth:** admin · **Area:** documents
- **Test:** `test/endpoint/admin/documents.test.ts`

The title, `isRequired` and `requiredAtRegistration`. The key does not change: it is what a route's guard and a
client's code name the document by. Gated by `terms_documents.edit`, which the `settings:manage` grant carries.

| #   | Given / When                                     | Then                                                             | Class              |
| --- | ------------------------------------------------ | ---------------------------------------------------------------- | ------------------ |
| S1  | a new title                                      | 200; the title changed, the key did not; the row agrees; audited | happy + round-trip |
| S2  | a second input: `isRequired: false` alone        | 200; required off, the title left alone                          | happy              |
| S3  | an empty body; a `key` in the body; a null title | 400 each                                                         | validation         |
| S4  | an unknown key                                   | 404                                                              | notfound           |
| S5  | no session; an operator without the grant        | 401; 403                                                         | unauth + forbidden |

**Not applicable:** `conflict` (nothing here can collide), `list`, `locale`, `pii`.
