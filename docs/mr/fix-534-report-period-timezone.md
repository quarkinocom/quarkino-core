## Summary

The tax and sales reports bucketed every row with `getUTCFullYear()` / `getUTCMonth()`, and parsed
the window at `T00:00:00Z`. The shop's own timezone was never consulted, so for a shop operating
anywhere other than UTC **every month, quarter and year boundary lost or gained its final hours.**

`/admin/reports/tax` is the VAT report. A boundary that moves by a few hours moves revenue between
filing periods — silently, because the figures look plausible and nothing fails.

## Reproduced first, through the endpoint

An order paid at `2026-02-28T23:30Z` is **1 March** in Rome:

```
× an order at 23:30Z on the last of February belongs to March in Rome — the bug
  AssertionError: expected [ '2026-02' ] to deeply equal [ '2026-03' ]
```

## The window is bounded in the same zone, and that half is not optional

Had the range still started at `T00:00:00Z` while the buckets were Rome days, the first hour of the
requested range would be missing from its own report. **A boundary that disagrees with itself is
worse than one merely in the wrong zone.** Asserted directly: two orders either side of the Rome
March window, one in and one out, both of which flip if the window is bounded in UTC.

## Why the calendar had to come with it

The usual advice — store UTC, format at the edge — is about rendering an **instant**. A report does
not render an instant: it **groups** by period, and grouping is calendar arithmetic that happens
while the rows still exist. Once the response says `{period: "2026-03", netMinor: …}` a client can
relabel that period but it cannot re-sum it. Farvardin 1 falls around 21 March, so a Persian month
straddles two Gregorian months and the totals **genuinely differ** — they are not the same numbers
with different labels. The test says so directly: the same two orders are one Gregorian group of two,
and two Persian groups of one.

Both belong in one key, which is why they are one change rather than two.

Node 24 ships full ICU, so this costs no dependency and the DST rules are the platform's rather than
ours. `src/services/reports/period.ts` carries that reasoning next to the code, because it is the
kind of thing that gets "simplified" into a formatting concern later.

## Settings, scoped honestly

`reports_timezone` and `reports_calendar` — **not** `site_timezone`. A setting called "site timezone"
would promise that the whole instance honours it, and today only the reports do: exactly the
declared-but-unenforced shape behind several defects fixed this week. When another surface needs a
zone it can be promoted, with its enforcement.

`reports_timezone` defaults to `UTC`, so an **unconfigured instance is unchanged** rather than having
its figures shift by surprise. An unset or mistyped zone falls back rather than failing — a report an
operator cannot run is worse than one in the documented default zone — and the response echoes the
`timeZone` and `calendar` actually used, so a reader can tell what they are holding. `?calendar=`
overrides the instance default per request; an unknown value is a 400 from the schema, not a silent
fallback.

## Two acceptance criteria could not be met as written

AC5 (both fields in the report **cache key**) and AC7 (invalidate **cached rows**) assume a cache.
There isn't one: both endpoints send `Cache-Control: no-store` and read the database on every call.

Rather than build a cache key for a cache that does not exist, the requirement is recorded in **M43
T43.1c**, where the cache is actually built — including _why_ it could not be done here, so the next
reader does not think it was forgotten. Both fields are already on the response, so the key is
derivable from what a caller can already see.

The same edit closes two of the four sub-decisions in **T43.0a**, the owner gate this bug was
blocking: the calendar is Gregorian **and** Persian, per instance with a per-request override; the
period boundary follows the shop's timezone.

## Left out on purpose

The admin dashboard (`src/services/dashboard/range.ts`) still buckets in UTC. Different surface,
different milestone, four widget suites to update — and the deliberate, documented UTC choice there
is _superseded_ by this change rather than violated. Filed as **#536** rather than widened into a VAT
fix. It matters because two surfaces showing the same business different days is worse than either
being wrong consistently.

## Verification

- Reproduction test written first, seen red, now green.
- Unit coverage at the boundaries, where it counts — a midnight straddle, **two real DST
  transitions** (Rome's 23-hour day on 2026-03-29 and 25-hour day on 2026-10-25, each asserted to the
  millisecond either side), and the **Jalali year boundary** at Nowruz 1405.
- The Persian calendar emits an `era` part (`AP`); the fields are read by name, and a test says so —
  a positional read of `formatToParts` would have mistaken it for a field.
- The CSV reconciles against `totals` to the minor unit under a zone **and** a calendar, and carries
  the Persian periods.
- The seed writes both settings, the SELECT with its `options` intact — verified against the live dev
  database, the check #528 left behind.
- `npm run lint` · `npm run typecheck` · `npm run format:check` · `gen:inventory:check` ·
  `gen:bundles:check` — clean
- **355 test files / 2622 tests passing** (from 353 / 2598)
