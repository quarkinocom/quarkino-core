---
kind: migration
action: none
---

`storage_config` gets `former_mirrors`. From this release on, a location that stops being the storage
mirror is remembered there, and a file deleted or erased afterwards is deleted there too. **A mirror
switched off before this release is not on the list**: if one was ever used, set it as the mirror once
more and switch it off again, or clear that bucket by hand. Going back to the release before keeps the
list and does not read it.
