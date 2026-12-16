---
id: PUT /admin/orders/drafts/{id}/suppression
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-judgement.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: []
i18n: error messages only
notes: "🔴 The criterion is about WHERE the rule lives. Special-casing suppression to one transition leaves the existing coverage green — measured — and turns S2 red."
---

# PUT /admin/orders/drafts/{id}/suppression — a customer who hears nothing

- **Tier:** 3 · **Auth:** admin (`order_desk.process`)
- **Test:** `test/endpoint/admin/order-desk-judgement.test.ts`

## 🔴 The criterion is about the LAYER, so the scenario has to be about the layer

AC10: suppression silences the customer and not the ops copies, "**enforced in the notify effect
rather than at each caller** — the promise made was _this customer hears nothing about this order_,
which has to hold for a transition somebody adds next year".

A scenario that suppresses an order and drives **one** transition cannot tell the two designs apart.
A per-caller check on that transition passes it identically. The difference only appears on a
transition the scenario did not think of — which is the whole point, and which is why the wrong layer
is only wrong later.

S2 drives **three** transitions that each carry their own customer notification — `settle_payment`,
`hand_to_courier` and `ship` — and asserts no customer copy fired across any of them, with a premise
assertion that notifications fired **at all**, because "the customer heard nothing" is also true of a
run in which nothing was sent.

**Measured.** Replacing the effect's check with
`ctx.transition.key === "settle_payment" && ctx.order.notificationsSuppressed`:

|                                 | result                                                          |
| ------------------------------- | --------------------------------------------------------------- |
| `order-desk-provenance.test.ts` | **8 of 8 green**                                                |
| S2                              | **red** — `order.handed_to_courier` and `order.shipped` escaped |

The existing scenario drives `paid` only, so it is blind to exactly the failure the criterion names.

## What the promise actually rests on — four checks, not one

The comment at the effect says "enforced HERE rather than at each caller", and that is true **within
the order workflow**. Counted across the codebase, the promise is upheld by **four** independent
checks in three subsystems:

| Site                           | Path                           |
| ------------------------------ | ------------------------------ |
| `workflow/effects.ts:570`      | every order transition         |
| `order-edit.service.ts:204`    | an order edited after the fact |
| `claim/effects.ts:284`         | the returns workflow           |
| `reminders/scanners.ts:98,122` | the payment reminder sweep     |

All four are correct today — checked, along with every `notify` call that names an `orderNumber`; the
two that do **not** test suppression are both ops audiences and correctly so. Nothing is filed,
because nothing is broken.

What is worth writing down is the structure: **a promise enforced in four places is a promise the
fifth path does not inherit.** A new notification producer gets it only if its author remembers, and
the comment claiming a single enforcement point is the thing most likely to persuade them they need
not.

## The reason is refused by the service, not the schema

`draftOrderSuppressionBodySchema` cannot express "required only when `suppressed` is true", so an
absent `suppressed` is 400 from Fastify and a suppression with no reason is **422** from the service.
S3 asserts both, and that the order was not silenced by the refused call.

| #   | Given / When                                    | Then                                            | Class               |
| --- | ----------------------------------------------- | ----------------------------------------------- | ------------------- |
| S1  | `{ suppressed: true, reason }`                  | 200; who silenced it and why, on the row        | happy + round-trip  |
| S2  | 🔴 suppressed, then three notifying transitions | no customer copy on any; notifications did fire | round-trip          |
| S3  | `{}`; `{ suppressed: true }` with no reason     | 400; 422; still not suppressed                  | validation          |
| S4  | 🔴 no `If-Match`; an unknown draft; the actors  | **400** (declared since #994); 404; 401; 403    | validation + unauth |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`, `conflict`.
