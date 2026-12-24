# Imports

Putting a file back: correct four hundred prices, bring in customers, add redirects, record stock that moved, load the instance's own places. An import is always three acts by one person: **upload**, **preview**, **apply**. The preview runs the real import and undoes it, so what it says is what would happen. The same jobs and the same job page as [exports](exporting-a-list.md).

## Who, and what must be true first

- A signed-in operator with the importer's **write** permission. "Imports" is in the menu (`/data/imports`) if at least one importer is allowed.
- A file: `.csv`, `.xlsx` or `.jsonl`, up to 25 MB, its first row naming the columns by key or by English label. The size and the types are the `import_file` upload policy, which an administrator may edit.
- An object store. The worker is not needed: preview and apply run inside the request.

| Importer                    | Permission           | A row is found by                                                                                  | What a file may do, and may not                                                                                                                                                                                                                  |
| --------------------------- | -------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `people.customers`          | `users.edit`         | email, else phone                                                                                  | Names, phone, language, profile answers; creates customers without a password. `status` is read-only: checked, never written (block in the panel). Never email, never consent, never an operator: an operator's email is refused as out of scope |
| `content.entries`           | `content_types.edit` | type + language + slug; parameter `typeKey` is required                                            | Title, order, the type's own fields; terms and references by slug. `status` and `publishedAt` are read-only, and a created entry is a draft. Never creates a type, a term or a field; never slug, address, parent, images, blocks, specs         |
| `catalog.prices`            | `content_types.edit` | product reference (narrowed by the optional `typeKey` and `locale`) + unit + price list + currency | Amount, "was" amount, from and to, in minor units. A reference that names several entries is a row error                                                                                                                                         |
| `catalog.units`             | `inventory.create`   | reference + code                                                                                   | Creates variants; sets position and counting. Never changes a combination, never retires                                                                                                                                                         |
| `inventory.stock_movements` | `inventory.create`   | movement id                                                                                        | Records new movements through the ledger's own checks. A recorded movement is skipped when equal and refused when different. Cost columns need the cost permission                                                                               |
| `seo.redirects`             | `links.edit`         | source path                                                                                        | Creates and edits, always as automatic. Never overrides a rule typed by hand that points elsewhere                                                                                                                                               |
| `geo.divisions`             | `divisions.create`   | the operator's key, else a province's ISO code                                                     | Creates and edits places below a country, with a name per enabled language. Binds a province already in the tree; never changes a place edited in the panel since. See [places](../04-instance/places.md) J8                                     |

## The map

```mermaid
stateDiagram-v2
  [*] --> QUEUED: upload
  QUEUED --> PREVIEWED: preview
  PREVIEWED --> PREVIEWED: preview again, new token
  PREVIEWED --> RUNNING: apply, token spent
  RUNNING --> READY: applied, perhaps with failed rows
  RUNNING --> FAILED: nothing written, or it broke
  FAILED --> [*]: preview refused (409), upload again
  READY --> [*]: preview refused (409)
```

## Journeys

### J1. Find out what may be brought in, and get the right empty file

**Where they are.** "Imports".

1. `GET /admin/imports/` → the importers this person may run, with columns, which are required, which are read-only, and the parameters some need.
2. `GET /admin/imports/{key}/template` with `format` (default `csv`) and, for entries, `params={"typeKey":"article"}` → a file with the headers and one example row, as an attachment.

**Result.** A file whose headers the upload will accept. Taking the matching [export](exporting-a-list.md) and editing it is the other way: its headers are the same, and an unedited export imports as "nothing to change".

**If, and else.**

| What is different                | Answer                                                                                                 | What the person sees                                                                               | Next                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | -------------------- |
| Nothing allowed                  | `200`, empty                                                                                           | Empty page                                                                                         | Ask for a permission |
| Unknown importer, or not theirs  | `404 transfer.unknown_definition`                                                                      | One answer for both                                                                                |                      |
| `params` is not a JSON object    | `400 transfer.import.params_malformed`                                                                 |                                                                                                    | Correct the client   |
| A required parameter is missing  | `400 transfer.missing_filter`                                                                          | "typeKey"                                                                                          | Choose the type      |
| An undeclared parameter          | `400 transfer.unknown_filter`                                                                          |                                                                                                    |                      |
| Without the cost permission      | `200`, no cost columns                                                                                 | A colleague's template has more columns                                                            |                      |
| `format=json`                    | accepted for the template                                                                              | A file that cannot be uploaded back                                                                | Use jsonl            |
| A right-to-left or Persian panel | The catalogue in Persian (`GET /admin/imports/`); the template and the recognised headers stay English | A translated header is a missing column: the preview is `400 transfer.import.file.missing_columns` | Keep the headers     |

