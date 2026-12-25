---
id: DELETE /admin/order-workflow/transitions/{key}
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: [PUT /admin/order-workflow/transitions]
settings: []
i18n: error messages only
notes: "The guard is REACHABILITY of the destination, not whether live orders need the edge. In the seeded graph those coincide; the scenario says which is actually checked."
---

# DELETE /admin/order-workflow/transitions/{key} — removing a move

- **Tier:** 3 · **Auth:** admin (`order_workflow.config`)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## What the 409 actually protects

Deleting the last edge into a state is refused: _"No route leads to \"handed_to_courier\" — an order
could never get there."_ That is a **destination-reachability** rule. It is not a check on whether any
live order still needs the edge, and the distinction matters because acceptance criterion 4 is worded
in terms of live orders.

Measured, with an order sitting in `paid` and all three of its outbound edges attempted in turn:

| deleted           | result  | why                                           |
| ----------------- | ------- | --------------------------------------------- |
| `hand_to_courier` | 409     | only route into `handed_to_courier`           |
| `cancel_paid`     | **200** | `cancelled` is still reachable from elsewhere |
| `refund`          | 409     | only route into `refunded`                    |

So an edge a live order could have taken was removed without objection. The order was not stranded —
it kept two moves and took one successfully — so AC4's substance holds, but it holds because of the
reachability rule rather than because of any rule about live orders.

I tried to construct the stranding case directly, by first giving each destination a second route in
so that removing `paid`'s edges would no longer be refused. **The graph refused every one of those
edits** (422 and 409), so I could not reach a state where a live order had no moves left. That is a
positive result about the coherence rules and it is recorded here rather than as a defect, because a
defect I could not reproduce is not a defect.

## The asymmetry with the state delete is worth noticing

`DELETE /states/{key}` counts live orders and says so in its message. `DELETE /transitions/{key}`
never mentions them. Both satisfy AC4 today; only one of them would still satisfy it if the
reachability rule were relaxed.

| #   | Given / When                                                   | Then                                                                                  | Class              |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------ |
| S1  | a transition whose destination has another route in            | 200; it is gone and `version` has moved                                               | happy + round-trip |
| S2  | 🔴 the only edge into a state                                  | 409 naming the state that would become unreachable                                    | conflict           |
| S3  | 🔴 an order in `paid`, then each outbound edge deleted in turn | 409, **200**, 409 — the rule is reachability, not live orders (**AC4**, and it holds) | conflict           |
| S4  | after S3, the live order is pushed onward                      | 200 — it still had moves; nothing was stranded                                        | round-trip         |
| S5  | a key that does not exist                                      | 404 `NOT_FOUND`                                                                       | notfound           |
| S6  | no cookie; an admin with `orders:manage` only                  | 401, 403                                                                              | unauth + forbidden |

**Not applicable:** `validation` (a key is the only input), `list`, `ownership`, `feature-gate`,
`locale`, `pii`, `ratelimit`.

## In the reader's language (#221)

Each of `problems` carries `messageKey` (`order_workflow.<code>`) and `message`, the problem told in the reader's language; `code` and `detail` are unchanged, bar `no_initial_state`, whose `detail` is now empty (`test/integration/order-workflow.test.ts`).
