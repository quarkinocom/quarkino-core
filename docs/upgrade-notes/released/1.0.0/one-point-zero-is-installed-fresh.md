---
kind: migration
action: none
---

1.0.0 is the first release, and it is **installed, not upgraded to**. The notes this release lists
were written while the product was built, before any instance existed outside development and the
stage box: each describes a change that a fresh install already contains, and asks nothing of it.
Read them as the record of what 1.0.0 is made of.

The one upgrade that reaches 1.0.0 is from a release candidate (`1.0.0-rc.1`, `1.0.0-rc.2`), which
the stage box ran. It applies no migration: the candidates and the release share one baseline. From
1.0.0 on, an instance upgrades in the usual way ([`upgrade.md`](../../../upgrade.md)), and a release
candidate is no longer a version to upgrade from.
