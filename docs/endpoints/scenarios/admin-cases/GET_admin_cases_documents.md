---
id: GET /admin/cases/documents
auth: admin
feature: cases
test: test/endpoint/admin/case-documents-pending.test.ts
dependsOn:
  - PATCH /admin/cases/{id}/documents/{docId}/review
settings: []
perf:
  notBenchable: "the benchmark's fixtures seed no case documents, so a measurement would page an empty table; the read is the badge's count plus one page of the same join, indexed on `(case_id, status)`"
i18n: n/a
notes: 'The documents across the cases of the acting organisation: by default the ones waiting for review, oldest first (what the menu''s "Document reviews" item and its badge point at, F-246); `status` picks another review status or `any`, newest first (#129).'
---

# GET /admin/cases/documents — scenarios

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Auth:** admin · **Permission:** `cases.list` (the menu item's and badge's own; deciding still needs `cases.edit`) · **Feature:** `cases`
- **Test:** `test/endpoint/admin/case-documents-pending.test.ts`

## One list for every review status (#129)

`status` is `pending` (the default), `approved`, `rejected` or `any`; another value is a 400. The default is
the queue above and nothing about it changed. Any other value reads newest first (`createdAt`, then id),
because it is a record of what was decided, not work to do. The scope is the same: through the case, in the
acting organisation, and a document with no case is in no view. The test's last scenario pins the filter,
the order, `any` and the 400.

## A queue, not a search

The panel's menu carried "Document reviews" with a count, and no operation listed what the count counted.
This is that list: each row is one document with its `type`, its `status` (always `pending` here), when
it was uploaded, and the case it belongs to by the number the case list shows (`trackingCode`) and its
customer by the e-mail the case list shows (`ownerEmail`). An officer opens the case from `caseId` and
reviews there (`PATCH /admin/cases/{id}/documents/{docId}/review`).

Oldest first, because it is a work queue. The count is the badge's: both go through the case, so one
organisation's operator never sees, or is promised, another's documents. A document with no case (an
upload not yet attached) is not in the queue, as it is not in the badge.

The row carries no storage key and no download address: reading the file stays behind
`POST …/download-token`, which is audited.

## Not applicable

- **round-trip**, **conflict**, **validation** beyond paging — a read.
- **ratelimit**, **locale** — no limiter, nothing translatable.

## Scenarios

| #   | Given / When                                                         | Then                                                                        | Class                  |
| --- | -------------------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------- |
| S1  | Pending and approved documents in two organisations; operator in one | 200; only the pending one of this organisation, with case number and e-mail | `happy` · `list`       |
| S2  | Three pending, `?pageSize=2&page=2`                                  | `total` 3, one row on the second page                                       | `list`                 |
| S3  | 🔒 The body                                                          | carries no storage key                                                      | `pii`                  |
| S4  | An admin holding `content:manage` only, then no cookie               | 403, then 401                                                               | `forbidden` · `unauth` |
| S5  | The `cases` feature disabled                                         | 404 ahead of auth                                                           | `feature-gate`         |
