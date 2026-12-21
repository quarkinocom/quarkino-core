---
id: GET /admin/taxonomies/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/taxonomies-and-terms.test.ts
dependsOn:
  - POST /admin/taxonomies/{id}/terms
settings: []
i18n: error messages only
notes: "The editor's view of the whole tree — INACTIVE terms included, which is the difference between this and the public read of the same vocabulary."
---

# GET /admin/taxonomies/{id} — scenarios

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Auth:** admin · **Permission:** `taxonomy.view`
- **Depends on:** `POST /admin/taxonomies/{id}/terms`
- **Test:** `test/endpoint/admin/taxonomies-and-terms.test.ts`

## The admin tree and the public tree are different trees

The public read (`GET /taxonomies/{key}`) drops every inactive term **and every descendant of one**,
and drops the whole taxonomy when it is deactivated. This read does none of that: an editor has to be
able to see the thing they switched off in order to switch it back on. So the sharp scenario is a
disabled term that is **present here and absent there**, asserted against both endpoints in one test
— because each on its own is consistent with the wrong rule.

## Not applicable

- **round-trip** — a read.
- **conflict**, **feature-gate**, **ratelimit**, **list**, **pii** — no create, no flag, no limiter,
  not a collection, no user in the payload.
- **locale** — the localized tree is the public read's; this one shows the base names.

## Scenarios

| #   | Given / When                               | Then                                                                           | Class       |
| --- | ------------------------------------------ | ------------------------------------------------------------------------------ | ----------- |
| S1  | A taxonomy with two root terms and a child | 200; the tree is nested, the child under its parent                            | `happy`     |
| S2  | A taxonomy with no terms                   | 200 with an empty `terms` array — absent, not an error                         | `happy`     |
| S3  | One term deactivated                       | 200 and it is **still listed**, while the public read omits it and its subtree | `happy`     |
| S4  | An id that names nothing                   | 404 `taxonomy.not_found`                                                       | `notfound`  |
| S5  | No cookie, then a garbage token            | 401 both                                                                       | `unauth`    |
| S6  | An admin holding `media:manage` only       | 403                                                                            | `forbidden` |
