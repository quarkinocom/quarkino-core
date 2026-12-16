---
id: POST /ugc/{id}/react
auth: user
feature: "—"
test: test/endpoint/ugc/ugc-actions.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}/comments
settings: []
i18n: n/a — the response is three integers
notes: "One row per (post, viewer): a flip UPDATES it. The cached counters are recomputed from the rows, never incremented."
perf:
  notBenchable: "rate-limited — 60 a minute per caller; a load test measures the limiter"
---

# POST /ugc/{id}/react — scenarios

- **Auth:** user — a guest cannot react, and that is a 401 not a silent no-op
- **Test:** `test/endpoint/ugc/ugc-actions.test.ts`

## AC 1 is about the ROWS, not the counters

"Idempotent" and "replaces rather than accumulates" are both statements about `ugc_reactions`, and
the counters on the post are a cache of them. So every scenario here asserts the row count for the
(post, user) pair **as well as** the returned numbers: an implementation that incremented
`likeCount` on every call would return a plausible-looking answer and leave one row, and a
`create`-instead-of-`upsert` would leave two rows and a count that happens to be right until somebody
recounts.

The code recomputes from the rows inside the same transaction as the write, under a row lock — which
is why a like followed by a dislike is one row with a new value and counters of 0 and 1, not 1 and 1.

## The three values are one field, and 0 is not "like: false"

`value` is `1`, `-1` or `0`, and `0` **deletes** the row rather than storing a zero. So "clear my
reaction" and "I have no reaction" are the same state, and `myReaction: 0` is what both return. The
scenarios check the row is gone, because a stored zero would keep the pair alive and quietly change
what a future `groupBy` counts.

## The response is one of the few here with a real schema

`reactionResultSchema` is `additionalProperties: false` with three required integers, so Fastify
strips anything else — unlike almost every other response on the UGC surface, which declares
`additionalProperties: true` and strips nothing. Worth knowing when reading the PII scenarios in this
bundle: on this route the schema is a genuine second guard, and on the others there is none.

## Scenarios

| #   | Given / When                                                              | Then                                                                     | Class      |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------- |
| S1  | A signed-in viewer likes an approved post                                 | 200 `{ likeCount: 1, dislikeCount: 0, myReaction: 1 }`, one row          | happy      |
| S2  | 🔴 The same like sent twice (AC1)                                         | unchanged counts and still **one** row — not two, and not a count of two | conflict   |
| S3  | 🔴 A like, then a dislike (AC1)                                           | one row whose value flipped; counts 0 and 1, never 1 and 1               | round-trip |
| S4  | A **different input**: `value: 0` after a like                            | 200 `{ 0, 0, 0 }` and the row is **deleted**, not zeroed                 | happy      |
| S5  | Two different accounts like the same post                                 | counts reach 2, and each caller's `myReaction` is their own              | happy      |
| S6  | `value: 2`, `value: "1"`, and a missing body                              | 400 `REQUEST_VALIDATION` naming `value`                                  | validation |
| S7  | No credentials, then a garbage token                                      | 401 — a guest cannot react                                               | unauth     |
| S8  | 🔴 A pending post, a private post, a soft-deleted post, and an unknown id | 404 four times — you may only react to what is publicly visible          | notfound   |
| S9  | Sixty-one reactions inside the window                                     | 429 in the standard envelope                                             | ratelimit  |
| S10 | The 200 body                                                              | exactly three keys — the schema strips anything a handler adds           | pii        |

**Not applicable:** `forbidden` — reacting needs no capability beyond a session. `list`, `locale`,
`feature-gate`. The `round-trip` class lands on S3 rather than on a scenario of its own, because the
row IS what these scenarios assert: S2, S3 and S4 each read `ugc_reactions` back and compare the
cached counters against it.
