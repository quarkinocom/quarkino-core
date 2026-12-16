# T30.50 — admin orders & the order-workflow engine

Endpoint QA for the ten endpoints of bundle #619: the five that configure the workflow graph, and the
five that read and drive an order through it. Closes #619.

58 scenarios, 54 green, 4 skipped. Ten scenario documents under
`docs/endpoints/scenarios/admin-orders/`; tests in `test/endpoint/admin/orders-and-workflow.test.ts`.

## Most of this surface was already proved, and this MR does not repeat it

Three integration files carry the behaviour, and referencing them rather than writing second tests is
the main structural decision here:

- `test/integration/order-workflow.test.ts` — the engine: the seeded graph, refusing a jump, a failing
  guard leaving nothing behind, an in-transaction effect rolling the move back, a post-effect failure
  leaving it standing, one event per transition, an order in a retired state, the coherence rules.
- `test/integration/admin-orders.test.ts` — the list contract in depth, including **page 2 continuing
  page 1**, plus the detail shape and the idempotent refund.
- `test/integration/coupon-release.test.ts` — twelve scenarios, including one that proves the release
  blocks on the order's **row lock** rather than merely interleaving.

What this MR adds is the route layer none of them touch: the guard on each of the ten, the schema
validation that runs before any handler, and the acceptance criteria that only mean anything end to
end.

## Acceptance criteria

- **AC1 — a transition the workflow forbids is refused, and an admin-seeded state is usable with no
  deploy.** Both halves hold. The refusal is a 409 naming the states the order _can_ reach. The seeding
  half is proved as one chain — seed the state, seed the edge, move a live order onto it — because
  proving the parts separately would not show they compose, and composing is the claim.
- **AC2 — a refund is capped at the card portion and never refunds twice.** Holds, and is asserted
  elsewhere. The cap is explicit in `allocateRefundForOrder` (`total − walletApplied`, then minus what
  is already refunded) and covered by `claim-refund-accounting.test.ts` and `wallet-checkout.test.ts`;
  the no-double-refund property is in `admin-orders.test.ts`. Referenced, not re-asserted.
- **AC3 — every transition round-trips an `OrderEvent` naming the acting admin, effects firing once.**
  Partly. One event per transition and the effect-once properties hold and are covered by the engine
  suite. The **naming** half does not: no `OrderEvent` ever names an individual, because the writer
  stores `actor.kind` only — and for an admin's move the kind recorded is `system`. Part of #930.
- **AC4 — deleting a state or transition still referenced by live orders is refused.** Holds, and the
  scenarios record _which rule_ does the work, because the two endpoints differ. The state delete
  counts live orders and names the number. The transition delete does not look at orders at all — its
  409 is about destination reachability, and an edge a live order could have taken is removed without
  objection when its destination stays reachable from elsewhere. The order is not stranded, so AC4's
  substance holds; it holds because of the reachability rule.

  I tried to construct the stranding case directly, by giving each destination a second route in so the
  reachability rule would stop objecting. The graph refused every one of those edits. A defect I could
  not reproduce is not a defect, so it is recorded as a positive result about the coherence rules.

## Defect filed

| issue                                                                         | severity              | what                                                                                                                                                                              |
| ----------------------------------------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#930](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/930) | high, security-review | `PATCH /admin/orders/{id}/status` and `POST /admin/orders/{id}/refund` move the order **as the system**, so the workflow's `allowAdmin` and `requiredCapability` checks never run |

`patchAdminOrderStatus` calls `advanceOrderStatus(id, body)` with no actor, though the admin's identity
is in hand and used two lines later for the audit row. `transitionOrder` defaults to
`{ kind: "system" }`, and `permitted()` has `case "system": return null`. Measured, each contrasted
with the identical move carrying a proper admin actor:

| configured                                                                | over HTTP          | with an admin actor                             |
| ------------------------------------------------------------------------- | ------------------ | ----------------------------------------------- |
| `allowAdmin: false` — a worker-only move                                  | **200, performed** | refused, `order.transition_not_manual`          |
| `requiredCapability: "settings:manage"`, admin holds only `orders:manage` | **200, performed** | refused, `order.transition_capability_required` |

**The existing test for this rule is green.** `order-workflow.test.ts` has _AC9 — an admin without the
transition's capability is refused_, and it calls `transitionOrder` directly with an admin actor. It
proves the engine and never exercises the endpoint operators use, which supplies a different actor and
takes a different branch. A guard tested with an input the production path never produces.

