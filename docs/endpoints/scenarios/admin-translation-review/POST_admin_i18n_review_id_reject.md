---
id: POST /admin/i18n/review/{id}/reject
auth: admin
feature: "—"
test: test/endpoint/admin/translation-review.test.ts
dependsOn:
  - GET /admin/i18n/review/{id}
settings: []
i18n: records that machine text in another locale was looked at and refused
notes: "Clears nothing: the draft stays marked and stays unpublishable. Repeatable, which is the asymmetry with approve."
---

# POST /admin/i18n/review/{id}/reject — scenarios

- **Auth:** admin · **Permission:** `translation_review.process`
- **Test:** `test/endpoint/admin/translation-review.test.ts`

## Reject releases nothing, and that is the whole difference

The machine text was looked at and refused. The entry still carries machine-written fields, so it still
cannot be published — a later re-run or a human rewrite takes it from there. S1 reads the origin rows
back after the 200, because "rejected: 1" and "still unpublishable" are different facts.

## 🔴 The asymmetry between the two verbs follows from what they clear

Approve is once-only; reject repeats. Not because of a rule about repetition, but because approve
**consumes** the origin rows and reject consumes nothing. Recording a second refusal of text that is
still sitting there is a true statement, and refusing the second rejection would be a rule with no
subject.

Worth writing down because the natural assumption is the opposite — that both verbs are terminal — and a
scenario built on that assumption would assert a 400 that never comes.

| #   | Given / When                    | Then                                                              | Class              |
| --- | ------------------------------- | ----------------------------------------------------------------- | ------------------ |
| S1  | a draft with one machine field  | 200 `{ rejected: 1 }`; the origin row SURVIVES                    | happy · round-trip |
| S2  | the same reject twice           | 200 both times, the rows still there — repeatable, unlike approve | conflict           |
| S3  | a successful rejection          | an audit row naming the reviewer, the field count and the locale  | round-trip         |
| S4  | an entry with no machine fields | 400, not a silent no-op                                           | validation         |
| S5  | a bare admin; no session        | 403; 401                                                          | forbidden · unauth |
| S6  | a rejection with a `reason`     | 200; the queue row and the sheet show `rejectedAt` and the reason | round-trip         |
| S7  | a later machine write           | the rejection is cleared: what was refused is not what stands     | round-trip         |

A rejection is recorded (F-336): `rejectedAt`, who, and an optional `reason` of up to 500 characters
sit on the machine marks the queue is derived from, so the queue and the sheet show it. The marks stay,
so the draft stays unpublishable, and a fresh machine write of the field replaces the text and clears
the rejection.

Rows S4 and S5 are proved by the blocks this file already carried from M61 T61.7, and the `discarded`
verdict on the paying call is proved by `test/integration/translation-review.test.ts` — referenced
rather than rewritten.

**Not applicable.** `notfound` (the tenancy and absence answers are asserted on the approve path, which
shares the lookup), `list`, `feature-gate`, `pii`, `ratelimit`, `locale`.