### J2. Bring the file in: look first, then apply

**Where they are.** Imports, one importer open, a file chosen.

1. `POST /admin/imports/{key}` as multipart, with `params` and `file` → `201 { job: { id } }`. Nothing is read beyond the gate: not one row is parsed yet. Put `params` **before** `file` in the form: only the fields that came before the file are seen.
2. `POST /admin/imports/jobs/{id}/preview` → counts (create, update, skip, error), up to ten sample rows of each, columns that were ignored (`extraColumns`), columns that were left out, for prices the effect on the ten first changed rows, and a `previewToken` good for 30 minutes.
3. The person reads it. They may fix the file and begin again at 1, or go on.
4. `POST /admin/imports/jobs/{id}/apply` with the token and a `mode`:
   - `all_or_nothing` (default): one bad row and nothing is written; up to 20 000 rows. It is one transaction, so what it changes stays locked until its last row: other writes to those records wait. An importer whose apply would make other people wait declares a threshold (places: 2,000 rows) past which the apply is `409` unless `?acknowledgeBlocking=true`; the preview is kept.
   - `best_effort`: each row stands alone; the bad ones are left out.
5. The answer carries the counts, `failedRows`, `abortedWithoutWriting`, and `skips`: each skipped row whose importer says why, with its row number, a message key and the column it concerns (up to 200 per reason, and `skipCounts` whole per reason, so many unchanged rows never hide an edited one). A preview's skip sample carries the same `reason`. The job keeps the answer as `importResult` (`GET /admin/exports/jobs/{id}`, not the list).
   - **A big file**: `?background=true` on the preview and on the apply. Each answers `202` at once and runs in the worker, with `progress` on the job. The preview's `202` carries the token; poll `GET /admin/exports/jobs/{id}` until it is `PREVIEWED` (the summary is its `importPreview`), then apply the same way and poll until `READY` (`importResult`). The token applies nothing while the preview runs (`400 transfer.import.preview.not_previewed`). In the worker all-or-nothing takes up to 50,000 rows; a run is never retried.
6. After `best_effort`, `GET /admin/imports/jobs/{id}/failures` → the refused rows as a file: the operator's own upload in its own header with one column added that says why each row was refused (a spreadsheet comes back as XLSX, anything else as CSV, with a first line saying so when the report is cut at the stored bound). Correcting it and uploading it again imports what was refused. Only their own job, and only while they may still run its importer; a job with no failed rows is a `404`.

**Result.** The records are changed, each with its history entry grouped as one batch ([change history](../03-governance/change-history.md)), and a ledger says which were touched (J3).

**If, and else: the upload.**

| What is different                                                      | Answer                                        | What the person sees                                   | Next                       |
| ---------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------ | -------------------------- |
| Not a multipart form, no file                                          | `400 transfer.import.expected_multipart`      |                                                        |                            |
| Too big                                                                | `413` or `422`, by where it is caught         | The ceiling is named                                   | Split the file             |
| Wrong extension, or bytes that do not match                            | the upload policy's refusal (`422`)           | Nothing is stored                                      | Save as csv                |
| An extension an administrator added to the policy that no reader knows | `400 transfer.import.file.unsupported_format` | Nothing is stored                                      | Save as csv, xlsx or jsonl |
| An importer they may not run                                           | `404 transfer.unknown_definition`             |                                                        |                            |
| The seventh upload in a minute                                         | `429`                                         | Counted per operator, not per address                  | Wait                       |
| The same file twice, or a second click                                 | `201` twice                                   | Two jobs. Harmless: the second finds nothing to change |                            |
| The network dies after the upload                                      | perhaps a job                                 | It is in their job list (`GET /admin/exports/jobs`)    | Preview it from there      |
| The storage refuses                                                    | `500`                                         | The job row is removed again                           | Try again                  |

**If, and else: the preview.**

