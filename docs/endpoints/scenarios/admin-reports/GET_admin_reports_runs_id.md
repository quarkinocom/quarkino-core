---
id: GET /admin/reports/runs/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/reports.test.ts
dependsOn:
  - GET /admin/reports/{key}
settings: []
i18n: error messages only
notes: "The poll half of the 202 a heavy run returns. The handle id is a hash of the CACHE KEY, so two operators asking the same question join one job — which also means the handle encodes the actor's scope and is not a shareable identifier."
perf:
  notBenchable: "serves from the same cache an inline run reads; a completed run costs a Redis get"
---

# GET /admin/reports/runs/{id} — scenarios

- **Auth:** admin · **Permission:** the report's own, re-checked on the poll
- **Depends on:** `GET /admin/reports/{key}`
- **Test:** `test/endpoint/admin/reports.test.ts`

## What a handle is

`handleIdFor(cacheKey)` is a truncated SHA-1 of the cache key, and the cache key already contains
the report key, the filters, the granularity, the window, the timezone, the calendar, the
organisation, the scope and the personal-column flag. Two operators asking the identical question
therefore produce the identical handle and join one job — which is the point (T43.1d AC2).

The consequence worth testing is the other side of it: **a handle is derived from an actor's
scope**, so it is not a token one operator can hand another to see a report they may not run. The
poll re-checks the permission rather than trusting the handle.

## Scenarios

| #   | Class  | Scenario                                                          | Expect                                                                                                                         |
| --- | ------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 200    | poll a run that has finished                                      | the completed result, served from the cache                                                                                    |
| 2   | 200    | poll a run still queued                                           | a status, not a result, and no error                                                                                           |
| 3   | 404    | an id that was never a handle                                     | 404                                                                                                                            |
| 4   | 🔴     | a REAL handle, polled by its owner and then by a stranger         | 200 for the owner; refused for the stranger — the handle is not an authorisation                                               |
| 5   | 401    | no cookie                                                         | 401                                                                                                                            |
| 6   | 200 🔴 | two identical heavy requests                                      | one handle, one run record — not two                                                                                           |
| 7   | 200 🔴 | a ready handle whose cached answer has expired                    | `queued`, with a new job queued; once it lands, `ready` with the fresh result (**F-255**)                                      |
| L1  | 200    | a ready handle read in another language than the run was asked in | the result's label, columns and series in the reader's language, resolved from the same cache as `GET /admin/reports/{key}` L1 |

## A ready handle outlives its answer — F-255

The run record lives longer than the cached answer it points at. Once the answer expired, this poll
said `queued` with nothing queued, and a fresh request was handed the old `ready` record; and a new
`add` under the handle's own job id was a no-op, because the queue keeps a finished job for a day.
Now a ready handle with no answer is queued again, here and on `GET /admin/reports/{key}`, and each
claim names its own job. Scenario 7 is in `test/integration/report-jobs.test.ts` ("F-255"), which
deletes the cached answer the way its TTL would and runs both jobs.

## 🔴 On scenario 4, and the handle it took to make it real

This is the scenario that distinguishes a handle from a bearer token. If the poll served whatever
the handle names, an operator who may read the stock report could be handed a customer report's
handle and read what they may not.

The first draft used a **made-up** id. It passed, and it proved nothing: a made-up id 404s for
everybody, which is scenario 3 wearing a different name. Only one report in the system queues at all
— `people.cohort_retention`, `heavyAboveDays: 400` — so the scenario now runs that report over a
window wide enough to earn a 202, takes the handle out of the response, polls it once as its owner
(200) and once as a `stocktake:manage` actor (refused).

**Which guard answers is not the one the code's comment suggests.** `getReportRun` re-prepares the
run and compares the caller's own cache key against the handle's:

```ts
// A handle guessed by somebody whose scope differs resolves to a different
// key and is refused.
if (prepared.cacheKey !== record.cacheKey) throw new NotFoundError(…)
```

Deleting that comparison leaves the scenario green. The refusal comes earlier, from the permission
check inside `prepareRun`, which fires before a cache key is built for an actor who may not run the
report at all. The comparison is still doing work — it covers the case this scenario cannot reach,
where the caller _may_ run the report but under a different organisation or personal-column scope —
and no capability-only difference between two actors can exercise it. Recorded so the next reader
does not mistake a green scenario 4 for evidence that the comparison holds.
