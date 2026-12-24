---
id: GET /admin/support-visits/
auth: admin
feature: "—"
test: test/endpoint/admin/support-visits.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "One row per visit, and every row carries the recording note — a reviewer scanning counts may never open one."
---

# GET /admin/support-visits/ — scenarios

- **Auth:** admin · **Permission:** `audit.list` (expanded from the `audit:read` capability)
- **Test:** `test/endpoint/admin/support-visits.test.ts`

## Whose entries

The visits listed and counted are those started in the acting organisation, by the audit log's rule: the
root organisation, and `audit.list` held across organisations, read every one. The volume orders take
their own path through the counters and narrow alike. Proved in
`test/endpoint/admin/dashboard-activity-reach.test.ts`.

## There is no visits table, and that is the design

A visit **is** its audit rows, grouped by an id minted with the impersonation token. The rows have
been written since M34; what did not exist was the question being askable about **one visit** rather
than about an operator. So this list is driven by the `impersonation.start` rows — one per visit by
construction — and everything else is hydrated from them.

The boundary had to be a real id. `impersonatorId` plus a timestamp separates two visits an hour
apart and cannot separate two five minutes apart, and the five-minute case is exactly the one a
reviewer looks closely at.

## 🔴 The sentence that has to travel with the zero

`actionCount: 0` means **no action was recorded**. It does not mean nothing happened: no read path
writes an audit row, so an operator can enter an account, read every order and every document in it,
and leave a visit that looks empty here.

That is carried in the payload — a required `recording` object saying what is and is not recorded —
rather than left to the reader, and it is on **every row of the list**, not only on the detail. A
reviewer scanning a page of visits reads the counts and may never open one, so the disclaimer has to
be beside the number. Setting `reads: true` in the service reddens this list's S1 and the detail's S2
together.

`volume` is the other half of the same idea and the opposite polarity: it is **null**, not zero, when
no counters exist. A visit that read nothing and a visit whose read-recording failed are the same
shape here, and a zero would assert the first.

## 🔴 The volume sort — #951, closed in W7.23

`?sort=-recordsRead` is answered by inverting the query: the counters decide the order and the visits
are hydrated onto it. That is right, and the alternative — sorting the page in memory — would return
whichever heavy visits happened to be recent.

The inverted branch used to be taken **before** the contract resolved, and received only the column,
the direction and the page. `operatorId`, `subjectId`, the date range and `dateCalendar` were
silently dropped, and `total` counted every counter row in the instance: a reviewer narrowing to one
operator got the whole instance back, ordered correctly, with a plausible total.

It also omitted every visit with **no counter row** — the set where recording FAILED, rendered here
as `volume: null` — from both the page and the total. "Show me the heaviest visits" is how somebody
goes looking for a visit that looks wrong, and it was the one query that could not see them.

The contract now resolves first and the branch takes the `where` with it. Visits with no counters
sort **last in both directions**, deliberately: an unknown volume is not an extreme of volume, and
the database's own null ordering would put them first descending and last ascending.

S11 asserts the ordering is the counters' and not the page's. S12 is a MATRIX — every filter the
contract declares against every sort it declares, the sorts read from the contract itself — because
the defect was one branch dropping the whole `where`, and a single pair would have gone green the day
somebody fixed that pair. S12b asserts the visits with no counters.

| #    | Given / When                                                       | Then                                                                                                | Class        |
| ---- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ------------ |
| S1   | two visits, one ended with two acts, one running with none         | 200; newest first; the counts; page meta; **every** row carries the recording note                  | happy · list |
| S2   | an instance with no visits                                         | 200 `{ visits: [], total: 0, page: 1, pageSize: 20 }`                                               | list         |
| S3   | `?operatorId=`, then `?subjectId=`                                 | each narrows to the one visit, and `total` follows                                                  | list         |
| S4   | three visits, two pages of two                                     | 2 then 1; `total` 3 on both                                                                         | list         |
| S5   | `?page=0` · `?pageSize=101` · `?sort=nonsense` · `?outcome=BROKEN` | 400 each; the bad sort names the sorts it accepts; the unknown key is refused, not ignored          | validation   |
| S6   | a visit with no stop row                                           | `live: true` and `endedAt: null` — not omitted, not reported as ended                               | happy        |
| S7   | one visit with counters and one without                            | `volume` is the counters for the first and **null** for the second, with `distinctModels` collapsed | happy        |
| S8   | an admin holding `supervision:read`; an admin without `audit:read` | 403 both — the audit grant is the only door                                                         | forbidden    |
| S9   | no cookie · a garbage token · a customer's session                 | 401, 401, **403**                                                                                   | unauth       |
| S10  | a visit and an unrelated third account                             | the ten declared fields exactly; the third person's id and email appear nowhere                     | pii          |
| S11  | two visits, the heavier one older, `?sort=-recordsRead`            | the heavy one first — the ordering is the counters', not a re-sorted page                           | list         |
| S12  | 🔴 every declared filter × every declared sort                     | only the wanted visit, `total` 1, in all of them — a matrix, not a pair (#951)                      | list         |
| S12b | a visit with counters and one without, both directions             | both present, `total` 2, the unrecorded one **last either way** with `volume: null` (#951)          | list         |

**Not applicable.** `round-trip` (a read), `conflict`, `notfound` (no identifier in the route),
`feature-gate`, `locale` (actions and ids, no prose beyond the fixed recording note),
`ratelimit` (a paginated read behind the audit grant).

## 🔒 Why the audit grant and not `supervision:read`

What comes back **is** audit rows, nothing else. A second permission that opened them would be a
second door into the audit log, and the weaker of the two would be the one that mattered.
`supervision:read` is the right grant for "show me everything this operator did across resources"; it
is not a grant to read the audit table through a differently-shaped window. S8 asserts the refusal
with a minted role holding exactly `supervision:read`, because asserting that a string is absent from
a catalogue proves nothing about a gate.

## Audit — what already covered this

`test/integration/support-visit-review.test.ts` drives the real impersonation route and proves the
list is one row per visit newest first, that it narrows by operator and subject, and that the
recording note is on every row. Referenced, not rewritten. What the scenarios above add is the
envelope and the page meta, the paging bounds and the closed querystring, the null volume, the
`supervision:read` refusal by name, the three-way 401/403 split, and the key set.
