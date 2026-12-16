---
kind: migration
action: none
---

`20261010222526_idempotency_records` creates one table, `idempotency_records`, and touches no
existing one. Nothing is asked of an instance that upgrades.

The table holds what a write answered when its request carried an `Idempotency-Key` header, so
that a repeat is answered the same and the write happens once
(`docs/api-contract-standards.md` §8). Two routes use it in this release, the wallet's transfer
and the start of a top-up, and only for requests that send the header.

A record is kept for seven days and then removed by the retention sweep. The new setting
`security_idempotency_retention_days` (group `security`) changes that; it cannot go below one day.
