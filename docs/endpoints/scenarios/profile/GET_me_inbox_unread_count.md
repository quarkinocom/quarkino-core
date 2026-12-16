---
id: GET /me/inbox/unread-count
auth: user
feature: "—"
test: test/endpoint/account/inbox.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "The most-polled endpoint in the product. AC 2 asserts the INDEX via EXPLAIN, never a stopwatch."
---

# GET /me/inbox/unread-count — scenarios

- **Tier:** 2 · **Auth:** user
- **Depends on:** a session
- **Test:** `test/endpoint/account/inbox.test.ts`

## Why one integer gets its own route

A bell icon asks for this on **every page**, which makes it the most-polled endpoint the product
will have. It is a separate route serving a single integer from the existing
`(user_id, read_at, created_at)` index, rather than a page of rows counted client-side — the route
file states the reasoning and this document is where it is checked.

## 🔴 The index claim is settled by the planner, not by a stopwatch

Issue AC 2 asks that the count be served by that index and that it be **asserted against the query
plan**. That distinction is the whole point:

- A **timing** assertion passes on a fast machine with a sequential scan still in it, and fails on a
  busy one with nothing wrong.
- A **boot guard** proves the index exists, which is necessary and is not the claim: an index can
  exist and never be chosen for this predicate.

So the test runs `EXPLAIN` after `ANALYZE`, the same method as
`test/performance/filter-index-plans.test.ts`. Two properties of the fixture are load-bearing, and
the first one was got wrong on the first attempt:

- 🔴 **Selectivity, not just size.** A first version put all 4,000 rows under one account, and the
  planner chose a sequential scan — **correctly**, because the predicate then matched two thirds of
  the table. Real inboxes are the opposite: one person's unread rows are a sliver of everybody's. The
  fixture is now 4,000 rows across 200 accounts.
- **Enough rows to have a choice at all.** Below a few thousand Postgres treats the whole table as
  free and scans it whatever indexes exist, so a smaller fixture would assert the planner's
  small-table shortcut and keep passing after the index was dropped.

**What it proves, precisely.** That the index is the plan Postgres chooses for
`user_id = ? AND read_at IS NULL` — the predicate `countUnreadNotifications` issues
(`prisma.userNotification.count({ where: { userId, readAt: null } })`). It does not prove the ORM
emits that exact SQL; it proves the index behind it is real, reachable and preferred. Verified
non-vacuous by pointing the same `EXPLAIN` at a predicate no index can serve, which produced the
`Seq Scan` the assertion is looking for.

## The separate endpoint, measured

Against 800 notifications with 267 unread, on `quarkino_core_perf`:

| Endpoint                     | p50   | p95   | rps |
| ---------------------------- | ----- | ----- | --- |
| `GET /me/inbox/unread-count` | 19 ms | 35 ms | 481 |
| `GET /me/inbox?pageSize=20`  | 30 ms | 60 ms | 307 |

So the bell icon's own endpoint is worth having: it is roughly half the cost of the list that also
carries the number, and it is the most-polled thing the product will have.

🔴 **The first pair of runs said the opposite** — 60 ms for the count against 46 ms for the list —
and repeating them inverted it. Run-to-run spread at this tier is around ±15 ms, so a single
`perf:bench` invocation is not a measurement. Both numbers above are the last of three consistent
runs.

| #   | Given / When                                             | Then                                                                    | Class     |
| --- | -------------------------------------------------------- | ----------------------------------------------------------------------- | --------- |
| S1  | four unread and two read                                 | 200 `{ unread: 4 }` — the read rows are not counted                     | happy     |
| S2  | an account with nothing                                  | 200 `{ unread: 0 }` — a zero, never an empty body or a 404              | happy     |
| S3  | 🔴 user B asks while user A has unread rows              | B's own count, unaffected by A's — two real actors                      | ownership |
| S4  | 🔴 `EXPLAIN` over the count's predicate, after `ANALYZE` | an index scan on `(user_id, read_at, created_at)`, **never** `Seq Scan` | happy     |
| S5  | no cookie, then a garbage token                          | 401 both times                                                          | unauth    |

**Not applicable:** `validation` (no body, no query), `round-trip`, `forbidden`, `conflict`,
`notfound`, `list`, `locale`, `feature-gate`, `pii`, `ratelimit` (app default — and if this endpoint
is ever given a tighter one, it is the bell icon that will hit it first).
