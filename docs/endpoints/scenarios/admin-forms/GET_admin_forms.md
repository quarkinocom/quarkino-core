---
id: GET /admin/forms/
auth: admin
feature: forms
test: test/endpoint/admin/forms.test.ts
dependsOn:
  - POST /admin/forms/
settings: []
i18n: n/a
notes: "The one read on this surface that narrows by organisation. Every by-id operation beside it does not (#846)."
---

# GET /admin/forms/ — the form list

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Auth:** admin (`forms.list` ← `forms:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/forms.test.ts`

## This is the endpoint that is right, and that is why the others were not noticed

`listAllForms` takes the acting organisation and passes it to `listFormsPage`, which applies
`whereForOrg("own_org", organizationId)` to both the rows and the count. S12 proves it: an
administrator acting in organisation A sees none of organisation B's forms, and `total` is 0 rather
than 1 — a total that counts rows the caller cannot see is the same leak one level up, and it is the
defect #531 fixed for settings.

Everything about this surface therefore looks scoped from the outside. `GET /admin/forms/{id}`,
`PATCH` and `DELETE` are not scoped at all, which is **#846**, and the working list is exactly why
that survived: the screen an operator actually uses behaves correctly.

## Pagination is a contract, and the query is closed

`ascendingListQuerySchema` is `additionalProperties: false`, so `?limit=5` is a 400 rather than a
silently ignored parameter — the difference between a refusal and a full-table read with a 200. An
oversized `pageSize` is refused rather than clamped, which is stated in the schema description and
is the honest behaviour: a clamp answers a question the caller did not ask.

Sorting is an allow-list of one column, `createdAt`, in both directions. S4 asserts both and makes
the two rows' timestamps differ by a minute first — with two rows written in the same millisecond
the ascending and descending answers can agree by accident, and a test that cannot tell them apart
measures nothing.

## Not applicable

`round-trip`, `validation` beyond the query, `conflict` — a read. `ownership` — a form has an
organisation, not an owner; the organisation case is S12. `locale` — a form's title and copy are the
author's strings, translated through the entity translation store rather than on this route.
`ratelimit` — no `config.rateLimit`.

| #   | Given / When                                                        | Then                                                                    | Class        |
| --- | ------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------ |
| S1  | No forms exist                                                      | 200 with `forms: []`, `total: 0`, `page: 1`                             | happy · list |
| S2  | Five forms, `?page=1&pageSize=2`                                    | 200; two rows and `total: 5` — the metadata describes the whole set     | list         |
| S3  | One form, `?page=99`                                                | 200 with an empty page and `total: 1`, not an error                     | list         |
| S4  | Two forms a minute apart, `?sort=createdAt` then `?sort=-createdAt` | the two orders are the reverse of each other                            | list         |
| S5  | `?limit=5`                                                          | 400 `REQUEST_VALIDATION` — an unknown parameter is refused, not ignored | validation   |
| S6  | `?pageSize=101`                                                     | 400 naming `pageSize`; refused rather than clamped                      | validation   |
| S7  | `?sort=title`                                                       | 400 naming `sort` — the sortable set is an allow-list                   | validation   |
| S8  | No credentials, then a garbage token                                | 401 for both, no `error.details` on the anonymous one                   | unauth       |
| S9  | An admin without `forms:manage`                                     | 403 `FORBIDDEN`                                                         | forbidden    |
| S10 | Any successful read                                                 | no credential material at any depth                                     | pii          |
| S11 | `forms` confirmed on, then off                                      | 200, then 404 `NOT_FOUND`                                               | feature-gate |
| S12 | An admin acting in organisation A, with a form owned by B           | 200, `forms: []` **and `total: 0`**                                     | list         |
| S13 | `?slug=contact` beside a form `contact-us`; with `status`; empty    | the one form, `total: 1`; both narrow; 400 naming `slug`                | list         |
| S14 | `?slug=` of another organisation's form                             | the same body as a slug nobody has                                      | list         |
