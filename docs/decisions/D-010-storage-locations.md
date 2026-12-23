# D-010 — Storage locations: where a file lives, who may read it, and how it moves

- **Status:** accepted. The maintainer took decisions A to G on 2026-12-22; this document records
  them and the design that implements them.
- **Author:** Quarkino Core maintainers
- **Date:** 2026-12-22
- **Issue:** quarkinocom/quarkino-core#158

## The question

Until #158 an instance had one storage shape, chosen by `MEDIA_STORAGE_MODE` (`direct`, a bucket;
`in_process`, the disk), plus optional named targets an upload policy could point at
(`MEDIA_TARGET_<NAME>_*`, M60 T60.9). Four things were wrong with that:

1. **A row whose `storage_target` was null meant "wherever the instance points today".** Changing
   the variable silently repointed every old asset at a store that never held it.
2. **Generated files ignored targets.** Invoices, exports, imports and data-export bundles were
   written to and read from "the default" store, whatever a policy said.
3. **Nothing stopped a private file from landing in a public bucket** when no rule named a target:
   the guard looked at named targets only, never at the default bucket.
4. **Moving an instance from the disk to a bucket, or between buckets, had no tool.** The only way
   was to copy the files by hand and change the variable, which (1) then made unsafe.

## What mature systems do **[cited]**

| System                    | Where the location is recorded               | Private files                                                         | Moving between stores                                                                                                                          |
| ------------------------- | -------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Rails Active Storage [1]  | `service_name` on every blob                 | signed, expiring URLs (redirect mode, 5 minutes) or a proxy           | `MirrorService`: writes and deletes go to every mirror, reads come from the primary; temporary, not atomic, verify before switching; no copier |
| Laravel [2]               | not recorded: the application names the disk | `temporaryUrl` (S3 and local), `temporarySignedRoute` (HMAC, expires) | none                                                                                                                                           |
| django-storages [3]       | not recorded: one storage per field          | query-string auth on by default, `querystring_expire` 3600 s          | none                                                                                                                                           |
| Directus [4]              | `directus_files.storage` per file            | through the API, with its permissions                                 | none; locations are configured in the environment                                                                                              |
| WP Offload Media [5], [6] | per attachment, in its metadata              | signed URLs for private objects                                       | remove from the old bucket, then offload again; deleting the local copy is a separate, explicit setting                                        |

What they agree on, and this design takes: **every file records its location**; **a private file is
read through an expiring signature or through the application, never by a stable URL**; and **no
system deletes the source of a move by itself**. Rails' mirror is the closest thing to a migration
and its own documentation calls it a transition aid, not a copy tool.

## The decisions

### D (first): every object records its location, and null stops meaning "now"

