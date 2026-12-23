---
kind: migration
action: required
---

One migration, `20270112100200_admin_reach`, adds a nullable column, `users.admin_reach_since`. No
row is read or rewritten.

**Before upgrading, decide whether invited members may reach the back office.** It is a behaviour (#181 B2, D-011 O2). From this release, accepting an
invitation whose role grants at least one capability makes the account an `ADMIN`, so the person can
sign in to the back office, where they act in that organisation only, with that role's capabilities.
Nothing changes for invitations accepted before the upgrade. The door closes again when the
person's last membership that reaches is removed, suspended or expires.

It is on by default. To keep invited members out of the back office, turn `organization_members_reach_admin` off for the
instance, or for one organisation.
