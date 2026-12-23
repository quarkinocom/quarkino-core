---
kind: migration
action: none
---

Places (`divisions`) gain four columns and a database extension. The migration
`20270115090001_division_search_and_retirement`:

- creates the `pg_trgm` extension, if it is not there. It is a trusted extension on PostgreSQL 13
  and later, so the database owner the migrations run as may create it. On a managed database that
  limits extensions, allow `pg_trgm` before upgrading;
- adds `source_key` (unique), `pack_key`, `is_active` (true for every existing row) and
  `search_text`;
- adds triggers that keep `search_text` as every name of the place, in every locale, normalised.
  It is filled for every existing place, and a trigram index is built over it.

The table holds the kernel's places when this runs (about 1,500 rows), so the index builds take a
moment. Nothing else needs doing: the admin search reads the new column, and a place stays active
until an operator retires it with `PATCH /admin/divisions/{id}` `{isActive: false}`.