| What is different                                                                                  | Answer                                                                                                                                                            | What the person sees                                                                                          | Next                       |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Empty file, missing columns, the same column twice, a withheld cost column, an unreadable workbook | `400` with its key: `transfer.import.file.empty`, `…missing_columns`, `…missing_match_columns`, `…duplicate_column`, `…column_forbidden`, or the reader's own key | The reason, translated, with the column it names (Seen as a product, 1)                                       | Fix the file, upload again |
| A bad cell                                                                                         | `200`, that row under `error` with every problem of the row                                                                                                       | Ten rows at most                                                                                              | Fix them, upload again     |
| More than ten bad rows                                                                             | `200`, the count and ten samples                                                                                                                                  | The other rows are not shown anywhere                                                                         | Round by round             |
| A record of another organization                                                                   | `200`, `transfer.import.row.out_of_scope`                                                                                                                         | Not changed, and no twin is created                                                                           |                            |
| A column name with a typing error                                                                  | `400 transfer.import.file.missing_columns`, as above                                                                                                              | Every writable column must be in the file, even for a change to one of them; a misspelt one counts as missing | Start from the template    |
| A column the importer does not know                                                                | `200`, named in `extraColumns`                                                                                                                                    | Not written. Worth reading: it may be a field they believed was imported                                      | Check the list             |
| Blank rows                                                                                         | left out                                                                                                                                                          | Counted nowhere                                                                                               |                            |
| A file that takes more than 120 seconds                                                            | `500`                                                                                                                                                             | The preview has the apply's own limit, so a file the apply would take can be previewed (Seen as a product, 2) | Split it                   |
| Somebody else's job                                                                                | `404 transfer.not_found`                                                                                                                                          |                                                                                                               |                            |
| The right was taken away since the upload                                                          | `404 transfer.unknown_definition`                                                                                                                                 | Asked again; the same answer as an unknown importer (Seen as a product, 4)                                    | Ask for the permission     |
| The job was applied, is being applied, or failed                                                   | `409 transfer.import.preview.not_previewable`                                                                                                                     | Only an uploaded or a previewed job may be previewed (Seen as a product, 9)                                   | Upload the file again      |
| The uploaded file was removed after the export file window                                         | `400 transfer.import.file.purged`                                                                                                                                 | Nothing is read                                                                                               | Upload the file again      |
| The importer's module was switched off                                                             | `404 transfer.unknown_definition`                                                                                                                                 |                                                                                                               |                            |
| Preview again, before applying                                                                     | `200`, a new token, the old one dead                                                                                                                              | Described against today's data                                                                                |                            |

**If, and else: the apply.**

| What is different                                | Answer                                                   | What happened to the data                                                                                                                                                                       | Next                                                                                  |
| ------------------------------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Never previewed, or the token was already spent  | `400 transfer.import.preview.not_previewed`              | Nothing                                                                                                                                                                                         | Preview                                                                               |
| More than 30 minutes passed                      | `400 transfer.import.preview.expired`                    | Nothing                                                                                                                                                                                         | Preview                                                                               |
| A wrong or an older token                        | `400 transfer.import.preview.token_mismatch`             | Nothing                                                                                                                                                                                         | Preview                                                                               |
| A second click, or two tabs                      | the first wins, the second gets `not_previewed`          | Applied once                                                                                                                                                                                    | Look at the job                                                                       |
| One bad row, `all_or_nothing`                    | `200`, `abortedWithoutWriting: true`, `failed: 1`        | Nothing. The count is one because it stops at the first bad row; the job is `FAILED`, and a `FAILED` job cannot be previewed again                                                              | Fix the file and upload it again, then choose either mode                             |
| Bad rows, `best_effort`                          | `200`, `failed` and `failedRows`                         | The good ones are in; the job is `READY`                                                                                                                                                        | `GET /admin/imports/jobs/{id}/failures`, correct, upload again (Seen as a product, 3) |
| Over 20 000 rows, `all_or_nothing`               | `400 transfer.import.apply.too_large_for_all_or_nothing` | Nothing, but the token is spent and the job `FAILED`                                                                                                                                            | Upload the file again, then apply `best_effort`                                       |
| The right was taken away since the preview       | `404 transfer.unknown_definition`                        | Nothing; asked before the token is claimed, so the token is not spent                                                                                                                           | Ask for the permission                                                                |
| The uploaded file was removed since the preview  | `400 transfer.import.file.purged`                        | Nothing; the token is spent and the job `FAILED`                                                                                                                                                | Upload the file again                                                                 |
| More than 120 seconds, `all_or_nothing`          | `500`                                                    | Nothing                                                                                                                                                                                         | Split, or `best_effort`                                                               |
| The connection or a proxy gives up while it runs | no answer                                                | It goes on in the server, and finishes                                                                                                                                                          | Read the job and its records before doing anything                                    |
| The server stops in the middle                   | no answer                                                | `best_effort`: what was done stays. The job says `RUNNING` for ever: the hourly sweep that ends a stalled transfer does not reach an import (Seen as a product, 13); the ledger was not written | Upload the file again: rows already right are skipped                                 |
| The data moved since the preview                 | `200`                                                    | Applied against now. The token binds the file, not the world                                                                                                                                    |                                                                                       |
| It was cancelled after the preview               | `200`                                                    | Applied all the same                                                                                                                                                                            |                                                                                       |
| Session expired between preview and apply        | `401`                                                    | Nothing                                                                                                                                                                                         | Sign in; the token still lives if within 30 minutes and the client kept it            |
| The thirteenth apply in a minute                 | `429`                                                    | Nothing                                                                                                                                                                                         | Wait                                                                                  |

