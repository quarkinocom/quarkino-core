---
id: PATCH /admin/orders/{id}/status
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: [PUT /admin/order-workflow/transitions]
settings: []
i18n: error messages only
notes: "The move runs as the NAMED operator: `allowAdmin` and the transition's `requiredCapability` are put to them, and the order's event names who moved it. The door is `orders.edit`; the reach asked inside is the same permission (F-641)."
---

# PATCH /admin/orders/{id}/status — the move, and who is allowed to make it

- **Tier:** 3 · **Auth:** admin (`orders.edit` at the door, and the reach inside is `orders.edit`'s too; the workflow's own `requiredCapability` per move is a second gate)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## The move runs as the operator who made it (#930, F-640)

The handler passes the acting admin as the actor and `{ confirm: true }`, because one order named in
the address, moved by a person, is the confirmation the cancel moves ask for:

```ts
const order = await advanceOrderStatus(
  request.params.id,
  { ...request.body, confirm: true },
  reach(request, "orders.edit"),
  { actor: { kind: "admin", adminUserId: admin.id, capabilities: admin.capabilities } },
);
```

So `permitted()` answers for a person and not for the system, and both admin checks bind:

| configured                                                                | over HTTP                                       |
| ------------------------------------------------------------------------- | ----------------------------------------------- |
| `allowAdmin: false` — a worker-only move                                  | refused, `order.transition_not_manual`          |
| `requiredCapability: "settings:manage"`, admin holds only `orders:manage` | refused, `order.transition_capability_required` |

This page said until F-640 that the move ran as the system and was gated by `orders.process`. Neither
is so: S6, S7 and S8 below pass in `test/endpoint/admin/orders-and-workflow.test.ts`, and the door is
`orders.edit`. The reach asked inside the handler was `orders.process` until F-641 and is now the
door's own permission, so a grant that is narrow under `orders.edit` and wide under another does not
reach another organisation's order.

## What the refusal does get right

An illegal move is a clean 409 whose message names where the order _can_ go — _"An order cannot go
from paid to delivered. From here it can go to: handed_to_courier, cancelled, refunded."_ That is the
half of acceptance criterion 1 that holds, and S2 asserts the destinations are listed, not just the
status: the list is what makes the error usable in a panel.

## The trail names the admin, on the order and on the security trail

A transition writes one `OrderEvent` with `metadata: { from, to, transition, actor, adminUserId }`, so
the order's own timeline names the individual (S8), and the `AuditLog` carries `actorId` as well.

The rest of AC3 — exactly one event per transition, effects firing once, a failing guard leaving
nothing behind, a post-effect failure leaving the state change standing — is proved in
`test/integration/order-workflow.test.ts` under AC3/AC4/AC5/AC11 and is not repeated.

## The customer's reason is a fixed catalogue

`cancellationReasonKey` is one of `customer_request`, `out_of_stock`, `payment_not_received`,
`superseded`, `shop_decision`, fixed in code and translated in the message catalogue; a shop does
not add its own. A cause that fits none of them is `shop_decision`, which is also the reason when an
operator cancels without choosing one, and the detail goes in `reason`, the operators' note the
customer never reads. A fixed list lets every storefront know every key it can be sent, and keeps a
free-typed sentence from reaching a customer untranslated.

| #   | Given / When                                                                                       | Then                                                                                                                             | Class                   |
| --- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| S1  | a legal move on a live order                                                                       | 200; the order's `stateKey` changes and one `OrderEvent` records the move                                                        | happy + round-trip      |
| S2  | 🔴 a move the graph does not permit                                                                | 409; the message lists the states it CAN reach (**AC1**)                                                                         | conflict                |
| S3  | an unknown order id; then a schema-invalid body on the same id                                     | 404; then **400** — Fastify judges the body before the handler looks the id up                                                   | notfound + validation   |
| S4  | any successful move                                                                                | one `AuditLog` row, `order.status_change`, carrying the acting admin's `actorId`                                                 | round-trip              |
| S5  | no cookie; an admin without `orders.edit`; a customer                                              | 401, 403, 403 — and the order unchanged                                                                                          | unauth + forbidden      |
| S6  | a transition marked `allowAdmin: false`, invoked by an admin                                       | 403, `order.transition_not_manual`; the order is unchanged                                                                       | forbidden               |
| S7  | a transition requiring a capability the admin lacks                                                | 403, `order.transition_capability_required`; the order is unchanged                                                              | forbidden               |
| S8  | the `OrderEvent` after an admin's move                                                             | names the acting admin: `actor: "admin"` and `adminUserId`                                                                       | round-trip              |
| S9  | 🔴 `cancelled` for a placed order (#10: F-199)                                                     | 200 with a `reason`, which is kept on the order; **422** `order.cancel_reason_required` without one                              | happy + validation      |
| S9b | 🔒 `cancelled` with `cancellationReasonKey: out_of_stock` and a `reason` note; then an unknown key | 200, the customer's order says `out_of_stock` and never the note; 400 naming `cancellationReasonKey` (`cancel.test.ts` S12, S13) | round-trip + validation |

S9 lives in `test/integration/order-cancel-and-return.test.ts`. One order moved by its own route is the
confirmation the cancel moves ask for; a bulk advance gives none and is still refused.

**Not applicable:** `list`, `ownership` (an admin order surface is instance-wide), `feature-gate`,
`locale`, `pii`, `ratelimit`.
