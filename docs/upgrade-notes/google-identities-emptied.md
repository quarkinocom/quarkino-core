---
kind: migration
action: none
---

The rows left in `google_identities` are deleted. They were copies nothing has written since
`1.0.0-rc.2` and nothing reads: a Google link is a row of `external_identities`. People who sign in
with Google notice nothing. The empty table stays for this release and the next one drops it.

**Rolling back** to `1.0.0-rc.5` works: it finds the table, empty, and signs people in from
`external_identities` as before. The deleted rows are not restored by a rollback; take them from the
backup if something of your own still reads them.
