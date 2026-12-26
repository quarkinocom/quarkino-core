---
kind: migration
action: none
---

`20270212100000_entry_early_access_column` adds a column to `entries` that Postgres computes from each
entry's document, and rebuilds the index behind the lists of published entries. The table is rewritten under
a lock: for as long as it takes, no entry can be read or saved. Saves wait again, and reads do not, while
the index is built. Upgrade an instance with many entries at a
quiet hour, as for `requires_entitlement`.

Lists and their totals may get shorter afterwards: an entry still in early access, or limited to a role, is
no longer named or counted for a reader whose visit to its page is refused.
