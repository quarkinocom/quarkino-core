---
kind: migration
action: none
---

`20260929173922_instance_upgrades` adds two tables, and changes no existing one:

- `instance_upgrades`, the history `quarkino upgrade` writes: one row per run, from which version to
  which, how it ended, and what it applied. Its newest release row is the version preflight judges
  the next upgrade from.
- `installed_schedulers`, empty until #1283: the job schedulers the worker installed from module
  manifests.
