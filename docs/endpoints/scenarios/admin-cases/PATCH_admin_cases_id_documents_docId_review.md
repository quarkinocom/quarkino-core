---
id: PATCH /admin/cases/{id}/documents/{docId}/review
auth: admin
feature: cases
test: test/endpoint/admin/cases-and-documents.test.ts
dependsOn:
  - GET /admin/cases/{id}
settings: []
i18n: n/a
notes: "Approve or reject, with a note, and tell the customer. The case id in the path is never read, so a document is reviewed through any case's URL (#946)."
---

# PATCH /admin/cases/{id}/documents/{docId}/review — scenarios

- **Auth:** admin · **Permission:** `cases.edit` · **Feature:** `cases`
- **Depends on:** `GET /admin/cases/{id}`
- **Test:** `test/endpoint/admin/cases-and-documents.test.ts`

## Two verdicts and nothing else

`approved` or `rejected`. The service checks the string a second time after the schema, which reads as
belt-and-braces and is: the route's body schema is the first gate and the service is reachable from
elsewhere. A third state — "needs more information" — does not exist, so a rejection with a note is how
that is expressed, and the note is the only channel the customer gets.

## The write is three things, and the response is one of them

The document's status changes, a `document_reviewed` timeline entry lands on its case, and the customer
is notified. The 200 body carries the document alone, so the other two are read back: the timeline
through `GET /admin/cases/{id}`, and the notification through the `notify` mock.

A rejection the customer never hears about is the failure that matters here — the case stalls, and
neither side knows why — so S2 asserts the notification for **both** verdicts rather than the happy one.

## The case in the URL is not consulted

```
PATCH /admin/cases/{B}/documents/{docOfA}/review  {"status":"approved","note":"via the wrong case"}
→ 200, and the document of case A is approved, with the note, and the event lands on case A's timeline
```

`request.params.id` is read into the handler's type and never used; `reviewCaseDocument` takes the
document id alone, and `accessibleDocument` checks ownership or the case-admin flag — never which case
the document belongs to. That is **#946**.

It is not an escalation: an admin with `cases.edit` may already review every document by its correct
URL. It is a URL that asserts something nothing checks, and it becomes a security bug the day per-case
scoping arrives — which assignment already invites. S4 asserts it as it behaves today, with a link.

## Not applicable

- **conflict** — re-reviewing is a legitimate change of mind and overwrites.
- **ownership**, **ratelimit**, **list**, **locale** — no per-actor scoping (#946), no limiter, not a
  collection, and the note is the reviewer's own words rather than translatable copy.

## Scenarios

| #   | Given / When                                                       | Then                                                                                           | Class                  |
| --- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | `{status: "approved"}` on a pending document                       | 200; the row's status and `reviewedAt` persist, and the case detail shows it                   | `happy` · `round-trip` |
| S2  | 🔴 `approved` then `rejected` with a note                          | 200 each; a `document_reviewed` timeline entry per verdict, and `notify` called **both** times | `round-trip`           |
| S3  | `{status: "pending"}`; then no status; then an undeclared property | 400 each; the document unchanged                                                               | `validation`           |
| S4  | 🔴 A document of **another** case, through this case's URL         | 200 today (#946) — the path's case id is never read                                            | `notfound`             |
| S5  | A document id that names nothing                                   | 404 in the envelope, not 500                                                                   | `notfound`             |
| S6  | 🔒 The 200 body                                                    | the document's own fields; no storage key, no asset id, no owner e-mail                        | `pii`                  |
| S7  | The `cases` feature disabled                                       | 404                                                                                            | `feature-gate`         |
| S8  | No cookie, then a garbage token                                    | 401 both; the document unchanged and nobody notified                                           | `unauth`               |
| S9  | An admin holding `content:manage` only                             | 403; the document unchanged and nobody notified                                                | `forbidden`            |
