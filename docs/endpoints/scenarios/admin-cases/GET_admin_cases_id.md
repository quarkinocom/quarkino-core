---
id: GET /admin/cases/{id}
auth: admin
feature: cases
test: test/endpoint/admin/cases-and-documents.test.ts
dependsOn:
  - GET /admin/cases/
settings: []
i18n: n/a
notes: "Data, documents and the timeline in one read. The timeline is the audit an operator actually sees, and it is where assignment history lives (AC3)."
---

# GET /admin/cases/{id} — scenarios

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Auth:** admin · **Permission:** `cases.view` · **Feature:** `cases`
- **Depends on:** `GET /admin/cases/`
- **Test:** `test/endpoint/admin/cases-and-documents.test.ts`

## The timeline is where AC3 is actually satisfied

The criterion asks that assignment round-trips and that re-assignment does not lose the previous
assignee's history. `Case.assignedToId` is a single column, so the _current_ assignee overwrites — the
history is not in the case row and was never going to be. It is in the timeline, as one
`{type: "assigned", actorId, at}` event per assignment:

```json
[
  { "type": "assigned", "actorId": "<officer>", "at": "…:32.335Z" },
  { "type": "assigned", "actorId": "<officer>", "at": "…:32.327Z" },
  {
    "type": "status_changed",
    "fromStatus": "draft",
    "toStatus": "submitted",
    "note": "ok",
    "actorId": "…"
  }
]
```

Two entries after two assignments, newest first. S3 asserts the count and the order, because "history
preserved" is exactly the claim a single-column implementation appears to satisfy right up until
somebody looks.

🔴 One gap worth naming while reading it: the `assigned` events carry the **actor** who assigned and
not the **assignee**. So the timeline says an assignment happened and who ordered it, and recovering
_to whom_ means correlating timestamps with something else. Recorded here rather than filed — the
event shape is the contract's and the current assignee is on the case — but it is what an auditor will
ask for first.

## Everything in one read, including the documents

`data`, `documents`, `statuses`, `owner`, `assignee`, `timeline`. The `documents` array is the
checklist an officer works from, and it carries each document's review status — which is why the
review endpoint's effect is asserted here rather than only in its own response.

## The applicant's account (#130)

The detail carries `ownerUserId`, the id of the applicant, beside `ownerEmail`, so the panel links to the
person rather than matching on an address.

## Not applicable

- **round-trip**, **conflict**, **validation** — a read with one path parameter.
- **ownership** — every case admin sees every case (see #946).
- **ratelimit**, **locale** — no limiter, nothing translatable.

## Scenarios

| #   | Given / When                           | Then                                                                                   | Class                    |
| --- | -------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------ |
| S1  | A submitted case with a document       | 200; `data`, `documents`, `statuses`, `owner` and `timeline` all present               | `happy`                  |
| S2  | The document reviewed, then this read  | the document's row carries the new status and the reviewer's note                      | `happy`                  |
| S3  | 🔴 Assigned, then re-assigned (AC3)    | `assignedToId` is the second officer, and the timeline holds **two** `assigned` events | `happy`                  |
| S4  | An id that names nothing               | 404 in the envelope, not 500                                                           | `notfound`               |
| S5  | 🔒 The body                            | the owner's identity by design; no `passwordHash`, `twoFactorSecret` or token          | `pii`                    |
| S6  | The `cases` feature disabled           | 404                                                                                    | `feature-gate`           |
| S7  | No cookie, then a garbage token        | 401 both                                                                               | `unauth`                 |
| S8  | An admin holding `content:manage` only | 403                                                                                    | `forbidden`              |
| S9  | The same three types                   | `form` as in the list                                                                  | `happy` · 🔒 `ownership` |
