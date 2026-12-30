---
kind: migration
action: none
---

`20270301090000_storage_migration_activated` adds the nullable column `storage_migrations.activated`: what a move
between storage locations switched. No row is rewritten. A move that ended before the upgrade has it in its audit
row alone, and answers `activated: null`.
