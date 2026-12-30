# Storage locations

A storage location is a named place where the instance keeps its files: the server's disk (`local`), the
environment's bucket (`s3`), a bucket the environment names (`MEDIA_TARGET_<NAME>_*`), or an S3-compatible
store configured here in the panel. Every stored row records the location it was written to, so a read
always goes back to where the bytes are. Here the person who runs the instance sees which stores answer, adds
and tests a store, chooses where private files go, and sets the fallback and the mirror that surround a
move ([moving files between locations](moving-files-between-locations.md)).

## Who, and what must be true first

- **Operator acting for the instance.** Each route asks for a permission, and then the controller checks that
  the operator speaks for the instance. An operator of one organisation is refused with 403
  `storage.instance_only`, whatever their role grants (`src/controllers/storage/storage-admin.controller.ts`).
- `storage.view` reads (capability `storage:status`). `storage.config` changes locations, tests them and sets
  the private, fallback and mirror locations (`storage:configure`). By default the super admin and the
  developer hold both, and no operational role holds either. Without the permission: 403
  `auth.you_do_not_have_permission_to`.
- The stored storage state (`storage_config`) is written by the upgrade's storage step (ADR D-010). Before
  that, the three `PUT`s answer 409 `storage.not_initialised`.
- `local` always exists. Its directory comes from the environment, and it cannot be added, changed or removed
  here. A location can be added in the panel only if it is S3-compatible.
- **The active location is not chosen here.** It changes only when a migration with `activate` completes
  ([moving files](moving-files-between-locations.md), J2).
- Every process reloads the stored state every 15 seconds (`STORAGE_RUNTIME_REFRESH_MS`, started in the API
  and the worker). A change made here reaches every process within that time.

## The map

```mermaid
flowchart TD
  status["Status: every location, reachable?, objects per kind"] --> add["Add an S3-compatible location"]
  add --> test["Test: write, look up, delete a canary"]
  test -->|"ok: false"| fix["Change endpoint, bucket or credential"] --> test
  test -->|"ok: true"| use{"Use it for"}
  use --> priv["Private location: private uploads, invoices, exports"]
  use --> rule["An upload rule's target (upload policies)"]
  use --> win["Fallback for reads / mirror for writes"]
  use --> mig["Target of a migration → becomes active"]
  add --> del{"Remove?"}
  del -->|"a row names it"| h["409 location_holds_objects"]
  del -->|"active, private, fallback, mirror, a rule"| u["409 location_in_use"]
  del -->|"otherwise"| gone["Gone"]
```

## Journeys

### J1. See where the files are and whether each store answers

**Where they are.** System, Storage. The page opens on the status read.

1. The page asks `GET /admin/storage/status`. The answer gives the active location and the private location,
   with `privateLocationSet` false when the private one only follows the active one. It also gives the
   environment's location (`MEDIA_STORAGE_MODE`, where a row that names no location lives), the fallback, the
   mirror, every location with `source` (`panel` or `environment`), `configured`, `kind` (`disk` or `s3`), `isPublic`,
   `reachable`, `objects` per kind (table) and the upload rules that point at it (`uploadPolicies`: id, key
   and name), `unrecorded` (rows that name no location yet) and the latest
   `migration`. The answer is `no-store`. Each location is probed in parallel, three seconds at most each.
2. The panel's own settings: `GET /admin/storage/locations` lists only the locations made here, each with
   `credentialsSet: true` and a `credentialsFingerprint` (12 characters of a digest of the access key id),
   never the secret. A location that comes from the environment appears in the status read only.

**Result.** They know where new files go, which store is down and how much each one holds.

**If, and else.**

| What is different                       | The answer                                   | What the person sees                                | What they can do                       |
| --------------------------------------- | -------------------------------------------- | --------------------------------------------------- | -------------------------------------- |
| A store does not answer within 3 s      | 200, `reachable: false`                      | That location marked down; the page waits up to 3 s | Test it (J2) for the store's own words |
| Rows name a location nothing configures | 200, listed `configured: false`, unreachable | A location nobody can open                          | Restore its configuration              |
| `unrecorded` is not empty               | 200                                          | Rows written before locations were recorded         | Run the upgrade; a move refuses until  |
| Operator of one organisation            | 403 `storage.instance_only`                  | No storage page                                     | Act for the instance                   |
| Without `storage.view`                  | 403 `auth.you_do_not_have_permission_to`     | No storage page                                     |                                        |

