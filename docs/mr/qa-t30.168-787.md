# T30.168 — Translation review

Endpoint QA for the four `/admin/i18n/review` routes. Four scenario documents, 14 scenarios added to the
existing suite (19 in the file now, none skipped). No file under `src/` changed.

Closes #787.

**Base:** this branch is cut from the current `main`, so it already carries the merge wave and the
5,429-line lane contract. The five earlier MRs from this lane are on the older base and still need the
rebase the coordinator will call.

## The bundle's claims were already proved, across two files

`test/endpoint/admin/translation-review.test.ts` pins the authority boundary in both directions and the
tenancy answer; `test/integration/translation-review.test.ts` pins the consequences — the derived
`accepted`/`edited`/`discarded` verdicts, the memory lesson, the publish gate, and the setting that only
ever tightens. Each scenario document audits both by block name rather than rewriting either.

🔴 And for the third time in this lane, the registry could not see the endpoint file: its describe is
titled `/admin/i18n/review`, which carries no METHOD, so all four endpoints showed as untested. Same
shape as #944, fixed the same way — in the titles.

## 🔴 `?locale=` is not an unknown query parameter anywhere in this API

My scenario for "an unknown key is refused" reached for `?locale=fa` and got a 200. The cause is
deliberate and good: `validation.plugin.ts` injects an optional `locale` into **every** querystring
schema that does not declare one, because "every request carries an optional locale" is a protocol rule
and declaring it in seventy schemas would be seventy chances to forget.

So a scenario using `locale` as its example of an undeclared key is wrong about the protocol rather than
about its endpoint, and it fails in the direction that looks like a missing guard. The scenario now
asserts **both** halves — `?status=DRAFT` is refused, `?locale=fa` is accepted — which pins the
protocol rule from the one place it is observable. Worth a line in the contract: the injected parameter
is invisible in the endpoint's own schema, so nothing at the call site suggests `locale` is special.

## 🔴 A fixture that satisfies every count and proves nothing about the text

`machineText` on the review sheet is read out of the entry's data **through the content type's declared
translatable fields**. The inherited fixture created a type with no fields, so every count in the file
was right and `machineText` was `null` — invisible, because nothing had asserted the text.

I found it by asserting the text and getting `null`. The fixture now declares the field (upserted,
because the definition's key is unique instance-wide and two reviewable drafts would otherwise collide
with each other), and says why in a comment. This is the same family as the saved-search finding from
!193: a suite can be complete about the machinery around a value and never supply one that makes the
value observable.

## The two verbs are asymmetric, and the asymmetry is derivable

Approve **consumes** the origin rows — which is what releases the entry to publish — so a second approve
is the same 400 as approving an entry that never had machine text. Reject consumes nothing, so rejecting
twice is 200 twice, and recording a second refusal of text that is still there is a true statement.

Neither is a rule about repetition; both follow from what the verb clears. The natural assumption is that
both verbs are terminal, and a scenario built on it would assert a 400 that never arrives — so both
directions are asserted and the reasoning is in the documents.

## You cannot break an absence

AC3 says the queue and the sheet store nothing. There is no code to delete, so sabotage 3 **adds** a
`recordAudit` to the read — the same technique as the cache added in !193 — and the three counts around
the read turn red. An acceptance criterion phrased as "must not" needs the forbidden thing built before
the test can be believed.

## What the scenarios add

| Endpoint                      | New | Inherited | Covers                                                                                                                                                        |
| ----------------------------- | --- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/i18n/review/`     | 5   | 2         | the row's exact shape with `machineFields`/`providerKeys`, the empty queue, the paging bounds, the protocol-parameter pair, paging, the 401 on all four paths |
| `GET /admin/i18n/review/{id}` | 3   | 2         | the sheet's shape and the machine's text, the read-writes-nothing counts, the 404                                                                             |
| `POST /{id}/approve`          | 3   | 4         | the exact two-counter body, the origin rows read back, the second approve, the audit row                                                                      |
| `POST /{id}/reject`           | 3   | 2         | the rows surviving, the repeatability, the audit row's field count and locale                                                                                 |

## Every 🔴 scenario was proved able to fail

Six sabotages, each at an anchor asserted unique, each restored with `git checkout -- <path>` and the
tree verified clean after every one.

| #   | What was broken                                     | What went red                                                         |
| --- | --------------------------------------------------- | --------------------------------------------------------------------- |
| 1   | approve stops clearing the origin rows              | approve S1, approve S2 **and** the inherited both-directions scenario |
| 2   | reject clears them too                              | reject S1 and S2 — the asymmetry collapses                            |
| 3   | the sheet records that it was read (code **added**) | sheet S2                                                              |
| 4   | the queue forgets which machine wrote it            | queue S1                                                              |
| 5   | the sheet stops showing the machine's text          | sheet S1                                                              |
| 6   | the approval is not audited                         | approve S3                                                            |

## Fast check

| Command                               | Result                            |
| ------------------------------------- | --------------------------------- |
| `npm run typecheck`                   | clean, all four tsconfigs         |
| `npx vitest run test/endpoint/admin`  | 74 files, 1630 passed, 65 skipped |
| `npx vitest run test/endpoint/_meta/` | 21 files, 146 passed              |

The file itself: 19 passed, 0 skipped. The area's skips and larger counts are other lanes' merged work,
which this base carries; none of them is this bundle's.

`npm run gen:inventory` was run to validate the front-matter and reverted: the four rows come back
complete (7 · 5 · 7 · 5 scenarios, all ticks) and the generated files are the coordinator's.

No benchmark (rule 7). `approve` carries a `notBenchable` reason — it consumes the rows it acts on, so
every request after the first measures the 400 — and the others omit `perf`.

## Issues filed, scenarios skipped

None and none. The two findings above are about the tests rather than the product: the injected `locale`
parameter is correct behaviour worth knowing, and the fixture gap was in the suite, fixed here.
