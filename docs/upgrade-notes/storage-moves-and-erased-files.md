---
kind: migration
action: none
---

`20270210090000_storage_item_key` adds an index on `storage_migration_items.key`, so that deleting a file
can ask which storage move left a copy of it at its source. The table holds one row for every object a move
handled; the build locks its writes for the moment it takes, and only a running move writes there.
