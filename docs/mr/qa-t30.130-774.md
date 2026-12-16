# T30.130 — Closing an order, and reopening one

Closes #774

Three endpoints. Unlike the rest of this round they already had an endpoint test —
`test/endpoint/orders/order-close.test.ts`, eight tests covering the gate in both directions and the
reopen reason's two validation layers. Those are **credited by test title** from the scenario documents
rather than rewritten; two tests of one rule disagree the day the rule changes.

Nothing under `src/` is changed.

## What this found

### 🔴 #1052 — an operator can read, close and reopen another organisation's orders by id

Confirmed at runtime. An operator acting in the root organisation, an order belonging to a second one:

| request                              | answer                                                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `GET /admin/orders/`                 | their order is **absent** — the list is narrowed                                                            |
| `GET /admin/orders/{theirs}`         | **200**, the whole order                                                                                    |
| `POST /admin/orders/{theirs}/close`  | **200** — their accounting period is frozen                                                                 |
| `POST /admin/orders/{theirs}/reopen` | **200** — their period is reopened and a history row is written, attributed to the foreign operator         |
| `GET /admin/orders/{theirs}/reopens` | **200**, carrying that row: the reason, the closure timestamp, and the actor resolved to a **display name** |

The contrast is the finding: **the surface that enumerates is bounded and the surface that acts by id is
not.** An order id is not a secret — it is on invoices, payment links, support threads and the buyer's
own email.

`getAdminOrders` narrows by `request.adminUser!.organization.id`. Every by-id handler resolves through
`findOrderById(request.params.id)` — or `loadEditableOrder`, which calls it — with no organisation
clause. Four of ~25 handlers in `admin-order.controller.ts` mention `organization` at all, so the radius
is the whole `/admin/orders/{id}` family; four endpoints were driven cross-organisation here and that is
a floor, not the extent.

### 🔴 Why both fail-closed registries report green

