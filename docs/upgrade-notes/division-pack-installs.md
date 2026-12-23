---
kind: migration
action: none
---

# Division packs: the record of what an instance installed

The migration `20270115090002_division_pack_installs` adds one table, `division_pack_installs`, and
its status type. It is empty after the upgrade and holds a row only for a pack an operator, a recipe
or the command line installs. Nothing else changes: no pack is installed by the upgrade, and the
tree stays as it was.

From this release on, `quarkino upgrade` queues an update for each installed pack whose version
differs from the one the image carries, and lists them as `divisionPacksQueued` in its result. The
worker applies each update; an operator's edits to the pack's places are kept.
