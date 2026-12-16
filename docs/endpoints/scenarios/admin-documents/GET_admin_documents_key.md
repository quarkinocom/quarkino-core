---
id: GET /admin/documents/{key}
auth: admin
feature:
test: test/endpoint/admin/documents.test.ts
dependsOn:
  - POST /admin/documents/
settings: []
i18n: error messages only
notes: "M80 T80.15. `state` and `isCurrent` are computed at read time from the dates: nothing is stored that could disagree with them."
---

# GET /admin/documents/{key} — one document with its versions

- **Tier:** 2 · **Auth:** admin · **Area:** documents
- **Test:** `test/endpoint/admin/documents.test.ts`

The document and every version, newest first. Each version says its `state`: `draft` (not
published, editable), `scheduled` (published, its date not reached) or `effective` (published and
its date has passed). Exactly one effective version is `isCurrent`: the one with the latest date.
Gated by `terms_documents.view`, which the `settings:manage` grant carries.

| #   | Given / When                                      | Then                                                                                                                         | Class              |
| --- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | an effective version, a scheduled one and a draft | 200; `currentVersion` 1; states `draft`, `scheduled`, `effective`; only the effective one is current; bodies in every locale | happy              |
| S2  | an unknown key                                    | 404 `documents.not_found`                                                                                                    | notfound           |
| S3  | no session; an operator without the grant         | 401; 403                                                                                                                     | unauth + forbidden |

**Not applicable:** `validation` beyond the key's pattern, `conflict`, `list`, `locale`, `pii`.
