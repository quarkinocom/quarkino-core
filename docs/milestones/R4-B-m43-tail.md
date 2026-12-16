# Round 4, lane B — M43's three deferred tasks, all now unblocked

> **M43 shipped in round 1 with three tasks deliberately deferred, each on something that did not
> exist yet. All three of those things now exist, and two of them landed in round 3.** This lane
> finishes the milestone. It is small — the seams were built with these tasks in mind.

The breakdown is `docs/milestones/M43-reporting-analytics-engine.md`. Read the **`## Decisions
taken`** section first; nothing here reopens it.

## The three, and what unblocked each

| issue    | task                        | was waiting on       | status                                |
| -------- | --------------------------- | -------------------- | ------------------------------------- |
| **#397** | T43.3d — export integration | an export engine     | **M42's export half, merged round 3** |
| **#396** | T43.3c — scheduled delivery | T43.3d + a scheduler | **#397 + M41's T41.5a**               |
| **#391** | T43.2e — returns and claims | claims not existing  | **M40, merged round 2**               |

Parents **#90** (T43.2) and **#91** (T43.3) are `status::blocked` and close with this lane.

## Order

**#397 first.** Its seam is already built and this is the part worth knowing: M43 landed the
anti-precedent assertion it depends on — a report **declares** its columns and ONE renderer drives
them. `taxReportToCsv` and `salesReportToCsv` were deleted and no report-specific CSV writer remains
anywhere. So this task **swaps the renderer for M42's export engine and moves no declaration.**

**#396 second**, because it needs #397's attachment. Its own note is explicit that building a second
scheduler inside M43 is what the breakdown forbids — reuse M41's `T41.5a` reminder mechanism. One
control it needs is already live in the heavy-run worker: **re-resolving the creator's grants at RUN
time rather than snapshotting them**, so a report scheduled by someone who has since lost the
capability does not keep delivering.

**#391 independently** — it does not depend on the other two. The report definition slots into the
registry M43 built; nothing else has to move. M40's claims are the data.

## What to watch

⚠️ **This lane overlaps M42's import half, which is running now.** Both touch the export engine —
`src/services/export/`, `TransferJob`, the exporter definitions. Rebase early and often, and expect
`bundle-map.ts`, `personal-data.ts`, `retention/policy.ts` and `scoped-tables.ts` if you add a model.

**Do not approximate #391.** The deferral note is explicit: _"deriving a return rate from order
history would produce a number somebody would act on, and the breakdown is explicit that an
approximated report is worse than a missing one."_ If M40's claim data cannot answer a column
honestly, the column does not ship.

**A report is an export now, not a CSV writer.** If you find yourself writing a renderer, stop — that
is the precedent M43 deleted, and re-adding it is the one regression this lane could cause.

## Definition of done

- [ ] #391, #396, #397 delivered; #90 and #91 close.
- [ ] No report-specific renderer exists anywhere — asserted, since that is the property M43 bought.
- [ ] Scheduled delivery reuses M41's mechanism; no second scheduler.
- [ ] Grants re-resolved at run time, not snapshotted — asserted with a creator who has lost the
      capability since scheduling.
- [ ] Green gate, all six commands unpiped with their exit codes read, plus the full suite.
