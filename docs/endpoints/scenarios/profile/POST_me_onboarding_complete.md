---
id: POST /me/onboarding/complete
auth: user
feature: "—"
test: test/endpoint/account/me-onboarding.test.ts
dependsOn:
  - GET /me/onboarding
settings: []
i18n: the response is the whole tour, in the request's locale
notes: "🔴 Idempotence here is that the ORIGINAL completion time survives — a timestamp that moves on every re-post is not a fact about the person."
---

# POST /me/onboarding/complete — scenarios

- **Auth:** user; the body carries a step key and nothing else
- **Test:** `test/endpoint/account/me-onboarding.test.ts`

## AC 2 — the second call must change nothing, and "nothing" includes the clock

`markStepComplete` is an upsert with `update: {}`. The emptiness is the decision: re-completing a step
keeps the original `completedAt`, because "when did this person first finish this step" is the fact
worth keeping and a timestamp that refreshes on every re-post is a fact about the client's retry
logic instead.

A scenario asserting only a 200 on the second call would pass against an unconditional update. So the
scenario captures the timestamp after the first call and compares it after the second, and reads the
**row** as well as the response.

## AC 6 — a key nothing carries is a 404, not a row

The key is checked against the authored spine before anything is written. Otherwise the table accepts
any string a client invents and accumulates rows nothing can ever read — and the tour would report
progress against steps that do not exist.

The check is against the **spine**, not against the filtered tour, and that difference is deliberate:
a step whose feature was switched off between a client's read and its write is still a real step, and
refusing it would fail a client that is merely a moment behind. The scenario completes a step that is
absent from the tour for exactly that reason and asserts a 200.

## Where AC 1 and AC 6 meet

AC 1 asks for an empty tour rather than an error "on both endpoints"; AC 6 asks for a 404 on an
unknown key. On an instance with **no tour authored** every key is unknown, so this endpoint answers
404 rather than an empty 200. That is the right resolution and it is written down here because the
two criteria look like they disagree: the empty-tour promise is about the read, where there is
something to return; on the write there is no step to name, and inventing a 200 would mean recording
progress against a step that does not exist.

## The whole tour comes back, on purpose

The response is the same shape as the read rather than the row that was written, so a client's counts
and steps cannot disagree. A progress bar fed by a second round trip is how a bar ends up saying
three of five beside four ticked steps.

## Scenarios

| #   | Given / When                                                                            | Then                                                                                 | Class      |
| --- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------- |
| S1  | A known step is completed                                                               | 200; the whole tour, that step complete with a timestamp, `completedCount` up by one | happy      |
| S2  | 🔴 The same step completed again (AC2)                                                  | 200; the timestamp is **unchanged**, in the response and in the row                  | conflict   |
| S3  | A **different input**: a second step, then the last one                                 | the counts climb, and the final read is complete for every shown step                | happy      |
| S4  | 🔴 A key no authored step carries (AC6)                                                 | 404, and **no** progress row is written                                              | notfound   |
| S5  | 🔴 An instance with no tour at all                                                      | 404 — there is no step to name; the empty-tour promise is the read's                 | notfound   |
| S6  | 🔴 A step whose feature is disabled, so it is absent from the tour                      | 200 — the key is checked against the spine, not the filtered tour                    | happy      |
| S7  | 🔴 A step is re-created under the same key after being completed (AC3)                  | still complete, with the original timestamp — progress is keyed on the authored key  | round-trip |
| S8  | 🔴 A step is added after the caller finished the tour (AC3)                             | the new step is incomplete for them, and the tour is no longer complete              | round-trip |
| S9  | 🔴 A completed step is translated into another locale                                   | reading in that locale still shows it complete — sisters share one key               | round-trip |
| S10 | An empty `stepKey`, a missing body, an undeclared property, a key past the length bound | 400 `REQUEST_VALIDATION` naming the field, four times                                | validation |
| S11 | No credentials, then a garbage token                                                    | 401 twice                                                                            | unauth     |
| S12 | 🔴 Two accounts complete different steps (AC5)                                          | each row belongs to its own account, and neither tour shows the other's progress     | ownership  |

**Not applicable:** `forbidden` — no capability above a session. `list` — the response is a tour, not
a page. `feature-gate` — the route carries no flag; the flag question is about a step's content and
is covered in S6. `pii` — the response is the read's shape and its leak scenario lives there.
`ratelimit` — not limited: a client that re-posts is answered idempotently, which is the better brake.
