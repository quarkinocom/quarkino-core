---
id: GET /admin/terms/
auth: admin
feature: "—"
permission: taxonomy.list
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn:
  - POST /admin/taxonomies/{id}/terms
settings: []
i18n: "`displayName` in the request's language; `name` as it was written"
notes: "Flat and paged, across every vocabulary. The tree of one vocabulary is `GET /admin/taxonomies/{id}`."
---

# GET /admin/terms/ — scenarios

- **Auth:** admin · **Permission:** `taxonomy.list` (expanded from `taxonomy:manage`)
- **Depends on:** `POST /admin/taxonomies/{id}/terms`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

A collection's member and a campaign's target may be a term of any vocabulary, and a picker had to
read every vocabulary's whole tree to find one (#222). This list searches them all.

- `q` looks in the name as it was written and in the slug. A translation is shown (`displayName`) and
  not searched.
- `ids` names the terms a saved choice holds, so an edit form can show them.
- `isActive=true` keeps the terms in use **in a vocabulary in use**: the ones a collection accepts.
- Vocabularies are the instance's, so every operator who may read them reads the same list.

| #   | Given / When                                                              | Then                                                          | Class        |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------ |
| S1  | `?q=shoe` with matches by name and by slug in two vocabularies            | 200; the three, by name, each with its vocabulary; `total: 3` | `happy`      |
| S1  | `taxonomyId`, `ids`, a second page                                        | narrowed; the named one; the last row and the same `total`    | `list`       |
| S2  | a term translated to Persian, read in Persian                             | `name` as written, `displayName` in Persian                   | `locale`     |
| S3  | `?isActive=true` with a term switched off and one in a retired vocabulary | only the usable one; `false` answers the other two            | `happy`      |
| S4  | `?sort=depth`, `?order=asc`                                               | 400 naming the parameter                                      | `validation` |
| S5  | no cookie; an admin holding `media:manage` only                           | 401; 403                                                      | `unauth`     |

**Not applicable.** `round-trip`, `conflict`: a read. `notfound`: takes no id. `ownership`: the instance's. `feature-gate`, `ratelimit`: none. `pii`: no person is in it.
