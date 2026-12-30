---
kind: migration
action: none
---

The table `google_identities` is dropped. It has been empty since `1.0.0-rc.6`, and nothing reads or
writes it: a Google link is a row of `external_identities`. People who sign in with Google notice
nothing.

The migration needs a short lock on `users` and gives up after five seconds instead of holding up
every sign-in behind a long query. If it fails for that reason, mark it rolled back
(`npx --no prisma migrate resolve --rolled-back 20270302090000_google_identities_dropped`) and run
the upgrade again.

**Rolling back** to `1.0.0-rc.6` works: it never asks for the table. `1.0.0-rc.5` and older do ask for
it, when two accounts are merged and when a person is erased, and would fail there. An instance that
must go back that far restores its backup.

Anything of your own that still reads `google_identities` must read `external_identities`
(`provider = 'google'`, `subject` is Google's `sub`) before this upgrade.
