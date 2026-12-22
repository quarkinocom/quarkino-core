---
kind: migration
action: none
---

One migration, `20270108110002_commerce__tax_class_is_active`, adds `tax_classes.is_active`, `NOT NULL`
with the constant default `true`. It rewrites no row and takes no long lock; every existing class stays
active, so nothing changes for an instance that upgrades.

A class can now be retired (`PATCH /admin/tax/classes/{id}` with `isActive: false`): it stays on every
product and rate that names it, and is refused to a product that does not. A class nothing names can
be deleted (`DELETE /admin/tax/classes/{id}`).
