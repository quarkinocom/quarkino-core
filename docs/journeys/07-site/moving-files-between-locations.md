# Moving files between locations

A migration moves every stored file from one [storage location](storage-locations.md) to another, for
example from the server's disk to an S3-compatible store, or from one bucket to another. It can also make
the target the active location at the end. The worker copies each object, reads it back and compares SHA-256
hashes, and only then changes the row to name the target. Deleting the source copies is a separate,
explicit step that comes later. Without this, the only way to move a library was to copy files by hand and
hope every row still pointed at them.

## Who, and what must be true first

- **Operator acting for the instance** (403 `storage.instance_only` otherwise). `storage.view` reads,
  `storage.process` starts and cancels, and `storage.destroy` clears a source. All three come with the
  capability `storage:migrate` (and `storage:status` for reading). By default the super admin and the
  developer hold them. Without the permission: 403 `auth.you_do_not_have_permission_to`.
- Both locations are configured and tested ([storage locations](storage-locations.md), J2).
- Every row records a location: the status read's `unrecorded` is empty after the upgrade.
- A running worker (the `storage-migration` queue, one job at a time, started by the kernel module).
- **One migration at a time.** A database index lets only one be `QUEUED` or `RUNNING`.

## The map

```mermaid
stateDiagram-v2
  [*] --> QUEUED: POST /migrations (202)
  QUEUED --> RUNNING: the worker takes it
  QUEUED --> CANCELLED: cancel, at once
  RUNNING --> COMPLETED: dry run counted, or nothing left (and activated)
  RUNNING --> FAILED: a row failed, the source kept being written, the job gave up
  RUNNING --> CANCELLED: cancel, seen before the next row
  COMPLETED --> Clearing: delete-source (202)
  FAILED --> Clearing: delete-source
  CANCELLED --> Clearing: delete-source
  Clearing --> Cleared: keys no source row names and the target holds are removed
```

## Journeys

### J1. Count what would move

**Where they are.** Storage, "Move files", source and target chosen.

1. "Count first" → `POST /admin/storage/migrations` `{source, target, dryRun: true}` → 202 `{migration}`,
   `QUEUED`.
2. The panel polls `GET /admin/storage/migrations/{id}` until the migration ends. A dry run ends `COMPLETED`
   with `rowsTotal` and `tables`, which counts per kind (assets, upload grants, transfer jobs, data-export
   requests, legal document renders) the rows at the source and how many of them are private. No file is
   touched.

**Result.** They know how much moves and whether private files are among it. **What else changes.** Audit
`storage_migration.started` and `storage_migration.finished`, the end recorded in the starter's name.
**Order and time.** A dry run holds the one-at-a-time slot while it runs. **Can it be taken back.** Nothing
moved.

### J2. Move everything, and make the target the active location

**Where they are.** The same screen, after J1. A careful order, from the ADR and the code: optionally set
the mirror, then migrate with `activate`, then set the fallback to the old source and watch its counter, then
turn both off, and only then clear the source (J4).

