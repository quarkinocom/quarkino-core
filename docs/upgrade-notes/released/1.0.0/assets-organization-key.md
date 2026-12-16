---
kind: migration
action: none
---

`20260929120000_assets_organization_key` adds a unique index on `assets (organization_id, id)`. It
is the key a module's row points at, so the database refuses a reference that joins two
organisations (D-004 rule 7, docs/data-contract.md). `id` is already the primary key, so no
existing row can violate it.

It is built without `CONCURRENTLY`: writes to `assets` wait while it builds, and reads do not.
