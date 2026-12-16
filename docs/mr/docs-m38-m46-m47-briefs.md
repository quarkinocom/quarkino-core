## Summary

Three milestone breakdowns — M38, M46 and M47 — each ended with 6–8 open questions and an owner
gate. A parallel session that meets an unanswered question either stalls or guesses, and guessing is
how a codebase acquires its second way of doing something. This branch answers every one of them,
records why, and folds each answer into the task it affects as a numbered acceptance criterion.

M36 and M37 are the evidence this works: both were briefed the same way, both ran unattended to a
merge request, and neither session had to stop for a product decision.

## Scope

- `M38-inventory-depth-variants.md` — 4 decisions (D38.1–D38.4)
- `M46-page-composition-layout.md` — 4 decisions (D46.1–D46.4)
- `M47-links-redirects-abuse-control.md` — 4 decisions (D47.1–D47.4)
- `M44-content-engagement-statistics.md` — the entry criterion M47 D47.3 promised it

Planning only. No feature code.

## Key decisions

### M38

**Quantity is an `Int` in the unit's declared increment.** The repository settled this for money
already — `unitPriceCents`, `netCents`, `taxCents`. The grounding fact that decided it: `OrderLine`
and `CartLine` have no quantity column at all today, down to `@@unique([cartId, productEntryId])`, so
there is nothing to migrate and the cheap choice and the correct one coincide. `ratioToBase` stays an
exact `Decimal`; a conversion that would round is refused rather than rounded.

**Stock carries a location from the first ledger row.** The one place deferring is not cheap: an
append-only ledger cannot be back-filled with a dimension it never recorded, so the history would be
permanently location-less. The AXIS is M38 (one table, one seeded row per organisation, NOT NULL
column); the FEATURE — transfers, per-location thresholds, an operator surface — stays IDEA-38.1.

**A restock notifies FCFS, at most as many waiters as there are units.** Tiering by customer value
converts measurably better and was deliberately not taken: an instance with no loyalty concept has
nothing to tier by. Recorded as IDEA-38.8.

### M46

**Twelve columns, a closed allow-list of row shapes.** The document's own risk note — a grid is easy
to widen and hard to narrow — argues for constraining the shapes rather than the column count. An
editor picks `[6,6]` or `[4,4,4]`; they cannot compose `[5,7]`. Nesting cap 1, layout opt-in per
content type so existing payloads are unchanged.

**A template over an existing composition is refused unless the caller names the mode**, with
`replace` audited in the same shape as `media.force_deleted` — the answer M36 already gave to the
identical question about deleting an asset something still uses.

**Copy behaviour is declared and test-enforced**, so the M45/M46 ordering stops being a coordination
promise: whichever lands second cannot merge without the declarations.

### M47

**The limiter neither fails open nor fails closed.** Fail-closed makes a Redis outage a total
outage; fail-open sends the whole flood downstream at the moment Redis fell over because of it. It
degrades to a bounded local counter at `limit / expectedInstances` — precision lost, availability and
protection kept — with authentication-adjacent actions staying fail-closed, because a local counter
on a credential endpoint is a limit an attacker multiplies by the instance count.

**The sitemap materialises per shard**; a miss builds one shard, never the site.

**T47.1c lands before M44 T44.5b**, and M44 now carries that entry criterion, because a promise
written only in the document that makes it is not a promise.

## Testing & verification

`format:check` clean (the usual `99-notes.md` warning, which is never committed). No code changed, so
no suite delta.

## Behavior / compatibility

No runtime change. Documentation only.

## Security

D47.2 is a security decision and is argued in the task rather than left to an incident. D46.4 turns
"layout is structure, not styling" from a review habit into a schema test.

## Reviewer guide

Read the three `## Decisions taken` sections; each names the tasks its answers were folded into.

## Refs

Prepares M38, M46 and M47 for `/do-milestone` dispatch. Follows the same briefing pass that produced
!88 for M36 and M37.
