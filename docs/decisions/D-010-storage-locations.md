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
  data-export bundles. Migration `20270108110002_storage_locations` adds the column to the four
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
  is how every instance before #158 behaved). The disk is never public.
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

  A customer reading their own file is not audited. Whether it should be is a question for the
  maintainer, not a decision taken here.

### F: who may do what

The super admin always may. Four capabilities, held by the super admin and the developer and by
no other role until an instance grants them:

| Capability           | Permits                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage:status`     | the storage status read                                                                                                                                 |
| `storage:configure`  | creating, changing and testing locations, choosing the private location                                                                                 |
| `storage:migrate`    | starting, cancelling and approving a migration, and deleting a migration source                                                                         |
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
