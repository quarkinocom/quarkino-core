---
id: GET /admin/report-schedules/{id}/runs
auth: admin
feature: "—"
test: test/endpoint/admin/report-schedules.test.ts
dependsOn:
  - POST /admin/report-schedules/
settings: []
i18n: n/a
notes: "A firing that went nowhere is a ROW with its reason, not a gap in a sequence — and the history is the last 50 firings, so `total` means 'of those 50'."
---

# GET /admin/report-schedules/{id}/runs — scenarios

- **Auth:** admin (no route permission — gated per report, one layer in)
- **Test:** `test/endpoint/admin/report-schedules.test.ts`

## What this endpoint is for

"Why did nobody get the Monday report?" is the question, and it is asked on Thursday. The answer has to
be a row: a firing that reached nobody records its reason, its `delivered` and `refused` counts and its
timestamps, rather than leaving a gap in a sequence that a reader has to notice is missing. A schedule
that failed is not a schedule that stopped, and the two look identical unless the failure is written
down.

Newest first, by `dueAt`.

## The history is bounded at fifty firings, and `total` says fifty

`listScheduleRuns` fetches at most `RUN_HISTORY_LIMIT` (50) rows and the controller pages **within**
that fetch, so `total` is the size of the capped fetch rather than the number of runs that exist. With a
daily cadence — the finest this surface offers, since the cadences are DAILY, WEEKLY and MONTHLY — fifty
firings is at least fifty days, which covers the question the endpoint exists to answer.

It is worth stating plainly because `total` means something narrower here than in every other paginated
list, where it is the real count across all pages. The cap itself is deliberate and already declared:
`_meta/list-filter-contract.test.ts` exempts this endpoint from sortable columns on the grounds that it
is "already bounded to the most recent runs". The scenario below pins the behaviour so the next reader
learns it from a test rather than from a surprise, and the envelope's own arithmetic stays consistent
within those fifty.

## Scenarios

| #   | Given / When                                                      | Then                                                                                                               | Class      |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | Three firings — delivered, refused-nobody, failed                 | 200 newest first, each with its `status`, its `reason`, and its `delivered`/`refused` counts                       | happy      |
| S2  | `?page=2&pageSize=1` over those three                             | 200 with the second alone, `total: 3`                                                                              | list       |
| S3  | A schedule that has never fired                                   | 200 with `runs: []` and `total: 0` — not a 404                                                                     | list       |
| S4  | Sixty firings                                                     | 200 whose `total` is **50**, the fetch's cap rather than the number that exist, and the oldest ten are unreachable | edge       |
| S5  | `?pageSize=101`; `?page=0`; `?status=FAILED`                      | 400 `REQUEST_VALIDATION` each — this sub-resource takes paging only, by declaration                                | validation |
| S6  | A schedule for a report the caller may not run                    | 404, not 403 — the same answer the schedule itself gives                                                           | forbidden  |
| S7  | A schedule in another organisation, and an id that does not exist | 404 both, the same envelope, asserted separately from S6                                                           | ownership  |
| S8  | A dangling schedule's runs, by its creator                        | 404 — reading the runs is not one of the three row-only operations (#737)                                          | edge       |
| S9  | No cookie; a garbage token; a signed-in customer                  | 401, 401, 403                                                                                                      | unauth     |

**Not applicable.** `round-trip` for a write, `conflict` — a read. `pii` — a run row carries counts and
a reason, no addresses and no figures. `locale`, `feature-gate`, `ratelimit` — none declared.