The refund endpoint shares the omission. There it is latent rather than live: the seeded transition
requires `orders:manage`, which every admin reaching the route already holds, so the default install
has no hole. It opens the moment an operator narrows that capability — which is what the engine is
for, and `legacy-aliases.ts` already carries `order_refund_resolve:manage` as a separable grant.

## Behaviour recorded rather than filed

- 🔴 **Retiring a state takes every transition into it, in one 200.** Deleting the `refunded` state
  removes the `refund` transition with it and says nothing. The neighbouring endpoint **refuses** to
  remove that same edge directly, naming the state that would become unreachable. Both are defensible
  in isolation; the operator gets a hard refusal for the smaller action and no warning for the larger.
  Same reasoning as the shipping-method cascade in T30.41: the cascade is correct, the silence is the
  cost, and the scenario counts what goes.
- **A `PUT` to either workflow endpoint is a full replace, not a patch.** Omitting a state's flags
  resets them; omitting a transition's `effectKeys` keeps the key and loses the money. The coherence
  check catches the specific case where the lost effect was the only route into a state's declared
  category — which is how it caught me while writing this bundle. Each endpoint has a scenario
  asserting that a verbatim read/edit/write round-trip is a no-op, which is the property a client
  needs to edit one field safely.
- **Two mechanisms answer "you cannot refund this."** No edge to `refunded` is a 409 from the graph,
  before any guard runs; an order that can reach it but has no reversible payment is a 422 from
  `guard.payment_settled`. Asserted separately, so adding the edge without the guard running would be
  noticed.

## Sabotage

Three runs, each restored with `git checkout --` against an explicit path and verified byte-identical
to HEAD afterwards. Two of the three results are worth more than the pass/fail.

| broken                                               | result                        |
| ---------------------------------------------------- | ----------------------------- |
| `permitted()` no longer consulted at all             | **all 58 green**              |
| the live-order count on the state delete forced to 0 | red — but see below           |
| the `OrderEvent`'s recorded actor kind falsified     | red, on the timeline scenario |

**Deleting the permission check entirely changed no endpoint result.** That is #930 from the other
direction and it is the cleanest statement of it: the check is already inert on this surface, so
removing it is invisible to every scenario that goes through the API. The four skipped scenarios are
the ones that would have caught it, and they are skipped because they describe behaviour that does not
exist yet.

**The AC4 guard is shadowed by a second rule that produces the same status.** With the live-order
count forced to zero, `DELETE /admin/order-workflow/states/paid` still answered **409** — because the
reachability rule refuses it too, for an entirely different reason:

```
expected 'No route leads to "handed_to_courier"…' to match /1 order/
```

The scenario caught it only because it asserts the message names the count. A status-only assertion —
`expectError(res, 409)` — would have stayed green with acceptance criterion 4's guard deleted. That is
the argument for asserting the _reason_ on any refusal that more than one rule can produce, and this
surface has several: the state delete has two rules answering 409, and the refund has a 409 from the
graph and a 422 from a guard for what an operator would call the same refusal.

## The typecheck caught one thing again

`npm run typecheck` failed on a helper parameter typed `string[]` where `asAdminWithCapability` wants
`readonly Capability[]` — a union of 41 literals. The area suite was 58-for-58 green at the time. This
is the second bundle in a row where the strict test tsconfig found something no test run could, and it
is the same shape as the last one: not a registry the area run never looks at, but the very file it
just declared green.

## Fast check

| step                                  | result                          |
| ------------------------------------- | ------------------------------- |
| `npm run typecheck`                   | clean                           |
| `npx vitest run test/endpoint/admin`  | 57 files, 946 passed, 4 skipped |
| `npx vitest run test/endpoint/_meta/` | 21 files, 146 passed            |

## Skipped scenarios

Four, all against #930, all written the way the endpoint should behave:

| scenario                                                                            |      |
| ----------------------------------------------------------------------------------- | ---- |
| `PATCH /status` S6 — a transition marked `allowAdmin: false` is refused to an admin | #930 |
| `PATCH /status` S7 — a transition requiring a capability the admin lacks is refused | #930 |
| `PATCH /status` S8 — the `OrderEvent` names the acting admin                        | #930 |
| `POST /refund` S6 — a capability-gated refund is refused to an admin without it     | #930 |
