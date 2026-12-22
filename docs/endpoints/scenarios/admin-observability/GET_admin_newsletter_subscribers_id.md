---
id: GET /admin/newsletter/subscribers/{id}
auth: admin
feature: newsletter
test: test/endpoint/newsletter/subscriber-by-id.test.ts
dependsOn: [GET /admin/newsletter/subscribers]
settings: []
perf:
  notBenchable: "a primary-key read of one row; the list beside it is the one measured"
i18n: error messages only
notes: "One subscriber by id, in the shape of its list row. Experimental."
---

# GET /admin/newsletter/subscribers/{id} — one subscriber

- **Auth:** admin (`newsletter.list` ← `newsletter:view`) · **Feature:** `newsletter`
- **Test:** `test/endpoint/newsletter/subscriber-by-id.test.ts`

The list gives every row; a detail screen opens one. The body equals the list's row for the same id (S1
asserts it against the list) and never carries a confirmation or unsubscribe token hash. The newsletter
list is the instance's (one list, sent by the operator), so the read has no organisation to narrow by: it
answers to the list's permission and nothing more, and S3 asserts that a company's operator gets the same
answer from both.

## Not applicable

- **conflict**, **list**, **ratelimit**, **locale**, **pii** beyond S1, **round-trip** beyond S1.

## Scenarios

| #   | Given / When                                              | Then                                               | Class                  |
| --- | --------------------------------------------------------- | -------------------------------------------------- | ---------------------- |
| S1  | A subscriber with both token hashes set, and the list     | 200, equal to the list's row; no token in the body | `happy` · `round-trip` |
| S2  | An unknown id; no cookie; a customer; a role without view | 404; 401; 403; 403                                 | `notfound` · `unauth`  |
| S3  | A company's operator holding the list's grant             | The same status from the read as from the list     | `ownership`            |
