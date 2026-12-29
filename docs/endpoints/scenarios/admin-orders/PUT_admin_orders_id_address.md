---
id: PUT /admin/orders/{id}/address
auth: admin
feature: "—"
test: test/endpoint/admin/order-edit-admin.test.ts
dependsOn: ["GET /admin/orders/{id}/edit-policy"]
settings: []
i18n: error messages only
notes: "🔴 This endpoint had NO endpoint test at all — its only coverage was a direct setOrderAddress() call carrying field names the route's schema refuses. 400 on a missing address and on an unknown field, declared since #994. 🔴 Cross-ORGANISATION access is not refused (#1052) — measured and pinned."
---

# PUT /admin/orders/{id}/address — correcting where an order is going

- **Tier:** 2 · **Auth:** admin (`orders.edit`)
- **Test:** `test/endpoint/admin/order-edit-admin.test.ts`

## 🔴 The endpoint had no test, and the test it had proves less than it looks

The privacy property here is real and important: `shipTo` is tracked as `changed` rather than
`values`, because it is a person's address and an `Order` survives an erasure as a fiscal record, so
keeping the old value in the history would be the copy the erasure missed.

It was asserted once, in `test/integration/order-edit.test.ts`, by calling `setOrderAddress()`
**directly**. That function takes the address as `Prisma.InputJsonValue`, so nothing validates it —
and the existing scenario passes `{ line1, city, country }`, cast with `as never`. Those are not the
snapshot schema's field names, which are `address1`, `city`, `zip` and `countryCode`. Through the
endpoint that body is a **400**.

So the property had only ever been asserted about a blob no operator can send, written by a path no
operator uses. Every `/address` request in the rest of the suite is
`PUT /admin/orders/drafts/{id}/address` — a different route, a different policy.

S1 asserts the same property through the endpoint, with a body the schema accepts.

## The round-trip and the privacy are separate claims, measured separately

S1 asserts both that the address **landed** on the order and that the change record holds no part of
it. Neither implies the other, and sabotage proves it in both directions:

| Sabotage                                                 | which assertion fires                         |
| -------------------------------------------------------- | --------------------------------------------- |
| `shipTo: "changed"` → `"values"` in the history registry | the privacy half — the record keeps the value |
| the `updateOrder` call drops `shipTo`                    | the round-trip half — nothing landed          |

Without the round-trip, an implementation that stored nothing at all would satisfy the privacy check
perfectly.

## The 400s it refuses with, declared since #994

`{}` and `{ address: { line1, country } }` are each refused **400 `REQUEST_VALIDATION`**; the route
declares 200, 401, 403, 404 and 409. The second is exactly what the existing direct call would have hit
had it gone through here.

## 409 once the courier has it, and the address stays where it was

The route changes no money, so there is no invoice gate — but it is refused once the order is shipped,
because an address the parcel is not going to is worse than no correction. S3 asserts the refusal
**and** that the stored address is still the previous one; a 409 that had already written would be the
same 409.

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

| #   | Given / When                                 | Then                                                         | Class                    |
| --- | -------------------------------------------- | ------------------------------------------------------------ | ------------------------ |
| S1  | 🔴 a valid address on an editable order      | 200; `shipTo` holds it; the record says changed, not what to | happy + round-trip + pii |
| S2  | 🔴 no `address`; an unknown address field    | **400** ×2 — declared since #994; nothing written            | validation               |
| S3  | a shipped order                              | 409; the previous address untouched                          | conflict                 |
| S4  | an unknown order; no cookie; a garbage token | 404; 401; 401                                                | notfound + unauth        |

## A map pin and a second phone (#66)

Held in `test/endpoint/checkout/address-location.test.ts`.

| #   | Given / When                                        | Then                                         | Class        |
| --- | --------------------------------------------------- | -------------------------------------------- | ------------ |
| L9  | a number that is not one; then a pin and a landline | 422 by `secondPhone`; 200, kept on the order | `validation` |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `ratelimit`.
`forbidden` — asserted on the `edit-policy` document, with the one actor the read-only grant creates.
