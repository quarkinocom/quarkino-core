---
kind: migration
action: none
---

Two migrations (#222). Neither rewrites a row, and nothing is asked of an instance that upgrades.

- `20270124090000_audit_logs_target_index` builds an index on `audit_logs`, `CONCURRENTLY` and alone in its
  migration. Writes go on while it builds; on a long log it takes a while. If it is cut off it leaves an
  invalid index behind: drop `audit_logs_target_id_created_at_idx` and run the upgrade again.
- `20270126090000_transfer_jobs_saved_view` adds a nullable column to `transfer_jobs`, null on every job
  made before.

**Two behaviours to know of.**

- An operator who acts in one organisation is refused the sign-in attempts and the address blocks, reading
  and writing. Whoever acts in the instance's own organisation keeps them, so an instance with one
  organisation is not affected.
- The API keeps an idle connection for 100 seconds instead of 72. A proxy in front of it has to give one up
  sooner: Traefik does by default, at 90. If yours was told to keep them longer, shorten that
  (`docs/production-checklist.md`).
