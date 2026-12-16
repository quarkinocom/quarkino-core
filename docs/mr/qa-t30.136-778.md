# T30.136 — Open and click tracking: two public endpoints that must never answer a question

Closes #778

Seventeen endpoint scenarios, two scenario documents. **No defects filed** — both endpoints do what
their comments say, and every guard held. The bundle's value is in two things a sabotage run found
that reading the code would not have, one of them in my own test.

## What is here

| File                                                                            |                        |
| ------------------------------------------------------------------------------- | ---------------------- |
| `test/endpoint/notifications/tracking.test.ts`                                  | 17 scenarios, new file |
| `docs/endpoints/scenarios/notifications/GET_notifications_track_open_token.md`  | 10 scenarios           |
| `docs/endpoints/scenarios/notifications/GET_notifications_track_click_token.md` | 8 scenarios            |

## 🔴 An outcome test does not catch a check-then-insert, even a concurrent one

Criterion 4 asks that an open be recorded once however many times the pixel is fetched, **enforced by
a unique constraint rather than a prior read**, because a pixel is fetched concurrently by every
proxy in the chain.

I wrote the obvious scenario: eight concurrent requests, assert one row. Then I replaced the
insert-and-catch in `recordTrackingEvent` with a check-then-insert and ran it three times.

```
Tests  17 passed (17)
Tests  17 passed (17)
Tests  17 passed (17)
```

Eight requests injected through one Node event loop do not lose that race. Separate connections from
separate proxies do — which is the whole reason the criterion names the mechanism rather than the
outcome.

So S3a asserts the **mechanism**, from an outside witness the wrong implementation cannot satisfy:
the unique index over `(delivery_id, kind, link_ref)`, read out of `pg_indexes`. Dropping that index
in the live database — the schema file untouched, still declaring `@@unique` — makes S3a fail, which
is the proof that the witness reads the database rather than the declaration.

Both scenarios are kept. S3 catches deduplication disappearing entirely; S3a catches it being moved
into application code where the race can be lost.

This is the same defect shape as #882 and #884, both filed from this lane earlier this round. A test
that "proved" once-per-delivery by racing injected requests would have missed both of them.

## 🔴 An oracle test's exclusions have to be measured, not chosen

Criterion 1 wants a forged token to produce the same response as a real one — status, headers **and**
body. Two headers cannot match between any two successive requests: the clock, and the rate limiter's
remaining count. Excluding them is the risky part, because anything excluded is somewhere a
difference could hide, and the header where an oracle lives is exactly the one a convenient exclusion
would cover.

So nothing is excluded. S2a first measures, from two requests carrying the **same valid token**,
which headers move at all. S2 then requires the valid-versus-forged difference to be bounded by that
same set. The bound is derived from measurement, and a new header that varied with the token would
break it.

That is what catches sabotage K2: a single `x-tracked: 1` header added on the real-token path — same
status, same bytes — turns S2 red.

## Sabotage runs

Six, each at an anchor asserted unique and restored with `git checkout -- <path>`; K6 restores itself.

| #   | The break                                     | Went red                            |
| --- | --------------------------------------------- | ----------------------------------- |
| K1  | an unknown token becomes a 404                | S2                                  |
| K2  | a header betrays which tokens are real        | S2                                  |
| K3  | the redirector accepts `?url=`                | S11                                 |
| K4  | the link index is parsed with `Number()`      | S12                                 |
| K5  | the uniqueness becomes a prior read           | **nothing**, three runs — see above |
| K6  | the unique index dropped in the live database | S3a                                 |

## Where the split with the integration file falls, and why

`test/integration/notification-tracking.test.ts` drives the **send** pipeline: it renders a message
and asserts over the bytes that links were rewritten and a pixel appended, that a recipient excluded
from tracking gets neither (criterion 5), that a recipient with no account is never tracked, and that
a preview mints no token. Those are flow invariants and they stay there.

This file seeds deliveries directly and mints tokens from them — no template, no channel, no send.
That difference is what makes the oracle scenarios possible: a fixture built by sending a real
message can only produce tokens for messages that exist, and half of what these endpoints promise is
about tokens for messages that do not.

## The acceptance criteria

| AC                                                            | Where                                            |                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------- |
| 1 — forged, malformed and unknown answered identically        | open S2, S2a; click S10                          | ✅ compared, with a measured bound                               |
| 2 — no caller-supplied target reaches the redirect            | click S11                                        | ✅ seven shapes                                                  |
| 3 — the index is decimal digits only                          | click S12                                        | ✅ seven spellings, plus non-vacuity                             |
| 4 — once per delivery, by unique constraint not prior read    | open S3, S3a                                     | ✅ mechanism asserted after the outcome test proved insufficient |
| 5 — an excluded recipient gets no pixel and unrewritten links | `test/integration/notification-tracking.test.ts` | ✅ referenced, not duplicated — it needs the send pipeline       |
| 6 — a tracking event is personal data, exported and erased    | S15                                              | ✅ classification plus a real erasure                            |
| 7 — public-unauthenticated tier, and neither returns JSON     | open S7, click S14                               | ✅                                                               |

## One inaccuracy, recorded rather than filed

The controller describes the inlined pixel as 43 bytes; the constant decodes to 42. Harmless —
`content-length` is computed from the buffer, so header and body agree — but a test that repeated the
comment's number would have been asserting the comment. S1 asserts the GIF magic bytes and that the
declared length is the payload's own.

## The check

```
npm run typecheck                            4 tsconfigs, clean
npx vitest run test/endpoint/notifications    1 file, 17 tests passed
npx vitest run test/endpoint/_meta/           21 files, 146 tests passed
```

`perf` is omitted from both documents' front-matter.