**`organization-scope-reads.test.ts`** exempts the resolver by name — _"`order.repository.ts →
findOrderById`: eleven callers including checkout, the Stripe webhook and the workflow engine — all of
which act as the system or as the buyer, never as an organisation."_ It now has **35 call sites across
20 files**, and `order-desk`, `order-close`, `order-edit`, `order-admin`, `order-invoice` and
`coupon-release` are operator paths acting as an organisation — exactly what the exemption says none of
them do.

> **An exemption that records a fact about a function's CALLERS is re-checked by nothing when a caller is
> added.** The map is keyed `file → function` and its own comment says a rename or a move re-opens the
> question. A new caller is neither. It was correct on the day it was written.

**`organization-scope-parent-reads.test.ts`** has `OrderReopen` in its corpus and passes
`listOrderReopens` under **form 2a** — "addressed through the parent's foreign key", because the query
says `where: { orderId }`. The rule working as specified, and where it is weakest: _addressing a row by
its parent's foreign key proves nothing about whether the parent was authorised._ That `orderId` came
straight from the URL.

## What ships

|                                            |                                   |
| ------------------------------------------ | --------------------------------- |
| `test/endpoint/orders/order-close.test.ts` | **+24 tests** (32 in the file)    |
| `docs/endpoints/scenarios/admin-orders/`   | 3 new documents, **31 scenarios** |
| `src/`                                     | unchanged                         |

31 scenarios = 24 new tests + 7 credited to the file's existing tests by title.

## Acceptance criteria

| AC                                                                                                | State | Where                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — a closed order refuses every ordinary mutation, NAMING the closure, each path separately      | ✅    | two tests, one per edit route, each driving the **same order open and then closed** and asserting the two messages **differ**                                                                       |
| 2 — a closed order still accepts a refund and a credit note                                       | ⚠️    | the refund half is **not expressible at this endpoint** — see below. What is asserted: the refund answers byte-identically open and closed, and a customer can raise a claim against a closed order |
| 3 — reopening requires `orders.reopen.create`, both halves                                        | ✅    | credited to the two existing tests, where the grant holder is **built** rather than checked against a catalogue                                                                                     |
| 4 — a blank reason is a 422 naming the field, no history row                                      | ✅    | credited — the existing test drives absent, empty and whitespace, asserts 400/400/**422**, and that nothing was written                                                                             |
| 5 — two reopens leave TWO rows and the earlier one unchanged                                      | ✅    | the count is the existing test's; **the earlier row being untouched** is new, compared field by field rather than counted                                                                           |
| 6 — a non-terminal order cannot be closed, the refusal names its state; cancelled or refunded can | ✅    | two tests; the refusal message must contain `paid`, and both other terminal states are driven rather than just `delivered`                                                                          |
| 7 — a closed order's figures do not move                                                          | ✅    | one test, with `refresh=hard` and its own non-vacuity half — see below                                                                                                                              |

### AC1, and why it can only be a comparison

A closed order is **always** terminal — `closeOrder` refuses a non-terminal one — so a test that only
asserted 409 on a closed order would pass against an implementation with **no closure check at all**,
because terminality already refuses it. The two refusals are distinguishable only by their messages:

- open: _"This order is finished and cannot be edited."_ (`order_desk.edit_terminal`)
- closed: _"This order is closed and belongs to a settled period. It has to be reopened before anything
  can be edited."_ (`order_close.edit_closed`)

`orderEditPolicy` checks `closedAt` before `isTerminal` for exactly this reason. The sabotage that moves
the closure branch **below** the terminal one — so the policy still refuses, just names the wrong thing —
reddens the two comparison scenarios and the edit-policy scenario and nothing else.

### AC2, and an AC the state graph forbids

`POST /admin/orders/{id}/refund` is a workflow transition, and the only `refunded` edge in the seeded
graph is `paid → refunded`. **`paid` is not terminal**, so an order that can be refunded through that
route can never be closed, and a closed order can never reach it. AC2's refund half is not expressible
at this endpoint at all.

What is: the refund answers **byte-identically** on the same order open and closed, neither response
mentioning the closure — the precise endpoint-level statement of "the closure is not what refuses it".
And the customer-facing money path is driven directly: **a claim can still be raised against a closed
order**, 201, with the claim row asserted. The path a closed order's money actually moves through —
`refundOrderPayment`, reached from claim finalisation — never consults `orderEditPolicy`.

### AC7, and the parameter without which it asserts nothing

`resetDatabase()` does not clear Redis and a fixture written with Prisma bumps no report epoch, so the
ordinary read is served from cache. Measured:

| reads                      | between them                          | result                                          |
| -------------------------- | ------------------------------------- | ----------------------------------------------- |
| two **soft** reads         | `order.totalCents` rewritten to 99999 | identical rows, `cached: true`, same `cachedAt` |
| a **hard** read after them | —                                     | different rows                                  |

So an AC7 test without `refresh=hard` is green for an order whose figures **did** move. The scenario uses
it and carries its own non-vacuity half: after asserting the refused mutation changed nothing, it makes a
change the endpoint never refused and asserts the same read **does** move.

The comparison is every key except `cache`, whose `cachedAt` is the clock rather than a figure.

## The sabotage runs

14 experiments, each restored with `git checkout -- <path>`, each asserted to have applied at a unique
anchor.

| Sabotage                                                          | Red                                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------------------- |
| the closure branch removed from the edit policy                   | the two comparison scenarios and the edit-policy scenario           |
| **the closure named SECOND, after terminality**                   | the same three — the policy still refuses, it names the wrong thing |
| a non-terminal order may be closed                                | the AC6 scenario alone                                              |
| the not-finished refusal does not name the state                  | the AC6 scenario alone — the 409 is unchanged                       |
| a second close restamps the first                                 | that scenario alone                                                 |
| the reopen leaves the closing operator on the order               | the round-trip scenario alone                                       |
| the history row stamps NOW rather than the closure it reverses    | the same scenario                                                   |
| **a second reopen rewrites the earlier rows**                     | the AC5 scenario and the existing pagination test                   |
| the history is served newest first                                | the existing pagination test alone                                  |
| the history page and its total unbounded by order                 | the empty-page scenario — **after** it was strengthened, see below  |
| **REPAIR for #1052** (the order resolved inside one organisation) | exactly the three `records #1052` scenarios                         |

### Two things the sabotage found about the tests

🔴 **An emptiness assertion over a database that is empty anyway is an assertion about nothing.**
Dropping `where: { orderId }` from the history query and its count reddened **nothing** until the
empty-page scenario grew a second order that does have a history. The fixture has to contain the rows
the filter is supposed to exclude. Same shape as the membership bundle's pagination scenario, one
endpoint over.

⚠️ **A sabotage that should have mattered did not, and it is recorded rather than tidied away.**
Disabling the report's cache bypass (`input.refresh !== "hard"` → `!== "never"`) reddened nothing, and
all three reads then reported `cached: false` — the cache was not serving at all in that configuration.
Unexplained. The AC7 scenario does not rest on it: it rests on the positive measurement in the table
above, which is direct.

## Fast check

```
npm run typecheck                     4 tsconfigs, exit 0
npx vitest run test/endpoint/orders   11 files · 145 passed (145)
npx vitest run test/endpoint/_meta/   21 files · 146 passed (146)
```

`npm run gen:inventory` runs clean and writes all three rows complete — ☑ scen · ☑ tests · ☑ green, with
14/10/7 scenarios. The generated artifacts are not committed.

## Performance

`perf: pending` in every document.
