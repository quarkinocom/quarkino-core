---
kind: migration
action: none
---

`20270108110004_storage_migrations` adds two empty tables. `storage_migrations` records each
migration of stored files between two locations (System, Storage). `storage_migration_items` lists
the objects each migration moved, which is what its separate "remove the source's copies" step
works from. A partial unique index allows one migration in flight at a time. Nothing moves until an
operator asks for it.

The capability `storage:migrate` (start and cancel a migration, and remove a completed migration's
source copies) reaches the `super_admin` and `developer` roles by the upgrade. A custom role does
not receive it.

New metrics on `GET /metrics`: `quarkino_storage_fallback_reads_total` and
`quarkino_storage_mirror_failures_total`. Both stay at zero until a fallback or a mirror location is
set. Alert on any increase of either (see the production checklist).
