---
id: GET /admin/orders/{id}/edit-policy
auth: admin
feature: "—"
test: test/endpoint/admin/order-edit-admin.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "🔴 The desk operator may read this policy for any order and may not act on it — the read-only grant asserted as an asymmetry across all four routes. The widening that breaks it is invisible to every other suite (#1054). 🔴 Cross-ORGANISATION access is not refused (#1052) — measured and pinned."
---

# GET /admin/orders/{id}/edit-policy — what this order still allows

- **Tier:** 3 · **Auth:** admin (`orders.view`)
- **Test:** `test/endpoint/admin/order-edit-admin.test.ts`
- **Also covered by:** `test/integration/order-edit.test.ts` — the M39 T39.1j pass

## What is already tested, and is deliberately not tested again

The structural acceptance criterion lives there and is the best scenario on the surface: _"AC8 — the
policy follows a state's FLAGS, proved on a state invented here"_ creates an `awaiting_collection`
state that did not exist when the policy was written and watches the policy follow its flags. A switch
on `stateKey` passes every other test and has no opinion about a state a shop invents.

_"a terminal state, and a state the workflow forgot, are both uneditable"_ covers AC7, and _"the policy
is a pure function of the flags and the invoice"_ covers the function directly. None of it is repeated
here.

## 🔴 The desk may be told, and may not act

`order_desk:manage` is MANAGE over `order_desk` plus `readOnlyResources: ["orders", "inventory"]`, so
the desk operator holds `orders.view` and cannot hold `orders.edit`. The comment in
`legacy-aliases.ts` says why: the desk has to see what it is selling and must not be able to edit what
is behind it.

S4 asserts that with **one** actor across all four routes — reads the policy 200, refused 403 by the
address, the add and the remove — because four separate actors would prove four unrelated facts and
the property here is the gap between the read and the writes.

Sabotaged by moving `orders` from `readOnlyResources` into `resources`, which is the one-word version
of the regression:

| Suite                                 | under the sabotage |
| ------------------------------------- | ------------------ |
| `test/integration/order-edit.test.ts` | 14 passed          |
| `test/endpoint/_meta/`                | 146 passed         |
| `test/unit`                           | 1903 passed        |
| this scenario                         | red                |

An order-desk operator could edit, re-price and remove lines from any settled order in the shop, and
nothing said so. Filed as **#1054** — this scenario covers one alias of five, and the issue asks for
the registry-style guard over all of them.

## The 404 is worth asserting because the neighbour's absence is too

This route declares 404 and answers it. `GET /admin/orders/{id}/payment-links`, on the same router,
declares none and answers an unknown order with an empty list. Both are deliberate; neither is the
router's default, which is why each is pinned on its own document.

## 🔴 An order belonging to another organisation — #1052

The admin order **list** is narrowed by `request.adminUser.organization.id`. Every by-id handler here
resolves through `loadEditableOrder` → `findOrderById(request.params.id)`, with no organisation
clause. Lane 5 measured the read, close and reopen family and called it a floor; this bundle measured
the rest of it, and the rest of it **writes**:

| request                                        | answer | and what it did to their data             |
| ---------------------------------------------- | ------ | ----------------------------------------- |
| `GET /admin/orders/{theirs}/edit-policy`       | 200    | —                                         |
| `PUT /admin/orders/{theirs}/address`           | 200    | their `shipTo` is replaced                |
| `POST /admin/orders/{theirs}/lines`            | 201    | 2 lines → 3, `totalCents` 100000 → 125000 |
| `DELETE /admin/orders/{theirs}/lines/{lineId}` | 200    | their line is gone                        |

The status is the smaller half of each row; every write scenario reads the foreign order back and
asserts the change landed. Not fixed here — `findOrderById` is a shared authorisation boundary and
#1052 is where it is being decided. Each assertion carries the value to expect once it is.

**The contrast is what makes it a missing boundary rather than an absent one.** The line removal
_does_ refuse a line belonging to another **order**, 404, and leaves it in place. One handler, one
lookup, two boundaries — and only the narrower of the two was ever written down.

| #   | Given / When                                  | Then                                             | Class     |
| --- | --------------------------------------------- | ------------------------------------------------ | --------- |
| S1  | an unpaid, unfulfilled order                  | 200; lines and address both editable; no refusal | happy     |
| S2  | an order id that does not exist               | 404                                              | notfound  |
| S3  | no cookie; a garbage token; `settings:manage` | 401; 401; 403                                    | unauth    |
| S4  | 🔴 one `order_desk:manage` actor, four routes | reads 200; address, add and remove all 403       | forbidden |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`, `conflict`,
`validation` — the route takes no body.
