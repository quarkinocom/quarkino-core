---
id: POST /admin/documents/
auth: admin
feature:
test: test/endpoint/admin/documents.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "M80 T80.15. A document starts with no version: nobody is asked anything until one is published and effective."
---

# POST /admin/documents/ — create a document

- **Tier:** 2 · **Auth:** admin · **Area:** documents
- **Test:** `test/endpoint/admin/documents.test.ts`

A document is a key that routes, modules and clients name it by, a title for the panel, and
whether accepting it is required. The text lives in its versions. Gated by `terms_documents.create`, which the `settings:manage` grant carries.

The key is checked by the insert and not by a read before it, so two creates of one key cannot
both pass: the second is `409 documents.key_taken`.

| #   | Given / When                                                  | Then                                                                                  | Class              |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------ |
| S1  | a key and a title                                             | 201; required by default, `currentVersion` null, no versions; the row exists; audited | happy + round-trip |
| S2  | a second input: `isRequired: false`                           | 201; an optional document                                                             | happy              |
| S3  | a key that exists                                             | 409 `documents.key_taken`; the first document untouched                               | conflict           |
| S4  | no title; a key with capitals and spaces; a stray `version`   | 400 each; nothing created                                                             | validation         |
| S5  | no session; a customer; an operator without `settings:manage` | 401; 403; 403; nothing created                                                        | unauth + forbidden |

**Not applicable:** `notfound` (nothing is addressed), `list`, `locale` (a title is the panel's own label), `pii`.
