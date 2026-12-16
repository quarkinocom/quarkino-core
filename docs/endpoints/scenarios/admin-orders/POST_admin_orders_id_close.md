---
id: POST /admin/orders/{id}/close
auth: admin
feature: "—"
test: test/endpoint/orders/order-close.test.ts
dependsOn:
  - GET /admin/orders/{id}
settings: []
i18n: n/a
notes: "🔴 Closes any organisation's order (#1052). The refusal it gives when it works names the CLOSURE, and that is only observable as a difference from the terminal refusal."
---

# POST /admin/orders/{id}/close — scenarios

- **Auth:** admin · **Permission:** `orders.process`
- **Test:** `test/endpoint/orders/order-close.test.ts`

## What closing is, and what it deliberately is not

A delivered order stays editable in every way an in-flight one is, so a correction made months later
silently rewrites a period that has already been reported and invoiced. Closing is the boundary that
stops that — and it is an **editing** boundary, not a money one. A closed order still owes its customer
whatever it owes them.

It is also not redundant with `state.isTerminal`, and the difference is the reason this bundle exists.
Terminal is a property of the STATE: every delivered order has it, nobody chose it, it carries no actor
and no timestamp, and it cannot be lifted for one order. Closure is declared, attributed, dated and
reversible by a named person who has to say why.

## 🔴 The AC1 assertion is a COMPARISON, and it cannot be anything else

A closed order is always terminal — `closeOrder` refuses a non-terminal one — so both refusals are
available on the same order and the closure branch is distinguishable only by which message comes back:

| the same delivered order | refusal                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| open                     | _"This order is finished and cannot be edited."_ (`order_desk.edit_terminal`)                                                              |
| closed                   | _"This order is closed and belongs to a settled period. It has to be reopened before anything can be edited."_ (`order_close.edit_closed`) |

A test that only asserted 409 on a closed order would pass against an implementation with **no closure
check at all**, because terminality already refuses it. So S3 and S4 drive each mutation route twice —
once open, once closed — and assert the two messages **differ** and that the closed one names the
closure. `orderEditPolicy` checks `closedAt` before `isTerminal` for exactly this reason, and its own
comment says an error that names the closure second does not satisfy AC 2.

## 🔴 The AC2 refund half is not expressible at this endpoint, and that is a fact about the graph

`POST /admin/orders/{id}/refund` is a workflow transition, and the only `refunded` edge in the seeded
graph is `paid → refunded`. `paid` is **not terminal**, so an order that can be refunded through that
route can never be closed, and a closed order can never reach it. AC2 asks for something the state graph
forbids.

What _is_ expressible, and is the precise endpoint-level statement of "closing is not a money boundary",
is that **the closure is not what refuses it**: S6 drives the refund on the same order open and closed
and asserts the two responses are **byte-identical**, neither mentioning the closure. The money path
that a closed order's money actually moves through — `refundOrderPayment`, reached from the claim
finalisation — never consults `orderEditPolicy` at all, and S7 asserts the customer-facing half of that:
a claim can still be raised against a closed order.

## 🔴 It closes other organisations' orders (#1052)

`closeOrder` resolves through `findOrderById(orderId)` with no organisation clause, while
`GET /admin/orders/` narrows by the acting organisation. So the surface that enumerates is bounded and
the surface that acts by id is not. S1 records it.

## 🔴 AC7 needs `refresh=hard`, and the number that says so was measured

`resetDatabase()` does not clear Redis and a fixture written with Prisma bumps no report epoch, so the
ordinary read is served from cache. Measured rather than assumed:

| reads                      | between them                          | result                                              |
| -------------------------- | ------------------------------------- | --------------------------------------------------- |
| two **soft** reads         | `order.totalCents` rewritten to 99999 | identical rows, `cached: true`, the same `cachedAt` |
| a **hard** read after them | —                                     | different rows                                      |

So an AC7 test written without `refresh=hard` is green for an order whose figures **did** move. S12 uses
it, and carries its own non-vacuity half: after asserting the refused mutation changed nothing, it makes
a change the endpoint never refused and asserts the same read **does** move. Without that half,
"identical" is satisfied by a report that always returns the same thing.

Two smaller things S12 records:

- The comparison is **every key except `cache`**. `cache.cachedAt` is the clock, not a figure, and a
  whole-body comparison would fail for a reason that has nothing to do with the order.
- ⚠️ A sabotage that disabled the bypass (`input.refresh !== "hard"` → `!== "never"`) reddened nothing,
  and all three reads then reported `cached: false` — the cache was not serving at all in that
  configuration. Unexplained; recorded rather than tidied away, because the positive measurement above
  is what the scenario rests on and it does not depend on the sabotage.

## Not applicable

- `list` — not a collection.
- `locale` — the refusals are keyed and rendered by the error layer; nothing here is per-locale content.
- `feature-gate`, `ratelimit` — no flag, not rate-limited.
- `ownership` — the organisation reach is the equivalent, and it is S1.

## Scenarios

| #   | Given / When                                                                             | Then                                                                                                                           | Class      |
| --- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | 🔴 An order belonging to another organisation                                            | **200** — closed, and it is absent from the same operator's `GET /admin/orders/` (#1052)                                       | ownership  |
| S2  | A delivered order, closed                                                                | 200; `closedAt` and `closedByAdminId` are set on the row and name this operator                                                | round-trip |
| S3  | 🔴 A line removed from the same order, open and then closed                              | 409 both times, with **different** messages — the closed one names the closure, the open one names terminality (AC1)           | conflict   |
| S4  | 🔴 The address changed on the same order, open and then closed                           | the same pair, so the claim "every route reaches the same chokepoint" is checked on a second route rather than assumed         | conflict   |
| S5  | The edit policy read on a closed order                                                   | `refusedBecause` and `amountChangesRefusedBecause` are both `order_close.edit_closed`, and every `may*` flag is false          | happy      |
| S6  | 🔴 A refund attempted on the same order, open and then closed                            | **byte-identical** refusals, neither naming the closure — the closure is not what refuses it (AC2)                             | conflict   |
| S7  | 🔴 A claim raised by the customer against a closed order                                 | 201 — the money path does not consult the editing policy (AC2)                                                                 | happy      |
| S8  | 🔴 A non-terminal order (`paid`)                                                         | 409 **naming the state**: _"This order is still in progress (paid), so it cannot be closed yet"_, and nothing is written (AC6) | conflict   |
| S9  | 🔴 A cancelled order, then a refunded one                                                | 200 to both — a finished order is finished whatever finished it (AC6)                                                          | happy      |
| S10 | An order that is already closed                                                          | 409, and `closedAt` is unchanged — the second close does not restamp it                                                        | conflict   |
| S11 | An id that was never issued                                                              | 404 in the standard envelope                                                                                                   | notfound   |
| S12 | 🔴 A closed order, a refused mutation, and the revenue report re-run with `refresh=hard` | byte-identical output before and after (AC7)                                                                                   | happy      |
| S13 | No cookie, then a garbage token                                                          | 401 both times, and the order is not closed                                                                                    | unauth     |
| S14 | An admin holding neither grant                                                           | 403 — credited to `refuses an admin holding neither grant every one of the three routes`                                       | forbidden  |
