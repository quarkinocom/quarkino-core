---
id: POST /admin/i18n/review/{id}/approve
auth: admin
feature: "—"
test: test/endpoint/admin/translation-review.test.ts
dependsOn:
  - GET /admin/i18n/review/{id}
settings:
  - translation_review_required
i18n: this is the act that makes machine-written text in another locale canon
notes: "The verdict is DERIVED from what survived untouched; the only body is the optional `version` of the draft that was read. Clearing the origin rows IS the release to publish."
perf:
  notBenchable: "approval consumes the rows it acts on — after the first request every other one measures the 400"
---

# POST /admin/i18n/review/{id}/approve — scenarios

- **Auth:** admin · **Permission:** `translation_review.process`
- **Test:** `test/endpoint/admin/translation-review.test.ts`

## 🔒 The grant is the point of this endpoint existing

`translation_review.process`, and **no `content.*` wildcard reaches it** — `grantCovers` is segment-wise
on purpose. The person who REQUESTS a translation is the person who spends money on it; the person who
approves one decides that a machine's output is now the site's text. Those are different powers and the
first must not imply the second.

Both directions are asserted: the whole of `content:manage` is refused, and a role minted to hold the
review grant passes — which proves the permission is one an operator can actually **hold** rather than a
catalogue row nobody can be granted.

## The body is the version read, never the verdict

What the paying call gets recorded against it is derived server-side from what survived untouched. A
request body saying "accepted" would be a client asserting the quality of work it did not inspect.

The one thing a body may carry is `version`: the draft's `updatedAt` as the sheet (`GET
/admin/i18n/review/{id}`) returned it (F-335). Approval releases the draft to publication on the
strength of what the reviewer saw, so a draft rewritten since, by a job or by another person, is a
**409 `common.changed_since_read`** that releases nothing and teaches the memory nothing; the reviewer
reads the sheet again. Without `version` the approval still works, and the last one wins, as in the
other forms. A malformed `version` is a 400.

## Three consequences, and the one the response cannot show

Approve records the verdict, teaches the memory the units whose source still matches, and **clears the
origin rows** — and that last one is what releases the entry to publish. So `{ approved: 1 }` means
nothing on its own: S1 reads the rows back, because the counter and the release are different facts and
only one of them is in the response.

## 🔴 It is deliberately once-only

Approval consumes the thing it acts on, so a second approve is the same 400 as approving an entry that
never had machine text. That is not an arbitrary non-idempotence: a second 200 would be a claim that
something was re-approved, and re-approving nothing is a claim. S2 asserts the refusal and its message.

| #   | Given / When                                                                   | Then                                                                       | Class              |
| --- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ------------------ |
| S1  | a draft with one machine field                                                 | 200 `{ approved, learned }` exactly; the origin rows are gone              | happy · round-trip |
| S2  | the same approve twice                                                         | the second is 400 naming nothing-to-review — approval consumed its subject | conflict           |
| S3  | a successful approval                                                          | an audit row against the entry, naming the reviewer                        | round-trip         |
| S4  | an operator holding all of `content:manage`; then one holding the review grant | 403, then 200 — both directions of AC1                                     | forbidden          |
| S5  | an entry with no machine fields                                                | 400, not a silent no-op                                                    | validation         |
| S6  | another organisation's draft, and a made-up id                                 | 404 with the same code; nothing released in the other tenant               | ownership          |
| S7  | a bare admin; no session                                                       | 403; 401                                                                   | forbidden · unauth |

Rows S4–S7 are proved by the blocks this file already carried from M61 T61.7, and the derived
`accepted`/`edited` verdict, the memory lesson and the publish release are proved by
`test/integration/translation-review.test.ts` — all referenced rather than rewritten.

**Not applicable.** `list`, `feature-gate` (the setting gates publishing, and only ever tightens),
`pii`, `ratelimit`, `locale` (the endpoint acts on one entry's locale rather than answering in one).
