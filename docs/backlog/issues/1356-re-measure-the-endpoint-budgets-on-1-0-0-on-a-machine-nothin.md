# Re-measure the endpoint budgets on 1.0.0, on a machine nothing else is using

> Carried over from the previous tracker: issue 1356, opened 2026-10-10. Labels: area::testing-perf, effort::S, priority::low, type::task.

M75 T75.3 asks for the performance budgets to be re-measured on the release candidate (AC3). Three attempts on 2026-10-10 produced no valid measurement, and none was recorded:

1. The perf database had been recreated after the final squash and seeded minutes before: 85 of its 223 tables had no statistics. Ten endpoints read 5 to 6 times their record (`GET /me/orders/{id}/invoice` 20 → 124 ms). After `ANALYZE`, seven of the ten were back inside their tier (34 ms for that one).
2. The full run after `ANALYZE` shared the machine with another test run (load average 11 to 13 on the whole run), and the perf server died halfway when `/tmp` filled: its own request log had reached 1.6 GB.
3. The machine did not go quiet afterwards.

The records in `docs/endpoints/perf/` are therefore still those of 2026-09-22 (all inside their tier, `OVER_BUDGET` empty).

## To do

- Run the procedure of `docs/performance-budget.md` ("Running it") against 1.0.0, on a machine with nothing else running.
- `ANALYZE` the perf database after the seed and before the batch. Add that line to the procedure.
- Start the perf server with its request log discarded (`LOG_LEVEL` or `> /dev/null`): one line per benchmarked request fills a small `/tmp`.
- Four manifest entries could not resolve their subject on a database installed with `data:install --profile dev` (`/content/{typeKey}/{slug}/specs`, `…/specs/compare`, `…/case-form`, `/profiles/{handle}`): the procedure's step 1 names `prisma:seed`, which no longer exists as the way to fill a database. Bring the procedure and the perf seed in line with the installer.
- Three endpoints stayed over their good after `ANALYZE`, under load, and are the ones to look at first: `GET /catalog/brands/{slug}`, `GET /catalog/collections/{slug}`, `GET /me/saved-searches/{id}/run`.

## Acceptance

- Every benchable endpoint has a record dated after 1.0.0, measured on a quiet machine; any record over its good names its owner in `OVER_BUDGET`.
- The procedure says `ANALYZE`, and how the database is filled today.
