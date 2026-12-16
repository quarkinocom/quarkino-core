# M60 — Media Depth & Direct Uploads

**Every byte of every upload goes through the application process today.** This branch makes the
client upload **straight to object storage**, under a short-lived grant whose constraints **storage**
enforces rather than the application — and then makes the server look at what actually landed before
an `Asset` row is allowed to exist. Around that: a focal point so crops stop being blind, a scan
verdict that gates usability, per-policy storage targets, and an orphan sweep that knows the
difference between a key nobody confirmed and a key a live asset shares.

- Branch `feat/m60-media-depth` · worktree 2 · databases `qc_wt2` / `qc_wt2_test` · Redis `:6392` ·
  `TEST_WORKERS=3`
- **Gate: 10 of 10 green — 755 test files, 7,631 passed, 8 skipped of 7,639, `EXIT=0`.** The run
  before it was `EXIT=1` on two failures, both mine and both invisible to every targeted run; what
  they were and what they cost is under "The full gate found two more".
- Breakdown: `docs/milestones/M60-media-depth-direct-uploads.md`
- Lane brief: `docs/milestones/round-8-lane-brief.md`

> 🔴 **T60.10 (#211) is not delivered, deliberately.** It needs reusable field sets — #193, which is
> M58 T58.4 and is not in this round. Approximating it would create the second validator the task
> exists to prevent. **Nine of eleven** tasks are delivered — T60.9 (#209) was cut and handed back at
> `status::ready` with a four-point note, and this one stays `status::blocked`.

---

## Setup

Dispatched into `<worktree>` rather than `../qc-wt2`, so the lane-2
resources were provisioned in place: `.env` derived from the main checkout's with the four resource
lines replaced, `qc-wt2-redis` started on `:6392`, both databases dropped and re-created, and all
**217** migrations applied to each.

**A collision, measured rather than inferred.** On the first attempt `prisma migrate deploy` reported
`No pending migrations to apply` against a `qc_wt2_test` created empty seconds earlier — another
lane (M54) had provisioned itself as worktree 2 and migrated it inside that window. Reported to the
coordinator; M54 moved to worktree 4; both databases were then dropped and re-created clean.
`test/harness/worker-isolation.test.ts` — **4 passed**, naming `qc_wt2_test_tpl`.

Branch renamed `mhr/milestone-m60-939170` → `feat/m60-media-depth` before the first commit.

**A fresh worktree fails six tests that belong to nobody.** `vendor/` is gitignored —
`scripts/vendor/renderer.mjs` downloads and hash-verifies the Typst compiler and the Noto Naskh
Arabic font — and neither `scripts/worktree/new.sh` nor `npm ci` runs it. Five tests in
`test/integration/invoice-render.test.ts` and one in `test/endpoint/orders/order-document-pdf.test.ts`
then fail with `ENOENT … vendor/fonts/NotoNaskhArabic-Regular.ttf` inside `FontCoverage`. They landed
in the two files whose `MediaStorage` fakes I had just edited, which is exactly how an environmental
failure gets mistaken for a regression. `node scripts/vendor/renderer.mjs` fixes it, and both files
then pass — **2 files, 11 tests, EXIT=0**. Broadcast to the other four lanes; the provisioning script
is shared machinery and is the coordinator's to change, not a lane's.

**Issue labels repaired at claim time.** `issue-status.mjs doing M60` swept **#211** (blocked) and
**#210** (closed, declined per D60.6) into `status::in-progress`, which reads as _someone is
building this_. Both were put back by hand. M62b hit the identical thing minutes later, and the
coordinator has since fixed the script on `main`.

---

## Running log

### Commits

| #                | issue                                                                         | one line                                                                                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `4de03bd8` T60.1 | [#727](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/727) | `MediaStorage` grows `createUploadGrant` (a presigned **POST policy**) and `headObject`; a real filesystem driver implements both.                                                                           |
| `5f74d31f` T60.2 | [#728](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/728) | `UploadGrant` — the model, its migration, all five registries, and the usage-vs-provenance split that keeps the orphan report from going blind to direct uploads.                                            |
| `edc7bd8d` T60.3 | [#202](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/202) | `POST /admin/media/uploads` — the security boundary. Server-derived staging key, the policy's own refusal before the mint, a daily quota under the `metered` tier, and AC 1/2/3 proven against real storage. |
| `b290ae50` T60.4 | [#203](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/203) | The confirm step. Reuses the in-process acceptance path rather than restating it, and makes the grant row the lock so two confirms produce one asset. **AC 8 is NOT met** — see below.                       |
| `f7dfd0f3` T60.5 | [#204](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/204) | The sweep for grants nobody confirmed. Derived from GRANT ROWS, never from a bucket listing, and it refuses to delete a key any live asset still holds.                                                      |
| `37c9e062` T60.6 | [#208](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/208) | The scan verdict, and the ONE rule four controllers ask before they serve. Off by default, and an unscanned file records `SKIPPED` — never `CLEAN`.                                                          |
| `ac64b265` T60.7 | [#50](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/50)   | The deployment shape as one flag and one branch point: direct-to-storage or in-process, no fallback between them, and a parameterised suite that asserts the two produce the same `Asset` row.               |

| T60.8 | [#207](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/207) | The focal point: two nullable columns, a cover crop anchored on the nearest of nine gravities, and the width-only path pinned to a committed fixture so this task cannot re-encode every existing thumbnail. Also `Closes #732`. |

> T60.8 carries no hash here on purpose: it is the branch's head, and every hash written into a
> commit's own message or doc is one `--amend` away from being wrong. The earlier rows were filled
> in by the commit that followed them.

### Guards verified by breaking the code

| guard                                                    | what was broken                                                                                                         | how it failed                                                                                                                                          |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `test/unit/storage-sdk-boundary.test.ts`                 | added `import type { HeadObjectCommand } from "@aws-sdk/client-s3"` to `src/services/media/upload-grant-conditions.ts`  | 1 failed / 2 passed, the assertion printing `services/media/upload-grant-conditions.ts` as the offender                                                |
| `local-storage.test.ts` LS4 (`content-length-range`)     | `sizeBytes >= min && <= max` → `\|\|` in `conditionHolds`                                                               | 2 failed — "refuses an over-sized body, and writes nothing" and "refuses an under-sized body"                                                          |
| `local-storage.test.ts` LS3 (no credential in a grant)   | added `"X-Debug-Secret": config.signingSecret` to the grant's fields                                                    | 1 failed — "the whole grant, serialised, contains no configured secret"                                                                                |
| `s3-storage.test.ts` (`isNotFound`)                      | `headObject` re-throwing every error instead of mapping a 404 to `null`                                                 | 1 failed — the missing-key case threw where it should have answered `null`                                                                             |
| `media-orphans.test.ts` (provenance A)                   | moved `uploadGrants` out of `ASSET_PROVENANCE_RELATIONS` and into the usage list in `orphans.ts`                        | 1 failed — the **behavioural** case, "DOES report an asset whose only inbound link is its own grant"                                                   |
| `asset-references.test.ts` (provenance B)                | removed `attachments` from the usage list                                                                               | the original M56 guard fired, naming `attachments` — the split does not weaken what was already guarded                                                |
| `upload-grant-model.test.ts` UG4 (no key in an export)   | `...row` spread into the `sections.uploads` mapper in `export-bundle.ts`                                                | 1 failed — "expected … not to contain 'SECRET-KEY-DO-NOT-EXPORT'", the exact shape the test predicts                                                   |
| `upload-grant-model.test.ts` UG2 (the purge job)         | deleted the `upload_grants` entry from `PURGE_JOBS`                                                                     | 1 failed — "no purge job is registered for UploadGrant". **`retention-policy.test.ts` stayed green — see #735**                                        |
| `keys.ts` staging prefix (G2)                            | `STAGING_PREFIX` changed to `media/staging`                                                                             | 1 failed — the key no longer matched `uploads/staging/<policy>/<32 hex>.png`                                                                           |
| grant service order (G4)                                 | the mint moved ABOVE `enforceOuterSize`/`enforceDescriptor`                                                             | 2 failed — both pre-mint cases, on `grants.calls` having length 1 where it must have 0                                                                 |
| quota comparison (G6)                                    | `mine >= quota.perActor` → `>`                                                                                          | 1 failed — the third request returned 201 where it must be 429                                                                                         |
| 🔴 grant DTO (G8) — **the sabotage that PASSED**         | `storageKey` added to `toGrantDto`                                                                                      | **13/13 green.** `fast-json-stringify` strips what the response schema does not model. See below.                                                      |
| grant DTO (G8), after the guard was strengthened         | the same break                                                                                                          | 1 failed — the DTO's key set gained a fifth member                                                                                                     |
| `rate-limit-policy.test.ts` metered pin                  | not sabotaged — it fired on its own when the endpoint was declared                                                      | "the metered list changed size: expected 21 to be 20"                                                                                                  |
| confirm's org narrowing (C6)                             | `findUploadGrantById(..., "all_orgs", ...)`                                                                             | 1 failed — another tenant's grant resolved and an asset was created                                                                                    |
| confirm's claim ordering (C3)                            | the claim moved back BELOW the asset write                                                                              | 1 failed — the racing case, with `Unique constraint failed on the fields: (storage_key)`                                                               |
| confirm's rejection cleanup (C2)                         | `abandon` made to rethrow before marking or deleting                                                                    | 1 failed — the grant read `CONFIRMED` where it must read `REJECTED`                                                                                    |
| 🔴 AC 9, the equal-rows guard (C1)                       | confirm given `{ ...policy, renditionSet: {} }` — a private divergence, exactly the shape AC 9 exists to catch          | 2 failed — the column-by-column comparison, and the renditions case                                                                                    |
| sweep AC 2 (a confirmed grant is untouched)              | the corpus predicate widened from `{ status: "PENDING", … }` to `{ … }`                                                 | 2 failed — S2 on the grant reading `SWEPT`, and S4 on idempotency. See the note below: the object survived anyway.                                     |
| 🔴 sweep AC 3 (a live asset's bytes)                     | the `storageKeyIsLive` check replaced with `live = false`                                                               | 1 failed — S3, on the shared object being gone from the bucket                                                                                         |
| 🔴 scan AC 3 (`SKIPPED` is not `CLEAN`)                  | `noopScanner` made to answer `CLEAN`                                                                                    | 2 failed — the service case and the one asserted on the real `noopScanner` object                                                                      |
| scan AC 4 (fail closed)                                  | `FAILED` added to the servable set                                                                                      | 1 failed — V5, on a `FAILED` asset becoming publicly servable                                                                                          |
| 🔴 AC 6 serving rule (Q) — **the sabotage that PASSED**  | the rule's CALL removed from the public proxy, its import left in place as an auto-import would                         | **5/5 green.** The guard matched a string and an import is a string. See below.                                                                        |
| AC 6 serving rule, after the guard was strengthened      | the same break                                                                                                          | 1 failed, naming `controllers/media/media.controller.ts`                                                                                               |
| `organization-scope-reads.test.ts`                       | not sabotaged — it fired on its own, naming all 8 unnarrowed reads in the new repository before they were dispositioned | 8 offenders printed by name; the fix is 2 narrowings and 6 reasoned exemptions                                                                         |
| `conformance.test.ts` unbounded-input ratchet            | not sabotaged — it fired on its own once the whole suite finally ran on this branch                                     | `POST /admin/media/uploads: 0 → 1`, the unbounded `sizeBytes`. Bounded at the same 10 GiB `upload-policy.schemas.ts` puts on a policy's own `maxBytes` |
| AC 3, a call site branching on the mode (R)              | `resolveStorageMode` imported into `services/media/media.service.ts`                                                    | 1 failed — the derived reader set gained a third member, named                                                                                         |
| AC 3, a second driver-choosing file (S)                  | both driver constructors added to `services/media/regeneration.service.ts`                                              | 1 failed — the constructor set gained `regeneration.service.ts`, named                                                                                 |
| 🔴 AC 5, the fallback (T) — **the sabotage that PASSED** | the accessor made to `catch` and build the local driver instead                                                         | **8/8 green.** The break was written `catch {`, the optional binding, and the guard matched `catch\s*\(`. See below                                    |
| AC 5, after the guard was strengthened                   | the same break                                                                                                          | 2 failed — the `try`/`catch` assertion over the accessor's own body, and the widened textual one                                                       |
| 🔴 the uploads export section — M52's shape              | the renderer left in place, its `where` changed so it emits nothing                                                     | 1 failed — the PER-MODEL case, `UploadGrant → sections.uploads … expected [ Array(1) ] to deeply equal []`. **`export-bundle.test.ts` stayed green**   |
| the parity suite (U)                                     | the local driver's `put` deriving `local/media/<sha>` instead of `media/<sha>`                                          | 2 failed — both parity cases, on `storageKey` differing by the prefix                                                                                  |
| the mode gate on the route (V)                           | the `resolveStorageMode` check deleted from the controller                                                              | 1 failed — LU1, the direct-mode case answering 204 where it must answer 404                                                                            |
| 🔴 AC 4, the memory measurement (W)                      | `Buffer.alloc(input.sizeBytes)` added to `issueUploadGrant`                                                             | 1 failed — 22.04 MB → **1170.09 MB** for the same fifty grants: `expected 1203819349 to be less than 8388608`                                          |

| AC 1, the crop (X) | `position: gravityFor(focal ?? CENTRE)` → `gravityFor(CENTRE)` | 1 failed — FP1, `expected 0 to be greater than 0.01`: the marker vanished from the output's PIXELS |
| 🔴 AC 2, the width-only path (Y) — **a sabotage that PASSED** | the two `resize` shapes collapsed into one object that always sets `fit`/`position` | **5/5 green — and correctly so.** Measured: with no height, `cover` degenerates to the same resize and the position is never read. Same bytes. See below |
| AC 2, a break that DOES move the bytes (Y2) | the width-only branch given `height: Math.round(width * 0.75)` — the height path reaching a width-only spec | 1 failed — FP2, `expected Buffer[ …(581) ] to deeply equal Buffer[ …(571) ]` against the committed fixture |
| AC 3, the range (Z) | `minimum`/`maximum` removed from `focalPointBodySchema`'s `x` and `y` | 2 failed — both FX1 cases, `expected 200 to be 400` |
| 🔴 AC 4, only cropping renditions (Z2) — **a sabotage that PASSED** | the `spec.height !== undefined` filter dropped, so every rendition is rebuilt | **9/9 green.** A width-only rendition rebuilt from the same original is byte-identical, so a byte comparison cannot see the four wasted encodes. See below |
| AC 4, after the guard was moved onto the WRITES | the same break | 1 failed — FX2, the put log gaining `…/card.webp` where it must hold only `…/square.webp` |

| the widened object-reader corpus | `regeneration.service.ts` removed from `EXEMPT` after the corpus was widened to match `readObjectBytes(` | 1 failed — the file is named as an offender again, proving the widening restored a read the refactor had hidden |
| AC 4 put log, re-verified after the rebuild moved files | the same `spec.height !== undefined` break, against `rebuildRenditions` | 1 failed — FX2, `…/card.webp` in the put log again. The guard survives the file it guards moving |

> Restored by copy, not `git checkout --`: `local-storage.ts` and `upload-grant-conditions.ts` were
> new and untracked at the time, so there was no index version to restore from. No commit was made
> between taking the copy and restoring it, and the restored file re-ran **16/16 green**. Every later
> sabotage restores with `git checkout --`.

### The mode flag, and the fallback that would have been the whole bug

`MEDIA_STORAGE_MODE` is an **environment variable and not a `Setting`**, and the sub-task asked for
the choice to be made and justified. It is a fact about the MACHINE — whether a bucket exists and is
reachable from a visitor's browser — and an operator toggling it in a dashboard would be claiming
infrastructure into existence, with the failure arriving later on somebody else's upload. Settings
answer questions an operator can answer; this is one only a deployment can.

**`getMediaStorage()` did not move when it grew a branch, and that is deliberate.** The accessor
lives in a file named for one driver and now builds either. Moving it to a neutrally-named module
would rewrite one import line in **forty-six** files — twenty-one under `src/` and twenty-five test
files belonging to four other milestones being written concurrently — for no behavioural change, in
a round where those files are open. AC 3 asks that the DECISION be written once, not that it live at
a particular path, and `test/unit/storage-mode.test.ts` pins that by DERIVING the set of files that
construct a driver rather than by listing it. Two sabotages confirm it fires: a call site importing
`resolveStorageMode`, and a second file constructing both drivers.

**AC 5 is asserted as an absence, because an absence is what is promised.** Nothing catches a
storage failure and reaches for the other driver — a silent fallback is how a deployment comes to
believe it has been using object storage for a year while the objects sit on a disk nobody backs up.
The guard extracts `getMediaStorage`'s own body with `functionBlocks` and asserts there is no `try`
and no `catch` in it, plus a premise case asserting the function really does construct both drivers
so that deleting the branch cannot make the rule vacuously true.

The boot assertion is now mode-aware: each shape asserts what IT needs and nothing the other needs.
`in_process` requires `MEDIA_LOCAL_ROOT` — required rather than defaulted, because a default under
the working directory puts a production library somewhere a redeploy removes.

### What AC 1 means here, stated rather than assumed

AC 1 reads "every media test passes unchanged under the in-process configuration". The whole media
suite is NOT run twice, and running it twice would prove nothing: those suites inject their storage
explicitly, so a second run under a different environment variable re-executes identical code paths.
What the sub-task's own test note asks for is what was built — **one parameterised describe running
grant → post → confirm under both drivers and comparing the `Asset` rows column by column** — plus
`media-local-storage.test.ts` from T60.1, which runs the real media service against the real
filesystem driver. The `direct` half of the parity suite uses an in-memory driver shaped like the S3
one, stated in the file rather than implied: a hermetic suite cannot reach a bucket, and what a real
provider does with a POST policy's conditions is measured in `media-direct-upload-live.test.ts`
against Contabo.

### Registries touched

| file                                                           | entry                                                                               | note                                                                                                                                                                                                             |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma`                                         | `enum UploadGrantStatus` + `model UploadGrant`, appended                            | plus four back-relations on `Organization`, `User`, `Asset`, `UploadPolicy`. 91 insertions in 5 hunks; the file was **not** reformatted.                                                                         |
| `prisma/migrations/20260905155831_m60_upload_grants/`          | new                                                                                 | references only `organizations`, `upload_policies`, `users`, `assets` — every one of them on `origin/main` at branch point.                                                                                      |
| `src/services/authz/scoped-tables.ts`                          | `UploadGrant: scoped()`                                                             | it carries its own `organizationId`; it cannot inherit one, because upload policies are instance-wide.                                                                                                           |
| `src/services/privacy/personal-data.ts`                        | `holds: "personal"`, linked by `requestedById`, `export: "full"`, `erase: "detach"` | the prose is a `//` comment, not a `reason` field — that field is reserved for entries that **withhold**, and `personal-data.test.ts` fails a stale one on a positive answer.                                    |
| `src/services/retention/policy.ts`                             | `purgeable`, 90 days, `upload_grant_retention_days`, floor 7                        |                                                                                                                                                                                                                  |
| `src/services/retention/registry.ts`                           | `PURGE_JOBS` ← `upload_grants`                                                      | the half that makes the window act on anything.                                                                                                                                                                  |
| `src/services/privacy/export-sections.ts` + `export-bundle.ts` | section `uploads`                                                                   | renders the declaration and the outcome; **never `storageKey`**, guarded by UG4.                                                                                                                                 |
| `test/integration/organization-leakage-matrix.test.ts`         | `UploadGrant` row factory                                                           | the fifth registry — required because `scopingColumns()` yields the model. Its `uploadPolicyId` reads the seeded `default` policy, which `NEVER_TRUNCATED` preserves.                                            |
| `test/endpoint/_meta/organization-scope-reads.test.ts`         | 5 `DELIBERATELY_UNSCOPED` entries                                                   | 2 of the 7 repository reads were **narrowed** instead. See "the read that must NOT be narrowed" below.                                                                                                           |
| `prisma/schema.prisma` (T60.6)                                 | `enum AssetScanStatus` + three columns on `Asset`                                   | `scanStatus` defaults to `SKIPPED`, so every asset that already exists reads as "nobody scanned this" rather than as clean. A `CLEAN` default would have rewritten history.                                      |
| `prisma/migrations/20260905173126_m60_asset_scan_status/`      | new                                                                                 | a SECOND migration rather than an edit of the first — the first is already applied in this worktree, and an edited migration is one that runs differently for the next person.                                   |
| `src/services/notifications/events/ops.events.ts`              | `media.scan.infected`, `ops.media_scan.failing`                                     | plus `ops.upload_sweep.large` at T60.5. Three events, one pinned count — see below.                                                                                                                              |
| `prisma/seed/settings.ts` + `setting-overrides.ts`             | `media_scan_enabled` (false), `media_scan_host`, `media_scan_port`                  | all three **instance-only**. `setting-overrides.test.ts` caught the port's reason at nine characters ("as above.") and refused it — an unexplained denial reads as an oversight.                                 |
| `test/endpoint/_meta/organization-scope-reads.test.ts` (T60.6) | 3 further `DELIBERATELY_UNSCOPED` entries                                           | the scan worker's three reads. Its whole input is an asset id off a queue: there is no acting organisation, and inventing one would leave every other tenant unscanned while the dashboard said scanning was on. |
| `test/helpers/queue-mocks.ts`                                  | `mediaScanQueue` + `scheduleMediaScan`, and the sweep's pair at T60.5               | two entries per queue, not one — `conventions.test.ts` names the missing half.                                                                                                                                   |

| `prisma/schema.prisma` (T60.8) | `focalX` / `focalY` on `Asset` | Both nullable, and both written together. Null is **not** 0.5/0.5: nobody has set one, which a renderer may want to treat differently from a person choosing the middle. |
| `prisma/migrations/20260905201500_m60_asset_focal_point/` | new | ⚠️ **Deliberately timestamped after `20260905200600`**, main's head, on the coordinator's note. It only adds two nullable columns to a table that predates the branch, so it is safe either way — but the other three M60 migrations sort BEFORE main's head and this one does not have to. Renamed before it was committed; the `_prisma_migrations` row was renamed with it in this worktree's databases. |
| `src/i18n/messages/{en,fa}/media-uploads.ts` (T60.8) | `media.focal_point_not_an_image` | ONE key, not two. `media.focal_point_out_of_range` was written at T60.3 and **deleted here unused**: the range is the request schema's, and AJV's own field path already names the axis AC 3 asks for. A second domain check would be a weaker copy of a rule that already holds, and the two would drift. |

### Pinned counts moved

| test                                                                            | old     | new     | why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------- | ------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/services/notifications/events/registry.test.ts:181` — `notificationEvents` | **109** | **110** | T60.5 adds `ops.upload_sweep.large`. ⚠️ **T60.6 takes this to 111 in the same branch**, and **M59 moves the same number from the same starting point** — the coordinator re-runs the count on the merged tree. Neither lane's value is the answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/services/notifications/events/registry.test.ts:198` — `notificationEvents` | **110** | **112** | T60.6 adds `media.scan.infected` and `ops.media_scan.failing`. Net for the branch: **109 → 112**, not the 111 the coordinator predicted — their estimate counted one event for T60.6 and it needed two (an infected file and a scanner that has stopped answering are different alarms with different audiences). The rule they gave still holds: **write the number your own tree produces.** ⚠️ M59 moves the same number from 109; the coordinator re-runs it on the merged tree.                                                                                                                                                                                                                               |
| `test/endpoint/_meta/rate-limit-policy.test.ts:137` — `METERED_ENDPOINTS` size  | **20**  | **21**  | `POST /admin/media/uploads`. ⚠️ **M62b moves the same number from the same starting point** (`POST /me/downloads/{id}/link`); merged it is 22, and neither lane's value is the answer. The entry's reason names two things: the storage bill, and — the part that generalises — that this endpoint **spends nothing and sends nothing at the moment of the request**. What it produces is a signed capability that works for fifteen minutes from anywhere without touching this server again. Every other entry in that list is throttled for what the call costs; this one for what the caller still holds afterwards. An endpoint that mints something durable does not look expensive from inside the request. |

`registry.test.ts`'s `notificationEvents` pin moves at T60.6 — see ruling 2.

### Coordinator allocations

- **Endpoint bundle block: `T30.175` – `T30.179`, lane letter `L5` (`content-back-office`).**
  Appended at the end of `bundle-map.ts` under a comment naming the milestone and saying the block
  was coordinator-assigned, on the `bundle-map.ts:2669` (M61) shape. Never inserted — the ids are
  contiguous and a renumber desyncs every issue cut from a later bundle.

  > The letter was first assigned as `L8` and **withdrawn**: `LANES` is a map of semantic ownership
  > groups with no round dimension, and `bundles.ts:219-221` switches the 🔒 / 💰 / 🌍 review lenses
  > on the letter. An invented `L8` would have compiled and silently opted this whole block out of
  > all three. `L5` is content back office and is what earns 🌍.

- **Reservations in `test/unit/endpoint-bundles.test.ts`:** `170`–`174` go in
  `RESERVED_BY_ANOTHER_LANE` (M62b's whole block, not a guessed count). The contiguity check trips on
  a **gap beneath** the ids in use, so whoever lands first carries them; ids above `179` need none.

---

## Coordinator rulings taken during the lane

| #   | question                                                                                                                                         | ruling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `RenditionSpec.height` is declared, validated and **never read** by `image-pipeline.ts` — a configurable value no reader consults (#674's shape) | Fix it **inside T60.8**, because a hotspot is meaningless without a rendition that crops: the crop is a prerequisite of the task, not a drive-by. Crop path triggers **only** on a declared height; width-only renditions keep today's path byte-for-byte. `width + height` means cover-crop to that box anchored at the hotspot, said so in the doc comment. **File the M36 defect as its own `type::bug` issue** in Backlog & Tech-Debt with the reproduction, linked from the T60.8 commit. |
| 2   | `registry.test.ts` pins `notificationEvents` at **109**; T60.6 adds one                                                                          | **M59 T59.3 moves the same number.** Write what my own tree produces — **110** — report the move, and do **not** reconcile to 111. The coordinator re-runs the count on the merged tree. Recorded on `main` in `docs/milestones/round-8-pinned-counts.md`.                                                                                                                                                                                                                                     |
| 3   | The grant's `starts-with` on `Content-Type`: the declared type, or a prefix computed from the allow-list?                                        | The **declared type**. A common prefix across `image/png` and `application/pdf` is the empty string — a condition that constrains nothing while looking like one. Reasoning written into the doc comment so nobody "generalises" it back.                                                                                                                                                                                                                                                      |
| 5   | Lane letter for the bundle block                                                                                                                 | **`L5`, not `L8`** — withdrawn by the coordinator. `LANES` has no round dimension, and the letter drives the 🔒 / 💰 / 🌍 lenses, so an invented one is worse than a compile error. Reservations `170`–`174` come with it.                                                                                                                                                                                                                                                                     |
| 4   | Where the memory measurement (T60.7 AC 4) is taken                                                                                               | Method and harness now, number when the machine has thinned. Any reading under five-lane contention carries the load average and available memory beside it; still contended at the end ⇒ reported **unverified**, never met.                                                                                                                                                                                                                                                                  |

---

## The design decision that cost the most thought

**Where does the object land, and how do the two paths end up with the same row?**

The in-process path content-addresses: `media/<sha256>.<ext>`, which is what makes an object
immutable, cacheable forever, and dedupable. A direct upload **cannot** — the key is a condition of
the grant, minted before a byte exists, and there is no checksum yet.

Three ways out, and the first two are both wrong in an instructive way:

1. **Let the grant key BE the asset's key.** Cheapest, and it quietly ends content-addressing for
   every directly-uploaded object: two identical files become two objects, `keys.ts`'s opening claim
   stops being true of half the store, and T60.4 AC 9 ("the two paths produce equal rows") can only
   be satisfied by declaring `storageKey` out of scope — which is the assertion doing the work.
2. **Fetch the object into memory at confirm and re-put it under its content key.** Produces
   identical rows, and buffers a 200 MB video in the process — undoing the one thing #50 AC 9 asks
   this milestone to prove.
3. **What this branch does.** The grant mints a _staging_ key. Confirm reads the object as a
   **stream**, hashing as it goes and keeping only the sniff prefix, so the checksum and the type
   are known with flat memory. Then:
   - checksum already known ⇒ dedupe, and the staging object is scheduled for removal. Nothing is
     copied at all.
   - `IMAGE`/`SVG` ⇒ materialised into a buffer, whose ceiling is the policy's own per-kind cap, and
     handed to exactly the code the in-process path uses. Images already had to be buffered; `sharp`
     has no streaming resize and the in-process path buffers them too.
   - `VIDEO`/`RAW` ⇒ **stream-copied** to the content-addressed key through `putStream`, which exists
     for precisely this (M42 T42.1b).

   Then the staging object is deleted. The `Asset` row is byte-for-byte what the in-process path
   would have written, `storageKey` included, and the large-file case never holds a whole file.

The rule this leaves behind: **the two paths share the code that decides what is stored, and differ
only in how the bytes are carried to it.** A second `storeAccepted` is the failure T60.4 is most
likely to introduce, and it would pass every test written per-path.

---

## Defects found and filed

| issue                                                                         | what                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | where it is fixed                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#732](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/732) | **`RenditionSpec.height` is declared, validated and never read.** `upload-policy.ts:48` declares it and `normalizeRenditionSet` refuses a malformed one; `image-pipeline.ts:118` passes only `{ width }` to `renderVariant`, whose signature has no second dimension. An operator can save `{ hero: { width: 1200, height: 400 } }`, be told it is valid, and get a 1200×1200 image. #674's shape — a configurable value no reader consults — made worse by the validation, which reads to the operator as "this field is honoured". Reachable only by a hand-made policy; no seeded policy declares a height, so no instance is affected today. | **T60.8**, as a prerequisite: a hotspot is meaningless without a rendition that crops, and only a declared height makes one crop. Closed with the reasoning if the crop fully resolves it.                                                                                                                                                   |
| [#735](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/735) | **22 of 27 `purgeable` models have no registered purge job, and the guard only checks the other direction.** `retention-policy.test.ts` asserts every registered job has a usable model (T56.2) and never that every purgeable model has a job — so a table can carry a documented, configurable, floor-clamped window that nothing enforces, with every guard green. `OtpToken`, `RefreshToken`, `NotificationDelivery` and `StockWaitlistEntry` have no `deleteMany` anywhere outside the generated client. Found by the UG2 sabotage: deleting the new job left `retention-policy.test.ts` **passing**.                                       | **Held by the owner for the next round** (round-9 candidates, beside #730 and #734), with the risk stated and accepted: until it is fixed, `OtpToken` and `RefreshToken` carry declared, configurable, floor-clamped retention windows that nothing enforces. The reverse check would turn 22 models red across every lane's gate mid-round. |
| [#751](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/751) | **`regeneratePolicyRenditions` re-uploads every original it regenerates.** `processImage` stores the original before it renders anything, so a pass that only wanted new renditions PUTs the original back — one full upload per asset, across the whole library. Not a correctness bug (the key is content-addressed, so the write lands on itself) and invisible to every byte-level test. Found by T60.8's AC 4 guard, which asserts on the KEYS written rather than on the resulting bytes.                                                                                                                                                  | **Filed, not fixed.** M36's path and a library-wide operation; the house rule is that shared logic gets the issue. The one-line fix is on the issue, and the parameter it needs — `processImage`'s `stored` — ships in this MR.                                                                                                              |

---

## AC 1 proven against a real provider — and the trap under it

**Provider: Contabo `eu2.contabostorage.com`, bucket `quarkino-core-dev`, measured 2026-09-05.**
`test/integration/media-direct-upload-live.test.ts`, **9/9**. Run it with:

```
M60_LIVE_STORAGE=1 npx vitest run test/integration/media-direct-upload-live.test.ts
```

| post                                       | provider answered                                         |
| ------------------------------------------ | --------------------------------------------------------- |
| 2000 bytes, cap 1000                       | `400 EntityTooLarge`                                      |
| 5 bytes, floor 10                          | `400 EntityTooSmall`                                      |
| `application/pdf` vs `image/png` condition | `403 AccessDenied`                                        |
| `key` field rewritten                      | `403 AccessDenied`, and **nothing written at either key** |
| grant expired 1.5 s earlier                | `403 AccessDenied`                                        |
| compliant                                  | `204`, `headObject` reports the 100 bytes                 |

**The trap, and why the accepted case is in the table.** The first live probe returned
`401 {"message":"Unauthorized"}` — a JSON body, not an S3 error — for **all six posts, the valid one
included.** `createPresignedPost` builds its URL from the bucket NAME (`<endpoint>/<bucket>`), and
Contabo addresses a bucket as `<account>:<bucket>`; its gateway refused the lot.

A suite that only asserted "the over-sized post is refused" would have gone **green against a URL
that refuses everything** — and would have retired the milestone's single most important question
while measuring nothing. So the evidence is the **discrimination**: every refusal is asserted by its
S3 error CODE, and the accepted case is asserted by the bytes storage actually holds. `uploadUrlFor`
in `s3-storage.ts` carries the fix, the measurement and the reason, and a test pins that the grant is
not handed out at the SDK's URL.

**AC 6 is narrower than it first reads.** The access key ID **is** in the grant, in
`X-Amz-Credential`, and that is SigV4 working rather than a leak — the id says which key signed, and
signing needs the secret, which is absent. The test asserts the secret is absent and the id is
**present**, deliberately: "no credential appears" is the kind of claim a later reader tightens into
`not.toContain(accessKeyId)`, which fails for a correct grant and gets "fixed" by weakening the
secret check beside it.

**The suite is opt-in and does not undo hermeticity.** `vitest.config.ts` gives every worker dummy S3
values precisely so no test reaches a real bucket by accident. This file runs only on
`M60_LIVE_STORAGE=1`, and then reads `.env` itself rather than `process.env`. Without the opt-in it
skips, and says so in a **test name** — the reporter line states that AC 1–3 were unverified in that
run, which is what #202 asks for instead of a mock.

---

## AC 8 is NOT met, and it is a privacy finding — #739

> **Given** the same bytes confirmed under two different policies, **then** dedupe yields one object
> and two assets, each carrying its own `uploadPolicyId`.

It does not. `storeAccepted` dedupes by checksum **before** any policy is applied, so the second
upload of identical bytes is handed the **first** asset — with the first policy's `uploadPolicyId`
and its `isPrivate`. Upload the same file under a public policy and then under a private one, and the
private caller receives a public asset; the call succeeds and looks indistinguishable from a correct
one. `isPrivate` is what the media proxy reads to decide whether to serve an object to anybody
holding the id.

**The two orders are not symmetrical, and only one of them is the finding.** `Asset.isPrivate` is
the gate on the public media route (`media.controller.ts:24`). Public first then private is the
privacy defect — the file uploaded under the private policy is publicly reachable by id. Private
first then public is an availability bug: the public caller gets a private asset and the route 404s
it. A reader who meets this and tests the second direction will find a 404 and conclude it is a
nuisance.

**What makes it reachable is ordinary, not adversarial:** one person attaching the same file twice —
a logo, a scanned form, a template PDF — once publicly and once to a private case. No second user,
no attacker.

**It is pre-existing and shared by every upload path** — the multipart library, the editor, form
files, UGC and case documents all reach the same function. Direct uploads did not introduce it; they
are the first task whose acceptance criteria asked the question.

**It is not fixed here because the fix is blocked at the schema.** `Asset.storageKey` is `@unique`
(`schema.prisma:2514`), so two assets **cannot** share one stored object today. The real fix is a
migration dropping that uniqueness, a new rule for object lifetime (currently inferred from the one
row pointing at the key), a change to `deleteMedia`, and a change to dedupe for all five paths at
once. That is a milestone, not a sub-task inside one about direct uploads.

The reproduction is in the suite as case **C8**, asserting the behaviour **as it is** rather than as
the criterion wishes — a test written to the wish would fail, and no test at all would let the next
reader believe the criterion holds.

---

## AC 6 is met in substance, with a stated deviation

AC 6 asks that renditions be **queued**. They are **derived inline**, because that is what the
in-process path does — and AC 9 requires the two paths to produce equal `Asset` rows. A queued path
would leave `variants` empty at creation, the rows would differ, and the criterion that exists to
prevent a second implementation would be the one broken to satisfy the criterion about scheduling.
The renditions exist and are asserted; only the mechanism differs from the wording.

---

## A second concurrency defect, filed not fixed — #740

The racing-confirm test (`Promise.all`, not one call after another) exposed that `storeAccepted` is
read-then-write: two concurrent uploads of identical bytes both miss the checksum dedupe, both call
`createAsset`, and the loser dies on the `storage_key` unique constraint — a raw Prisma error, so the
caller gets a **500** instead of the deduped asset.

M60's confirm avoids it **on its own path** by making the grant row the lock: it moves the grant out
of `PENDING` with a conditional `updateMany` before it writes, so exactly one confirm writes and the
loser reads the winner's answer. That protects direct uploads and does nothing for the multipart
paths, which is why #740 exists.

Worth noting how it was found: the sequential version of that test passes against the broken code. It
only failed because the two confirms were started together.

---

## The sweep: two guards, and what the sabotage showed about the second

AC 2 and AC 3 are the dangerous ones and both are verified by breaking them. What is worth recording
is the shape of AC 2's failure.

Widening the sweep's corpus so it no longer excludes `CONFIRMED` grants **did not delete the
object.** The test failed on the grant's status, not on the bucket — because the second guard,
`storageKeyIsLive`, saw that a confirmed grant held that key and closed the grant without deleting.
Defence in depth working exactly as intended, and visible only because the sabotage was run and the
failure read rather than counted.

**AC 3's scenario is not reachable through today's key derivation, and the check is there anyway.** A
staging key carries 128 bits of randomness and confirm moves the asset to a content-addressed key, so
an abandoned grant's key is never a live asset's. But that is a property of one function, and the
function is the kind that gets changed — T60.9 changes where objects live, and any move toward
minting the content key directly brings the case straight back. So S3 constructs the state directly
in the database and asserts the bytes survive. A guard that is only correct because of something
elsewhere stops being correct without anybody editing it.

---

## The gate's own warning, met in this branch

`TEST_WORKERS=3 npx vitest run …` returned **`EXIT=1` with `250 passed / 250`** and nothing failed.
The cause was in this milestone's own test: C6 built two rejecting promises up front and awaited them
in turn, so the second rejected with no handler attached and Vitest reported an unhandled rejection.

Every assertion was green. Under a piped gate it would have read "250 passed" and shipped. It is
fixed — each promise is now created inside its own `expect` — and it is recorded here because it is
the exact failure `do-milestone` warns about, met rather than read about.

---

## The serving rule, and the second sabotage that passed

AC 6 asks for a structural test that every route serving asset bytes goes through one rule, **derived
rather than enumerated**. Four routes do today — the public `/media` proxy, an album's gated
download, and the two case-document downloads — and before this milestone each decided for itself
what "may be served" meant. Each decided the same thing, so nothing went wrong and nobody noticed the
answer was written four times. A scan verdict is the first rule on which they would diverge.

The guard derives its corpus from the source: any file that fetches an object from media storage must
call `isPubliclyServable` or `isServableToAuthorised`, or carry a written exemption saying why the
bytes are not an asset being served. It found eight such files, four of which are genuine serving
paths and four of which are export/report/invoice artefacts that have no `Asset` row at all.

**And it did not catch the sabotage.** Removing the rule's call from the public proxy while leaving
its import — which is exactly what an editor's auto-import leaves behind — kept the suite at 5/5,
because the guard searched the whole source and the name still appeared in it. The guard was matching
a string, and an import is a string.

It now searches the body with import lines stripped, and requires `fn(` rather than `fn`. There is a
test for that property itself, so the fix cannot quietly regress. Re-run against the same break, it
fails naming the file.

Both passing sabotages this milestone had the same root: **the assertion was one level away from the
claim.** The DTO one asserted the wire where the claim was about the object; this one asserted the
text where the claim was about the call.

---

## A sabotage that passed, and the guard it bought

Adding `storageKey` to the grant DTO left the suite **13/13 green**. The break was real; the guard
did not see it.

The reason is that `fast-json-stringify` strips any property the response schema does not model, so
the wire was clean while the object behind it was not. That is a genuine defence and it is also a
fragile one: it holds only while nobody widens the response schema, and the widening and the leak
would arrive in different commits by different people — neither of them obviously wrong on its own.

So the claim is now asserted at the layer that makes it: `G8` pins the DTO's own key set and searches
everything except `fields` for the storage key. Re-run against the same break, it fails. The original
wire-level assertion stays, because the two guard different things.

This is the second time tonight the interesting result was a sabotage that did **not** fail. It is
worth saying that a break which produces green is not a guard passing — it is the guard declining to
answer, and the question is then which of the two it was.
| [#739](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/739) | 🔒 **Checksum dedupe returns another policy's asset, so a private upload can yield a public one.** Pre-existing, shared by all five upload paths, blocked at the schema by `Asset.storageKey @unique`. | **Not here.** It is why T60.4 AC 8 is reported NOT MET; the reproduction is case C8, asserting the behaviour as it is. |
| [#740](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/740) | **Two concurrent uploads of identical bytes crash on `Asset.storage_key`.** `storeAccepted` is read-then-write; the loser gets a 500 rather than the deduped asset. | **Not here** — `storeAccepted` is shared by five paths. Confirm avoids it on its own path by making the grant row the lock. |

---

## The read that must NOT be narrowed

`storageKeyIsLive` is the check that stops the sweep deleting a live object, and it is
`DELIBERATELY_UNSCOPED` — which reads backwards until you notice that keys are **content-addressed**.
Two tenants uploading identical bytes get one key. A narrowed read would answer "nothing here" for
the other tenant's live asset, and the sweep would then delete the object out from under it. This is
the rare case where adding the organisation filter is the leak rather than the fix, so it is written
into the exemption itself rather than left for the next reader to re-derive.

The other four exemptions are the ordinary shapes: a per-actor spend ceiling (one a person could
reset by switching organisation is not a ceiling), a scheduled sweep with no acting organisation, the
same content-addressed key asked at confirm, and a data-subject export, which is by **person** across
every organisation they acted in. `findUploadGrantById` and `countGrantsForOrganizationSince` were
**narrowed instead** — confirm reads a grant by an id the caller supplied, and an unnarrowed read
there is T60.4 AC 5's whole failure mode.

---

## A gate step this lane had not been running

`gen:collection:check` failed at T60.6 naming two files that belong to **T60.3** —
`admin-media/008_POST_admin_media_uploads.bru` and `009_POST_admin_media_uploads_id_confirm.bru`.
The Bruno collection is generated from the route table, and adding an endpoint regenerates it the
same way adding one regenerates the inventory and the bundle map.

It failing here means it did not run green at T60.3, T60.4 or T60.5 — those sub-tasks were gated on
the targeted suites and the static checks I ran by hand, not on the whole ten-command gate. That is
the exact shape #698 was written about: a lane reports green about **its** gate rather than about
the gate. The four artefacts are regenerated in the T60.6 commit, in the chained order
(`gen:inventory` → `gen:bundles` → `gen:collection` → `gen:index`), and `spec:diff` against the
merge base reports the two new paths as additive with no breaking change. Every sub-task from T60.7
onward runs, before its commit: the whole static half (typecheck, lint, build, `format:check`, the
four chained generators, `spec:diff` against the merge base), the targeted suites, **and
`test/endpoint/_conformance/`** — which is where the second defect was hiding and which no targeted
media run reaches. The whole suite runs at the end of the milestone and again after the rebase. On a
box at load average 60 a full gate is over half an hour, and running one per sub-task would have
bought less than this list does.

It was not the only thing hiding behind that stop. The first whole-suite run of this branch also
failed the conformance ratchet — `POST /admin/media/uploads: 0 → 1`, the unbounded `sizeBytes` — a
defect introduced at T60.3 and invisible to every targeted run since. Both are fixed in this commit.

The generated `.bru` bodies are `{}` for both endpoints — that is the generator's own output for a
POST, not something this lane hand-edited, and hand-editing a generated file is what the registry
protocol forbids.

## AC 4, measured — and why a contended box does not undermine it

`test/integration/upload-memory.test.ts`, at load average **20.28** with **30.8 GB** available:

| what                                                                  | held afterwards |
| --------------------------------------------------------------------- | --------------- |
| 50 grants declaring **1 KB** each                                     | Δ **21.99 MB**  |
| 50 grants declaring **200 MB** each — ten gigabytes of declared bytes | Δ **20.42 MB**  |
| one **16 MB** body through the in-process path                        | Δ **32.53 MB**  |

The claim is not that the first number is small. It is that **the first two are the same** while the
declared size goes up by a factor of two hundred thousand.

**What makes that defensible on a contended box is the sabotage separation, not the load average.**
A busy machine contributes a systematic offset, which does subtract out of a difference — but it
also contributes noise, and noise does not cancel: two noisy readings have more combined variance,
not less, and there is one reading per condition here. What carries the claim is the gap to the
broken case. `Buffer.alloc(input.sizeBytes)` in `issueUploadGrant` takes the second row to
**1170.09 MB** — **57×** the measured value. No plausible variance at any load average threatens a
57× separation. The load average is disclosure; the sabotage is the evidence.

The metric is `heapUsed + arrayBuffers`. A file body is a Node `Buffer` and lives in `arrayBuffers`;
`heapUsed` alone reports a 16 MB upload as costing **0.5 MB**, which is the answer this test exists
to be able to disprove.

The failure message on that break: `expected 1203819349 to be less than 8388608`.

### Three wrong measurements before this one, all the same shape

1. Declared 512 MB and measured `enforceOuterSize` **refusing** it.
2. Read the outer ceiling from the policy and measured `enforceDescriptor` refusing **that** — the
   outer ceiling is the maximum ACROSS KINDS, and an image's own cap is far below it.
3. The in-process contrast allocated its 16 MB buffer **before** the measurement began, reported
   0.54 MB, and passed `toBeGreaterThan(0)`. A green number about the wrong thing.

Each is a measurement of something adjacent to the claim, reported as the claim.

### What AC 4 does NOT say

The direct path removes the cost of the **transfer**, not of the acceptance. Confirm reads the
object once, through `bufferWithCeiling`, so the bytes this server asserts things about are bytes it
has looked at — bounded by the policy's own ceiling, which is the same bound the in-process path
already had. What is gone is N concurrent uploads costing N × the file: while a browser spends four
minutes sending a gigabyte, this process holds nothing.

## T60.8 — two sabotages that passed, and what each one bought

AC 2 is the criterion that makes this task safe to ship: _given no hotspot, output is byte-identical
to today's, asserted against a stored fixture._ The fixture is
`test/fixtures/media/focal-card-width-only.webp`, and it is not a file this branch produced. It was
generated by running `processImage` **at `ac64b265`**, in a detached worktree of this branch's own
HEAD, before the pipeline was touched — then the modified pipeline was run against the same
committed source and the two compared with `cmp`. Identical. **A fixture generated by the code it constrains proves only that
the code agrees with itself** — which is why this one has an outside witness, and why the
provenance is written down beside it rather than assumed.

**The first sabotage passed, and it was right to.** Collapsing the two `resize` shapes into one
object that always sets `fit: "cover"` and `position` left all five tests green — because with no
`height`, `cover` degenerates to the same resize and the position is never consulted. So the code
comment that said _"adding an option whose value happens to be the default is still a different call
to a different version of `sharp`"_ was an assertion nothing supported, and it is now replaced by
what was actually measured. The branch is kept for the reason the fixture exists, and the break that
**does** move the bytes — a `height` defaulted onto the shared object — fails FP2 immediately.

**The second sabotage passed, and it was not right to.** Dropping the `spec.height !== undefined`
filter, so a focal-point change rebuilds _every_ rendition, left 9/9 green. The byte assertions
could not see it: a width-only rendition rebuilt from the same original produces the same bytes. AC
4 is not about the bytes, though — it is about what is _regenerated_, and the cost of getting it
wrong is four encodes and four storage writes for every click of a focal-point handle, on an
instance where nothing looks different afterwards. The guard now asserts on the **put log**: the
mocked S3 driver records every key it is asked to write, and the only key written during a
focal-point change must be the cropping rendition's.

That assertion immediately found a real one. The first run failed with **two** keys, and the second
was the ORIGINAL — `processImage` stores the original before it renders anything, so re-deriving
renditions from bytes just read out of storage put them straight back. Harmless (the key is
content-addressed, so the second write lands on the first) and invisible to every existing test.
`processImage` now takes an optional `stored: { storageKey, checksum }`, and `setFocalPoint` passes
it.

**`regeneratePolicyRenditions` has the same behaviour and is NOT changed here** — that is M36's
path, a library-wide pass, and one re-upload per asset across a whole library is a different order
of waste from one per click. Filed as [#751](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/751)
with the one-line fix, rather than changed under this milestone's name.

### What AC 1 is asserted on

The breakdown's own test note: _a test that asserts the arguments handed to `sharp` passes against a
resize that ignores them_ — which is not hypothetical. `RenditionSpec.height` was declared and
silently dropped by `renderVariant` until this task ([#732](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/732)),
so a suite checking "we passed `position: west`" would have been green for two milestones while no
crop happened at all.

So the source fixture carries a red marker at a known place, and the assertion is the fraction of
strongly-red pixels in the OUTPUT — present above 1% when the hotspot is on the marker, below 0.1%
when it is centred. Both directions, because "the marker is present" alone is also what a crop that
ignored the hotspot would produce for a centred subject. A tolerance rather than an equality
because the rendition is lossy WebP.

`gravityFor` is deliberately coarse — the nearest of `sharp`'s nine gravities, not a pixel offset.
A pixel-exact anchor needs the resize to happen first and the crop applied after, two encoder passes
per rendition, for an accuracy the complaint behind this feature does not need: a face in the upper
third survives being anchored `north` whether or not it is centred to the pixel.

### AC 5, and where it is proven

The point comes back on the asset as `focalPoint: { x, y }` — fractions, documented as fractions in
the schema description, `null` when nobody has set one. It is asserted through `GET /admin/media/:id`
rather than through the response of the call that set it, because `fast-json-stringify` strips any
property the response schema does not model, and the shape has to hold where a client actually reads
it. That is the G8 lesson from T60.3, applied without needing to relearn it.

### T60.8's one deviation: the rebuild is synchronous, not queued

The breakdown's target state says the change "re-derives the affected renditions through the existing
`mediaRegenerationQueue`". This does it in the request instead, and none of the five acceptance
criteria names the queue.

Three reasons, in order of weight:

1. **AC 5 wants the asset back.** The endpoint answers with the asset shape, and after a queued
   rebuild that shape would carry the OLD variant bytes under the same keys — the response would be
   correct about the row and wrong about what a client is going to fetch.
2. **The work is bounded by the policy, not by the library.** A focal-point change rebuilds only the
   renditions that crop for ONE asset — one to three encodes of an image that is already capped at
   15 MB. The queue exists for `regeneratePolicyRenditions`, which walks every asset under a policy
   in batches; that is a different order of work and it is right to be asynchronous.
3. **AC 4 would become unassertable.** "Only the renditions that crop are regenerated" is a claim
   about which storage writes happen, and behind a queue the endpoint returns before any of them
   has. The guard would have to test the worker instead of the endpoint, which is a weaker place to
   make the claim than the one an operator actually calls.

A queued shape would also need a new asset-scoped job payload — `RegenerationJobData` is
policy-scoped — which is more surface for less. **Recorded as a deviation rather than decided
quietly:** if the coordinator wants it queued, the change is a job type and a 202, and the AC 4
guard moves onto the worker.

### The full gate found two more, and one of them is a ninth fail-closed registry

The first whole-suite run of this branch failed at `test`, 2 of 7,639, and neither failure was
visible to any targeted run.

**1. `Float` is forbidden anywhere in the schema — `test/unit/inventory-schema.test.ts`.** M38's
D38.1: _a float cannot hold money or stock exactly_, and the rule is absolute rather than per-field
so that nobody has to judge which columns are one of the safe ones. `focalX`/`focalY` were `Float`.

A focal point is neither money nor a count, so the rule is broader than its stated reason — and the
remedy it offers is exactly right anyway: _a ratio that genuinely needs fractions is `Decimal`, and
goes on the allow-list with the reason it is a ratio and not a count._ A hotspot IS a ratio: it
multiplies a width and is never added to another one. So `Decimal(9, 8)`, and `Asset.focalX` /
`Asset.focalY` on `DECIMAL_ALLOWED` with that reason. **Not because eight decimal places of a
hotspot matter — a nine-point gravity cannot tell two of them apart — but because taking the
exception rather than widening the rule is what keeps the rule absolute.**

The migration was rewritten rather than followed by a second one, because it had not been pushed:
the two columns were dropped and its `_prisma_migrations` row deleted in all six live `qc_wt2*`
databases, then `migrate deploy` re-applied it. One migration, one shape, nothing for the next
person to reconcile.

#### 🔴 A merge hazard this registry creates: a PAIRED append across two files

`inventory-schema.test.ts` asserts **both directions**. A `Decimal` field with no `DECIMAL_ALLOWED`
entry fails, and — at the end of the same test — an allow-list entry naming no real `Decimal` field
fails too, because _the allow-list must not outlive the fields it excuses_.

M54 hit the other half of this registry independently, declaring `Division.latitude` /
`Division.longitude` as `Decimal(9,6)`. So two lanes now append to `prisma/schema.prisma` **and** to
`test/unit/inventory-schema.test.ts`, and the two hunks are a PAIR. The usual reflexes are wrong on
one side each: "keep both" is right for the schema, "take either side" is right for a generated file
and this is not one. Dropping either half leaves an orphaned entry or an unexcused column, and the
test names whichever it is.

**Keep both hunks in both files, then run `npx vitest run test/unit/inventory-schema.test.ts`** — it
checks both directions and will name what got dropped. M60 rebases first, so M54 meets the merged
state.

**2. A guard this milestone wrote, blinded by this milestone's own refactor —
`test/unit/asset-serving-rule.test.ts`.** T60.6 derives the corpus of files that read an asset's
bytes by matching `getObject(`. T60.8 replaced `regeneration.service.ts`'s private reader with the
shared `readObjectBytes` helper, and that file left the corpus entirely.

The test predicted this in its own words — _"if a refactor moved every read behind a helper this test
would pass by examining nothing"_ — and the non-vacuity case written against that prediction did
**not** catch it, because the corpus was still six files deep. What caught it was the STALE-EXEMPTION
case: an exemption naming a file that no longer appears. **The exemption outlived the read, and the
guard that noticed was the one about bookkeeping, not the one about coverage.**

Widening the pattern to `getObject(|readObjectBytes(` then named `media.service.ts` — T60.8's own
new read. Rather than exempt a large file that has no business reading objects at all (an exemption
that would afterwards cover every read anybody added to it), the read moved into
`regeneration.service.ts` as `rebuildRenditions`, which is the file that owns re-deriving renditions
from an original and is already exempt for exactly that reason. **The guard produced a better
arrangement than the one it rejected**, which is the argument for deriving a corpus rather than
listing one.

> **For the lane contract.** A derived corpus needs its BOOKKEEPING check as much as its
> non-vacuity check, and the bookkeeping one is the more sensitive of the two. A non-vacuity check
> asks _is the corpus empty_; a bookkeeping check asks _is the corpus the one I think it is_, and
> only the second can notice a member leaving.

## Open / carried

- **T60.10 (#211)** — blocked on #193 / M58 T58.4. Not built, not approximated.
- **T60.7 AC 4 (memory measurement)** — the coordinator's ruling: write the harness and the method
  now, take the number when the machine has thinned, and report it **unverified** rather than met if
  it is still contended at the end. Any reading taken under five-lane contention is recorded with the
  load average and available memory beside it.
- **Q60.3 (scanning: enabled where?)** — built to the D60.3 default (off, recording `SKIPPED`). What
  the `FAILED` path would mean if an instance switched it on is stated in the scanner runbook.

### What this milestone delivers, and what it does not

**Nine of eleven.** T60.1 through T60.8 and T60.11, with two deliberately absent:

- **T60.9 (#209) — CUT, and the issue returned to `ready`.** Not for time: T60.7 turned out to be
  the load-bearing half of it, and handing over a better starting position is worth more than a
  rushed backend registry. What changed for whoever picks it up — `getMediaStorage()` is now the
  single branch point #209's breakdown asks it to resolve at, `resolveStorageMode()` is the pattern
  a per-target lookup follows, and its AC 5 (the sweep and the scanner reaching for the wrong
  bucket) is a concrete list of three call sites rather than a warning — is written on the issue,
  not only here.
- **T60.10 (#211) — blocked** on #193 / M58 T58.4, outside this round. Not built, not approximated.

### Remaining on this branch

The rebase onto `origin/main` — where the reservation map goes red for the MECHANISM, M62b having
landed first; the repair is to DELETE the entry for each id M62b used, never to widen it — then the
whole gate and the two baseline numbers.
