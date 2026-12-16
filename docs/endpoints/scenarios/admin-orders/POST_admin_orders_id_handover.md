---
id: POST /admin/orders/{id}/handover
auth: admin
feature: "—"
test: test/endpoint/orders/order-handover.test.ts
dependsOn:
  - GET /admin/orders/{id}
  - GET /me/orders/{id}
  - GET /admin/history/{targetType}/{targetId}
settings: [order_backdate_max_days]
i18n: per-locale
notes: "The backdating window is a shop rule on the `order_desk` sale panel since #1059 — S7 widens it to 60 and S7b closes it to 0, and the refusal interpolates the shop's own figure. Before that the key was on no panel, so the answer was 30 for every instance for ever."
---

# POST /admin/orders/{id}/handover — a third party's name on a record the customer can read

- **Tier:** 4 · **Auth:** admin (`orders.process`)
- **Test:** `test/endpoint/orders/order-handover.test.ts`

## What this endpoint actually is

It is not an order moving. Nothing about the workflow changes: the state stays where it was, no
money moves, no event fires. What happens is that **somebody's name arrives on a record the
customer can read**, and everything sharp here is a disclosure question or an attribution question.

Three facts are recorded and they come from three different places, which is the whole design:

| Fact                 | Where it comes from    | Why not from somewhere else                                     |
| -------------------- | ---------------------- | --------------------------------------------------------------- |
| `handedOverTo`       | the body               | the recipient is a third party nobody else knows                |
| `handedOverAt`       | the body, or the clock | a handover is recorded after the fact more often than during it |
| `handedOverByUserId` | **the session**        | an attribution a caller can choose is not an attribution        |

The expensive mistake on this surface is to assert that the field round-trips and stop. A test that
proves `handedOverTo` comes back is equally green whether or not the customer can also read it.

## The absence is the requirement, and an absence has to be asserted in both directions

D50.7: the customer sees **when** the goods were handed over and never **to whom**. A projection
that dropped both would satisfy a test that only checks the name is gone — and the customer would
silently lose the delivery date, which is the fact they actually want.

So S15 asserts presence and absence **on one body**, asserts the absence over the raw bytes rather
than the parsed object (a `null`-valued property would otherwise pass), and then asserts that an
operator reading **the same order** gets both. Without that third leg the test passes against a
column that was never written.

## What the change history keeps, and what it deliberately does not

`recordOrderHandover` writes through `updateOrder`, which captures an M37 change record, so amending
a handover leaves both readings behind — a chain-of-custody fact that can be rewritten without trace
is not a chain of custody.

Measured through `GET /admin/history/order/{id}`, a handover recorded twice by two different
operators leaves exactly two rows on that order, and they are not symmetric:

| Field                | Recorded as | Second row carries                          |
| -------------------- | ----------- | ------------------------------------------- |
| `handedOverAt`       | `values`    | the first instant → the second              |
| `handedOverByUserId` | `values`    | the first operator → the second             |
| `handedOverTo`       | `changed`   | `valuesRecorded: false`, both values `null` |

That asymmetry is the registry's decision, not an omission: the recipient is a third party's name on
a record that survives the customer's erasure, so keeping old values here would preserve a name the
erasure removed from the column beside it. S3 asserts the shape of all three — including that the
name's values are **withheld and flagged as withheld**, which is a different answer from a field
that changed to null.

🔴 S3 is asserted over **that order's own change records**, through the endpoint that reads them,
not over a global `changeRecord.count()`. A global count passes on a row written about a different
order, and the fixtures on this file create several.

## The backdating window is real, and it is the shop's (#1059)

AC4 asks for two things. The first was always met: a backdate beyond the window is refused **naming
`handedOverAt`**, and the refusal interpolates the window into its message in both locales.

The second — _"asserted by changing that one setting and watching this endpoint's answer move"_ —
**could not be written for six months**, because the answer did not move. `getOrderBackdateMaxDays`
resolves through `resolveSaleRules`, whose value bundle is built from the registered panel fields
plus the legacy keys, and `order_backdate_max_days` was in neither list. Measured then, with **both**
levers set:

```
per-type sale rule = 60  AND  legacy Setting row = 60   →  getOrderBackdateMaxDays("product") === 30
per-type sale rule = 0   AND  legacy Setting row = 0    →  getOrderBackdateMaxDays("product") === 30
```

Widening did not widen; closing did not close. Six other commerce bounds were in the same position,
two of them money bounds on what an operator may type onto an order — **#1059**, and the reason S7
was `skip`ped rather than rewritten into something that passes.

The key now belongs to the `order_desk` sale panel, so S7 is asserted rather than skipped:

```
per-type sale rule = 60   →  45 days ago = 200, 61 days ago = 422 "at most 60 days"
per-type sale rule = 0    →   1 day ago  = 422 "at most 0 days",  today = 200
```

Both halves matter. Widening alone would be satisfied by a repair that stopped bounding anything, so
S7 also asserts that 61 days is still outside a 60-day window. And S7b is AC4 of W5.9: **zero means
off, not "fall back to the default"** — which is what the reader's own comment has always said, and
what nothing could do until the field existed.

🔴 **What is still not proved: that the two windows are the SAME rule.** The neighbouring
`effectiveAt` window is documented as _the same_ rule, and both endpoints refuse at 31 days and
accept at 29. While 30 was the only number either could produce, that agreement was consistent with
one shared constant and with two private copies. A lever now exists — the discriminating scenario is
to widen the shop's rule and check that BOTH doors move — and it is not written here, because it
belongs to neither endpoint alone. Recorded rather than assumed: S6 asserts the boundary in both
directions and does not claim to have proved the rule is shared.

## Two layers refuse a bad date, and only the outer one is reachable

