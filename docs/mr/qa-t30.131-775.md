# T30.131 — Recording who received the goods

`POST /admin/orders/{id}/handover`, the whole of bundle #775.

One endpoint, and the reason it got a bundle of its own is that the scenario class is not an order
moving: **it is a third party's name arriving on a record the customer can read.** Nothing about the
workflow changes — no state, no money, no event. What changes is who can read somebody's name.

## What was already there, and what this adds

`test/endpoint/orders/order-handover.test.ts` existed with **7 tests** covering the three facts, the
disclosure boundary in both directions, the caller-chosen attribution, the blank recipient, the draft
and the audit. `test/integration/order-handover.test.ts` holds **12** service-level tests including
the backdate boundary, the personal-column classification, the never-send vocabulary and the export.

Neither covered the status classes, and neither covered the two rules the route's own description
claims. This bundle adds **12 tests** to the endpoint file (19 total, 1 skipped) and the scenario
document, and credits the seven existing tests by exact title rather than rewriting them — two tests
of one rule disagree the day the rule changes.

## Files

| File                                                                     |                               |
| ------------------------------------------------------------------------ | ----------------------------- |
| `docs/endpoints/scenarios/admin-orders/POST_admin_orders_id_handover.md` | new — 18 scenarios            |
| `test/endpoint/orders/order-handover.test.ts`                            | +12 tests in a new `describe` |
| `docs/mr/qa-t30.131-775.md`                                              | this report                   |

No source file was changed.

## Issues filed

### 🔴 #1059 `high` — seven commerce bounds cannot be changed

AC4 asks for the window to be _"asserted by changing that one setting and watching this endpoint's
answer move."_ It does not move, and it cannot.

`resolveSaleRules` builds its value bundle from one key set — the registered panel fields plus the
six legacy keys — and `order_backdate_max_days` is in neither. So the per-type rule is never read,
the legacy `Setting` row is never read, and the admin panel API refuses the key as unknown
(`422 sale_rules.field_unknown`) so it cannot even be stored. Measured with **both** levers set:

```
rule = 60 AND setting = 60  →  getOrderBackdateMaxDays("product") === 30
                               45 days back → 422 "at most 30 days"
rule = 0  AND setting = 0   →  getOrderBackdateMaxDays("product") === 30
                                5 days back → 200
```

Six other keys are in the same position — `order_draft_ttl_hours`, the two hold bounds, the hold
notice, and **the two free-line money bounds**, which decide how much an operator may type onto an
order before a second capability is required. They are fixed at €5,000 per line and €20,000 per order
for every instance, white-label ones included, and no owner can lower them.

The general shape is worth a guard of its own: **a settings key is a contract between a reader and a
writer, and nothing in this codebase asserts that the writer exists.**

S7 is `skip`ped against #1059 rather than rewritten into something that passes.

### #1052 — a note, not a new issue

The cross-organisation case is the same defect #1052 already carries, so it is referenced rather than
re-filed. What the note adds is that this endpoint is a **write** vector: an operator of one tenant
puts a third party's name and their own attribution onto another tenant's order, and it answers 200.
S18 asserts that **as it is**, marked 🔴 and linked, so the day the org clause lands this test fails
and names the issue.

## AC8's first clause asks for the opposite of D50.7

> _"The recipient's name reaches a person's own data export and is erased with the order's other
> personal columns, and it never reaches an external provider's payload."_

The second and third clauses hold and are covered. The first does not, deliberately:
`test/integration/order-handover.test.ts` has `AC5/D50.7 — the person's own export carries the WHEN
and not the WHO`, which asserts the customer's export does **not** contain the recipient's name.

That is the same decision as AC1 — the customer sees when, never to whom — applied to the export, and
it is right: an export is handed to the customer, and a third party's name in it is a disclosure the
customer was never meant to have. `handedOverTo` is classified personal (so it is erased) and
excluded from the export (so it is not handed over). Both are true at once and the AC reads as though
they cannot be.

No issue filed — nothing is broken. The AC wants amending; recorded here and on #775.

## Scenario notes worth keeping

**The absence is the requirement, and an absence has to be asserted in both directions.** A
projection that dropped `handedOverAt` as well as `handedOverTo` would satisfy a test that only
checks the name is gone, and the customer would silently lose the delivery date. The existing test
asserts presence and absence on one body, over the raw bytes, and then asserts an operator reading
the same order gets both — that third leg is what stops it passing against a column nobody wrote.

