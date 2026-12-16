## Summary

Media rules were two global settings — `media_document_max_bytes` and
`media_document_allowed_mime` — plus whatever each of **four** upload paths decided for
itself. A product photograph and a passport scan were governed by the same two numbers,
only one of the four paths sniffed the bytes it was given, and nothing recorded which
rules an asset had been accepted under.

This branch replaces that with named **upload policies** an operator creates once and
selects by name on a field, enforced at a single server-side point that reads the stored
policy by id; one polymorphic **attachment** table instead of six private JSON shapes; and
**renditions declared by policy**, rebuildable across the library without re-uploading.

Nothing changes on upgrade. The migration reads the instance's live settings before
retiring them, so an instance that raised its limit keeps the raised limit.

## Scope

Nine sub-tasks in six commits, following `docs/milestones/M36-media-policies-attachments.md`:
T36.1a–d (named policies), T36.2a–c (attachments), T36.4a–b (renditions).
**T36.3a–c (presigned uploads) are deferred by D36.1** and are not in this branch.

Closes #52 · Closes #48 · Closes #49 · Closes #51
Closes #195 · Closes #196 · Closes #197 · Closes #198 · Closes #199 · Closes #200 ·
Closes #201 · Closes #205 · Closes #206

## Key changes

### An upload rule became an object with a name

`UploadPolicy(key, name, minFiles, maxFiles, minBytes, maxBytes, kindMaxBytes,
allowedMimeTypes, allowedExtensions, allowedKinds, isPrivate, renditionSet)`, plus
`Asset.uploadPolicyId` recording which rules each asset passed.

Two design points worth reading rather than skimming:

- **Sizes are integer bytes** (D36.5). The precedent stores float megabytes, and `10.0` MB
  is not a number of bytes anyone can assert against.
- **`kindMaxBytes` is why one policy can replace what it replaced.** A media-library upload
  is capped at three different numbers today — 15 MB for an image, 200 MB for a video, and
  the document setting for everything else — so a policy with a single `maxBytes` could not
  reproduce it, and a policy that cannot reproduce today's behaviour cannot replace it.

### One enforcement path, for all four upload paths

