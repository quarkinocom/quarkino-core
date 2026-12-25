---
kind: migration
action: none
---

A refund the payment gateway announces on its own (made from its dashboard, or by a dispute) is now
counted at the gateway's figure, part or whole, and written as a refund attempt whose reference
source is the new value `NOTICE`. The migration adds that one value to the `refund_ref_source`
enum; no table is read or rewritten, and no row changes.

Rows written before the upgrade are left as they are. Until now, a notice for the whole moved the
order to refunded without raising its refunded total, so an order refunded in full from the
dashboard may still say less was refunded than was, and the sales and tax reports count the rest as
income. This read-only query lists the candidates, to compare with the gateway's own record of each
payment:

```sql
SELECT id, order_number, currency, refunded_cents, total_cents - wallet_applied_cents AS card_cents
FROM orders
WHERE payment_status = 'REFUNDED'
  AND payment_intent_id IS NOT NULL
  AND refunded_cents < total_cents - wallet_applied_cents;
```

An order refunded only in part from the dashboard before the upgrade has its refunded total right,
but no attempt to date it: the sales and tax reports already show that money as
`undatedRefundedMinor`.

Going back to the previous release after the upgrade: a refund attempt with `NOTICE` is a row the
previous release cannot read. Of its reads, the customer's data export takes every column of an
order's refund attempts, and fails for a customer who has one; the rest select other columns, or
only attempts still waiting for an answer, which a notice's never is. See
[`upgrade.md`](../upgrade.md#the-previous-release-on-the-newer-database).
