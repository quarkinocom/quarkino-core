## Summary

The eleven remaining milestones each ended with 6–8 open questions and, in several cases, an explicit
owner gate. A parallel session that meets an unanswered question either stalls or guesses. This branch
answers every remaining one across **M39, M40, M41, M42, M43, M44, M45 and M48**, records why, and
folds each answer into the task it affects as a numbered acceptance criterion.

With M38, M46 and M47 briefed on 2026-08-29, **every milestone in the plan is now dispatchable** —
subject to its dependencies.

## Scope

Planning only. No feature code.

| milestone                         | decisions   | dispatchable?                 |
| --------------------------------- | ----------- | ----------------------------- |
| M39 — Order Desk                  | D39.1–D39.5 | after M38                     |
| M40 — Returns, Claims & Invoicing | D40.1–D40.3 | after M38                     |
| M41 — Notification Channels       | D41.1–D41.4 | now                           |
| M42 — Import / Export             | D42.1–D42.3 | after M38                     |
| M43 — Reporting & Analytics       | D43.1–D43.2 | after M38 T38.3               |
| M44 — Content Engagement          | D44.1–D44.3 | now (T44.5b needs M47 T47.1c) |
| M45 — Content Automation          | D45.1–D45.3 | now                           |
| M48 — Memberships                 | D48.1–D48.3 | now                           |

## Owner decisions, 2026-08-30

- All four notification channels are in scope, and **SMS is multi-provider from the first line** —
  domestic and international providers coexisting, not one adapter swapped later.
- The order desk may **sell an unpublished piece** and **record consent on a customer's behalf**, each
  under its own capability and audited.
- **Pricing authority is unbounded**, gated by a permission.
- **Partial payment and deposits are in scope.**
- A **damaged return is withdrawn**, never resold at a reduced price.
- All four engagement surfaces are in scope: views, favourites, ratings and reviews, sharing.
- Membership grace gives **reduced access**.

## Two questions that were already answered by shipped code

**M43's calendar and timezone** were settled by #534. `src/services/reports/period.ts` supports
`gregory` and `persian`, buckets in the shop's own timezone, and carries the argument for why the
backend decides it: a report GROUPS by period, and once the response says `{period: "2026-03", …}` a
client can relabel it but cannot re-sum it. M43 imports that module rather than deciding again.

**M48's "per person or per organisation"** is answered on both axes by M33's `RoleAssignment` and
`Membership`. The semantics that matter are already implemented: acting inside an organisation
**REPLACES** the caller's capabilities with what their role there grants, never a union — so a person
who manages shop A and buys from shop B cannot carry A's powers into B. M48 introduces no third
scoping concept.

## What was deliberately NOT taken

Recorded so a later reader does not mistake them for oversights:

- **Waitlist tiering by customer value** (M38) — converts measurably better; an instance with no
  loyalty concept has nothing to tier by, and a ranking invented for one feature is a second
  segmentation scheme nobody reads. → IDEA-38.8
- **A reduced-price restock channel** (M40) — the reason rules could express it; it would mean a second
  item condition, a second price basis and a sales surface. A product line, not a return reason.
- **Any setting that lets machine-produced content publish unreviewed** (M45) — taken as an absolute
  rather than a default, because a default is what somebody flips at 2am to clear a backlog.

## One distinction worth reading — D39.1

The M39 breakdown calls the precedent's `setOverallDiscount($amount)` "the outcome to avoid". That
setter failed in three ways: no bound, **no reason**, and **no permission check**. The owner removed
the bound. The other two stay — a mandatory reason (empty is a keyed 422, not a warning) and reporting
separated from coupon discounts — which is what makes this a decision rather than a repeat.

## Security

D39.4 builds operator-recorded consent as a **distinct method value** rather than the same consent with
a different author, so that if counsel later rules it insufficient every affected record is findable
with one query. The GDPR caveat is stated in the decision and not withdrawn: consent requires a clear
affirmative act of the data subject, and an operator ticking a box is on most readings not that. The
recommendation that the client's legal counsel confirms the wording and method before it ships stands.

D39.5 separates `orders:record_payment` from the draft-building capability: the operator who composes
an order must not be the one whose word marks it paid.

## Reviewer guide

Read the eight `## Decisions taken` sections. Each names the tasks its answers were folded into.

## Refs

Completes the briefing pass begun in !88 (M36, M37) and !91 (M38, M46, M47).
