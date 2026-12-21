---
id: GET /admin/submissions/
auth: admin
feature: forms
test: test/endpoint/admin/submissions.test.ts
dependsOn:
  - POST /forms/{slug}/submissions
settings: []
i18n: n/a
notes: "Organisation-scoped in rows AND in total. An unknown formSlug is an empty page rather than a 404, deliberately."
---

# GET /admin/submissions/ — the lead inbox

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist, or is kept for other operators, matches nothing.

- **Auth:** admin (`submissions.list` ← `submissions:manage`), plus the supervisory permission to
  name another person in `?ownerId=` · **Feature:** `forms`
- **Test:** `test/endpoint/admin/submissions.test.ts`

## Two separately granted rights on one endpoint

Reading the inbox is `submissions.list`. Filtering it by **somebody else** is `supervision.list`,
enforced by a `preHandler` rather than the `onRequest` guard, because it has to read the validated
query to know whether `?ownerId=` names the caller or a colleague (#560). S12 asserts the second is
refused when only the first is held — the whole point of the split being that supervising colleagues
is a power over people rather than over records.

## An unknown form slug is an empty page, not a 404

`listSubmissionsForAdmin` resolves `?formSlug=` and returns an empty page when nothing matches,
rather than erroring. That is deliberate and worth knowing before somebody "fixes" it: the filter
usually arrives from a saved view or a bookmark, and a form can be renamed or deleted under it. An
inbox that 404s on a stale bookmark is worse than one that shows nothing.

## Filters are asserted in both directions

A filter that returns rows proves nothing on its own, because returning **everything** would satisfy
it. S4 asserts the read-state filter and its complement are disjoint and together account for both
rows; S5 and S6 assert the selected set and the total. Same reasoning as the sort pair on the forms
list.

## Scoping

Rows and `total` both narrow by the acting organisation (S14). The total matters as much as the
rows: a count that includes what the caller cannot see is the leak #531 fixed for settings, and it
is the half a list test usually forgets.

## Not applicable

`round-trip`, `conflict` — a read. `ownership` — the axis is the organisation, and the per-person
axis is the supervisory permission above. `locale` — the answers are the submitter's own words and
the labels are the author's, neither translated on this route. `ratelimit` — none on the route.

| #   | Given / When                                                         | Then                                                        | Class        |
| --- | -------------------------------------------------------------------- | ----------------------------------------------------------- | ------------ |
| S1  | An empty inbox                                                       | 200 with `submissions: []`, `total: 0`, `page: 1`           | happy · list |
| S2  | Two submissions a minute apart, `?pageSize=1`                        | 200; the newer row only, and `total: 2`                     | happy · list |
| S3  | `?page=99`                                                           | 200 with an empty page and `total: 1`                       | list         |
| S4  | One read and one unread, `?isRead=false` then `?isRead=true`         | each returns exactly its own row; the two sets are disjoint | list         |
| S5  | `?status=CLOSED` with one NEW and one CLOSED                         | 200; the closed row only, `total: 1`                        | list         |
| S6  | `?formSlug=apply` with submissions on two forms                      | 200; that form's row only                                   | list         |
| S7  | `?formSlug=no-such-form`                                             | 200 with an empty page — not a 404                          | list         |
| S8  | `?limit=5`, then `?status=MAYBE`                                     | 400 for both; the second names `status`                     | validation   |
| S9  | `?pageSize=101`                                                      | 400 naming `pageSize`; refused rather than clamped          | validation   |
| S10 | No credentials, then a garbage token                                 | 401 for both, no `error.details` anonymously                | unauth       |
| S11 | An admin without `submissions:manage`                                | 403 `FORBIDDEN`                                             | forbidden    |
| S12 | `?ownerId=` naming another admin, without the supervisory permission | refused (403/400)                                           | forbidden    |
| S13 | Any successful read                                                  | no credential material at any depth                         | pii          |
| S14 | A submission in another organisation                                 | absent from the rows **and** uncounted in `total`           | list         |
