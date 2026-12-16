---
kind: migration
action: none
---

A payment keeps the gateway's own id of the charge that paid it, and one charge pays one payment.
Two migrations, and nothing to do.

- `payments__transaction_charge_id` adds `payment_transactions.provider_charge_id`: nullable, with
  no default, so no row is rewritten and the table is not locked beyond the catalogue change.
- `payments__transaction_charge_id_unique` builds a unique index on
  `(provider_key, provider_charge_id)` with `CREATE UNIQUE INDEX CONCURRENTLY`, alone in its
  migration, so payments are taken while it builds. Every existing row has no charge id, and rows
  without one are not held to the index, so **no existing row can collide** and the build has
  nothing to refuse. The column is written only by the release that brings it.
- If the build fails all the same (it was interrupted, or the column was written by hand between
  the two migrations and two rows of one provider carry the same id), Postgres leaves the index
  `INVALID` and the migration is marked failed. Nothing is settled wrongly meanwhile: an invalid
  index enforces nothing and blocks nothing. Find the rows, decide which payment the charge
  belongs to and clear it on the other, then drop the index and run the upgrade again:

  ```sql
  SELECT provider_key, provider_charge_id, array_agg(id) AS payments
    FROM payment_transactions
   WHERE provider_charge_id IS NOT NULL
   GROUP BY 1, 2 HAVING count(*) > 1;

  DROP INDEX CONCURRENTLY IF EXISTS "payment_transactions_provider_key_provider_charge_id_key";
  ```

  then `npx --no prisma migrate resolve --rolled-back 20261013171923_payments__transaction_charge_id_unique`
  and deploy again.

What it is for. A messenger's paid notice names its charge, and the messenger's answer about a
charge does not say which invoice it paid. A notice naming a charge that already paid another
payment now settles nothing: that payment keeps its status, carries
`opsFlag: payments.charge_reused`, and the operators are sent `payments.needs_review`. A second,
different charge reported for a payment that is already confirmed marks it
`payments.second_charge`. Payments confirmed before the upgrade carry no charge id and are not
checked against later ones.

Rolling back to the previous release: its code neither reads nor writes the column, and the index
does not constrain rows without a charge id, so both may stay.

For a module author: `paymentsApi.confirmByRelay` takes an optional `chargeId`.