**What the change history keeps is asymmetric, and the asymmetry is the assertion.** Through
`GET /admin/history/order/{id}`, an amend by a second operator leaves two rows: `handedOverAt` and
`handedOverByUserId` carry both readings, and `handedOverTo` comes back `valuesRecorded: false` with
both values null. A registry that stopped tracking the name would leave the field absent; one that
started recording its values would put a third party's name in a table that outlives the customer's
erasure. Both are failures, and the field **present and flagged withheld** is the only passing shape.

**Two layers refuse a bad date and only the outer one is reachable.** `2026-02-30T00:00:00.000Z`,
`2026-13-01T00:00:00.000Z` and a bare `2026-09-10` are all 400 at the schema, so the service's
`handed_over_at_invalid` (422) is dead at the wire and alive only in the integration test. Pinned
rather than removed: the paired-guard shape has cost this programme real time in the other direction.

**S6 does not claim what it cannot prove.** Both endpoints that share the backdating window refuse at
31 days and accept at 29 — which is consistent with one shared constant and equally consistent with
two private copies holding 30. The lever that would tell them apart is #1059. The test asserts the
boundary in both directions and says so in a comment rather than implying the rule was proved shared.

## The sabotage runs

Eleven single-file edits, each at an anchor asserted unique (`s.count(old) == 1`), each restored with
`git checkout -- <path>`. Every one turned something red, and the red was the scenario that claims
the rule:

| Sabotage                                             | File                        | Went red                              |
| ---------------------------------------------------- | --------------------------- | ------------------------------------- |
| the recipient's name is no longer trimmed            | `order-desk.service.ts`     | S2, S8, S17 (3 failed)                |
| a future handover is no longer refused               | `order-desk.service.ts`     | S5                                    |
| the backdating window is ten times wider             | `order-desk.service.ts`     | S6, S17                               |
| the refusal stops carrying the window                | `order-desk.service.ts`     | S6, S17                               |
| the handover instant stops recording its values      | `history/registry.ts`       | S3                                    |
| the recipient's name **starts** recording its values | `history/registry.ts`       | S3                                    |
| the handover is no longer tracked at all             | `history/registry.ts`       | S3                                    |
| the timestamp stops being validated as a date-time   | `order.schemas.ts`          | S10                                   |
| the recipient's name may be twice as long            | `order.schemas.ts`          | S9                                    |
| the body stops refusing undeclared fields            | `order.schemas.ts`          | S9, and the existing attribution test |
| the audit entry copies the recipient's name          | `admin-order.controller.ts` | S4, and the existing audit test       |

Three of these are worth a sentence each.

**The registry sabotages run in both directions.** Making the recipient's name record its _values_ is
as much a defect as making it stop being tracked — one puts a third party's name in a table that
outlives the customer's erasure, the other loses the amend trail — and S3 catches both, because it
asserts the field is present **and** flagged withheld rather than asserting either half alone.

**Dropping `.trim()` reddened three tests, and that is the point.** Without it `"   "` is a truthy
name, so the blank-recipient refusal disappears at the same time as the stored value goes wrong. A
single-assertion test would have reported one symptom of a two-symptom change.

**S18 is not sabotaged, deliberately.** It asserts a defect (#1052) as it is, so the experiment that
would prove it non-vacuous is the _fix_, not a break — and the assertion is on the exact value the
fix changes (200 → 404). What it does guard against is a fixture that quietly ignored its argument:
the test asserts `row.organizationId === other.id`, so an order that silently landed in the root
organisation fails rather than passing trivially.

## The fast check

```
npm run typecheck                        four tsconfigs, clean
npx vitest run test/endpoint/orders       11 files · 132 passed | 1 skipped (133)
npx vitest run test/endpoint/_meta/       21 files · 146 passed (146)
```

The one skip is S7, against #1059.

`npm run gen:inventory` runs clean and produces the row
`POST /admin/orders/{id}/handover … 18 … ☑ scen · ☑ tests · ☑ green · ☑ rt`. The generated artifacts
are not committed — rule 1, the coordinator regenerates them after the merge.

`perf: pending` — benchmarking is serial and belongs to the coordinator.