`recordOrderHandover` raises `order_desk.handed_over_at_invalid` (422) when `new Date(…)` is `NaN`.
At the wire that branch is **dead**: the body schema's `format: "date-time"` is validated in full, so
`2026-02-30T00:00:00.000Z`, `2026-13-01T00:00:00.000Z` and a bare `2026-09-10` are all 400
`REQUEST_VALIDATION` before the service is called. The service's own refusal is reached only by
`test/integration/order-handover.test.ts`, which calls it directly.

Written down rather than removed: the inner guard is correct and cheap, and the paired-guard shape
has cost this programme real time in the other direction — a leak suppressed by two layers where
breaking either alone reddens nothing. Here both layers exist, the outer one answers, and S10 pins
which one so a future change to either is legible.

## Not a state change, so not idempotent — deliberately

A second handover **amends**; it does not conflict and it is not a no-op. That is correct for a
custody record (the first entry can be wrong) and it is why the history above matters. The only
state rule is the draft: an order that has not been placed has nothing to hand over, so a draft is a
409 rather than a 422 — it is the order that is wrong, not the request.

## The scenarios

| #   | Given / When                                                                    | Then                                                                                                                                                              | Class              |
| --- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a recipient's name, no timestamp                                                | 200; the three facts echoed; `handedOverByUserId` is the session's actor, never the body's                                                                        | happy + round-trip |
| S2  | a name padded with spaces, and an instant given as `+02:00`                     | 200; the name is stored trimmed, the instant stored as the same moment in UTC; both read back through `GET /admin/orders/{id}`                                    | happy + round-trip |
| S3  | 🔴 recorded, then amended by a **second** operator                              | that order's own history has 2 rows; `handedOverAt` and `handedOverByUserId` carry both readings; `handedOverTo` is `valuesRecorded: false` with both values null | round-trip         |
| S4  | the same amend                                                                  | 2 audit rows, each carrying the WHEN and neither carrying the name                                                                                                | round-trip         |
| S5  | tomorrow                                                                        | 422 naming `handedOverAt`; nothing written                                                                                                                        | validation         |
| S6  | 31 days back, then 29 days back                                                 | 422 naming `handedOverAt`, the message carrying the window; then 200                                                                                              | validation         |
| S7  | 🔴 the shop's rule widened to 60                                                | 45 days ago is accepted and 61 days ago is refused **naming 60** — **#1059**                                                                                      | validation         |
| S7b | 🔴 the shop's rule closed to 0                                                  | yesterday is refused **naming 0**, and today still records — zero is OFF, not 'unset'                                                                             | validation         |
| S8  | `""`; `"   "`                                                                   | 400 at the wire; 422 a layer down naming `handedOverTo`; nothing written                                                                                          | validation         |
| S9  | 201 characters; an undeclared field; a caller-chosen `handedOverByUserId`       | 400 each, `details.fields` naming the offending field                                                                                                             | validation         |
| S10 | `2026-02-30T00:00:00.000Z`; `2026-13-01T00:00:00.000Z`; `2026-09-10`            | 400 `REQUEST_VALIDATION` each — the service's own 422 is unreachable here                                                                                         | validation         |
| S11 | no cookie; `access_token=garbage-not-a-token`                                   | 401 both; nothing written                                                                                                                                         | unauth             |
| S12 | an operator holding `orders:view` only                                          | 403; nothing written                                                                                                                                              | forbidden          |
| S13 | an id that was never issued                                                     | 404 in the standard envelope                                                                                                                                      | notfound           |
| S14 | a draft order                                                                   | 409 `order_desk.handover_not_placed`; nothing written                                                                                                             | conflict           |
| S15 | 🔒 the customer reads the order afterwards                                      | `handedOverAt` present, `handedOverTo` absent **from the bytes**; the operator's read of the same order carries both                                              | pii                |
| S16 | 🔒 the customer lists their orders                                              | the name is absent from the whole payload; the date is present                                                                                                    | pii                |
| S17 | `Accept-Language: fa` on the too-old refusal and on the blank-recipient refusal | 422, translated, the window interpolated, `content-language: fa`                                                                                                  | locale             |
| S18 | 🔴 an operator of one organisation, an order belonging to another               | **200** — the name is written onto another tenant's record (#1052)                                                                                                | ownership          |

**Not applicable:** `feature-gate` (no flag guards the handover — it is part of the orders surface),
`list` (not a collection), `ratelimit` (the route declares no bespoke limit; its tier is derived and
asserted by `test/endpoint/_meta/rate-limit-policy.test.ts`, and re-asserting a 429 here would spend
a shared budget to check a rule that already has an owner).

## Credited to the tests that already existed

Seven scenarios were already covered by `test/endpoint/orders/order-handover.test.ts` before this
bundle, and are referenced rather than rewritten — two tests of one rule disagree the day the rule
changes:

| #                             | Existing test                                                             |
| ----------------------------- | ------------------------------------------------------------------------- |
| S1                            | `records the three facts and echoes them back to the operator`            |
| S8 (the wire half) + S14      | `refuses a blank recipient at the wire, and a draft at the service`       |
| S9 (the attribution half)     | `refuses an attribution chosen by the caller`                             |
| S12                           | `refuses an operator who does not hold orders.process`                    |
| S15                           | `🔒 AC8 — the customer sees WHEN it was handed over and not to WHOM`      |
| S16                           | `🔒 AC8 — the customer's LIST of orders does not carry the name either`   |
| S4 (the single-handover half) | `audits the handover without copying the recipient's name into the entry` |

`test/integration/order-handover.test.ts` holds the service-level rules — the backdate window at the
boundary, the never-send vocabulary, the personal-column classification and the export carrying the
WHEN and not the WHO. Those are seed and flow invariants and stay there.
