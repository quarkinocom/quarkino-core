---
kind: migration
action: none
---

One migration, `20261218100000_entries_search_public_fields`, builds the entry search index only
from the fields the public may read (F-654). A field whose assignment names a read permission, and a
computed field that reads one, are no longer matched by `/search`, by the public list's `?q=`, by
the admin search or by the admin entry list's search, and the `/search` snippet no longer quotes
them. The migration rebuilds the vectors of every content type that has such a field, then runs
`ANALYZE entries`; the other types' vectors are unchanged. From now on, setting, changing or
removing a field's read permission or computation rebuilds that type's vectors in the same
transaction, so such a change on a type with very many entries takes as long as that rebuild.
Nothing is asked of an instance that upgrades.