**What else changes.** History entries for tracked records. The redirects' cache is cleared row by row, and so is a place's cached translations. Prices, entries and customers are written straight to their tables: the mails and steps the panel's own screens run are not run. That is why a file no longer writes a customer's status or an entry's status and publish date: blocking (`users.block`, which also ends the sessions) and publishing (the type's steps) stay in the panel (Seen as a product, 5 and 6). No notification goes to anyone, the audit entry `import.apply` says who applied which import and what it counted, beside the history attribution and the ledger. Once the export file window (the setting `export_file_retention_days`) has passed, the transfer worker's sweep deletes the uploaded file, sets `inputPurgedAt` and audits `transfer.file_purged`; the job can no longer be previewed or applied.

**Order and time.** All in the request. Rows are applied top to bottom; the same record twice in a file is updated twice, the last wins. Places are the exception: a key twice in one file refuses the second row (`transfer.import.division.duplicate_key`), and a parent must come before the places under it.

**Can it be taken back.** There is no undo button. The history of each touched record holds the old values, and J3 says which records. A re-import of an earlier export puts writable values back, but removes nothing that was created. Stock movements cannot be undone at all, only countered.

### J3. Which records did that import touch

1. `GET /admin/imports/jobs/{id}/records` → paged: model, record id, `CREATE` or `UPDATE`, and the line of the file. Skipped rows are not there.

| What is different               | Answer                   | What the person sees                                       |
| ------------------------------- | ------------------------ | ---------------------------------------------------------- |
| Not applied, or nothing changed | `200`, empty             |                                                            |
| A colleague's import            | `404 transfer.not_found` | Nobody but the one who ran it can read this, even an owner |
| The record was deleted since    | still listed             | An id that opens nothing                                   |
| The export id of a job          | `200`, empty             | Every transfer job has this address                        |

## Seen as a product

