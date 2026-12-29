---
kind: migration
action: none
---

`20270221090000_entries_search_text_column` adds a column to `entries` that Postgres computes from each
entry's title, reference and tagline, and the catalogue's search and the search box compare it instead of
working the text out for every match. The table is rewritten under a lock: for as long as it takes, no
entry can be read or saved. Measured with PostgreSQL 17's default settings on a busy desktop machine,
about 30 seconds for 100 000 entries, most of it rebuilding the table's indexes. Under 5 000 entries it is
a second or two. Upgrade an instance with many entries at a quiet hour, with free disk for a second copy of
the table and its indexes while the rewrite runs. `ANALYZE` follows, and
`20270221090100_entries_search_text_stored_index` then builds the column's index without blocking a save
(about a second for 100 000 entries).

**Going back to `1.0.0-rc.4`** needs nothing. It does not know the column, Postgres fills it whatever wrote
the row, and the two indexes its own search reads are still there. They cost a save about 0.04 ms, and a
later release drops them.
