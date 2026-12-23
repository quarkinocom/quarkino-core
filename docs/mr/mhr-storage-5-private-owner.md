# feat(media): private files after #158 — a null url, a person's own link, and a migration that races no writer

## Summary

This builds what #178 asks, following the maintainer's answers there. It has four parts:

- A private asset no longer hands out an address that answers 404. Its `url` is `null`, next to `isPrivate: true`.
- A signed-in person can open a private file they own again, through a short-lived link from a new `/me` route. These reads are not audited.
- A storage migration that races an upload loses no file. Every row ends up naming an object that exists, and nothing is left behind unsynced.
- The tests #178 listed as owed are written. Each listed test has now been seen failing.

## What changed

**A private asset's `url` is `null` (decision 2).**

- `AssetDto`, its variants and its poster now carry `isPrivate`. Their `url` is `null` when the asset is private.
- Every response carrying an asset changes: the media library, one asset, the editor upload, an entry's media, and the JSON-LD (which skips a null image).
- The public form's file upload now always answers `url`, `null` for a private file; before, it left the field out.
- The rows are in a new section at the end of `docs/api-versioning.md`. There is no breaking label (none before 1.0).

**`POST /me/media/{id}/private-link` (decision 1).** It mints the same token as the operator's route, marked as self-minted (`s: 1`). The ownership rule is written in D-010, section E. A file is the caller's when all three hold:

1. They uploaded it (`createdById`).
2. It was uploaded for a purpose (`uploadIntent` is not empty), not to the library.
3. Every record using it is theirs: their UGC post or their public profile.

Anything else is `404 media.media_not_found`, the same body as an unknown id. That covers someone else's file, a guest's upload, and a file attached to someone else's record or to any operator record.

- The ownership is checked again when the link is redeemed. A link minted before the file was attached to someone else's record answers `404 media.private_link_invalid`.
- Case documents, form-submission files and payment receipts keep their own doors: their owner gets `409 media.private_link_opened_elsewhere`.
- A public file is `409 media.private_link_public_file` to its owner.
- The bytes a person reads through their own link are not audited (decision 3). An operator's link still is, at both ends.

**A new location is private by default (decision 4).** This was already the behaviour; a test now pins it. `.env.example` and D-010 now say that `S3_PUBLIC` is a choice per project.

**The role editor grants the storage capabilities (decision 5).** It already worked, so no fix was needed. The new test grants `storage:status`, then `storage:configure` and `storage:migrate`, to a role created through `POST /admin/roles`. It checks that each route opens only once its capability is granted.

**The write journal (decision 6).**

- **The journal.** Every write through `storageForTarget` is recorded in `storage_writes` (location, key) under an advisory lock on that pair, before its bytes move. An upload that reuses an object another row stored journals the reuse too. If the object is gone, it writes it again.
- **Deleters wait on the same lock.** The source clearing and the reconciliation decide each key under that lock and read the journal first. So a writer either waits for the delete and writes after it, or the deleter sees its entry and keeps the object.
- **The source clearing:**
  - it moves the rows written to the source after a completed migration's last sweep;
  - it keeps any key written there in the last hour, and finishes on a later run;
  - it removes the copies a race left at the source;
  - it removes the source copy of a file deleted after its row moved. That copy used to stay for ever.
- **The hourly reconciliation** (`reconcile-writes`, on the migration queue):
  - it removes journaled objects that no row names anywhere;
  - it marks for the source clearing a copy left at a location its row has left;
  - it resumes a clearing that had to wait;
  - it pages through the whole journal by (created_at, id), so a backlog is settled in one run, and an entry it must leave (a location no longer configured) does not hold the head of every page;
  - it does nothing while any row records no location.
- **Timeouts.** A writer waiting for the key's lock waits past the longest a deleter may hold it (30 s), not Prisma's default of 5 s. Before this change, an upload behind a slow store delete answered 500.
- **Reuse costs a HEAD.** An upload reusing an object another row stored now sends one HEAD to the store. Three test fakes that had no `headObject` were given one (two fake S3 SDKs and one hand-rolled store).
- `getMediaStorage()`, which has no caller today, hands out the journaled storage too.
- Registries for the new model: retention, privacy class, tenant scope, the storage-write registry, the collision answer and the total order.

**The owed tests (item 7).**

