---
kind: migration
action: none
---

`20270110100000_storage_locations` adds a nullable `storage_target` column to
`data_export_requests`, `legal_document_renders`, `transfer_jobs` and `upload_grants`, and the
one-row table `storage_config`. A nullable column rewrites no row.

The upgrade then records, on every stored object whose location was never written down, the
location `MEDIA_STORAGE_MODE` names today (`direct` → `s3`, `in_process` → `local`), and seeds
`storage_config` with it as the active location. Before it writes, it checks the five newest such
assets against that location. If one is missing, or the store cannot be reached, **the upgrade
stops** and names the location: the variable was changed since those files were written. Set it
back to the shape the files were written under and run the upgrade again; moving them is the
storage migration (D-010), not the variable.

From this release on, changing `MEDIA_STORAGE_MODE` on an upgraded instance moves nothing: every
object is read from where its row says it is.