**What else changes.** The status read is a read, but its probe writes a small canary object
(`health/canary.txt`) to a store that does not hold one yet. **Order and time.** Not cached. Two reads a
second apart probe every store twice. **Can it be taken back.** Reading only.

### J2. Add an S3-compatible location and test it

**Where they are.** Storage, "Add location". The store and its access key were created outside the instance.

1. Name, endpoint, bucket, region, path style, public base URL, upload URL, "publicly readable", access key id
   and secret → `POST /admin/storage/locations` → 201 `{location}`. The secret is sealed in the secret box on
   arrival. The default region is `auto`, path style defaults to on, and "publicly readable" defaults to off.
2. "Test" → `POST /admin/storage/locations/{name}/test` → 200 `{location, ok, put, head, delete}`. A new canary
   key (`health/test-<random>.txt`) is written, looked up and deleted. A step that failed carries what the
   store answered (code, status, message, at most 300 characters). Any configured location can be tested: the
   panel's, the environment's or `local`.

**Result.** A tested location every process knows within 15 seconds. Nothing is sent to it yet. A location
receives files only once it is the private location (J4), an upload rule's target
([upload policies](upload-policies.md)), the mirror (J5), or a migration's target that becomes active.

**If, and else.**

| What is different                                                                   | The answer                                    | What the person sees              | What they can do                                      |
| ----------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------- | ----------------------------------------------------- |
| A name with capitals, or not starting with a letter, longer than 31 characters      | 400 `validation.failed` (the schema)          | The field                         | `a-z`, digits, `_`                                    |
| The name `local`                                                                    | 400 `storage.location_name_invalid`           | The field                         | Another name                                          |
| Not `http`/`https`, a user or password in the URL, a query, a fragment, `169.254.*` | 400 `storage.endpoint_invalid` with `field`   | The field                         | A plain URL; `http` and private addresses are allowed |
| The name is taken in the panel                                                      | 409 `storage.location_name_taken`             | Also the answer to a second click | Change that one (J3)                                  |
| Rows already name it (`s3`, a named target) and the endpoint or bucket differs      | 409 `storage.location_holds_objects`          | The rows say the files are there  | The environment's same endpoint and bucket            |
| "Publicly readable" on a name that receives private files                           | 409 `storage.location_receives_private_files` |                                   | Leave it private                                      |
| The test fails at one step                                                          | 200, `ok: false`                              | The step and the store's words    | Change the location (J3) and test again               |
| Test of a name nothing configures                                                   | 404 `storage.location_not_found`              |                                   |                                                       |

**What else changes.** Audit `storage_location.created`, with the settings and the fingerprint but never the
secret. Each test is audited `storage_location.tested` with `ok` and the step that failed. **Order and
time.** Unique by name. A panel location replaces the environment's location of the same name in every process
within 15 seconds. **Can it be taken back.** Remove it while nothing uses it (J3).

### J3. Change or remove a location

1. Change the credential or the public URL → `PATCH /admin/storage/locations/{name}` with the `revision` last
   read and what changed → 200 `{location}`. The key id and the secret move together.
2. Remove → `DELETE /admin/storage/locations/{name}` → 204.

**If, and else.**

