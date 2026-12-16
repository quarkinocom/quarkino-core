# T7A.7 — sabotage, and the correction the seed forced

Three breaks against the committed T7A.7 tree (`daa25799`), each predicted by
name first, each restored with `git checkout --` and verified by `sha256sum -c`.

Baseline: **21 passed** in `workflow-meaning.test.ts`.

---

## Sabotage U — the settle transition stops marking the order paid

Removed `"effect.mark_paid"` from the seed's `settle_payment` effect list.

**Predicted: the `paid` half of the seed check fails, naming the state; the
`REFUNDED` half stays green.** **Got exactly that**, plus the write-path cases,
which is explained below rather than glossed:

```
× 🔒 the corpus: several states claim `paid`, and ONE edge makes it true
× 🔒 no `paid` claim in the seeded workflow is unbacked
    AssertionError: expected [ { state: 'paid', …(3) } ] to deeply equal []
✓ 🔒 no REFUNDED claim in the seeded workflow is unbacked
```

## Sabotage V — the refund route stops refunding the payment

Removed `preEffectKeys: ["pre.refund_payment"]` from the seed's `refund`
transition.

**Predicted: the mirror — the `REFUNDED` half fails and the `paid` half stays
green.** **Got: 4 failed | 17 passed**, and the two halves are disjoint:

|                                 |  U  |  V  |
| ------------------------------- | :-: | :-: |
| no `paid` claim is unbacked     | 🔴  | 🟢  |
| no `REFUNDED` claim is unbacked | 🟢  | 🔴  |

That disjointness is the DoD's requirement and it is the point: two rules, two
independent pieces of evidence. If one break reddened both, one fix could
satisfy both and neither would be tested.

### Why the write-path cases redden under both

Once the SEED is unbacked, every workflow write is refused — the rule judges the
whole graph as it would be after the write, and the graph is already lying
before the write starts. That is correct rather than incidental: a workflow that
claims something nothing does cannot be edited further **except by an edit that
fixes it**, since only a write whose resulting graph is coherent is accepted.
Recorded because it looks like collateral damage in the failure list and is not.

---

## Sabotage W — the issue's own literal reading

Not a break in the code this task wrote: the rule reverted to what **#700 asks
for in words** — "a state declaring `paid: true` with no inbound transition
carrying `effect.mark_paid`" — by dropping the boundary condition.

**Predicted: the seed's `paid` check fails, listing the states that INHERIT
paidness.** **Got: 4 unbacked claims in the shop's own default workflow.**

```
AssertionError: expected [ { …(4) }, …(3) ] to deeply equal []
```

`handed_to_courier`, `shipped`, `out_for_delivery` and `delivered` all carry
`paid: true` and none is entered by the transition that settles the money —
because an order does not stop being paid when it is packed. **The literal rule
refuses the workflow this shop ships with.**

So the rule is on the BOUNDARY: an edge that takes an order from not-paid to
paid must be the edge that marks it paid; inside the region there is nothing to
prove. The DoD's first line — _the seeded default passes the refusal unchanged,
asserted, not assumed_ — is what turns that from a preference into the only
available reading, and asserting it against the seed is what made the difference
visible before the rule shipped rather than after.

The boundary form also catches something the literal form cannot see at all: a
paid state orders are created **directly into** has no inbound edge to inspect,
and an order created there was never marked paid by anything.

---

## Restore

```
git checkout -- prisma/seed/order-workflow.ts
git checkout -- src/services/order/workflow/workflow.service.ts
sha256sum -c …/t7a7-baseline.sha256   →  OK
```

---

## AC2 — the twelve wrong-list pairs

Four kinds (`guard`, `pre`, `effect`, `post`) × three wrong slots each, generated
rather than written out, so a fifth kind is covered the day it is added:

| a key of kind | put in                | reported as                                                            |
| ------------- | --------------------- | ---------------------------------------------------------------------- |
| `guard`       | pre / effect / post   | _"`guard.payment_settled` is a guard-effect … move it to `guardKeys`"_ |
| `pre`         | guard / effect / post | _"`pre.refund_payment` is a pre-effect … move it to `preEffectKeys`"_  |
| `effect`      | guard / pre / post    | _"`effect.mark_paid` is an effect-effect … move it to `effectKeys`"_   |
| `post`        | guard / pre / effect  | _"`post.notify` is a post-effect … move it to `postEffectKeys`"_       |

Each case asserts the message does **not** say `unknown_effect`, and a
thirteenth case asserts an actually-unknown key still does — otherwise the split
could be satisfied by renaming one message.