1. "Move" → `POST /admin/storage/migrations` `{source, target, activate: true}` → 202 `{migration}`.
2. The worker turns it `RUNNING`. It walks every table that records a location, in id order, 100 rows per
   query. Rows written after the pass reached a table are left for the next pass. For each row:
   - each key is copied (the original and every rendition, an export's input and output) while it is hashed,
     then read back from the target and hashed again. If the hashes differ, the copy is removed;
   - an object already at the target is kept only if its bytes are the same. A different object fails the row
     and is never overwritten;
   - the row is flipped to the target only if it is still at the source and unchanged since it was read. A
     row that changed (a new rendition, a new focal point, a delete) is skipped, its new copies are removed,
     and the next pass takes it again;
   - an upload grant a browser may still be posting to (pending, not expired) stays where it is.
3. Progress (`rowsMoved`, `rowsSkipped`, `objectsCopied`, `bytesCopied`) is written after each batch. Passes
   repeat until one moves and retakes nothing, ten at most.
4. With `activate`, once nothing movable is left: the target becomes the active location, the private
   location follows it if it was the source, and every upload rule that named the source now names the
   target. The job waits two refresh periods (30 s), so that every process writes to the target, sweeps
   once more, and ends `COMPLETED`.
5. The list → `GET /admin/storage/migrations` → a cursor page, newest first, dry runs included. The status
   read also shows the latest migration.

**Result.** Every row names the target. New files go there if it was activated. The source still holds every
copy.

**If, and else.**

| What is different                                                           | The answer                                                       | What the person sees                    | What they can do                                   |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------- |
| Another one queued or running                                               | 409 `storage.migration_in_progress`                              | Its progress                            | Wait, or cancel it (J3)                            |
| Source equals target, or two names for one directory or endpoint and bucket | 409 `storage.migration_same_store`                               |                                         |                                                    |
| A public target, with private rows at the source                            | 409 `storage.migration_private_to_public`                        |                                         | A private target                                   |
| Rows that name no location                                                  | 409 `storage.migration_unrecorded`                               |                                         | Run the upgrade's storage step                     |
| A table records a location the job does not know                            | 409 `storage.migration_unknown_table`, names it                  | **Dead end** without a code change      | The operator of the server                         |
| `activate` from a location that is not the active one                       | 409 `storage.migration_activate_not_active`                      |                                         | Without `activate`                                 |
| `activate` to a public target while private files would follow              | 409 `storage.migration_activate_public`                          |                                         | Set a private location other than the source first |
| A name not configured                                                       | 404 `storage.location_not_found`                                 |                                         |                                                    |
| Name malformed, unknown field                                               | 400 `validation.failed`                                          |                                         |                                                    |
| `dryRun` with `activate`                                                    | 202, `activate: false`                                           | A count; activation is dropped silently | Ask again without `dryRun`                         |
| The queue cannot take the job                                               | an error (status _unverified_); the migration is marked `FAILED` | An error                                | Ask again                                          |
| No worker                                                                   | 202                                                              | `QUEUED`, and it blocks the next        | Cancel it (J3), or the operator of the server      |
| Unknown id on a read                                                        | 404 `storage.migration_not_found`                                |                                         |                                                    |

**What else changes.** Audit `storage_migration.started` (source, target, dryRun, activate), and at the end
`storage_migration.finished` in the starter's name, with the counts and, when it activated, what changed
(active and private from and to, the number of rules re-pointed). The migration's own copies bypass the
mirror and the fallback. With the mirror set to the target, new uploads are already there, and the job finds
them `PRESENT` instead of copying them.

**Order and time.** A process that has not reloaded yet may write a row to the source for up to 15 seconds
after activation. That row records the source, and the last sweep moves it. A focal point set while its asset
moves twice answers 409 `media.asset_moving` ([pictures and video](pictures-and-video.md)). A direct upload whose grant
was given before activation and confirmed after it writes its asset to the source. That asset names the
source, and the next migration moves it. The job is resumable: if it is restarted, it finds only what is
left. **Can it be taken back.** Run a migration the other way, with `activate`.

### J3. When it fails, stalls or is cancelled

1. A row whose object is missing at the source, whose copy does not verify, or whose key holds other bytes at
   the target **fails and stays at the source**. Every key of that row is recorded `FAILED`. The other rows
   still move. The migration ends `FAILED`, `lastError` says how many rows stayed, and **it does not
   activate**.
2. "Stop" → `POST /admin/storage/migrations/{id}/cancel` → 200 `{migration}`, `cancelRequested: true`. The
   worker checks before every row, so it stops within one row's copy. One still queued has started nothing: it
   comes back `CANCELLED`. Rows already moved stay moved, and
   their files are at both locations.

**If, and else.**

| What is different                                           | The answer                                                                             | What the person sees | What they can do                         |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------- | ---------------------------------------- |
| Already ended                                               | 409 `storage.migration_not_running` with its status                                    |                      | Start a new one; it takes what is left   |
| Cancel a running one twice, before the worker saw the first | 200 again, audited again                                                               |                      |                                          |
| Cancel with no worker running, still queued                 | 200, `CANCELLED` (#339)                                                                | It ended             | Start another when a worker runs         |
| Rows still being written to the source after ten passes     | ends `FAILED`, "rows were still being written"                                         |                      | Find the writer, start again             |
| The job's last of three attempts fails, or it stalls        | ends `FAILED`, "the job stopped: …"                                                    |                      | Start again                              |
| Activated, then the last sweep fails or is cancelled        | `FAILED` or `CANCELLED`, **but the target is already active**, and `activated` says so | Read `activated`     | Start again from the new active location |
| Activation refused only at the end                          | `FAILED`, "moved everything, but did not activate: …"                                  |                      | Fix the private location; migrate again  |

**What else changes.** Audit `storage_migration.cancelled` when asked, then `storage_migration.finished`.
**Order and time.** Retries are three attempts, with exponential backoff from 30 s. `rowsFailed` counts the
last pass only. **Can it be taken back.** What moved stays moved; a new migration in either direction picks up.

### J4. Clear the source afterwards

**Where they are.** The migration has ended, the fallback counter has stayed flat, and the fallback and
mirror no longer name the source.

1. "Delete source copies" → `POST /admin/storage/migrations/{id}/delete-source` → 202 `{migration}` with
   `sourceDeleteRequestedAt`.
2. The worker goes through the keys this migration copied or found already at the target. It removes a key at
   the source only when no row at the source still names it (a failed row, a row written since, a pending
   grant, a twin sharing renditions) and the target still holds the object. It sets `sourceDeletedAt` and
   `sourceObjectsDeleted`.

**If, and else.**

| What is different                                                 | The answer                                                                        | What they can do            |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------- |
| Still queued or running, or a dry run                             | 409 `storage.migration_not_completed`, naming its status in their language (#221) | Wait                        |
| Asked before                                                      | 409 `storage.source_deletion_requested`                                           | Read its progress           |
| Source still active, private, fallback, mirror or a rule's target | 409 `storage.source_in_use`, `by` names which                                     | Point those elsewhere first |
| Rows that name no location                                        | 409 `storage.migration_unrecorded`                                                | Run the upgrade             |
| The job's last attempt fails                                      | unclaimed, `lastError` "clearing the source stopped"                              | Ask again                   |

A file deleted meanwhile is already gone from the source: the delete takes the copy the move left there (#339).

**Result.** The source holds only what rows still name. Then the location can be removed
([storage locations](storage-locations.md), J3), once no row names it.

**What else changes.** Audit `storage_migration.source_deletion_requested`, then
`storage_migration.source_deleted` with `deleted` and `kept`. **Order and time.** Claimed once. A key removed is marked, so a retry skips it; the retry's `deleted` count starts again from zero (_unverified_ by a run). **Can it be taken back.** No. The removed copies are gone; the
target's copies remain.

## Seen as a product

1. Works well: a copy is believed only once it has been read back, a changed row is taken again instead of
   being overwritten, and the source is never deleted by the move itself. Checked.
2. **Fixed (#222):** the contract says the source can be cleared after a migration that ended whatever way
   (`COMPLETED`, `FAILED`, `CANCELLED`), as the service, the ADR and `docs/api-versioning.md` do: each key is
   checked on its own. The refusal's key is still `migration_not_completed`, for one that is queued, running
   or a dry run.
3. **Fixed (#339):** a cancel writes the last batch's counters before it stops, so `rowsMoved`,
   `objectsCopied`, `bytesCopied` and the end's audit row count every row that moved (`onePass` in
   src/services/storage/storage-migration.service.ts).
4. **Fixed (#339):** cancelling a migration that is still `QUEUED` ends it at once, with or without a
   worker, so it no longer refuses every new one (`cancelMigration`). A running one is still asked, and
   ends at its next row; asking it twice answers 200 twice.
5. **Fixed (#339):** a file deleted (or erased for privacy) after its row moved is deleted at the source
   too, at once and without anybody clearing it (`removeLeftCopies` in
   src/services/storage/left-copies.service.ts). A source that cannot be reached does not fail the delete;
   its copy goes when the source is cleared, which since #178 removes what no row names.
6. **Fixed (#356):** a fallback or a mirror that is the location a migration activates is switched off with it, and
   the migration's audit row says so (`fallbackOff`, `mirrorOff`).
7. **Fixed (#356):** `activated` on the migration says what it switched, from the moment it did: the active and the
   private location before and after, the rules that followed, and a fallback or mirror switched off. One that ended
   `FAILED` in its last sweep has it too, and a worker that dies after the switch is taken up again at the sweep
   (`activateMigrationTarget`, src/repositories/storage/storage-migration.repository.ts).
8. Missing: no operation reads the per-key items. Which rows failed, and why, is known only as a count in
   `lastError`.
9. Missing: the fallback does not see a public file a browser reads from the store's own URL. `publicUrl`
   points at the primary (src/lib/storage/s3-storage.ts:635). Whether the media pages serve public files by
   that URL is _unverified_ here.
10. To decide: a dry run drops `activate` and its checks without saying so. Should it refuse instead?

## Operations told here

| Operation                                           | Journey | Scenario document                                                                                     |
| --------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /admin/storage/migrations`                     | J2      | [scenario](../../endpoints/scenarios/admin-storage/GET_admin_storage_migrations.md)                   |
| `POST /admin/storage/migrations`                    | J1, J2  | [scenario](../../endpoints/scenarios/admin-storage/POST_admin_storage_migrations.md)                  |
| `GET /admin/storage/migrations/{id}`                | J1, J2  | [scenario](../../endpoints/scenarios/admin-storage/GET_admin_storage_migrations_id.md)                |
| `POST /admin/storage/migrations/{id}/cancel`        | J3      | [scenario](../../endpoints/scenarios/admin-storage/POST_admin_storage_migrations_id_cancel.md)        |
| `POST /admin/storage/migrations/{id}/delete-source` | J4      | [scenario](../../endpoints/scenarios/admin-storage/POST_admin_storage_migrations_id_delete_source.md) |