| What is different                                                                                        | The answer                                              | What they can do                                                                                              |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Someone changed it since the read                                                                        | 409 `common.changed_since_read`                         | Read again, redo                                                                                              |
| Only the revision sent                                                                                   | 400 `validation.failed`                                 |                                                                                                               |
| A key id without a secret, or the other way round                                                        | 400 `storage.credentials_pair`                          | Send both                                                                                                     |
| A new endpoint or bucket while a row names it                                                            | 409 `storage.location_holds_objects`                    | Add a new location and move the files there                                                                   |
| Declared public while it receives private files                                                          | 409 `storage.location_receives_private_files`           |                                                                                                               |
| An environment name (`s3`, a named target, `local`)                                                      | 404 `storage.location_not_found`                        | Change the environment; or add it to the panel (J2)                                                           |
| Remove while active, private, fallback, mirror or a rule's target                                        | 409 `storage.location_in_use`, `details.by` lists which | Point those elsewhere first                                                                                   |
| Remove, a new endpoint or bucket, or declared public, while a migration that is not over names it (#339) | 409 `storage.location_in_migration` (#358)              | Wait for the move, or cancel it                                                                               |
| Remove one that was the mirror (`formerMirrors`)                                                         | 409 `storage.location_keeps_copies`                     | Empty the bucket, then remove it with `?forgetCopies=true`: copies of files deleted later stay there for good |
| Remove while a row names it                                                                              | 409 `storage.location_holds_objects`                    | Move its files, clear the source, then remove                                                                 |

**What else changes.** Audit `storage_location.updated` with each field from and to, and the credential as
its fingerprint. A PATCH that changes nothing writes no audit row. A removal is audited
`storage_location.deleted`, with `forgotCopies` and how many deletes were still owed there (`owedRemovals`) where it was a mirror. **Order and time.** Every process uses the new settings within 15 seconds; until
then a process may still use the old credential. **Can it be taken back.** A change can be undone from the
audit row, but the old secret is not in it. A removed location can be added again, with its credential.

### J4. Send private files and generated documents to their own location

1. Choose a private location → `PUT /admin/storage/private-location` `{location}` → 200 with the status read.
   Private uploads whose rule names no target, and every invoice, export, import and personal-data export,
   are written there from now on. `null` hands it back to the active location.

**If, and else.**

| What is different                          | The answer                            | What they can do            |
| ------------------------------------------ | ------------------------------------- | --------------------------- |
| A public location                          | 409 `storage.private_location_public` | A private one               |
| `null` while the active location is public | 409 `storage.private_location_public` | Keep a private location set |
| Not configured                             | 404 `storage.location_not_found`      |                             |
| State not written yet                      | 409 `storage.not_initialised`         | Run the upgrade             |

**Result.** New private files go there. **Moves nothing**: every row keeps the location it was written to.
**What else changes.** Audit `storage.private_location_set`, with from and to. **Order and time.** A process
may write one more file to the previous location for up to 15 seconds. That file's row records where it
went, so it is read back from there. **Can it be taken back.** Set it back; files written meanwhile stay where
they went.

### J5. Open a window around a move: the fallback and the mirror

**Where they are.** Storage, before or after a [migration](moving-files-between-locations.md).

1. Fallback → `PUT /admin/storage/fallback` `{location}` → 200 with the status read. A read whose location
   answers that the object **is not there** (confirmed by a second lookup) is answered from the fallback. A
   refusal, a timeout or an unreachable store is reported as it is, never read around. In the ADR's words,
   during the window it is set to the migration's source.
2. Mirror → `PUT /admin/storage/mirror` `{location}` → 200. Every write from now on (an upload, a rendition, a
   generated document, a confirmed direct upload) is repeated there, after the primary write, and so is every
   delete. The primary write is the one that counts: a mirror that refuses is counted and logged, and the
   write still succeeds. Files written before it was set are not copied.
3. Both are turned off with `null`.

**If, and else.**

| What is different               | The answer                            | What they can do |
| ------------------------------- | ------------------------------------- | ---------------- |
| The active location             | 409 `storage.window_location_invalid` | Another one      |
| A public location as the mirror | 409 `storage.mirror_public`           | A private one    |
| Not configured                  | 404 `storage.location_not_found`      |                  |
| State not written yet           | 409 `storage.not_initialised`         |                  |

**What else changes.** Audit `storage.fallback_set` and `storage.mirror_set`, with from and to. Each fallback read
raises `quarkino_storage_fallback_reads_total{location,fallback}` and each mirror refusal raises
`quarkino_storage_mirror_failures_total{mirror,operation}`, and both log a warning. The operators get the
`admin.storage_window_alert` email, at most once per clock hour per location and kind. A fallback read after
the window means a location lost files. A slow mirror slows every upload while it is set. The connection test,
the health probe and the migration itself use the store without the window, so neither the fallback nor the
mirror touches them. A direct-upload grant and a public URL are always the primary's.

**Order and time.** Within 15 seconds in every process. **Can it be taken back.** Set it to `null`. What the
mirror received stays there, and no row names it: the location joins `formerMirrors` in the status, and a file
deleted or erased from then on is deleted there too (#346). Say so before the operator confirms. When the
location does not answer, the hourly reconciliation deletes the copy; when its configuration is gone, the delete stays
owed until it is configured again. Removing the location ends all that, so it asks first (J3). The copies of files that still exist go
only when somebody clears the bucket; a mirror switched off before this rule existed is not on the list.

## Seen as a product

1. Works well: no credential ever comes back, a test says which step failed in the store's own words, and a
   location that rows name cannot be pointed at another bucket. Checked.
2. **Fixed (#341):** the connection test's description says that the delete runs whatever the lookup found.
3. **Fixed (#341):** "receives private files" asks every table of stored objects (invoices, exports and imports, personal-data bundles, private staging objects), not only the media library, and whether the location is the mirror (`receivesPrivateFiles`, src/services/storage/storage-admin.service.ts). Either is 409 `storage.location_receives_private_files`.
4. **Fixed (#339):** a location that a queued or running migration names, or whose copies are being
   cleared, cannot be removed, given another endpoint or bucket, or declared public: 409
   `storage.location_in_migration` (`migrationInFlightNames`, asked in
   src/services/storage/storage-admin.service.ts).
5. **Fixed (#356):** a name only rows, a rule or a setting mention is `configured: false`; `source` says who configures
   the others, and keeps its two values. **Deliberate:** the read writes a canary object to a store that lacks one,
   because a bucket whose credentials may not list answers 403 for a missing key, which would read as an outage
   (src/services/health/storage-probe.ts).
6. **Fixed (#356):** the alert is at most one per UTC clock hour, and one that failed to queue is tried again at the
   next use of the window (`alertOnWindowUse`, src/services/storage/storage-runtime.service.ts).
7. The [upload policies](upload-policies.md) page says there is no list of places (J2, item 7). The status
   read is that list now, and the other page is stale.
8. Missing: there is no way to add a second disk location, or to change `local`'s directory, from the panel.
   Both come from the environment.
9. To decide: the status read probes every store on every load, with no cache. A page left open on a slow store
   waits three seconds on each refresh.

## Operations told here

| Operation                                   | Journey | Scenario document                                                                             |
| ------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `GET /admin/storage/status`                 | J1      | [scenario](../../endpoints/scenarios/admin-storage/GET_admin_storage_status.md)               |
| `GET /admin/storage/locations`              | J1      | [scenario](../../endpoints/scenarios/admin-storage/GET_admin_storage_locations.md)            |
| `POST /admin/storage/locations`             | J2      | [scenario](../../endpoints/scenarios/admin-storage/POST_admin_storage_locations.md)           |
| `POST /admin/storage/locations/{name}/test` | J2      | [scenario](../../endpoints/scenarios/admin-storage/POST_admin_storage_locations_name_test.md) |
| `PATCH /admin/storage/locations/{name}`     | J3      | [scenario](../../endpoints/scenarios/admin-storage/PATCH_admin_storage_locations_name.md)     |
| `DELETE /admin/storage/locations/{name}`    | J3      | [scenario](../../endpoints/scenarios/admin-storage/DELETE_admin_storage_locations_name.md)    |
| `PUT /admin/storage/private-location`       | J4      | [scenario](../../endpoints/scenarios/admin-storage/PUT_admin_storage_private_location.md)     |
| `PUT /admin/storage/fallback`               | J5      | [scenario](../../endpoints/scenarios/admin-storage/PUT_admin_storage_fallback.md)             |
| `PUT /admin/storage/mirror`                 | J5      | [scenario](../../endpoints/scenarios/admin-storage/PUT_admin_storage_mirror.md)               |
