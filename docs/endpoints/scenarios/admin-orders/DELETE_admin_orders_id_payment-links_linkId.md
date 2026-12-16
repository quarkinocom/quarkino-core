---
id: DELETE /admin/orders/{id}/payment-links/{linkId}
auth: admin
feature: "—"
test: test/endpoint/admin/order-payments-desk.test.ts
dependsOn: ["POST /admin/orders/{id}/payment-links", "GET /admin/orders/{id}/payment-links"]
settings: []
i18n: error messages only
notes: "🔴 A link belonging to ANOTHER order is refused 404 and asserted still live afterwards — the refusal and the non-effect are different claims, and only the second one catches a revoke-then-check handler."
---

# DELETE /admin/orders/{id}/payment-links/{linkId} — revoking a link

- **Tier:** 2 · **Auth:** admin (`order_desk.process`)
- **Test:** `test/endpoint/admin/order-payments-desk.test.ts`
- **Also covered by:** `test/integration/order-payments.test.ts` — `AC9` asserts the revoke is audited
  and that the audit metadata never contains the token.

## 🔴 The cross-order refusal is two claims, and the usual test only makes one

S3 mints a link on order B and tries to revoke it through order A's path. The 404 is half of it. The
other half is reading B's link back and asserting it is still `live`.

A handler that revoked by `linkId` alone and only afterwards noticed the order did not match would
answer exactly this 404 and have already killed a live link — a customer's payment page going dead
because an operator mistyped an order id, with the audit trail saying the revoke was refused. The
status alone cannot see that, and the status alone is what a cross-boundary test usually asserts.

This is the ownership scenario for these four endpoints. There is no customer-facing owner on the
surface — the whole of it is `admin` — so the boundary that matters is **order to order**, not user to
user.

The implementation is in fact a single `updateMany` scoped by `{ id, orderId, revokedAt: null }`,
which is the shape that makes the two claims one operation. The assertion is what keeps it that way.

## A second revoke is 404, not a second success

S2 revokes twice; the second is refused. An idempotent revoke would be a defensible design and it is
not this one — and a 200 on the second call would mean the operator cannot tell _I revoked it_ from
_somebody else already did_, on the one action here a customer notices immediately.

The same `revokedAt: null` clause is what produces this, so S2 and S3 are two consequences of one
line, asserted separately because they would not fail together.

## The response repeats the list, without the list's cache directive

The 200 body is the same `{ links: [...] }` that `GET /payment-links` returns, from the same
`listPaymentLinks`, and this handler sets no `cache-control`. Recorded on the GET document; harmless
today because nothing in the payload is payable.

| #   | Given / When                                           | Then                                          | Class              |
| --- | ------------------------------------------------------ | --------------------------------------------- | ------------------ |
| S1  | a live link on this order                              | 200; `revokedAt` set; the list says `revoked` | happy + round-trip |
| S2  | revoking the same link again                           | 404                                           | conflict           |
| S3  | 🔴 a link belonging to another order                   | 404; **and that link is still `live`**        | ownership          |
| S4  | an unknown link; no cookie; garbage token; orders-only | 404; 401; 401; 403; the link still `live`     | notfound + unauth  |

**Not applicable:** `list`, `feature-gate`, `locale`, `pii`, `ratelimit`, `validation`.