- **A direct upload confirmed through the mirror.** The mirror holds every object the asset names, and nothing of the staging upload.
- **The flaky `storage-target-per-policy` case.** The test now uses bytes of its own and reads its row back. This closes one mechanism that produces the failure; the original cause is not confirmed (see "How it was proved").
- **The never-seen-failing tests.** Each was broken once and watched fail (list below). Where a mutation survived, the test was given the missing case:
  - S9: a location that does not answer;
  - L7: the token's real lifetime;
  - M10: the 404 of an unknown migration;
  - M1: cancel and clear need `storage:migrate`, not `storage:configure`;
  - M11: the audit's `from`.

## How it was proved

Every new or changed test was seen failing under a mutation of the code it guards, then restored with `git checkout -- <file>`:

| Test                  | Mutation                                                                 | Failure                                              |
| --------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| private-url U1–U4     | `asset.isPrivate ? null :` → `false ? null :`                            | `expected 'http…' to be null`                        |
| my-private-link P2    | audit the self download                                                  | the audit count                                      |
| P3, P7                | drop the uploader check                                                  | 201 ≠ 404                                            |
| P4                    | let an unknown usage, or any post, through                               | 201 ≠ 404                                            |
| P4                    | drop the redeem re-check                                                 | 200 ≠ 404                                            |
| P5                    | drop the intent check                                                    | 201 ≠ 404                                            |
| P6                    | allow any profile                                                        | 201 ≠ 404                                            |
| new location private  | default `?? true`                                                        | the decision-4 test                                  |
| roles R1, R2          | `storage:status` made developer-only; aliased to no actions              | R1, R2                                               |
| race W1               | the clearing ignores young writes                                        | `a write in flight holds the clearing open`          |
| race W1               | no sync of late rows                                                     | `expected 'alpha' to be 'beta'`                      |
| race W2               | no lock on the journal write, or on the deleter                          | `the row's object exists: expected false to be true` |
| race W3               | each of the reconciliation's three branches, and its unrecorded-row stop | the report and the store                             |
| race W4               | the clearing keeps every copy the target lacks                           | the stale copy stays                                 |
| race W5               | the reuse path does not write again                                      | the object is missing                                |
| mirror confirm        | `put` not mirrored                                                       | `… at the mirror: expected undefined to be true`     |
| journal wiring J1, J2 | `storageForTarget` or `getMediaStorage` unjournaled                      | `expected [] to deeply equal [ … ]`                  |
| reconcile paging      | one page only; no cursor                                                 | the report; the run never ends                       |
| public-forms S14b, S1 | (test first) the old code omits `url`                                    | the answer's keys                                    |
| never-null location   | `storageTarget: null`                                                    | `expected null to be 's3'`                           |
| storage-probe P3      | the canary is rewritten on every probe                                   | `expected 2 to be 1`                                 |
| public-forms S14b     | a private upload gets its `url` back                                     | the answer's keys                                    |
| orphan-purge O2       | no purge reason; no delete                                               | the audit; the object stays                          |
| O5                    | no seed exclusion; no grace period                                       | `expected 1 to be +0`                                |
| storage S2            | no runtime reload; an unsealed credential                                | the runtime; the row                                 |
| S6                    | no runtime reload on delete; no object check                             | the runtime; 204 ≠ 409                               |
| S7                    | the refusal not described                                                | the step's error                                     |
| S9                    | `reachable: true`                                                        | the new unreachable case                             |
| L7                    | the token cut with the default lifetime                                  | 404 ≠ 200 at 200 s                                   |
| the 401s              | no `authenticateAdmin` hook                                              | every route                                          |
| the 404s              | each `NotFoundError` site turned into a 409                              | each site's test (delete-source gained one)          |
| M0                    | a stored kind left out                                                   | the registry check                                   |
| M1                    | start, cancel or clear under `storage.config`                            | M1, M10 and the new M1 case                          |
| M7                    | a RUNNING migration not resumed                                          | `expected 'RUNNING' to be 'COMPLETED'`               |
| M8                    | no repoint; private location left; no sweep; no reload                   | four separate failures                               |
| one in flight         | the partial unique index dropped                                         | M6's second start                                    |
| M11                   | no reload; mirror stored as fallback; lost `from`; cannot be turned off  | four separate failures                               |

The writer's timeout was proved with a diagnostic that is not committed. Holding the deleter for 6 s fails the writer with `The timeout for this transaction was 5000 ms` before the change, and passes after it. A committed test would have to wait out a real timeout, which is a delay.