| Path            | Before                                                           | After           |
| --------------- | ---------------------------------------------------------------- | --------------- |
| media library   | types + size per kind, **no byte sniff**                         | `enforcePolicy` |
| form FILE field | private `FORM_FILE_MIME` set, 10 MB constant                     | `enforcePolicy` |
| UGC attachment  | document setting + sniff                                         | `enforcePolicy` |
| case document   | document setting + sniff (**not in the brief's count of three**) | `enforcePolicy` |

`policy-enforcement.meta.test.ts` keeps it that way: `createAsset` may be called from one
module, and that module is the one that enforces. A fifth path either goes through
`acceptUpload` or fails the test by name.

Four properties the enforcer guarantees:

1. **The bytes decide, not the header.** A recognised type that lies about being another is
   refused on every path. A type with no signature (CSV, plain text, SVG) sniffs as nothing
   and the allow-list remains the gate; zip- and OLE-family members are byte-identical at
   the header, so the family satisfies the sniff and the allow-list — which names the
   member — decides, otherwise every Office document would be refused.
2. **The size ceiling is known before the body is.** The policy is resolved first and the
   multipart stream aborts at its ceiling. A size check after buffering is a
   memory-exhaustion vector, not a validation.
3. **The client never carries a constraint.** `UploadCandidate` has three fields and none of
   them is a rule. A caller sending a larger limit is not overridden — it is never read.
4. **It holds no reference to the request** (D36.1), which is what keeps the deferred
   presigned path an addition rather than a rewrite.

### One queryable place for a record's media

`Attachment(assetId, ownerType, ownerId, group, sortOrder, metadata)`. Two columns are the
whole difference from the precedent: `group` is a role name **declared per owner type** and
refused when undeclared (the precedent's free-form column is why #49 records that its data
became unqueryable), and `sort_order` is NOT NULL with no default (the precedent has
nowhere to store a gallery's order at all).

For content entries the reconciler rebuilds the whole set on every write, beside
`syncEntryReferences` at all seven of its call sites. Reconciled, never patched: a mirror
maintained by diffing drifts the first time a diff is computed wrongly, and nothing
afterwards compares the two again.

**Deleting an attached asset is REFUSED with the usages named** (D36.2), not cascaded.
`GET /admin/media/{id}/usages` says where it is; `?force=true` proceeds and is audited in
the same shape as `content.item_field_removed`.

### Renditions

A policy declares what it implies; the pipeline reads that instead of one constant.
`POST /admin/upload-policies/{id}/regenerate` rebuilds a library in the background,
resumable **without a progress table** — an asset already carrying the declared renditions
is skipped, so an interrupted run resumes by construction.

## Testing & verification

- `typecheck` · `lint` · `format:check` · `gen:inventory:check` · `gen:bundles:check` — all green.
- Full suite: **3,731 passed, 0 failed, 441 files** (was 3,621 in 432 files on
  `origin/main`) — **+110 tests, +9 files**.
- **Every guard was verified against broken code before being trusted.** Hardcoding the
  migration's fallback fails the upgrade test naming the two byte counts; disabling the
  byte sniff fails the mislabelled-file tests on all three paths; pointing the UGC path back
  at `createAsset` fails the meta-test naming the file; making `sync` non-transactional
  fails the atomicity test; cascading the deletion fails the refusal test; dropping `before`
  from the audit metadata fails the loosening test; and writing to the original during
  regeneration fails the byte-for-byte originals test.
- Two test fixtures were corrected rather than the code they exercised. `media-admin`
  uploaded `Buffer.from("fake-mp4-bytes")` as a video and `case-documents` expected the
  400 that path used to answer; both now assert the unified behaviour, and the video
  fixture is a real `ftyp` box, because "a video uploads" is what that test means.

## Behavior / compatibility

Deliberately unchanged for anything an operator has already configured — the migration
derives the seeded `default` policy from the instance's live settings rather than the
shipped ones, and the test extracts the derivation CTE out of the migration file and runs
it, so it asserts the bytes that ship rather than a copy of them.

Three behavioural changes, all intended:

- **Every upload path now sniffs its bytes.** Previously only case documents and UGC
  attachments did, so a PNG renamed `.pdf` was accepted by the media library. It is now
  refused there too.
- **SVG uploads are capped** at the image ceiling (15 MB). They previously had no size
  limit at all on the media-library path.
- **A case document's magic-byte mismatch answers 422, where it used to answer 400.** The
  refusal itself is unchanged; the status is now the one every other path already
  returned, which is what "the same file is accepted or refused identically" requires.
  `test/integration/case-documents.test.ts` records the change and the reason.

One regression was caught by the full suite and fixed before this branch was pushed, and it
is worth naming because it was a real weakening. The unified sniff initially compared only
_sniffed → declared_, which catches a PNG renamed `.pdf` but waves through bytes that are
recognisably nothing at all — `not a pdf` uploaded as `application/pdf`. The M22 check it
replaced went the other way and caught exactly that. `bytesAgreeWithDeclared` now checks
both directions, so the unified check is at least as strict as every check it replaced, and
a test covers the direction that was missing.

## Migrations & ops

Five, all forward-only and all safe to re-run:

| Migration                                   | What                                                                                                                                               |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20260829000000_m36_upload_policies`        | the table, `Asset.upload_policy_id`, the three system policies seeded **from the live settings**, the asset backfill, and the two settings deleted |
| `20260829010000_m36_field_upload_policy`    | `form_field_definitions.config`                                                                                                                    |
| `20260829020000_m36_policy_titles_to_store` | drops the `titles` column (see below)                                                                                                              |
| `20260829030000_m36_attachments`            | the attachment table and its indexes                                                                                                               |
| `20260829040000_m36_attachment_backfill`    | every existing asset reference → an attachment row                                                                                                 |

No new env vars. A new BullMQ queue (`media-regeneration`) and its worker are registered in
`src/worker.ts`; a deployment that runs the API without the worker will queue regeneration
jobs nothing consumes.

## Security 🔒

This milestone's substance is a security boundary, so:

- The policy is resolved **server-side from stored configuration**, by key, from the field
  being filled. No limit, type list or signed constraint blob ever round-trips through the
  browser.
- The declared content type is treated as attacker-controlled everywhere, not just where it
  used to be.
- The size limit is enforced by aborting the stream, not by measuring what was already
  buffered.
- Every policy write is audited with the limits **before and after**: loosening a policy is
  as security-relevant as granting a permission, and "somebody edited the policy" does not
  say which way it moved.
- `/admin/upload-policies` is gated on `media.config`, not `media.create`. An operator who
  may add a photo to the library may not thereby decide what any file is allowed to be.

## Reviewer guide

Start here, in this order:

1. `src/services/media/policy-enforcement.ts` — the security substance. Read the ordering
   comment; it explains why the sniff sits between the two size checks.
2. `prisma/migrations/20260829000000_m36_upload_policies/migration.sql` — the upgrade
   guarantee, and the only place the retired settings are read.
3. `src/services/media/attachments/groups.ts` — the closed set that is the whole difference
   from the precedent, including why the `user` owner type is deliberately absent.

## Things the coordinator must reconcile

- ⚠️ **Pinned count changed:** `notificationEvents` **57 → 58**
  (`src/services/notifications/events/registry.test.ts:65`). The new event is
  `media.regeneration_completed`. If M37 also added one, the number is the **sum**, not
  either session's value.
- ⚠️ **Bundle map:** T30.73 appended as phase 3. 65 → 66 bundles, 456 → 463 endpoints.
- Registries touched: `personal-data.ts` and `scoped-tables.ts` (`UploadPolicy`,
  `Attachment`), `TRANSLATABLE` (`uploadPolicy`), `AuditAction`/`AuditTargetType`
  (four entries), `QueueName`, a new `upload-policy` i18n domain in `en` and `fa`,
  `routes/admin/index.ts`, `swagger.plugin.ts`, `worker.ts`, and two `_meta` exemption
  lists — each with its reason written down.

## Not done, and why

- **T36.3a–c (presigned uploads)** — deferred by D36.1 before this branch started. T36.1c
  carries the acceptance criterion that keeps it additive.
- **T36.4a AC4 (video poster)** — the rendition spec accepts and validates
  `fromVideoAtSec`, so the declaration is in place; the extraction is not. Producing a
  frame from an MP4 needs ffmpeg, and this codebase has no subprocess anywhere and no video
  tooling in its image (`video.ts` says as much in its header). Adding a system binary to
  the production image is a tooling decision the brief does not answer, so it is reported
  rather than taken in a worktree. **This is the one decision needed to close the
  milestone**, and the work behind it is one producer module.

## Refs

Milestone: `docs/milestones/M36-media-policies-attachments.md` ·
New documentation: `docs/media-policies.md` ·
Ideas raised in the breakdown remain open as #207–#213.

## Checklist

- [x] All ACs met except T36.4a AC4, reported above with the decision it needs
- [x] Green gate: typecheck · lint · format · full suite · generated artefacts
- [x] Docs updated (`docs/media-policies.md`, endpoint inventory, bundle map, OpenAPI tags)
- [x] Every new guard verified against broken code
- [x] No AI trace