1. **Fixed (F-250):** `ImportFileError` and `ApplyRefused` extend `AppError` with status 400 and their own message key (src/services/import/parse-file.ts, src/services/import/apply.ts), so a refused file is a translated 400, not a 500.
2. **Fixed (F-251):** the preview's transaction uses the same `IMPORT_TRANSACTION_OPTIONS` (120 s timeout) as the apply (src/services/import/apply.ts, src/services/import/preview.ts, `previewImport`).
3. **Fixed (F-252):** `downloadImportFailures` serves the stored failed rows as a CSV or spreadsheet built by `buildFailureReport` (src/controllers/import/import.controller.ts, src/services/import/failure-report.ts).
4. **Fixed (F-075):** preview and apply go through `runnableImporter`, which asks `mayImport` again, so a revoked right stops the job (src/controllers/import/import.controller.ts).
5. **Fixed (F-076):** a customers file cannot write `status`: it is in the importer's `readOnly` list, and blocking is left to the panel's `users.block` action (src/services/import/definitions/customers.import.ts).
6. **Fixed (F-077):** an entries file cannot write `status` or `publishedAt`: both are `readOnly` in the importer, so publishing stays the panel's `content_types.publish` action (src/services/import/definitions/entries.import.ts).
7. **Fixed (F-194):** a price row's reference is narrowed by the optional `typeKey` and `locale` columns, which the prices export now writes, and a reference that still names several entries is the row error `transfer.import.price.ambiguous_reference` rather than a price on whichever came first (`src/services/import/definitions/prices.import.ts`).
8. **Fixed (F-078):** `purgeExpiredImportInputs` deletes the uploaded file and sets `inputPurgedAt`, run from the transfer worker's sweep (src/services/import/retention.ts, src/lib/queue/workers/transfer-run.worker.ts).
9. **Fixed (F-079):** `recordPreview` updates only a job whose state is `QUEUED` or `PREVIEWED`, so a preview racing a running apply mints no token (src/services/import/preview.ts).
10. **Fixed (F-040):** applying an import writes `import.apply` with its mode and counts (`src/controllers/import/import.controller.ts`, `applyImportJob`). The upload and the preview, which change no record, write none.
11. The "errors" of the preview are message keys with values, not sentences: the client must hold the catalogue. Checked.
12. No undo, though the ledger holds exactly what one would need. An open question.
13. **Found:** the stall sweep does not reach an import. `failStuckTransfers` ends a job `RUNNING` for more than two hours only when its `startedAt` is before the cutoff (src/repositories/transfer/transfer-job.repository.ts:94), and the apply's claim moves the job to `RUNNING` without setting `startedAt` (src/controllers/import/import.controller.ts:337), so an import whose server stopped in the middle stays `RUNNING` for ever. Checked.
14. **Found:** a job that is `FAILED` or `READY` cannot be previewed again (`PREVIEWABLE` is `QUEUED` and `PREVIEWED`, src/services/import/preview.ts:320), so an all-or-nothing run refused for one bad row, or for more than 20 000 rows, sends the operator back to the upload, while the comment over the claim (src/controllers/import/import.controller.ts:349) says an operator previews the failed job again. The behaviour is safe; the comment and the panel's next step disagree with it. Checked.
15. **Fixed:** a file of tens of thousands of rows outgrew the request: the preview and the apply each stopped at 120 s. `?background=true` runs either in the worker (`runImportPhase`, src/services/import/run-job.ts), with progress and the outcome on the job. Measured: `scripts/perf/import-divisions.ts`.
16. **Fixed:** a skipped row said nothing about why. An importer may return a `reason` with a skip (src/services/import/types.ts `SkipReason`); the places import gives one for every skip.
17. **Fixed:** an all-or-nothing apply of a big places file held, for its whole run, the rows of every place it renamed or keyed, and a customer saving an address in one waited (minutes at a migration's size). Past 2,000 rows it is now `409 transfer.import.division.blocking_apply` unless `acknowledgeBlocking=true` (`assertApplyNotBlocking`, src/services/import/run-job.ts).

## Operations told here

| Operation                               | Journey | Scenario                                                                                  |
| --------------------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `GET /admin/imports/`                   | J1      | [scenario](../../endpoints/scenarios/admin-imports/GET_admin_imports.md)                  |
| `GET /admin/imports/{key}/template`     | J1      | [scenario](../../endpoints/scenarios/admin-imports/GET_admin_imports_key_template.md)     |
| `POST /admin/imports/{key}`             | J2      | [scenario](../../endpoints/scenarios/admin-imports/POST_admin_imports_key.md)             |
| `POST /admin/imports/jobs/{id}/preview` | J2      | [scenario](../../endpoints/scenarios/admin-imports/POST_admin_imports_jobs_id_preview.md) |
| `POST /admin/imports/jobs/{id}/apply`   | J2      | [scenario](../../endpoints/scenarios/admin-imports/POST_admin_imports_jobs_id_apply.md)   |
| `GET /admin/imports/jobs/{id}/failures` | J2      | [scenario](../../endpoints/scenarios/admin-imports/GET_admin_imports_jobs_id_failures.md) |
| `GET /admin/imports/jobs/{id}/records`  | J3      | [scenario](../../endpoints/scenarios/admin-imports/GET_admin_imports_jobs_id_records.md)  |
