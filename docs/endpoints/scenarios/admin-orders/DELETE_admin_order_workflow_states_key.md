---
id: DELETE /admin/order-workflow/states/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: [PUT /admin/order-workflow/states]
settings: []
i18n: error messages only
notes: "🔴 Refused with 409 while any order sits in the state — the message counts them. This is acceptance criterion 4's first half and it holds."
---

# DELETE /admin/order-workflow/states/{key} — retiring a rung nobody is standing on

- **Tier:** 3 · **Auth:** admin (`order_workflow.config`)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## The refusal counts the orders, which is what makes it actionable

Measured: `409 CONFLICT`, _"1 order(s) are in this state — move them first."_ The count is the useful
part — an operator told only "in use" has to go and find them. S1 asserts the count appears, not just
the status, because a 409 whose message did not name the number would satisfy a status-only assertion
while leaving the operator no better off.

This is **acceptance criterion 4**'s state half, and it holds. `test/integration/order-workflow.test.ts`
proves it at the service layer under _refuses to retire a state that orders are sitting in_; the
scenario here is the route, and it also asserts the state survives — a 409 that had already deleted
would be the worse failure and no status assertion catches it.

## 🔴 But retiring a state takes every transition into it, silently

Measured: with no order in `refunded`, `DELETE /admin/order-workflow/states/refunded` answers **200**
and the `refund` transition is gone with it. The shop's ability to refund an order left in that one
request, and the response said nothing about it.

The asymmetry with the neighbouring endpoint is the point. `DELETE /transitions/{key}` **refuses**
(409) to remove the last edge into a state, naming the state that would become unreachable. The state
delete removes the state _and_ those same edges without comment. Both are defensible in isolation —
an edge to a state that no longer exists would be dangling — but the operator gets a hard refusal for
the smaller action and no warning for the larger one.

Recorded as measured behaviour rather than filed, on the same reasoning as the shipping-method cascade
in T30.41: the cascade is correct, the silence is the cost, and S4 counts what goes so that a future
change to the relation shows up here as a failing number.

## An order in a retired state is not stranded

The complementary rule — a state that _was_ retired leaves its orders readable, with no moves left and
a message saying so — is AC7 in the same integration file. Referenced, not repeated.

| #   | Given / When                                    | Then                                                                 | Class                 |
| --- | ----------------------------------------------- | -------------------------------------------------------------------- | --------------------- |
| S1  | 🔴 an order sitting in the state (**AC4**)      | 409; the message names how many; the state is still there afterwards | conflict + round-trip |
| S2  | a state no order occupies                       | 200; it is gone from the graph and `version` has moved               | happy + round-trip    |
| S3  | a key that does not exist                       | 404 `NOT_FOUND`                                                      | notfound              |
| S4  | 🔴 retiring a state that transitions route into | **200** — every inbound transition goes with it, silently            | round-trip            |
| S5  | no cookie; an admin with `orders:manage` only   | 401, 403                                                             | unauth + forbidden    |

**Not applicable:** `validation` (a key is the only input), `list`, `ownership`, `feature-gate`,
`locale`, `pii`, `ratelimit`.

## In the reader's language (#221)

Each of `problems` carries `messageKey` (`order_workflow.<code>`) and `message`, the problem told in the reader's language; `code` and `detail` are unchanged, bar `no_initial_state`, whose `detail` is now empty (`test/integration/order-workflow.test.ts`).