- A location is a **name**: `local` (the disk), `s3` (the environment's bucket), a named target
  from the environment, or a location configured in the panel (A). `local` and `s3` are reserved:
  `MEDIA_TARGET_LOCAL_*` and `MEDIA_TARGET_S3_*` are refused at boot.
- Every kind of stored object carries `storage_target`: assets, upload grants, rendered legal
  documents (invoices), transfer jobs (exports and imports, both the input and the output), and
  data-export bundles. Migration `20270110100000_storage_locations` adds the column to the four
  that lacked it.
- **A null resolves to the location the environment named at boot** (`direct` → `s3`,
  `in_process` → `local`), never to the stored active location. A row written before #158 was
  written there, so that is where its bytes are.
- **The upgrade stamps every null** (`quarkino upgrade`, phase `storage`). Before it writes, it
  checks the five newest unstamped assets against that location and **refuses** when any is
  missing or the store cannot be reached: a missing sample means the variable was changed since
  the files were written, and stamping would record a lie. The refusal names the location and
  `MEDIA_STORAGE_MODE`. Seeded placeholders (checksum `seed-…`) are not stamped: they have no
  bytes anywhere.
- `MEDIA_STORAGE_MODE` now **seeds** the stored active location (`storage_config`) at the first
  boot after the upgrade. Changing the variable afterwards moves nothing; moving is C.

Trade-off: the stamp costs one statement per table at upgrade, and a refusal stops the upgrade.
The alternative, stamping whatever the variable says, cannot be undone once a row is wrong.

### E: public and private, decided by the upload policy

- Public and private stays a property of the **upload policy** (`isPrivate`), for every kind of
  content. Generated files (invoices, exports, imports, data-export bundles) are always private.
- A location is **public** only when declared so: a named target's `PUBLIC`, a panel location's
  `isPublicBucket`, and for the environment's bucket the new `S3_PUBLIC` (unset is private, which
  is how every instance before #158 behaved). The disk is never public. `S3_PUBLIC` is a choice per
  project (#178): a shop with no private files can serve its bucket publicly, an instance that
  takes documents keeps it private. A new location, named or added in the panel, is private until
  it is declared public.
- **`privateLocation`** (`storage_config.private_location`, null meaning the active location) is
  where a private upload with no named target, and every generated file, is written. So an
  instance whose active bucket is a public CDN bucket still has somewhere to put a private file.
- **A private file can never be written to a public location**: the upload policy refuses such a
  target when it is saved (`upload_policy.private_on_public_target`, now including the default
  bucket), and the upload itself refuses with 409 `media.private_on_public_location` if the
  location became public after the policy was saved.
- Public files keep `GET /media/{id}[/{variant}]`. Private files are served only through a
  **signed, short-lived link** (PR 3): an HMAC-SHA-256 token over the asset, the variant and the
  expiry, under a key provisioned per instance; a TTL of a few minutes, set by
  `media_private_link_ttl_seconds`; minted by an authenticated call that checks the caller's
  organisation and the content's own permission; streamed through the API with
  `Cache-Control: no-store` and written to the audit log. The token is compared in constant time
  and never logged. The case-document single-use token stays as it is: it is stricter (one use).

Trade-off: streaming through the API costs the API's bandwidth for private files. A presigned
bucket URL would not, but it can be shared for its whole life, cannot be audited per download, and
does not exist for the disk. Private files are documents, not video; the bandwidth is acceptable.

As built (PR 3):

- **The token.** It signs the asset, an explicit variant (`original` included), the expiry and the
  operator who minted it, under a purpose label, with the instance's own `media_link_key`. That key
  is a provisioned secret, minted on first use like `address_hash_key`; there is no default key and
  no environment variable.
  - It is not single-use: its lifetime bounds it (120 s by default, held between 30 and 600), and
    each download is audited in the minter's name.
  - Every failure is the same 404 `media.private_link_invalid`: forged, altered, expired, a file
    deleted, made public or quarantined since. The file is read again on every use.
  - The response is `private, no-store`, with no ETag and `Referrer-Policy: no-referrer`. The
    request logger censors the token in the path.
- **Who may mint.** `POST /admin/media/{id}/private-link` asks for `private_links.create` and for
  the permission of the file's own content, in the file's organisation:

  | The file               | Also asks for |
  | ---------------------- | ------------- |
  | a comment's attachment | `ugc.view`    |
  | a `claim_evidence`     | `claims.list` |
  | anything else          | `media.view`  |

  A file the operator may not open is 404, as on the public route.

- **A file whose record has a door of its own is refused (409) and sent there**, because that door
  is stricter than a permission and an organisation, and a generic link would be a way around it:
  - a case document: single use, the minter only;
  - a submission's file: `openSubmissionFile`, the submission's organisation and its form;
  - a payment receipt: the payable kind's own reviewers and the transaction's reach.
- **The surface streams that already existed stay.** Each is an authenticated, permission-checked
  call that streams with `no-store`, which is what a link minted and redeemed in one request would
  be. Their verdicts against F ("every private download audited"):

  | Stream                                                            | Audited                                 |
  | ----------------------------------------------------------------- | --------------------------------------- |
  | a submission's file, by an operator                               | yes, `form_submission.file_downloaded`  |
  | a payment receipt, by an operator                                 | yes from PR 3, `payment_receipt.opened` |
  | a case document, by an operator or its owner                      | yes, `case_document.downloaded`         |
  | an export, by an operator                                         | yes, `transfer.downloaded`              |
  | a customer's own receipt, data export, purchase or album download | no                                      |

  A customer reading their own file is not audited. The maintainer confirmed it in #178: a
  person's reads of their own files are not audited for now; that can be added later.

As built (#178):

- **A private file answers `url: null`**, with `isPrivate: true`, in every response that carries
  an asset: the asset, each variant and the poster. The address it gave before was one the proxy
  refuses, and it announced that the file exists. This is how S3 presigned URLs and Cloudinary's
  authenticated assets work: the file has no address, only links.
- **A person opens their own private files** through `POST /me/media/{id}/private-link`: the same
  token, with a claim (`s: 1`) that marks it as the person's own. Neither the mint nor the download
  is audited. A person owns a file when all three hold (`ownsPrivateFile`):
  1. **They uploaded it** (`createdById`). The record a file is attached to is not enough on its
     own: the kernel cannot name the person of every record a module declares, and a rule that
     guessed would open a stranger's file.
  2. **Through an upload door**: the upload carried an intent (a form field, a comment's
     attachment, a claim's evidence, a receipt, a module's declared intent). A library upload has
     none. It is the organisation's whoever uploaded it, so an operator who loses a role keeps no
     way to it through `/me`.
  3. **Every record that uses it is theirs**: the posts it is attached to and the profile it is
     the avatar of are theirs, and nothing else uses it (`usagesOf`). A file attached to anybody
     else's record, an operator's page or another person's post, is theirs now, and a kind of
     record the rule does not know counts as somebody else's.

  Every refusal of ownership is the 404 of a file that does not exist, decided before any other
  answer, so a 409 or a variant's 404 never confirms a stranger's file. Ownership is read again
  when the link is opened. A submission's file, a payment receipt and a case document keep their
  own doors (409). Not covered: a file an operator uploaded on a person's behalf to that person's
  record; it is opened by an operator.

### A: locations configured in the panel

- An S3-compatible location can be configured in the panel (`/admin/storage/locations`, PR 2):
  endpoint, region, bucket, path style, public base URL, upload URL, whether it is publicly
  readable, and its credentials. The credentials are sealed in the secret box and never returned;
  a read shows a fingerprint of the access key id. A connection test puts, heads and deletes a
  canary object and says which step failed.
- The environment stays the fallback: a name the panel does not configure is read from the
  environment, and a panel location of the same name replaces it.
- Every process reloads the stored configuration every 15 seconds (`startStorageRuntime`). A stale
  snapshot is safe, because every row records the location it was written to.
- The active location is never set directly. It moves when a migration with `activate` completes
  (C).

### B: the window around a migration — a fallback for reads, a mirror for writes

As built (PR 4):

- **The fallback** (`PUT /admin/storage/fallback`) is a location a read goes to when the row's
  location answers that the object **is not there**. The read is retried only after the row's
  location, asked again with a `HEAD`, confirms the object is missing. A refusal, a timeout or an
  unreachable store is reported as it is: reading around it would hide a broken store behind a
  working one. Every read the fallback answers is counted in
  `quarkino_storage_fallback_reads_total{location,fallback}` and logged at `warn`. The operators are
  told too, through the `admin.storage_window_alert` notification: once an hour at most, per
  location and kind, through the outbox's de-duplication, so a window read a thousand times is one
  message, not a thousand. The production checklist also says to alert on any increase of the
  counter. During a window, set it to the migration's source; once the counter stays flat, turn it
  off.
- **The mirror** (`PUT /admin/storage/mirror`) is a location where every write and every delete is
  repeated. That covers uploads, renditions, generated documents and confirmed direct uploads (the
  confirm writes the asset through the same driver). Deletes are repeated so an erased file does
  not survive in the mirror. The primary write is the one the row records. A mirror that refuses is
  counted in `quarkino_storage_mirror_failures_total{mirror,operation}`, logged and notified (the
  same hourly alert), and never fails the write. A public location can never be the mirror: it receives private files. It is refused
  when set and skipped (and counted) if it is later redeclared public. Mirroring copies nothing
  written before it was set; a migration does that.
- Both are a wrapper around a location's driver (`withWindow` in `s3-storage.ts`), outside
  `driverFor`, which still contains no `try` and no `catch`. With neither set, the wrapper is the
  driver itself. The health probe and a location's connection test use the driver without the
  wrapper (`rawStorageFor`): a probe the fallback answered would say nothing about the store.
- **Trade-off.** Rails' `MirrorService` [1] mirrors every write synchronously, and its own
  documentation calls it a transition aid. The mirror here does the same, so a slow mirror slows
  uploads while it is set. The alternative, an asynchronous copy queue, would add a second record
  of pending copies that can fall behind silently. The counter makes the synchronous cost visible
  instead.

### C: the migration between two locations

As built (PR 4). It is a BullMQ job on its own queue (`storage-migration`, concurrency 1), asked for
with `POST /admin/storage/migrations` and read with `GET …/migrations[/:id]`. Each migration has a
row in `storage_migrations` and one row per moved object in `storage_migration_items`.

- **Which objects.** Every table with a `storage_target` column, except a rule table, is moved. The
  keys of each table are registered in `STORED_OBJECT_TABLES`:
  - `assets`: the original and every rendition in `variants`;
  - `upload_grants`: the staging object;
  - `transfer_jobs`: the output and the input;
  - `data_export_requests`: the bundle;
  - `legal_document_renders`: the PDF.

  A contract test holds that registry to the schema. A table that records a location but is
  missing from the registry makes a migration refuse to start, rather than move rows and leave
  their objects behind.

- **One row's move.**
  1. Read the row, a digest of the whole row (`md5(row::text)`), and whether it is private.
  2. Copy each key while hashing it (SHA-256), then read the target's copy back and hash it again.
     A mismatch removes the copy and fails the row. An ETag is not a checksum, and the asset's
     `checksum` column is not one for every row, so neither is trusted.
  3. If an object is already at the target, it is kept only when its bytes are the same. A
     different object is never overwritten: the row fails and stays at the source.
  4. Flip the row with
     `UPDATE … SET storage_target = target WHERE id = … AND storage_target = source AND md5(row) = digest`.
     A row that changed or went in between is not flipped. The copies this pass wrote for it are
     removed (unless another row at the target now names them), and the next pass takes the row
     as it is now. A test proves this with a rendezvous between the copy and the flip, for a
     re-cut rendition and for a delete.
- **Private files** never go to a public location. This is refused at the start when the source
  holds any, and checked again per row, because a file can become private during the run.
- **Rows that record no location** refuse a migration, and the clearing of a source, until the
  upgrade has stamped them (D). A null resolves to the environment's location: a migration would
  not see those rows, and clearing that location would delete their only copy.
- **A grant still in use stays.** A `PENDING` upload grant that has not expired is one a browser may
  still be posting to, at the location it was given. It moves once it ends (confirmed, swept or
  expired). A grant confirmed after the last sweep of an activating migration writes its asset
  where the grant was given, the source, so the asset names the source after the migration
  completed. That is safe: clearing the source keeps every key a row still names, and the next
  migration moves it.
- **Passes, resumable.** A pass walks every table in id order, up to the last row each table held
  when the pass reached it: a row written meanwhile is the next pass's, so a source still being
  written to cannot hold one pass open. A moved row names the target, so a job that is taken again
  (worker restart, stalled job, retry) finds only what is left. Passes repeat until one moves and
  retakes nothing, up to ten; if the tenth still did, something keeps writing to the source, and
  the migration ends `FAILED` and does not activate. Progress counters are written after every
  batch of 100 rows, for the panel to poll. Cancel is checked before every row.
- **A job that will not run again** (its last attempt failed, or it stalled past the limit) ends
  its migration `FAILED`, with the reason, so the one-in-flight rule does not refuse every later
  migration. A new migration takes what is left. A delete step that stops this way is unclaimed,
  so it can be asked for again.
- **What fails.** A row whose object is missing at the source fails and stays (a staging upload
  whose object the sweep or the confirm already removed is the exception: it moves). So does a
  row whose copy does not verify, or whose key holds a different object at the target. Every key
  of a failed row is recorded `FAILED`, not only the one that broke it. A
  migration with failed rows ends `FAILED`, names how many in `lastError`, and does not activate.
- **Dry run.** It counts the rows per kind, and how many are private, and moves nothing. A test
  holds the stores and the rows byte-identical before and after.
- **Activation is checked twice.** It is refused at the start, and checked again just before it
  happens, unless:
  - the source is the active location (activation moves the active location away from it);
  - a public target receives no private file: the private location is set and is not the source,
    and no private upload rule names the source.

  If the check fails only at the end, everything has moved and the migration ends `FAILED`,
  saying it did not activate.

- **Activation drains first.** With `activate`, once nothing movable is left:
  - the target becomes the active location;
  - the private location moves to the target too, where it was the source;
  - so does every upload rule that named the source.

  Other processes learn this within one refresh. The job waits two refresh periods, then sweeps
  again for rows written to the source in between, and only then completes.

- **One at a time.** A partial unique index (`storage_migrations_one_in_flight`) refuses a second
  migration while one is queued or running. Two names for one store (the same directory, or the
  same endpoint and bucket) are refused, because clearing the "source" would delete the only copy.
- **The source is never deleted by the migration.**
  `POST /admin/storage/migrations/:id/delete-source` is the separate step and is audited twice:
  when asked for, and when done with its counts. It is refused unless the migration ended
  (`COMPLETED`, `FAILED` or `CANCELLED`) and was not a dry run; a failed or cancelled migration's
  copies are cleared by the same per-key rules, which keep whatever a failed row still names. It is
  claimed once, and unclaimed if the job cannot be queued. It is also refused while the source is still the active, private, fallback or
  mirror location, or the target of an upload rule. The job removes only keys this migration copied
  or found present, and only where:
  - no row at the source still names the key (a failed row, a row written since, a twin sharing
    content-addressed renditions);
  - the target still holds the object.
- **Audited:** the start, the cancel, the end (in the name of whoever started it, with its counts
  and what activation changed), the deletion request and the deletion.
- **Writers that resolved the location before the flip.** A regeneration pass, or a focal point set
  during the migration, reads an asset's location, cuts renditions there, and writes the row. The
  digest catches a change between the migration's read and its flip, not a write that lands after
  the flip. So both writers update the row only where it still names the location they cut at
  (`updateMany where {id, storageTarget}`). If a migration moved it meanwhile, the work is redone
  once at the new location; a second move in that time answers the focal point with 409
  `media.asset_moving` and counts the regeneration's asset as failed. Two tests prove this with a
  rendezvous at the first rendition written. The renditions cut at the old location before the
  redo stay there, named by no row there. Since #178 the write journal finds them (below), and
  the source clearing removes them.
- **The write journal (#178).** A migration that races a writer must lose no file and leave
  nothing unsynced, so every write is recorded before its bytes move:
  - `storageForTarget` journals each `put` and `putStream` in `storage_writes` (location, key),
    under a transaction-scoped advisory lock on the pair, then writes. An upload that reuses an
    object another row stored there journals the reuse the same way, then looks at the object
    and writes it again if it is gone.
  - Every deleter decides under the same lock and reads the journal first: a writer of the key
    waits for the deleter and writes after it, or the deleter sees the entry and keeps the
    object. A rendezvous test holds a writer at the deleter's lock, and fails as a lost file
    without the lock on either side.
  - **The source clearing** decides the keys the migration copied and every key journaled at the
    source. Before deciding any of a completed migration's, it moves the rows written to the
    source after the last sweep (a slow upload, a process a refresh behind), the way the
    migration moved the others. A key written there within the last hour may not have its row
    yet: the clearing keeps it and does not finish, and the hourly reconciliation runs it again.
    An object no row names anywhere is removed whether or not the target holds it: a file deleted
    after its row moved left its source copy to nobody, and it used to stay for ever.
  - **The hourly reconciliation** (`reconcile-writes`, on the migration queue, so never beside a
    migration) settles each entry older than an hour: a row at its location names it (the entry
    goes); a row elsewhere names it (a copy a race left at a location its row has left: marked,
    for that source's clearing, the one audited step that deletes at a source); no row names it
    anywhere (an orphan: the object is removed). It looks only at what this instance's writers
    journaled, and does nothing while any row records no location.

### F: who may do what

The super admin always may. Four capabilities, held by the super admin and the developer and by
no other role until an instance grants them:

| Capability           | Permits                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage:status`     | the storage status read                                                                                                                                 |
| `storage:configure`  | creating, changing and testing locations, choosing the private, fallback and mirror locations                                                           |
| `storage:migrate`    | starting and cancelling a migration (`storage.process`), and removing a completed migration's source copies (`storage.destroy`)                         |
| `media:private_link` | minting a private link, within the caller's organisation and only together with the content's own permission (a form's files need the forms permission) |

Every setting change, connection test, migration step and private download writes an audit row.

### G: health, status and the small defects

- `GET /health/ready` reports `storage` (the active and private locations are reachable). It is a
  cached check (one minute) and does not decide `ok`: an unreachable bucket is an alert, not a
  reason for the load balancer to take every API process out.
- The storage status read (PR 2) answers the active and private locations, every location with
  its reachability, the number of objects of each kind at each location, the fallback and mirror,
  and the migration state.
- Fixed with this change: the install documentation called `in_process` the default (it is
  `direct`); deleting an asset counted twins with the same checksum in other locations; invoices,
  exports and imports ignored targets; the public form answered a URL for a private file that the
  public route then refused; `MEDIA_LOCAL_PUBLIC_BASE_URL` defaulted to a path nothing served.
- **The opt-in orphan purge**: a daily job, off until `media_orphan_purge_enabled` is turned on,
  deletes at most 100 old, unreferenced **public** assets a day, after checking the plain-string
  references the relations do not cover (a payment's receipt, a method's logo, settings, form
  answers, entries in the trash). Each goes through the ordinary delete, its guard and its audit.

## Sources

1. Rails, Active Storage Overview: <https://guides.rubyonrails.org/active_storage_overview.html>
2. Laravel, File Storage and URL Generation: <https://laravel.com/docs/11.x/filesystem>,
   <https://laravel.com/docs/11.x/urls>
3. django-storages, Amazon S3: <https://django-storages.readthedocs.io/en/latest/backends/amazon-S3.html>
4. Directus, Files configuration: <https://directus.com/docs/configuration/files>
5. WP Offload Media, Getting started: <https://deliciousbrains.com/wp-offload-media/docs/getting-started/>
6. WP Offload Media, How to change storage provider:
   <https://deliciousbrains.com/wp-offload-media/doc/how-to-change-storage-provider/>

All read on 2026-12-22.
