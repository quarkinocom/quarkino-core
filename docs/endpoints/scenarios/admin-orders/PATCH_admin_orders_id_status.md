---
id: PATCH /admin/orders/{id}/status
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: [PUT /admin/order-workflow/transitions]
settings: []
i18n: error messages only
notes: '🔴 #930 — the handler passes NO actor, so the workflow evaluates an admin''s move as the SYSTEM and skips both `allowAdmin` and `requiredCapability`. The OrderEvent records `actor: "system"` for a human''s action.'
---

# PATCH /admin/orders/{id}/status — the move, and who is allowed to make it

- **Tier:** 3 · **Auth:** admin (`orders.process`)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## 🔴 The endpoint moves the order as the system (#930)

```ts
export async function patchAdminOrderStatus(request, reply) {
  const order = await advanceOrderStatus(request.params.id, request.body);   // 🔴 no actor
  await recordAudit({ actorId: request.user.userId, ... });                  // the identity IS here
```

`transitionOrder` defaults to `{ kind: "system" }`, and `permitted()` short-circuits on it:

```ts
case "system":
  return null; // the worker acts as the workflow itself
```

Both admin checks are skipped. Measured, each contrasted with the identical move carrying a proper
admin actor:

| configured                                                                | over HTTP          | with an admin actor                             |
| ------------------------------------------------------------------------- | ------------------ | ----------------------------------------------- |
| `allowAdmin: false` — a worker-only move                                  | **200, performed** | refused, `order.transition_not_manual`          |
| `requiredCapability: "settings:manage"`, admin holds only `orders:manage` | **200, performed** | refused, `order.transition_capability_required` |

So the per-transition access control the engine exists to provide is advisory on the endpoint
operators use. S6 and S7 are written the way this should behave and skipped against #930.

**The existing test for this rule is green.** `test/integration/order-workflow.test.ts` has
_AC9 — an admin without the transition's capability is refused_, and it calls `transitionOrder`
directly with an admin actor. It proves the engine and never exercises the endpoint, which supplies a
different actor and takes a different branch. A guard tested with an input the production path never
produces.

## What the refusal does get right

An illegal move is a clean 409 whose message names where the order _can_ go — _"An order cannot go
from paid to delivered. From here it can go to: handed_to_courier, cancelled, refunded."_ That is the
half of acceptance criterion 1 that holds, and S2 asserts the destinations are listed, not just the
status: the list is what makes the error usable in a panel.

## The trail names the admin, but not on the order

A transition writes one `OrderEvent` with `metadata: { from, to, transition, actor }` — and `actor` is
`actor.kind` only, never `adminUserId`, so no `OrderEvent` ever names an individual. The `AuditLog`
does carry `actorId`. So the identity is recorded, on the security trail rather than on the order's
own timeline, and reconciling the two means matching on timestamp. That is acceptance criterion 3's
gap and it is part of #930.

The rest of AC3 — exactly one event per transition, effects firing once, a failing guard leaving
nothing behind, a post-effect failure leaving the state change standing — is proved in
`test/integration/order-workflow.test.ts` under AC3/AC4/AC5/AC11 and is not repeated.

| #   | Given / When                                                    | Then                                                                                                | Class                 |
| --- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | a legal move on a live order                                    | 200; the order's `stateKey` changes and one `OrderEvent` records the move                           | happy + round-trip    |
| S2  | 🔴 a move the graph does not permit                             | 409; the message lists the states it CAN reach (**AC1**)                                            | conflict              |
| S3  | an unknown order id; then a schema-invalid body on the same id  | 404; then **400** — Fastify judges the body before the handler looks the id up                      | notfound + validation |
| S4  | any successful move                                             | one `AuditLog` row, `order.status_change`, carrying the acting admin's `actorId`                    | round-trip            |
| S5  | no cookie; an admin without `orders.process`; a customer        | 401, 403, 403 — and the order unchanged                                                             | unauth + forbidden    |
| S6  | 🔴 a transition marked `allowAdmin: false`, invoked by an admin | 403 — **skipped, #930** (today 200, performed)                                                      | forbidden             |
| S7  | 🔴 a transition requiring a capability the admin lacks          | 403 — **skipped, #930** (today 200, performed)                                                      | forbidden             |
| S8  | 🔴 the `OrderEvent` after an admin's move                       | names the acting admin — **skipped, #930** (today `actor: "system"`, no id)                         | round-trip            |
| S9  | 🔴 `cancelled` for a placed order (#10: F-199)                  | 200 with a `reason`, which is kept on the order; **422** `order.cancel_reason_required` without one | happy + validation    |

S9 lives in `test/integration/order-cancel-and-return.test.ts`. One order moved by its own route is the
confirmation the cancel moves ask for; a bulk advance gives none and is still refused.

**Not applicable:** `list`, `ownership` (an admin order surface is instance-wide), `feature-gate`,
`locale`, `pii`, `ratelimit`.
