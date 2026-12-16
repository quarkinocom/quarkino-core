---
kind: migration
action: required
---

The migration history restarts once more at one baseline, `00000000000000_baseline`: the previous
baseline and the three migrations after it, up to `20261006165117_cart_one_line_per_unit`, as one.
It produces the same database, verified class by class against the chain it replaces. This is the
last time: `prisma/migrations/RELEASED.lock` now names the baseline with its checksum, and a
released migration is never edited or removed again.

A database that applied the old chain cannot deploy the baseline, because `migrate deploy` finds a
history the folder no longer holds. No release was cut from the old chain, so the only databases it
reaches are development ones and the stage box, and they are recreated, never upgraded:

1. Drop the database and create it empty.
2. `npm run data:install -- --profile dev` (or, on a stage box, `quarkino install` with the compose
   bundle), which deploys the baseline and installs.

Test databases need nothing: the suite rebuilds one whose history is not a prefix of the folder,
and says why. An instance installed from this release or a later one is unaffected, and every later
migration upgrades it in the usual way.
