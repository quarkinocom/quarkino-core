# Admin benchmarks, and the two blind spots T30.43 found

## Summary

Three issues, in the order they unblock each other. **#762** teaches the perf harness to mint an
admin session, which is what made 540 admin endpoints unmeasurable — and, on the way, wires up a
guard that had shipped years earlier and never once fired. **#763** makes a slot's capacity cut say
what it just did. **#764** gives an operator the calendar the admin surface never had: what is
booked, not only what is configured.

The through-line is the one T30.43 surfaced: **the admin surface showed configuration and never
consumption**, and the harness could not measure the half of the API where that matters.

## Scope

Three issues, nine commits. The `Closes` list is in **Refs** and nowhere else: GitLab executes only
the first four references in a description (#699), and repeating them here would spend that reach on
duplicates.

## Key changes

| area                                                  | before → after                                                                         |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `scripts/perf/bench.ts`                               | `--as-admin <email>` + `--as-role`, and it refuses to write an untrustworthy record    |
| `scripts/perf/budget.ts`                              | `successRateOf` — the number `isTrustworthy` has always read and nothing ever computed |
| `PATCH /admin/shipping/slots/{slotId}`                | 200 now carries `overSubscribed` when the cut caused it                                |
| `GET /admin/shipping/methods/{methodId}/availability` | **new** — every bookable date, every slot, capacity vs bookings                        |
| `src/services/shipping/windows.ts`                    | `todayInTimezone`, exported and unit-tested                                            |
| perf records                                          | 8 → 13 benchmarked endpoints; six of this bundle's seven measured                      |

## 🔴 The guard that shipped and never fired (#762)

`isTrustworthy` and `MIN_SUCCESS_RATE` were in `budget.ts` from the start. Nothing ever computed
`successRate`, so it was permanently `undefined`, and the check that exists to catch _"you
benchmarked the error path"_ returned `true` for the whole life of the harness.

It surfaced with the feature it exists for. An admin session that fails to resolve does not error —
it answers **403 in microseconds** and reports a magnificent p95 for an endpoint nobody reached. Now:

```
$ npm run perf:bench -- --id "GET /admin/shipping/methods/{methodId}/window" … # no --as-admin
Error: only 0.0% of responses were 2xx (floor 99%) — this run measured the error path, not
GET /admin/shipping/methods/{methodId}/window.
```

Every record written by this branch carries `successRate: 1`.

## What the numbers say

| endpoint                 | p95       | vs tier 4 (good ≤ 100 ms, great ≤ 50 ms)     |
| ------------------------ | --------- | -------------------------------------------- |
| `GET …/window`           | 14 ms     | pass (great)                                 |
| `GET …/slots`            | 22 ms     | pass (great)                                 |
| `PATCH …/slots/{slotId}` | 22 ms     | pass (great)                                 |
| `PUT …/window`           | 28 ms     | pass (great)                                 |
| `GET …/availability`     | **52 ms** | pass — the only one outside the _great_ band |

The availability read is the widest response here — a 30-day window with 12 slots is 360 rows and a
group-by — and it passes. It is **not** optimised: the budget exists to say when something misses.

Three endpoints stay `notBenchable`, now for accurate reasons rather than the old one: `POST` creates
a row per request, `DELETE …/window` is idempotent so every request after the first measures the
no-op, and `DELETE …/slots/{slotId}` removes its own subject.

## #763 — reported, not refused

`assertSlotValid` checked `capacity >= 1` and never looked at bookings. Cutting a slot from 3 to 1
with two seats booked answered a plain 200. It never overbooked — the seat count is derived from
rows — but the date was left **over-subscribed** and nothing said so.

Refusing was option 1 and is worse: an operator reducing capacity because a courier called in sick
still needs to, and the workaround for a refusal is to delete and recreate the slot, which cascades
every booking away. So the reply carries the consequence instead:

```json
{ "slot": {}, "overSubscribed": [{ "date": "2099-12-01", "booked": 2, "capacity": 1 }] }
```

**Absent, not empty**, when the change caused none — so a panel can treat its presence as the
warning. **Only dates from today forward**, read in the _method's_ timezone: at 01:00 in Rome it is
still yesterday in UTC, and that day's over-subscription is still today's problem.

## #764 — the calendar

Usage is per **date**; the slot list is per **slot**. It was never going to be one more column.

`remaining` is `capacity - booked` and is **not clamped** — a negative is an over-subscribed date,
which is the state this exists to surface. `windowConfigured: false` distinguishes "no delivery
calendar" from "a calendar closed every day", because those need two different actions. Disabled
slots are included, unlike the storefront's `resolveMethodWindow`: the band an operator switched off
is the one they go looking for when nothing is bookable.

There is deliberately **no `from`/`to`** — the range is the method's own window, so the bound is the
configuration rather than a number somebody could pass 3650 to.

## Testing & verification

Gate **10 of 10**. Suite 878 → **879** files, 9,114 → **9,131** tests.

Eight sabotages, each proved to have applied before its result was read. Seven were caught:

| broken                                | failed                               |
| ------------------------------------- | ------------------------------------ |
| `overSubscribedAfter` returns nothing | S2 — the reduction reported nothing  |
| the report reads from the epoch       | S2c — a past date came back          |
| `todayInTimezone` reads UTC           | the zone case in `windows.test.ts`   |
| `remaining` clamped at zero           | S3 — the over-subscribed date read 0 |
| `windowConfigured` always true        | S4 — no calendar became an empty one |
| `enabledOnly: true` on the calendar   | S5 — the paused band vanished        |
| `successRateOf` returns 1             | two budget cases                     |

One sabotage **passed, and is recorded as such**: skipping the over-subscription query when capacity
did not come down changes no response, because bookings can never exceed the capacity in force when
they were made. It is an optimisation, not a correctness gate, and the comment now says so instead of
implying a guard that is not there.

## Behaviour / compatibility

Additive. `spec:diff`: `api-path-added` and `response-property-added`, **no breaking changes**, so no
`breaking-change` label and no row owed in `docs/api-versioning.md`.

## Migrations & ops

None.

## Security 🔒

The new endpoint is gated on `shipping.view` like its siblings, with `unauth` and `forbidden`
asserted. `--as-admin` mints a session **only against the database the bench is pointed at** — it is
a harness affordance, not a runtime one, and nothing it does is reachable from the app.

## Reviewer guide

Start at `scripts/perf/budget.ts` — `successRateOf` and the comment above it are the smallest change
here and the one with the longest history. Then `getShippingAvailability` in
`shipping-admin.service.ts`, whose doc comment carries both deliberate omissions.

## Refs

Closes #762. Closes #763. Closes #764.

Found by #612 (T30.43). Related: #119, whose shape the booking guard does not repeat.

## Checklist

- [x] Green gate: 10 of 10
- [x] Every new behaviour has a scenario, a test and a proved sabotage
- [x] Docs: scenario documents, inventory, bench manifest, API collection, OpenAPI
- [x] No AI trace
