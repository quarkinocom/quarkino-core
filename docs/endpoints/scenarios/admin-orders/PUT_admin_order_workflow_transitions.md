---
id: PUT /admin/order-workflow/transitions
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: [PUT /admin/order-workflow/states]
settings: []
i18n: error messages only
notes: "Upsert by key, and a FULL replace of the transition's effect lists. Every effect key is checked against the code registry; an unknown one is 422 naming it, and so is a `post.notify`/`post.notify_ops` argument naming an event this instance does not send (`order_workflow.unknown_event`, the boot check's own finding). `requiredCapability` is checked against the capability registry too."
---

# PUT /admin/order-workflow/transitions — declaring a move that may be made

- **Tier:** 3 · **Auth:** admin (`order_workflow.config`)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## It is an upsert and a full replace, and that combination bites

Sending a transition by an existing key replaces it whole. Omit `effectKeys` and the transition keeps
its key and loses its effects — which is how a refund transition becomes a state change that moves no
money. The workflow's coherence check catches the specific case where the lost effect was the only
route into a state's declared category, and answers 422 naming the state, the move and the effect, by
their labels (the raw keys stay in `details.fieldParams`):

> The state “Refunded” says that its orders are refunded, but the move “Order refunded” into it lacks
> the effect “Refunds the settled payment at its gateway, before anything is written”. Add that effect
> to the move, or change the state.

That refusal is worth knowing about because it is what stopped a mistake of exactly this shape while
this bundle was being written. S3 pins it. The general lesson — read the transition, edit it, write it
back whole — is in S2, which asserts that a round-tripped `PUT` of the existing body is a no-op.

## Two registries, both fail-closed

`effectKeys` are checked against the code registry and `requiredCapability` against the capability
registry, each 422 naming the field. An unknown capability is refused at configuration time, which is
the right place: a typo that became a requirement nobody can hold would lock the transition
permanently while looking configured. S5 asserts it.

## A capability configured here is enforced on the main admin path (#930, F-640)

The requirement this endpoint stores is applied by `permitted()`, and
`PATCH /admin/orders/{id}/status` reaches it as an admin: its handler passes the acting admin, with
their capabilities, as the actor. So a capability set here is honoured by the endpoint operators use.
Written up on `PATCH /admin/orders/{id}/status`.

| #   | Given / When                                                               | Then                                                                | Class              |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------ |
| S1  | a new transition between two existing states                               | 200; it appears in the graph and a live order can take it (**AC1**) | happy + round-trip |
| S2  | the existing `refund` transition read, then written back verbatim          | 200 and nothing changes — the read/edit/write round-trip is safe    | round-trip         |
| S3  | 🔴 the same transition written back without its `effectKeys`               | 422 naming the state whose category nothing would bring about       | validation         |
| S4  | `effectKeys: ["effect.does_not_exist"]`; then an effect in the wrong phase | 422 each, naming the offending key                                  | validation         |
| S5  | `requiredCapability: "finance:write_off"` — no such capability             | 422 `VALIDATION_FAILED` naming `requiredCapability`                 | validation         |
| S6  | no `key`; no `label`; `fromKey: "Bad Key"`; a stray property               | 400 `REQUEST_VALIDATION` each, naming the field                     | validation         |
| S7  | a second transition for a move that already has one                        | 409 — one rule per move                                             | conflict           |
| S8  | no cookie; an admin with `orders:manage` only                              | 401, 403                                                            | unauth + forbidden |

**Not applicable:** `notfound` (upsert), `list`, `ownership`, `feature-gate`, `locale`, `pii`,
`ratelimit`.

## In the reader's language (#221)

Each of `problems` carries `messageKey` (`order_workflow.<code>`) and `message`, the problem told in the reader's language; `code` and `detail` are unchanged, bar `no_initial_state`, whose `detail` is now empty (`test/integration/order-workflow.test.ts`).
