---
kind: migration
action: none
---

A broadcast keeps the counts it ended with on its own row, so they outlive the purge of its
deliveries (the delivery log's retention, ninety days by default). One migration, and nothing to
do.

- `20261014062040_broadcasts_final_counts` adds `final_total`, `final_sent`, `final_failed` and
  `final_skipped` to `broadcasts`: nullable, with no default, so no row is rewritten and the
  release before reads the table as it did.
- The same migration fills them for every broadcast that had already ended (`SENT`, `CANCELLED` or
  `FAILED`) with none of its deliveries waiting, from the deliveries that are there. One `UPDATE`
  over `broadcasts`, each row counted through the index on `(broadcast_id, status, id)`.
  `broadcasts` arrives in the same release, so no instance has a broadcast old enough for its
  deliveries to have been purged; nothing is given counts of zero for that reason. A broadcast
  that ended with a delivery still waiting is given its counts when that delivery settles.

What changes for a client of the API: every broadcast in an answer of `/admin/broadcasts` carries
`counts.final`, `true` where the counts are the ones it ended with and no longer change, `false`
where they are its deliveries' as they stand. A broadcast that ended reads as it ended after its
deliveries are purged, where it read as five zeroes.

Rolling back to the previous release: its code neither reads nor writes the four columns, which may
stay. A broadcast that ends while the previous release runs keeps no counts, and its counts are
read from its deliveries again once this release is back.
