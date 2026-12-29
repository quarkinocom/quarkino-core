---
id: POST /admin/documents/{key}/versions/{version}/publish
auth: admin
feature:
test: test/endpoint/admin/documents.test.ts
dependsOn:
  - POST /admin/documents/{key}/versions
settings: []
i18n: error messages only
notes: "M80 T80.15. Publishing cannot be undone. A version dated in the future is published and not yet current: it becomes current when its date passes, with no deploy and no job."
---

# POST /admin/documents/{key}/versions/{version}/publish — publish a draft version

- **Tier:** 2 · **Auth:** admin · **Area:** documents
- **Test:** `test/endpoint/admin/documents.test.ts`

Fixes the version's text and effective date. With no date it takes effect at the moment it
is published. Gated by `terms_documents.edit`, which the `settings:manage` grant carries.

From its effective date the version is the current one: `GET /documents/{key}` serves it,
`/me/documents` owes it, and a route behind `requiresAcceptance` refuses everybody who has not
accepted it, including those who accepted the version before.

| #   | Given / When                                         | Then                                                                               | Class              |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------ |
| S1  | a draft with no date                                 | 200; `effective`, current, `effectiveAt` equals `publishedAt`; audited             | happy + round-trip |
| S2  | a draft dated next week, beside an effective version | 200; `scheduled`, not current; the document's current version is still the old one | happy              |
| S3  | a version already published                          | 409 `documents.version_published`; its `publishedAt` stands                        | conflict           |
| S4  | an unknown version; an unknown document              | 404; 404                                                                           | notfound           |
| S5  | no session; an operator without the grant            | 401; 403; the draft is still a draft                                               | unauth + forbidden |
| S6  | the draft is edited while it is being published      | 409 `documents.draft_changed`; still a draft                                       | conflict           |

**Not applicable:** `validation` beyond the path (there is no body), `list`, `locale`, `pii`.
