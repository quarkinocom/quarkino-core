---
id: GET /admin/report-schedules/
auth: admin
feature: "—"
test: test/endpoint/admin/report-schedules.test.ts
dependsOn:
  - POST /admin/report-schedules/
settings: []
i18n: n/a
notes: "An operator who may run no reports gets 200 and an empty list — the list hides what it may not show, where the item read 404s and the write 403s."
---

# GET /admin/report-schedules/ — scenarios

- **Auth:** admin (no route permission — filtered per report, one layer in)
- **Test:** `test/endpoint/admin/report-schedules.test.ts`

## The list is filtered before it is paged, and that is visible in `total`

`listSchedulesFor` returns the organisation's schedules whose report this caller may run; the
controller pages **after** that filter, so `total` is the number this caller may see rather than the
number that exist. A total that counted the rest would leak how many standing disclosures there are,
which is the shape of fact this surface is careful about everywhere else.

The consequence worth asserting: an operator holding the grant for one report and not another sees
exactly their own half of a mixed list, with a `total` that matches what they got.

## Silence, not refusal

An operator who may run no reports at all gets **200 with an empty list**, not a 403. That is the
deliberate half of the pair the POST document tabulates: a list refuses by showing nothing, a write
refuses by saying no, and the item read refuses by claiming not to exist. Asserting the 200 is what
stops a future "tidy up" from turning it into a 403 that would tell a caller schedules exist.

## A dangling schedule stays visible to its creator (#737)

A report leaves the registry for ordinary reasons — renamed, retired, behind a feature flag, or absent
for the minutes a deployment takes — and its schedules outlive it. Those rows appear in **their
creator's** list and nobody else's, because that is where somebody would go to switch one off, and with
the strict gate everywhere there was no way to remove them from the panel at all. The scenario below
pins both halves: the creator sees it, a fully capable colleague does not.

## Scenarios

| #   | Given / When                                                                            | Then                                                                                                                                 | Class      |
| --- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | Two schedules for a report the caller may run                                           | 200 with both, `total: 2`, `page: 1`, `pageSize: 20`, each carrying its creator as an actor object and its `organization {id, name}` | happy      |
| S2  | `?page=2&pageSize=1` over those two                                                     | 200 with the second alone and `total: 2`                                                                                             | list       |
| S3  | One schedule for a report the caller may run, one for a report they may not             | 200 with only the first, and `total: 1` — the filter is applied before the paging, so the count is theirs                            | ownership  |
| S4  | An operator who may run no reports at all                                               | 200 with `schedules: []` and `total: 0` — silence, not a 403                                                                         | forbidden  |
| S5  | No schedules at all                                                                     | 200 with an empty list and the documented page defaults                                                                              | list       |
| S6  | `?pageSize=101`; `?page=0`; `?sort=name`                                                | 400 `REQUEST_VALIDATION` each — refused, not clamped                                                                                 | validation |
| S7  | `?locale=fa`                                                                            | 200 — injected into every querystring by the validator, so never an unknown key                                                      | validation |
| S8  | A schedule whose report has left the registry, read by its creator and by a super-admin | The creator sees it; the colleague does not — #737's fallback is the creator, not the organisation                                   | ownership  |
| S9  | No cookie; a garbage token; a signed-in customer                                        | 401, 401, 403                                                                                                                        | unauth     |
| S10 | The list after a SENT firing                                                            | each schedule carries the same `lastRun` object, `errorKey` null (#134)                                                              |

**Not applicable.** `round-trip`, `conflict`, `notfound` — a read with no id in the path; an empty page
is S5. `pii` — recipients' addresses are carried deliberately; see the POST document. `locale`,
`feature-gate`, `ratelimit` — none declared.
