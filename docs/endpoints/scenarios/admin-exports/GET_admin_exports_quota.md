---
id: GET /admin/exports/quota
auth: admin
feature: "—"
test: test/endpoint/admin/export-quota.test.ts
dependsOn:
  - POST /admin/exports/
  - POST /admin/auth/login
settings:
  - export_quota_rows
  - export_quota_period_days
i18n: n/a
notes: "The interesting failure is not a leak of rows — it is a quiet substitution: a caller naming somebody else and receiving their own figure back under that id."
---

# GET /admin/exports/quota — scenarios

- **Auth:** admin · **Permission:** none to read one's own figure; `supervision.list` (from
  `supervision:read`) to name anybody else
- **Test:** `test/endpoint/admin/export-quota.test.ts`

## Two powers behind one query parameter

Reading your own figure is not supervision — "show me what I did" costs nothing beyond being an
administrator. Naming a colleague is a power over them and needs `supervision.list`, enforced by the
shared `requireSupervisionToNameAnother` hook rather than by a check of this route's own.

The failure worth guarding is not a refused request. It is a **200 carrying the caller's own number
labelled with the id they asked about** — that reads as a working answer and a manager would act on
it. So the refusal is asserted as a 403, and the permitted read is asserted to be the _other_
operator's figure rather than merely "a number".

## 🔴 The organisation reach still applies underneath the supervision gate

The hook decides whether the caller may name anybody; it deliberately does not decide **whom**. A
supervisor with an own-organisation grant asking about an operator in another company gets zero,
which is the same answer as an id that does not exist — a filter narrows, it never widens.

## 🔴 The three properties an extraction walks around

Each is a different mistake, and each has a cheap wrong version that looks correct:

| Property                       | The wrong version            | Scenario |
| ------------------------------ | ---------------------------- | -------- |
| Cumulative across exports      | the largest single export    | S8       |
| `READY` only                   | every job that was attempted | S9       |
| A rolling window back from now | a calendar month             | S10      |

S10 is asserted **at the boundary** — 29 days in, 31 days out — because a window that is merely
"about a month" passes any test set well inside it. It also checks `since` against the window that
produced it: the field is returned so the number is interpretable, and a `since` that disagreed with
the rows would be a second opinion about the same window.

## 🔴 The ceiling is soft, and that is the owner's ruling

Crossing the threshold alerts operations and writes an audit entry. It does **not** refuse the
export. An export refused at the threshold is an operator blocked from their job at the moment they
most need it, and the person it would actually stop has a hundred exports of ninety-nine rows
available to them. The control here is visibility, not refusal.

This is the assertion a later "improvement" would break, so S11 runs a real export from over the
line, takes it to `READY`, and collects the file. The previous version of this scenario asserted
`exceeded` and stated "nothing was refused" **in a comment** — which is the claim, not the test.

## Scenarios

| #   | Given / When                                                                                             | Then                                                                                                         | Class      |
| --- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | An operator with one completed export of 1,234 rows reads their own figure                               | 200 with the rows, the job count, the threshold, the period and the exporters they ran — no extra permission | happy      |
| S2  | The same operator names their OWN id explicitly                                                          | 200 with the same figure — naming yourself is not supervision                                                | happy      |
| S3  | 🔒 A caller without `supervision.list` names another operator                                            | 403 — never 200 carrying their own number under the other id                                                 | forbidden  |
| S4  | 🔒 A caller holding `supervision.list` names another operator                                            | 200 carrying the OTHER operator's figure, asserted against that operator's rows                              | happy      |
| S5  | 🔒 A supervisor asks about an operator whose exports belong to another organisation                      | Zero — the same answer as an id that does not exist                                                          | ownership  |
| S6  | 🔒 Any successful read                                                                                   | No storage key, no token, no filter values — the response carries counts and exporter keys                   | pii        |
| S7  | An undeclared query parameter                                                                            | 400 — this route declares a querystring, so an unknown key is refused                                        | validation |
| S8  | 🔴 Ten completed exports of 1,100 rows; separately, one of 900                                           | 11,000 rows and `exceeded` true; 900 rows and `exceeded` false                                               | happy      |
| S9  | 🔴 One READY export of 1,000 rows beside CANCELLED, FAILED, QUEUED and RUNNING jobs each carrying 50,000 | 1,000 rows, one job, not exceeded                                                                            | happy      |
| S10 | 🔴 Exports finished 29 and 31 days ago                                                                   | Only the 29-day-old one counts; `since` is within half a day of 30 days back                                 | happy      |
| S11 | 🔴 An operator already over the threshold requests an export                                             | 202; the job reaches READY and the file downloads with a 200                                                 | happy      |
| S13 | Any read, then as many `POST /admin/exports/` as `requestLimit.max`, and one more                        | `requestLimit` is `{max, timeWindow}`; the one past it is 429                                                | happy      |
| S12 | No session; a signed-in customer                                                                         | 401; 403                                                                                                     | unauth     |

**Not applicable.** `notfound` — an unknown `ownerId` is a zero figure, not a 404: answering 404
would confirm which operator ids exist to a caller who already passed the supervision gate, and zero
is the honest reading of "they have exported nothing I may see". `round-trip` — a read; the write it
reports on is `POST /admin/exports/`. `conflict` — no write. `feature-gate` — not behind a flag; the
threshold and period are settings, not a gate. `locale` — the response carries counts and keys.
`list` — a single status object, not a collection. `ratelimit` — not rate-limited.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