**The race tests hold each race at a rendezvous:**

- the upload is paused between storing its bytes and writing its row;
- the deleter is paused between its decision and its delete, while a writer of the same key waits on the advisory lock. The test polls `pg_stat_activity` until it sees that wait.

**The flaky test: not reproduced, cause unconfirmed, one mechanism closed.**

- Twelve isolated runs of the file never failed.
- Each worker has its own database, reset before every case, so a leftover row from another file is not the explained cause.
- One mechanism was shown: planting a row with the fixed PDF's checksum and no location, then uploading the fixed PDF, gives exactly `expected null to be 's3'`, because the dedupe returns that row. Unique bytes close it.
- The 15-second refresh of the storage configuration was ruled out: in tests it falls back to `s3` as well.

**Two mutations survive by design:**

- Moving cancel from `storage.process` to `storage.destroy` changes nothing today, because only `storage:migrate` grants either action.
- Dropping `destroy` from `storage:migrate` is refused at boot ("These guards name what no capability this instance has grants").

**Checks run locally** (at most 3 workers):

- `--group generators`: "The gate passed — 10 of 21 commands (group: generators)."
- `--group static`: "The gate passed — 8 of 21 commands (group: static)."
- `_meta`, `contract`, `unit`, `_conformance`, `harness`, demo-instance, reference-data-kernel and install-instance: 5228 passed, 2 skipped.
- This change's own files plus every file that fakes the storage or the S3 SDK (storage, media, upload, forms, profile, UGC, receipts, cases, albums and the rest): 942 passed, 9 skipped.
- The rest of the suite runs on CI.

**Journeys and screens.**

- `07-site/my-private-files.md` tells the new `/me` route, and it is in `docs/journeys/manifest.json`.
- The media library, the editor upload and the form-file journeys now say `url: null` for a private file.
- `docs/admin-panel/screens.md` says the same for the media screen. It also says that removing a source's copies may finish after the 202.
- The storage operations and the operator's private link are among the older operations the docs session is telling. It has a note of what this change means for them.
- `node scripts/check-journeys.mjs` reports nothing for this change's operations.

## Behaviour / compatibility

Each item below has a row in the new section at the end of `docs/api-versioning.md`, "Behaviour and additive: private files after #158 (#178)":

- The `url` of a private asset, its variants and its poster is `null` (it was an address that answered 404). Clients should read `isPrivate`.
- `isPrivate` is added to every asset.
- The public form's file upload always answers `url`, `null` for a private file.
- The new `/me` route.
- Redeeming a self-minted link checks the ownership again.
- The source clearing now keeps a recently written key and finishes later (`sourceDeletedAt` stays null until then).
- The reconciliation job.

## Migrations and operations

- `20270112100000_storage_writes` creates `storage_writes` with its unique and plain indexes. It holds no data to move. `RELEASED.lock` is updated.
- A new schedule, `storage-write-reconcile`, runs hourly on the `storage-migration` queue (concurrency 1, so never beside a migration).
- No new environment variables. `S3_PUBLIC` is documented as a per-project choice.

## Security

- **Ownership.** The `/me` route answers someone else's file exactly as it answers an unknown id, so it reveals nothing. Ownership is checked again at redeem, so a link minted before the file was attached to someone else's record stops working.
- **The token.** It keeps the existing HMAC under `media_link_key`. The new `s` claim is accepted only when absent or `1`, so v1 tokens stay valid.
- **The journal** holds keys and locations, never bytes or personal data (privacy class NO).
- **Rate limit.** The `/me` route is on the metered rate-limit tier.

## What it does not do

- **Places that address an asset by id alone** can still name a private one: an avatar's `mediaPath`, a menu icon, a term image, the settings logo, the JSON-LD logo and the email brand. A reader of those meets the proxy's 404, as before.
- **A dedupe hit** can hand a second uploader of the same bytes, for the same intent, the first uploader's row. That row is not theirs under the ownership rule, so their link is refused.
- **A file an operator uploaded on a person's behalf** is not the person's under the ownership rule.
- **Writes outside the journal:** the mirror's own writes and raw-driver writes (probes, connection tests, migration copies). Their keys are fixed, or the migration's manifest already holds them. A browser's direct upload is named by its grant row before the browser writes.
- **The source clearing reads every key journaled at its source in one list.** The paged reconciliation keeps that list short, but it is not paged itself.

Closes #178
