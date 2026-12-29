---
id: DELETE /admin/orders/{id}/lines/{lineId}
auth: admin
feature: "—"
test: test/endpoint/admin/order-edit-admin.test.ts
dependsOn: ["POST /admin/orders/{id}/lines", "GET /admin/orders/{id}/edit-policy"]
settings: []
i18n: error messages only
notes: "🔴 A line belonging to ANOTHER order is refused 404 and asserted still present — and the sabotage that breaks it leaves the whole M39 pass green. 🔴 Cross-ORGANISATION access is not refused (#1052) — measured and pinned."
---

# DELETE /admin/orders/{id}/lines/{lineId} — removing a line

- **Tier:** 1 · **Auth:** admin (`orders.edit`)
- **Test:** `test/endpoint/admin/order-edit-admin.test.ts`
- **Also covered by:** `test/integration/order-edit.test.ts` — `AC3 — an edit that lowers it records
what is refundable, and refunds nothing`, which is the money property and goes through this route.

## 🔴 The cross-order refusal is two claims, and only one of them was ever made

S1 removes order B's line through order A's path. The 404 is half of it; the other half is that B's
line is still there.

A handler that deleted by `lineId` alone and only afterwards noticed the order did not match would
answer exactly this 404 and have already removed a line from a **settled** order — changing what a
customer is recorded as having bought, with the audit saying the removal was refused. On this surface
that is not a tidiness problem: the settlement figures are derived from the lines, so the order's
refundable amount moves with it.

Sabotaged by replacing the in-order lookup with a bare `findUnique` on the line id:

| Suite                                 | under the sabotage |
| ------------------------------------- | ------------------ |
| `test/integration/order-edit.test.ts` | **14 passed**      |
| this scenario                         | red                |

The implementation is correct — it finds the line among the loaded order's own lines, which is the
shape that makes the two claims one operation. Nothing was asserting that it stayed that shape.

## A second removal is 404, and so is an unknown line

S2 covers both in one scenario because they come from the same lookup. A 200 on the second call would
mean the operator cannot tell _I removed it_ from _somebody else already did_, on a record that is
being used to work out what to refund.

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

| #   | Given / When                              | Then                                         | Class     |
| --- | ----------------------------------------- | -------------------------------------------- | --------- |
| S1  | 🔴 a line belonging to another order      | 404; **and that order still has both lines** | ownership |
| S2  | an unknown line; then the same line twice | 404; 200; 404                                | notfound  |
| S3  | no cookie; a garbage token                | 401; 401; nothing removed                    | unauth    |

**Not applicable:** `list`, `feature-gate`, `locale`, `pii`, `ratelimit`, `validation` — no body.
`forbidden` — asserted on the `edit-policy` document.
`conflict` — the "an order must keep one line" refusal is the existing pass's, through this route.

## 🔴 The piece of a removed line comes back (#1350)

The removal released the line's piece, and a release moves only a piece that is **held**. On an
order whose state commits stock the piece is **sold**, so the line went and the piece stayed sold
for ever. A line of a kind that holds stock now returns its piece as a cancelled sale does, with its
movement, and to the unit the line names; a line still merely held is released as before. A service
line never took the piece it names, and returns nothing. Held in
`test/endpoint/admin/order-desk-variants.test.ts`.

| #   | Given / When                                                             | Then                                                                           | Class      |
| --- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ---------- |
| V9  | a variant's line on a placed order, removed                              | 200; that size is back in stock, the other never moved                         | round-trip |
| V10 | 🔴 a sold piece's line and a service line naming the same piece, removed | the service line returns nothing; the piece's own line returns it, +1 movement | round-trip |

## What is paid and owed moves with the total (#79)

Written in the edit's own transaction, under the order's lock. Tested in
`test/integration/order-edit-settlement.test.ts`.

| #   | Given / When                           | Then                                                                          | Class |
| --- | -------------------------------------- | ----------------------------------------------------------------------------- | ----- |
| M1  | 🔴 a deposit that now covers the total | settled by the settling move: `PAID`, the next state                          | happy |
| M2  | a deposit past the new total           | the same; the rest in `moneyByHand.dueCents`, and nothing goes back by itself | happy |
| M3  | 🔴 an order paid by store credit       | stays `PAID`; `refundableCents` says what is over                             | happy |
