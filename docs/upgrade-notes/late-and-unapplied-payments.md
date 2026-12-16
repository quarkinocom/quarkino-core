---
kind: module
action: none
---

A payment that arrived is now either applied or put in front of an operator. Nothing is asked of an
instance; this is what changed, and what an operator will see.

- **A payment a gateway confirms after it was closed is confirmed.** A payer who cancelled and paid
  at the gateway all the same, a return that was read before the payer had paid, a gateway that said
  `failed` and then `paid`: the confirmation used to find the payment `FAILED` or `CANCELLED` and do
  nothing. Now a gateway's confirmation for the payment's own amount and currency confirms it, and
  what it was for is told: the order is paid, the wallet credited. An operator's confirmation still
  cannot reopen a payment that was refused (`409`); the payer pays again.
- **A second payment of something already paid is marked, not dropped.** When both attempts for one
  wallet top-up, order or other record are paid, the first is applied. The second is `CONFIRMED`,
  carries `opsFlag: payments.not_applied`, and the operators are sent `payments.needs_review` once,
  with the reason. The same for money that arrives for an order which can no longer be paid. Find
  them at `GET /admin/payments/transactions?opsFlag=payments.not_applied` and return the money at
  the gateway, or apply it by hand.
- **A paid top-up the wallet cannot take is marked.** A balance that reached the wallet's ceiling
  while the payer was at the gateway refuses the credit, and the payment stayed `PENDING` with
  nobody told. It still stays `PENDING` and credits nothing; it now carries
  `opsFlag: payments.apply_refused`, the operators are sent `payments.needs_review` once, and a
  browser back from the gateway is sent to `status=failed` where it was answered `422`. When there
  is room again, the gateway's next delivery (or the payer opening the return address again, or an
  operator confirming the payment at the queue) credits it and takes the mark off.
- **An order whose move to paid failed after its payment was confirmed is finished by the next
  delivery.** The payment was `CONFIRMED`, the order stayed unpaid, and the gateway's redelivery did
  nothing. The payment now carries `opsFlag: payments.follow_up_failed` and the operators are told;
  the gateway's next delivery of the same confirmation, or an operator pressing confirm on the
  payment again, moves the order and takes the mark off.
- **A wallet top-up stays open while one of its payments is.** A top-up with two payment attempts
  was closed when the first of them ended, so the second, once paid, credited nothing. It is closed
  with its last open attempt.
- **A new notification event, `payments.needs_review`,** for the operators (email, on by default,
  editable like any other). The upgrade's own synchronisation of the reference data adds it.
- **A browser back from a gateway is sent to `status=failed`, not `status=paid`,** when the payment
  was confirmed and not applied.

Payments closed before the upgrade that the gateway had collected are not found by it. To look for
them, compare the gateway's own list of successful payments with:

```sql
SELECT id, tracking_code, provider_key, provider_ref, status, amount_minor, currency_code,
       related_type, related_id
  FROM payment_transactions
 WHERE direction = 'IN' AND status IN ('FAILED', 'CANCELLED') AND provider_ref IS NOT NULL
 ORDER BY created_at DESC;
```

A payment that is in both lists is confirmed by having the gateway send its confirmation again (a
redirect gateway: open its return address again; Stripe: resend the event).

For a module author. A payable kind's `onConfirmed` and `afterConfirmed` may answer
`{ applied: false, reason }` where the record did not take the money, and a kind must answer that
where it used to return without writing: it may now be told of money for a record that was closed,
or that another payment has paid. `paymentsApi.confirmByRelay` answers two more members, `applied`
and `unapplied`.
