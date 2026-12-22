---
kind: migration
action: none
---

`20270108110003_storage_panel_locations` adds the empty table `storage_locations`, which holds the
S3-compatible storage locations an operator configures in the panel (System, Storage). With no row
there, the environment configures every location, as before; nothing is asked of an instance that
upgrades.

The capabilities `storage:status` (read where files are stored) and `storage:configure` (change the
locations, their credentials and the private location) reach the `super_admin` and `developer`
roles by the upgrade. A custom role receives neither: grant them to the roles that should read or
change storage.
