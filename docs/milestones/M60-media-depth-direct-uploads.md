# Milestone M60 — Media Depth & Direct Uploads (task breakdown)

**Status:** ✅ **COMPLETE, 2026-09-08.** All twelve tasks shipped.

T60.10 (#211) was the last, and it was BLOCKED rather than skipped until M58 T58.4 (#193) landed —
it validates attachment metadata against reusable field sets, which M35 never shipped whatever the
issue's premise said. It is built now, and against the real thing: `metadata.ts` resolves a shape
and hands every value to `validateFieldValue`, the same function content, forms, spec sheets,
settings and profile fields all go through. It contains no validation of its own and a structural
test refuses any, because the parallel validator is the outcome the task existed to prevent and is
why it was `effort:L`.

**Two of its premises were stale, and both changed the design.** Its Goal says "today an attachment
has no metadata at all": `Attachment.metadata` has existed since M36 T36.2b and the content mirror
fills it — so AC 2's "nothing changes" is the operative half and an unbound group passes values
through exactly as before. And AC 4 presumes a per-field personal-data classification that does not
exist; what is enforceable instead is a pin between `OwnerTypeDef.personalMetadata` and
`PERSONAL_DATA.Attachment`, so a binding that would make the privacy map untrue fails the build.

**Was:** eleven of twelve, 2026-09-07.
**Was:** APPROVED by the owner, 2026-09-04.
**Round:** post-M42 programme, round C. Milestone id 461.
**Standing rules:** `docs/milestones/lane-contract.md`.

---

## Recap

**From:** every byte of every upload goes through the application process. `uploadMedia` /
`uploadFormFile` (`src/services/media/media.service.ts:149,163`) receive a multipart body, hand it to
`acceptUpload` (`:135`), and `image-pipeline.ts` derives variants in the request. Storage keys are
already content-addressed (`media/<sha256>.<ext>`) with checksum dedupe, and `UploadPolicy` already
declares everything a constraint needs — size, per-kind size, MIME allow-list, extension allow-list,
kind allow-list, privacy and a rendition set.

**To:** a client uploads **straight to object storage** under a short-lived, storage-enforced grant
derived from that same policy; the server verifies the object afterwards and only then does an
`Asset` row exist. Plus the four depth items the media milestone deferred: a focal point so crops
stop being blind, a scan at the point where the object is already being re-read, per-policy storage
so a private document and a public image can live in different buckets, and attachment metadata that
is a field-set rather than a second mechanism.

**Effort:** L overall — 11 tasks, roughly 2 S · 6 M · 3 L.

**Depends on:** M36 (`UploadPolicy`, `Attachment`, `policy-enforcement.ts`, `sniff.ts`), M33
(organisation scoping and permissions), M35 (the field registry — T60.10 only), M56 (`orphans.ts`,
which this milestone must not be confused with), M42 (`exports/` keys that are deliberately not
assets).

**Allocations (coordinator, dispatch):** bundle ids, migration timestamps, database and Redis port
are assigned at dispatch and recorded here before the first commit.

---

## Entry criteria

- [ ] Worktree provisioned; database and Redis allocated; `test/harness/worker-isolation.test.ts`
      green and naming this lane's database.
- [ ] Rebased onto `origin/main`, `prisma generate` + `migrate deploy` re-run after the rebase.
- [ ] 🔴 **`node scripts/vendor/renderer.mjs` run in the worktree.** `vendor/` is gitignored and
      nothing in `npm ci` fetches it, so without this six invoice-render tests fail with an ENOENT
      inside a font parser — which reads as a regression in whatever you last edited. Found the hard
      way by the M60 lane, 2026-09-05.
- [x] **The S3 bucket exists — `quarkino-core-dev`, Contabo `eu2`, 2026-09-04.** Verified by probe
      from the repository root against the real endpoint: `HeadBucket` OK, `PutObject` OK,
      `HeadObject` OK (length and content type returned — the member T60.1 adds), `DeleteObject` OK.
      `.env` now points at it; the probe script was deleted rather than committed.
- [x] **Its four CI variables are set, protected and masked — 2026-09-04**, confirmed by listing
      `projects/689/variables`: `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`,
      `S3_SECRET_ACCESS_KEY`, all four `protected` and `masked`. **The skip path stays implemented
      anyway** — a fork or a local run has no credentials, and a skip that is silent is the same
      false green as a mock. The merge request states which happened.

> 🔒 **The key pair is shared with the first client's bucket** — same Contabo
> account, and the bucket name is the only thing separating this repository's objects from theirs.
> `test/unit/no-client-infrastructure.test.ts` now refuses the client's bucket **as an S3 value**
> in any tracked file. A separate key for this bucket would be better than a guard, and is the
> standing recommendation.

- [x] Owner approval of this breakdown — **given 2026-09-04**.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs are covered by tests, and every new guard has been **verified against broken
   code** — the break recorded in `docs/mr/<branch>.md` with what failed and on which assertion.
2. The **ten-command gate** is green locally, each command unpiped with its own exit code read:
   `typecheck · lint · build · format:check · gen:inventory:check · gen:bundles:check ·
gen:collection:check · gen:index:check · spec:diff --base <merge-base> · npm test`.
3. **The in-process path is not a fallback in name.** Every media test passes under both
   configurations, and the suite runs both — #50 AC 8 is an exit criterion, not a task's AC.
4. Every new model has walked the full registry checklist: `personal-data.ts` (stated even when the
   answer is "none"), `scoped-tables.ts`, `retention/policy.ts`, `history/registry.ts` if opted in, a
   **row factory** in `organization-leakage-matrix.test.ts` if `scopingColumns()` yields it, and
   `test/integration/export-bundle.test.ts` in **both** directions.
5. 🔒 A written statement, in the merge request, of what a leaked grant can do — the blast radius of
   the capability this milestone introduces, in one paragraph, with the constraint that bounds each
   axis.
6. Every new endpoint declares a rate-limit tier; grant issuance is `metered` and carries a one-line
   reason. Every pinned count moved is reported with its old and new value.
7. `en` and `fa` catalogues both carry every new message key.

---

## Research consulted before deciding

The owner's standing rule: research best practice and other people's experience **before** deciding,
and cite it in the artifact.

| finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | what it changed here                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A presigned `PUT` does not enforce `Content-Length` server-side.** It pins bucket, key and expiry and nothing else; the holder chooses the size and the content type of whatever lands. Only a presigned **POST policy** carries `content-length-range` and `starts-with` conditions that S3 evaluates before accepting a byte. ([Advanced Web Machinery](https://advancedweb.hu/differences-between-put-and-post-s3-signed-urls/), [alexrusin.com](https://blog.alexrusin.com/s3-presigned-url-actually-signs/), [matano.dev](https://www.matano.dev/blog-archive/2022/02/14/s3-post-policy))                                                                                                                              | **D60.1.** #202 AC 1 and #50 AC 1 both say the constraint is enforced _by storage_. A PUT implementation cannot satisfy them, and would pass a mocked test while failing the requirement. The grant is a **POST policy**. |
| Presigned URL hardening in practice: short expiry, one purpose per URL, never let the client choose the key, and treat the URL as a bearer credential in logs and referrers. ([insecurity.blog](https://insecurity.blog/2021/03/06/securing-amazon-s3-presigned-urls/), [fourTheorem](https://fourtheorem.com/the-illustrated-guide-to-s3-pre-signed-urls/))                                                                                                                                                                                                                                                                                                                                                                  | T60.3's AC set, and exit criterion 5.                                                                                                                                                                                     |
| Malware scanning of uploads is done **asynchronously against a quarantine**: accept, enqueue, release only when clean — synchronous scanning in the request is the pattern that does not survive large files or throughput. `clamd` bounds concurrency by `MaxThreads`/`MaxQueue`, so the client must cap in-flight requests rather than enqueue unbounded. ([Transloadit, Node.js + ClamAV](https://transloadit.com/devtips/implementing-server-side-malware-scanning-with-clamav-in-node-js/), [Google Cloud architecture](https://docs.cloud.google.com/architecture/automate-malware-scanning-for-documents-uploaded-to-cloud-storage), [ClamAV clamd protocol](https://docs.clamav.net/manual/Usage/ClamdProtocol.html)) | **D60.3.** #208 does not scan inside confirm. Confirm creates the asset **unusable**, queues the scan, and a clean verdict is what makes it usable.                                                                       |
| Focal points are stored as **normalised 0–1 fractions** of the original's dimensions, and crop-rect and hotspot are two different things: the rect is what the editor allows to be used, the hotspot is what must survive any _further_ crop the front end applies. ([Sanity, presenting images](https://www.sanity.io/docs/apis-and-sdks/presenting-images))                                                                                                                                                                                                                                                                                                                                                                 | **D60.4.** #207 stores normalised coordinates on the asset, not pixels, and stores a hotspot — not a crop rect. Pixels break the moment a rendition is regenerated at another size.                                       |

---

## Task dependency order

```
T60.1 storage: presign + head          ──┬─> T60.3 grant issuance (#202) ──> T60.4 confirm (#203) ──┬─> T60.5 orphan sweep (#204)
T60.2 UploadGrant model + registries   ──┘                                                          ├─> T60.6 scan at confirm (#208)
                                                                                                    └─> T60.7 mode flag + memory proof (#50)
T60.8 focal point (#207)              — independent
T60.9 per-policy storage (#209)       — depends on T60.1 (the interface it varies)
T60.10 attachment metadata (#211)     — independent of the upload path; depends on M35's field sets
T60.11 documentation + the two runbooks — last
```

**Effort roll-up:** T60.1 M · T60.2 S · T60.3 L · T60.4 L · T60.5 M · T60.6 M · T60.7 M · T60.8 M ·
T60.9 M · T60.10 L · T60.11 S.

---

## Decisions taken in this breakdown

- **D60.1 — the grant is a presigned POST policy, not a presigned PUT.** See the research table. This
  is the difference between "the constraint is enforced by storage" and "the constraint is written
  down". It also adds a dependency: `@aws-sdk/s3-presigned-post` is not installed today; only
  `@aws-sdk/client-s3` is.
- **D60.2 — #202 AC 1 runs against a real S3 bucket. Not a mock, and not a local emulator.**
  Settled by the owner on 2026-09-04, after the first answer here turned out to be wrong twice over.

  The original text proposed **MinIO in the CI service stanza**. MinIO's community edition was
  **archived in February 2026** — no maintained release channel. And the obvious replacement is
  worse, not better: **LocalStack does not validate `content-length-range` at all**; it accepts an
  over-sized object and lets the upload proceed
  ([localstack#10351](https://github.com/localstack/localstack/issues/10351)). An AC 1 proven
  against LocalStack would be **green for the wrong reason**, which is the exact defect the round-6
  correctness lane exists to remove. Garage and SeaweedFS may or may not enforce it; "may or may
  not" is the same problem.

  **The shape, and it is deliberately small:**

  - A dedicated bucket with a restricted key, in four protected + masked CI variables.
  - **Only three tests need it** — T60.3 AC 1, AC 2 and AC 3. Everything else in the milestone runs
    against the local implementation from T60.1.
  - Those three **skip loudly and visibly** when the credentials are absent, so a fork or a local
    run is not broken. 🔴 A silent skip is the same false green by another route: the skip must name
    itself in the output, and the merge request must state whether CI ran them or skipped them.
  - A one-day expiry lifecycle rule on the bucket, so it never accumulates.

  **The general rule this leaves behind, and it outlives the choice:** do not ask which fake is
  closest to the provider — ask what evidence the acceptance criterion needs. AC 1 is a claim about
  _provider enforcement_, so only a provider can witness it. If a container is proposed later, its
  entry condition is a probe proving it enforces the condition, run before anything trusts it.

- **D60.3 — a scan verdict gates usability, not creation.** Confirm creates the `Asset` with the scan
  pending; the asset is not publicly resolvable until the verdict is clean. Deleting on an infected
  verdict is a second, separate step so that an infected upload leaves evidence rather than a gap.
- **D60.4 — the focal point is normalised (0–1) and it is a hotspot.** Not a pixel rect, and not a
  crop.
- **D60.5 — the sweep in T60.5 is a different instrument from `orphans.ts`, and both keep their
  name.** `src/services/media/orphans.ts` reports **`Asset` rows nothing references**; T60.5 removes
  **storage objects that no grant ever confirmed**. Its own doc comment already warns that a bucket
  listing would call M42's `exports/` keys orphans and be wrong. The two must never share a code
  path, and the new one must never widen to "objects with no asset row".
- **D60.6 — #210 (`fee_unit`-style measured media) is DECLINED as scoped, and re-filed.** A policy
  declaring poster timing is worthless while nothing extracts a poster: `src/services/media/video.ts`
  says in its own header that videos are stored and served as-is, _"no transcode, no poster frames"_,
  and there is **no `ffmpeg` or `ffprobe` anywhere in `src/`, `package.json` or the `Dockerfile`.**
  Shipping the declaration alone produces exactly the defect #674 exists to name — a configurable
  value no reader consults. The real task is "extract video posters", it is L not S, and it needs an
  owner decision about putting a media binary in the runtime image. Re-filed on that basis.

---

### T60.1 — A storage interface that can presign and can look ✍️ `effort:M` · deps: none

**Goal / why:** `MediaStorage` (`src/lib/storage/media-storage.ts`) can put, get, delete and name a
public URL. It cannot issue a grant and it cannot ask storage what an object actually is. Both are
prerequisites for every other task in the upload chain, and both belong on the interface rather than
at a call site, because the whole point of that file's opening comment is that callers never touch
the S3 SDK.

**Personas:** 🔒 Security · ⚙️ DevOps · 🏗️ Architecture

**Current state:** `MediaStorage` has `put`, `putStream`, `getObject`, `delete`, `publicUrl`.
`createS3Storage` (`src/lib/storage/s3-storage.ts:36`) is the only implementation;
`getMediaStorage()` (`:146`) is the accessor. `@aws-sdk/client-s3` is the only AWS package installed.

**Target state:** two new interface members —

- `createUploadGrant(input): Promise<UploadGrant>` — returns the form target, the fields the client
  must post, the key it will land under, and the expiry. Conditions come from a policy, never from a
  caller.
- `headObject(key): Promise<{ contentLength: number; contentType?: string; etag?: string } | null>` —
  `null` for a missing key, so "was it uploaded" is answerable without fetching the bytes.

and a **local implementation of both** so the in-process configuration and the test suite are a
first-class path.

**Affected files (likely):** `src/lib/storage/media-storage.ts`, `src/lib/storage/s3-storage.ts`, a
new `src/lib/storage/local-storage.ts` (or an extension of the existing test fake),
`package.json` (`@aws-sdk/s3-presigned-post`).

**Sub-tasks:**

- [ ] Add both members to the interface with the doc comments that file's neighbours carry.
- [ ] Implement `createUploadGrant` with `createPresignedPost`, conditions built from a policy.
- [ ] Implement `headObject` with `HeadObjectCommand`, mapping a 404 to `null` rather than throwing.
- [ ] A local implementation, so a deployment without object storage still runs every test.
- [ ] `assertMediaStorageConfigured` grows whatever new environment keys this needs, and
      `S3_ENV_KEYS` grows with it.

**Acceptance Criteria:**

1. **Given** a policy with `maxBytes` and `allowedMimeTypes`, **when** a grant is created, **then**
   the returned policy document carries a `content-length-range` whose upper bound is the policy's
   effective cap for the requested kind (`kindMaxBytes` overriding `maxBytes`) and a `starts-with`
   on `Content-Type`.
2. **Given** a policy with an empty `allowedMimeTypes`, **then** the grant carries no content-type
   condition and the task's doc comment says why an empty allow-list means "no constraint of this
   sort" — matching `UploadPolicy`'s own comment.
3. **Given** `headObject` on a key that does not exist, **then** it returns `null` and does not throw.
4. **Given** `headObject` on a stored object, **then** `contentLength` equals the byte length
   actually stored, asserted by putting known bytes and reading them back.
5. **Given** the local implementation, **then** every existing media test passes against it
   unchanged.
6. 🔒 **Given** the grant object, **then** it contains no long-lived credential — asserted by a test
   that serialises it and matches against the configured access key and secret, so a future field
   that leaks one fails here rather than in review.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] No call site outside `src/lib/storage/` imports from `@aws-sdk/*` — asserted by a structural
      test, because this is the invariant the file's opening comment claims and nothing currently
      enforces
- [ ] 🔒 AC 6 present
- [ ] Green gate; no AI trace

**Test notes:** AC 4 and AC 6 are unit-level against the local implementation. The S3 implementation
is exercised by T60.3's real-storage test, not here.

**Risks / edge cases:** `createPresignedPost` and `getSignedUrl` come from different packages with
different shapes; adding the wrong one produces a working PUT and an unenforceable condition, which
is precisely D60.1's failure. The structural test in the DoD is what stops the SDK leaking upward
while someone is debugging.

---

### T60.2 — `UploadGrant`, and the registries a new model owes `effort:S` · deps: none

**Goal / why:** a grant is a capability the server issued and must be able to reason about
afterwards — who it was for, under which policy, which key, when it expires, whether it was
confirmed, whether it was swept. None of that survives in a signed string.

**Personas:** 🗄️ Data · 🔒 Security

**Current state:** no such model. `Asset` carries `uploadPolicyId` already, nullable, with a doc
comment explaining that pre-policy assets keep working.

**Target state:** an `UploadGrant` model carrying: `id`, `organizationId`, `uploadPolicyId`,
`requestedById`, `storageKey`, `declaredMimeType`, `declaredSizeBytes`, `status`
(`PENDING | CONFIRMED | EXPIRED | SWEPT | REJECTED`), `expiresAt`, `confirmedAt`, `assetId`,
`createdAt`. `Asset` gains nothing; the link is from the grant.

**Affected files (likely):** `prisma/schema.prisma`, `prisma/migrations/<ts>_m60_upload_grants/`, `src/services/authz/scoped-tables.ts`, `src/services/privacy/personal-data.ts`, `src/services/retention/policy.ts`, `test/integration/organization-leakage-matrix.test.ts`,
`test/integration/export-bundle.test.ts`

**Sub-tasks:**

- [ ] The model and its migration.
- [ ] `scoped-tables.ts` — it carries its own `organizationId`, so it is `scoped()`, not
      `scoped("<parent>")`.
- [ ] `personal-data.ts` — the classification is **not** "none": `requestedById` identifies a person
      and `declaredMimeType` plus `storageKey` describe what they uploaded. State it.
- [ ] `retention/policy.ts` — a grant outlives its window by enough to answer "what happened", and
      not longer. Say the number and why.
- [ ] A row factory in `organization-leakage-matrix.test.ts`, since `scopingColumns()` will yield it.
- [ ] `export-bundle.test.ts` in both directions.

**Acceptance Criteria:**

1. **Given** the new model, **then** each of the five registries names it, and the leakage matrix has
   a working row factory — verified by running the guards, not by reading the files.
2. **Given** a grant, **then** `storageKey` is unique, so two grants can never target one key.
3. **Given** the retention policy, **then** a grant older than its window is removed by the existing
   retention sweep and not by anything new.
4. **Given** `personal-data.ts`, **then** the classification is exercised: a data-subject export for
   an account that requested a grant contains the grant, and one for another account does not.

**Definition of Done:**

- [ ] All ACs verified by tests
- [ ] 🔒 The personal-data classification is written as a sentence saying what a person is owed here,
      not just a constant
- [ ] Green gate; no AI trace

**Test notes:** AC 1 is the fail-closed check the six registries exist for; run each guard and paste
its output rather than asserting the file contains a string.

**Risks / edge cases:** the classic omission is `retention/policy.ts` — a grant table grows one row
per attempted upload forever, including the abandoned ones, which is the majority.

---

### T60.3 — Grant issuance: `POST /media/uploads` (#202) `effort:L` · deps: T60.1, T60.2

**Goal / why:** the security boundary of this milestone. Everything after this task is verification;
this task is where the capability is minted, and its constraints are the whole control.

**Personas:** 🔒 Security · ⚙️ DevOps · 🌐 API

**Current state:** no endpoint. `policy-resolution.ts` resolves a named policy;
`policy-enforcement.ts` already has `enforceDescriptor` (`:186`), `enforceOuterSize` (`:138`),
`streamCeilingFor` (`:89`) and `simulateUpload` (`:326`) — the vocabulary this endpoint should reuse
rather than restate.

**Target state:** `POST /media/uploads` takes a policy key, a declared filename, a declared content
type and a declared size; refuses anything the policy would refuse _before_ minting; and returns the
grant plus the `UploadGrant` id the confirm step will name. **The client never chooses the key.**

**Affected files (likely):** `src/routes/media/uploads.routes.ts`,
`src/services/media/upload-grant.service.ts`, `src/services/media/storage/*` (T60.1's interface),
`src/services/media/upload-policy.service.ts`, `src/i18n/messages/{en,fa}/media.ts`

**Sub-tasks:**

- [ ] Route, controller, service, and the schema for both directions.
- [ ] Permission gate on the policy's context; rate-limit tier `metered` with its reason.
- [ ] Per-actor and per-organisation issuance quota, with the ceiling read from a `Setting`.
- [ ] Key derivation server-side, under the policy's prefix.
- [ ] Reuse `policy-enforcement.ts` for the pre-mint refusal; do not write a second enforcer.

**Acceptance Criteria:**

1. 🔒 **Given** a grant, **then** its content-length and content-type conditions are enforced **by
   storage** — asserted by posting an object that exceeds the cap **to a real S3-compatible
   endpoint** and having storage reject it. (#202 AC 1; D60.2.)
2. **Given** an expired grant, **then** the upload fails at storage, asserted the same way.
3. **Given** a grant for policy A, **then** it cannot be used to write outside A's key prefix —
   asserted by posting with a modified `key` field and being refused.
4. **Given** a caller without permission for the policy's context, **then** no grant is issued and
   the response does not disclose whether the policy exists.
5. **Given** a caller who has reached the issuance quota, **then** further requests are refused with a
   distinct error, and the refusal is visible to ops.
6. **Given** the grant response, **then** it carries no long-lived credential (T60.1 AC 6, asserted
   again at the surface because that is where it would leak).
7. **Given** a declared size above the policy's effective cap for that kind, **then** the request is
   refused **before** a grant is minted — a grant that storage will certainly reject is a wasted
   round trip and a misleading success.
8. **Given** two requests from one actor, **then** each mints its own key; no key is ever reused.
9. **Given** an anonymous or public context, **then** either no grant is issued, or the quota is
   keyed by IP and stated in the tier declaration. The choice is written down, not implied.

**Definition of Done:**

- [ ] All ACs verified; **AC 1, 2 and 3 against real storage** — a mocked presign proves nothing about
      enforcement, and the issue says so
- [ ] 🔒 Security review recorded, including the blast-radius paragraph exit criterion 5 asks for
- [ ] Rate-limit tier declared as `metered` with a one-line reason; the endpoint appears in the
      generated inventory, bundles and collection
- [ ] Green gate; no AI trace

**Test notes:** AC 1 is the milestone's single most important assertion. If the test environment
cannot reach a real endpoint, **stop and say so** rather than substituting a mock — a green AC 1 that
was never enforced is worse than a missing one, because it retires the question.

**Risks / edge cases:** a grant whose conditions the provider does not actually enforce is a blank
cheque; verify per provider, and record which provider AC 1 was proven against. Denial-of-wallet is
real here: issuance is cheap for the caller and the storage bill is ours — which is why the tier is
`metered` and the quota is not optional. The owner's metered-provider policy deliberately has **no
hard spend ceiling**, so a limited and visible metered surface is the only control there is.

---

### T60.4 — The confirm step (#203) `effort:L` · deps: T60.3

**Goal / why:** consistency is won or lost here. Until confirm runs, an object in the bucket is a
rumour; after it runs, an `Asset` row asserts things about bytes the server has now actually looked
at.

**Personas:** 🗄️ Data · 🔒 Security

**Current state:** `acceptUpload` (`media.service.ts:135`) does this work for the in-process path:
sniff, enforce, checksum, dedupe, create. The confirm step must reach the **same** outcome from a
different starting point, and the way that goes wrong is by growing a second implementation.

**Target state:** `POST /media/uploads/:id/confirm` verifies existence and size via `headObject`,
fetches the bytes, re-sniffs with `sniffMime` (`sniff.ts:67`), re-checks with the policy, computes
the checksum, dedupes, creates the `Asset` with `uploadPolicyId` recorded, and queues the derived
work.

**Affected files (likely):** `src/routes/media/uploads.routes.ts` (the confirm verb),
`src/services/media/upload-grant.service.ts`, `src/repositories/media/asset.repository.ts`,
`src/services/media/storage/*`

**Sub-tasks:**

- [ ] Verify against the **stored** policy on the grant, never a policy named in the request.
- [ ] Re-sniff from the stored object; `bytesAgreeWithDeclared` (`sniff.ts:151`) is the existing rule.
- [ ] Checksum dedupe reusing the content-addressed logic.
- [ ] Idempotent confirm.
- [ ] Schedule removal of a rejected object, and record the rejection on the grant.
- [ ] Queue renditions on the existing `mediaRegenerationQueue`.

**Acceptance Criteria:**

1. 🔒 **Given** an object whose **sniffed** type violates the policy, **then** confirm fails, **no
   `Asset` row is created**, the grant is `REJECTED`, and the object is scheduled for removal.
2. **Given** confirm called twice, **then** it is idempotent — one asset, and the second call returns
   the same asset rather than an error.
3. **Given** bytes whose checksum matches an existing asset, **then** dedupe applies exactly as it
   does on the in-process path, and both callers receive a usable reference.
4. **Given** a grant that was never uploaded to, **then** confirm fails cleanly on `headObject`
   returning `null`, and does not fetch.
5. **Given** a confirm for a grant belonging to another caller, **then** it is refused and no asset is
   created. The refusal must not disclose whether the grant exists.
6. **Given** a successful confirm, **then** `uploadPolicyId` is recorded and renditions are queued.
7. **Given** an object whose actual size differs from the declared size, **then** the policy is
   applied to the **actual** size, not the declared one.
8. **Given** the same bytes confirmed under two different policies, **then** dedupe yields one object
   and two assets, and each asset carries **its own** `uploadPolicyId` — a shared object must not
   make one policy's privacy flag govern the other's asset.
9. **Given** the in-process path and the confirm path for identical bytes, **then** the resulting
   `Asset` rows are equal on every column the pipeline fills. A structural test asserts this, because
   two paths producing different rows is the defect this task is most likely to introduce.

**Definition of Done:**

- [ ] All ACs verified
- [ ] AC 9 present — it is what stops a second implementation
- [ ] 🔒 AC 1, 5 and 8 reviewed as a set
- [ ] Green gate; no AI trace

**Test notes:** AC 1 is the one that stops storage becoming an unvalidated dumping ground. AC 8 is
the one nobody writes, and it is a privacy leak if it is wrong.

**Risks / edge cases:** a confirmed-but-unverified object is worse than the in-process path it
replaces, because it carries the appearance of verification. Content-addressed dedupe plus per-policy
privacy is the sharp edge — see AC 8.

---

### T60.5 — The orphan sweep (#204) `effort:M` · deps: T60.4

**Goal / why:** every unconfirmed grant leaves an object nobody will ever reference. This is the same
failure the precedent's chunked path had, in a new shape, so it ships with its cleanup rather than
after it.

**Personas:** ⚙️ DevOps · 🗄️ Data

**Current state:** the repeatable-job machinery exists (`src/lib/queue/queues.ts`, several
`defineQueue` + repeatable precedents). `src/services/media/orphans.ts` exists and is **a different
instrument** — see D60.5, and read that file's own doc comment before writing a line of this task.

**Target state:** a repeatable sweep that, for grants past their expiry and never confirmed, deletes
the object and marks the grant `SWEPT`. The window comes from a `Setting`, on the
`orphan_asset_grace_days` precedent (`orphans.ts:79`).

**Affected files (likely):** `src/jobs/media/upload-grant-sweep.ts`, `src/services/media/orphans.ts`
(the neighbouring sweep this one must be distinguished from), `src/services/media/storage/*`,
the worker registration

**Sub-tasks:**

- [ ] Queue + repeatable job registration, following the existing pattern exactly.
- [ ] The window as a `Setting` with a documented default and a minimum, as `MIN_ORPHAN_GRACE_DAYS`
      already does.
- [ ] Per-run metrics: candidates, swept, skipped-because-referenced, failed.
- [ ] A reference check before deleting bytes.

**Acceptance Criteria:**

1. **Given** a grant expired unconfirmed, **then** after the window its object is removed and the
   grant row is marked `SWEPT`.
2. 🔴 **Given** a confirmed grant, **then** the sweep never touches its object — asserted directly,
   not inferred from the query.
3. 🔴 **Given** an unconfirmed grant whose key is **shared by dedupe with a live asset**, **then** the
   bytes are not deleted; the grant is closed and the object is left. Content-addressing means an
   "orphan" key can be a live asset's key, and deleting it is silent data loss for a record that did
   nothing wrong.
4. **Given** the sweep run twice, **then** it is idempotent.
5. **Given** a failure on one object, **then** the others still proceed and the failure is counted and
   logged with the key.
6. **Given** M42's `exports/` objects, **then** the sweep does not consider them at all — its corpus
   is grants, never a bucket listing.
7. **Given** a run, **then** its counts are recorded where an operator can read them, and a run that
   sweeps an unusually large number raises the ops alert rather than only logging.

**Definition of Done:**

- [ ] All ACs verified
- [ ] AC 2 and AC 3 verified by sabotage — remove each check and watch the test name the asset it
      would have destroyed
- [ ] The distinction from `orphans.ts` is written in this file's doc comment, naming the other one
- [ ] Green gate; no AI trace

**Test notes:** AC 2 and AC 3 are the dangerous ones. A sweep that deletes live assets is a data-loss
bug, and AC 3's version of it passes every test that only builds one grant per key.

**Risks / edge cases:** the whole task. Nothing else in this milestone deletes bytes.

---

### T60.6 — A scan verdict, and what it gates (#208) `effort:M` · deps: T60.4

**Goal / why:** confirm already re-reads the object, which is the natural place to hand it to a
scanner. What is _not_ natural is scanning inside the request — see D60.3 and the research row above.

**Personas:** 🔒 Security · ⚙️ DevOps

**Current state:** no scanning anywhere. `isPrivate` on both `Asset` and `UploadPolicy` already
expresses "not served by the public proxy", which is the mechanism a pending verdict can borrow
rather than invent.

**Target state:** a `scanStatus` on the asset (`PENDING | CLEAN | INFECTED | SKIPPED | FAILED`), a
queued scan job, and a resolution rule: an asset is publicly resolvable only when its status is
`CLEAN` or `SKIPPED`. Scanning is **off by default** and enabled by configuration; when it is off,
`SKIPPED` is recorded rather than `CLEAN`, so the two are distinguishable forever after.

**Affected files (likely):** `src/services/media/scan/*` (the verdict and its provider),
`src/services/media/upload-grant.service.ts`, `prisma/schema.prisma` (the verdict column),
`src/i18n/messages/{en,fa}/media.ts`

**Sub-tasks:**

- [ ] A scanner interface with a `clamd` implementation and a no-op, on the storage-abstraction
      precedent.
- [ ] The queue, with in-flight capped rather than unbounded (`MaxThreads` / `MaxQueue` backpressure).
- [ ] The resolution rule, applied in **one** place.
- [ ] An admin notification on `INFECTED`, and an ops alert on a sustained `FAILED` rate.
- [ ] Retention of an infected asset's row: evidence, not a gap.

**Acceptance Criteria:**

1. **Given** scanning enabled and an infected object, **then** the asset is `INFECTED`, is not
   publicly resolvable by any route, and the admin notification fires once.
2. **Given** scanning enabled, **then** an asset is not publicly resolvable between confirm and a
   clean verdict — asserted by requesting it in that window and getting the same refusal a private
   asset gets.
3. **Given** scanning disabled, **then** the asset records `SKIPPED`, is immediately resolvable, and
   **no** asset is ever recorded as `CLEAN` without a scanner having answered.
4. **Given** the scanner unreachable, **then** the job retries with backoff, the asset stays
   unresolvable, and after the retry budget the status is `FAILED` — never `CLEAN`.
5. 🔒 **Given** an `INFECTED` asset, **then** the row survives and the bytes are removed on a separate,
   explicit step; the row records what was found and when.
6. **Given** the resolution rule, **then** a structural test asserts every route that serves asset
   bytes goes through it — the `/media` proxy, the signed-token private path, and any future one.

**Definition of Done:**

- [ ] All ACs verified
- [ ] AC 6 present and derived, not a list of today's routes
- [ ] 🔔 The notification is registered in the notifications engine with its event key, and the "no
      notification" decisions for the other transitions are stated
- [ ] Green gate; no AI trace

**Test notes:** AC 3's second half is the interesting one — `CLEAN` must mean "a scanner said so".
Sabotage it by making the disabled path write `CLEAN` and watch the test name it.

**Risks / edge cases:** a scanner that fails open turns the whole control off silently, which is why
AC 4 exists. Unbounded enqueueing into `clamd` degrades into timeouts that look like infections.

---

### T60.7 — The mode flag, and the fallback that is not a stub (#50) `effort:M` · deps: T60.4

**Goal / why:** #50 AC 8 says every media test passes unchanged under the in-process configuration,
and AC 9 says memory stays flat under a large upload. Both are properties of the milestone rather
than of a feature, and neither survives being left to the end without an owner.

**Personas:** ⚙️ DevOps · 🧪 QA

**Current state:** upload mode is not configurable; there is one path.

**Target state:** one configuration value selects direct-to-storage or in-process, **at the service
boundary and not at each call site**, and the suite runs the media tests under both.

**Affected files (likely):** `src/services/media/storage/*` (the local implementation behind T60.1's interface),
`src/config/*` (the mode flag), `src/routes/media/uploads.routes.ts`, `docs/media.md`

**Sub-tasks:**

- [ ] The setting, in `src/config/env.schema.ts` if it is deployment shape, or a `Setting` if it is
      operator-tunable. Decide which and say why.
- [ ] A single selection point.
- [ ] The suite runs the media suite twice, or a parameterised harness does.
- [ ] The memory measurement, on the performance harness.

**Acceptance Criteria:**

1. **Given** the in-process configuration, **then** every media test passes unchanged.
2. **Given** the direct configuration, **then** the same tests pass through the grant/confirm path.
3. **Given** a call site, **then** it does not branch on the mode — a structural test asserts the
   branch exists in exactly one place.
4. **Given** a large upload on the direct path, **then** application memory is flat, measured rather
   than asserted qualitatively, with the number in the merge request.
5. **Given** the direct configuration and storage unreachable, **then** grant issuance fails with a
   clear operator-facing error and does **not** silently fall back to in-process — a silent fallback
   is how a deployment believes it is using object storage for a year.

**Definition of Done:**

- [ ] All ACs verified; AC 4's measurement pasted with its method
- [ ] AC 5 explicitly reviewed — the temptation to fall back is strong and it is wrong
- [ ] Green gate; no AI trace

**Test notes:** The fallback is only evidence if the **same** endpoint tests run against both modes. Run
the grant-issue-and-confirm suite twice, once per mode, from one parameterised describe — a separate
local-only test proves the local path works and says nothing about the two modes agreeing, which is
the whole claim of the flag.

**Risks / edge cases:** "keep the in-process path genuinely working; a fallback that only exists in
configuration is a fallback that does not exist" — the issue's own words, and AC 1 is the only thing
that keeps it true.

---

### T60.8 — Focal point per image (#207) `effort:M` · deps: none

**Goal / why:** the single most common complaint about automated thumbnails is that they crop through
the subject. Today `image-pipeline.ts` derives variants with no anchor at all.

**Personas:** 🎨 Product · 🌐 API

**Current state:** `IMAGE_VARIANT_WIDTHS` and `DEFAULT_IMAGE_RENDITIONS` (`image-pipeline.ts:25,40`);
`UploadPolicy.renditionSet` already lets a policy declare what it implies. Nothing stores an anchor.

**Target state:** an asset carries an optional hotspot as **normalised 0–1 coordinates** (D60.4);
renditions that must crop use it; changing it re-derives the affected renditions through the existing
`mediaRegenerationQueue`.

**Affected files (likely):** `prisma/schema.prisma` (the focal point on `Asset`),
`src/services/media/asset-admin.service.ts`, `src/routes/admin/media.routes.ts`,
`src/services/media/derivatives/*`

**Sub-tasks:**

- [ ] The columns (`focalX`, `focalY`, nullable) and the admin endpoint to set them.
- [ ] `sharp`'s crop honouring the point.
- [ ] Re-derivation on change, not on read.
- [ ] The API exposes the point so a front end can apply its own further crop.

**Acceptance Criteria:**

1. **Given** an image with a hotspot near one edge and a square rendition, **then** the output
   contains the hotspot — asserted on pixels, by placing a known marker at the hotspot and finding it
   in the output.
2. **Given** no hotspot, **then** output is byte-identical to today's — asserted against a stored
   fixture, so this task cannot silently change every existing thumbnail.
3. **Given** a hotspot outside 0–1, **then** it is refused at the API with a validation error naming
   the axis.
4. **Given** a hotspot change, **then** only the renditions that crop are regenerated, and the
   originals are untouched.
5. **Given** the asset representation, **then** the hotspot is present in the public shape so a client
   can crop further, and its units are documented as fractions.

**Definition of Done:**

- [ ] All ACs verified; AC 1 asserted on pixels, not on parameters passed to `sharp`
- [ ] AC 2's fixture committed
- [ ] Green gate; no AI trace

**Test notes:** AC 1 is the whole feature. A test that asserts the arguments handed to `sharp` passes
against a resize that ignores them.

**Risks / edge cases:** storing pixels instead of fractions breaks the moment a rendition is
regenerated at another size — D60.4, and the reason the research row is cited.

---

### T60.9 — Per-policy storage backend (#209) `effort:M` · deps: T60.1

**Goal / why:** private documents and public images should be able to live in different places with
different retention. Today there is one bucket for everything, and a policy's `isPrivate` is enforced
only by the application refusing to proxy.

**Personas:** 🔒 Security · ⚙️ DevOps · 🏷️ White-label

**Current state:** `getMediaStorage()` returns one configured instance. `UploadPolicy.isPrivate`
exists; `UploadPolicy` has **no `organizationId`** — policies are global.

**Target state:** a policy may name a storage target; unnamed means the default. The resolution
happens where `getMediaStorage()` is called today, so no call site learns about it.

**Affected files (likely):** `src/services/media/storage/registry.ts`, `src/services/media/upload-policy.service.ts`,
`prisma/schema.prisma` (`UploadPolicy`'s backend column), `src/services/media/storage/*`

**Sub-tasks:**

- [ ] A named-target registry with configuration per target.
- [ ] Policy column naming a target, validated against the registry at write time.
- [ ] Resolution at the single accessor.
- [ ] Migration story for existing assets: they keep their target, and that is recorded rather than
      assumed.

**Acceptance Criteria:**

1. **Given** a policy naming target B, **then** an asset accepted under it is stored in B and served
   from B.
2. **Given** a policy naming an unconfigured target, **then** the write is refused at configuration
   time, not at upload time.
3. **Given** existing assets, **then** they resolve to the default target and nothing moves.
4. 🔒 **Given** a private policy on a target whose bucket is public, **then** the configuration is
   refused with a message saying which — a private policy on a public bucket is a leak that looks
   like a setting.
5. **Given** the sweep (T60.5) and the scanner (T60.6), **then** both operate on the asset's own
   target, not the default.

**Definition of Done:**

- [ ] All ACs verified
- [ ] 🔒 AC 4 present
- [ ] AC 5 explicitly checked — this is the task most likely to leave a sibling reaching for the
      wrong bucket
- [ ] Green gate; no AI trace

**Test notes:** Two policies pointing at two backends in one test, because a single-backend test cannot
distinguish "per policy" from "one global backend read through the policy". The read path matters as
much as the write: an asset created under policy A must still resolve from A's backend after policy B
exists.

**Risks / edge cases:** every other task that touches storage assumes one instance. AC 5 exists
because this task lands after them and silently invalidates that assumption.

---

### T60.10 — Attachment metadata as a field-set (#211) `effort:L` · deps: 🔴 **M58 T58.4**

**Goal / why:** a "photographer" on a gallery item and a "photographer" on an attachment should be
one mechanism. Today an attachment has no metadata at all, and the alternative to this task is a
bespoke column per instance's idea of what an attachment needs.

**Personas:** 🏗️ Architecture · 🎨 Product · 🏷️ White-label

**Current state:** `Attachment` (`schema.prisma:5303`) carries the link, a declared `group` from a
closed set, and `sortOrder`. The field registry is M35's.

🔴 **Corrected 2026-09-04: M35 shipped no field sets.** `src/services/fields/` contains no such
concept — `SURFACE_TYPES` constrains which **types** a surface accepts, not which **compositions**.
Reusable field sets are **#193**, and they are **T58.4 in M58 — Field Registry Depth**. This task
cannot start before T58.4 lands. The risk list below anticipated this; this is the answer.

**Target state:** an attachment carries a field-set instance, resolved and validated by the same
registry that validates a content item's fields.

**Affected files (likely):** `prisma/schema.prisma` (`Attachment`, line 5303), `src/services/fields/*`
(M58 T58.4's field sets), `src/services/media/attachment.service.ts`

**Sub-tasks:**

- [ ] Bind an attachment `group` to a field-set definition.
- [ ] Validate on write through the registry, not a second validator.
- [ ] Expose in the API and in the export bundle.
- [ ] Migration: existing attachments have an empty set and stay valid.

**Acceptance Criteria:**

1. **Given** a group with a declared field-set, **then** an attachment write validates against it and
   a violation is refused with the registry's own error shape.
2. **Given** a group with no field-set, **then** attachments carry no metadata and nothing changes.
3. **Given** the same field definition used by a content item and an attachment, **then** both
   validate through one code path — asserted structurally.
4. 🔒 **Given** a field classified as personal data, **then** an attachment's value is exported and
   erased with the person, exactly as the item's is.
5. **Given** an existing attachment, **then** it remains valid after the migration.

**Definition of Done:**

- [ ] All ACs verified
- [ ] AC 3 asserted structurally — "one mechanism" is the entire justification for this task, and a
      second validator would leave the justification unmet while every test passed
- [ ] 🔒 AC 4 present, and the classification recorded in `personal-data.ts`
- [ ] Green gate; no AI trace

**Test notes:** 🔴 **Not yet writable.** The field-set mechanism this task validates against is M58 T58.4
and does not exist; a test written against an imagined API is a test that will be rewritten. When
T58.4 lands, the shape is: one attachment validated by the same registry a content item's fields go
through, asserted by feeding it a value the set forbids and expecting the **registry's** error rather
than a bespoke one.

**Risks / edge cases:** this task is L because the temptation is to write a small parallel validator
and be done in a day. That is the outcome the task exists to prevent.

---

### T60.11 — The two runbooks and the documentation `effort:S` · deps: all

**Goal / why:** the sweep deletes objects and the scanner gates them, and both are operated by somebody
who was not in this milestone. A runbook that only lists steps leaves that person unable to judge an
unusual run — which is the moment a runbook is actually read.

**Personas:** 📝 documentation · ⚙️ DevOps · 🔒 Security

**Current state:** `docs/media.md` describes the media pipeline as it was before direct uploads. There is
no sweep runbook and no scanner runbook, and `orphans.ts` already exists as a differently-scoped
sweep that the new one will be confused with.

**Target state:** OpenAPI for the three new endpoints, the generated artefacts regenerated in dependency
order, and two runbooks that each name the failure they prevent.

**Affected files (likely):** `docs/media.md`, `docs/runbooks/upload-grant-sweep.md`,
`docs/runbooks/media-scanner.md`, `src/plugins/swagger.plugin.ts`,
`docs/endpoints/INVENTORY.md` and the other generated artefacts

**Sub-tasks:**

- [ ] OpenAPI for the three new endpoints; the generated inventory, bundles, collection and index
      regenerated **in dependency order** with `&&` between them.
- [ ] A runbook for the sweep: what it deletes, what it never deletes, how to read a run.
- [ ] A runbook for the scanner: enabling it, what `SKIPPED` versus `CLEAN` means, and what to do with
      an `INFECTED` row.
- [ ] The MCP note and the memory RESUME line.

**Acceptance Criteria:**

1. Both runbooks name the failure they exist to prevent, not only the procedure.
2. The scanner runbook states explicitly that `SKIPPED` is not `CLEAN`.
3. The sweep runbook states the distinction from `orphans.ts` and names both.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-60.1 — Video posters, and the media binary question.** #210 re-scoped. Extracting a poster
  needs `ffmpeg`/`ffprobe` in the runtime image; that is a deployment decision with a size and a
  CVE-surface cost, not a task. Once it exists, "a policy declares poster timing" is the S task #210
  described. · effort L · needs an owner decision first.
- **IDEA-60.2 — Multipart resumable uploads.** A presigned POST is one shot; a 200 MB video on a bad
  connection restarts from zero. The natural successor, and deliberately not in this milestone.
  · effort L
- **IDEA-60.3 — Perceptual dedupe.** Checksum dedupe catches identical bytes; two exports of one
  photograph at different qualities are two objects. · effort M
- **IDEA-60.4 — `UploadPolicy` per organisation.** The model has no `organizationId`, so a white-label
  instance cannot have its own policies. Not a defect today — policies are seeded — but it is the
  next thing a second customer asks for, and it is adjacent to #674. · effort M
- **IDEA-60.5 — A grant-issuance dashboard panel.** Quota consumption per organisation, sweep counts,
  scan verdicts. The data exists after this milestone; nothing reads it. · effort S

---

## Risks & open questions

1. ✅ **Answered 2026-09-04 — a real bucket, per D60.2.** The owner provides a dedicated bucket and
   a restricted key; three tests use it and skip loudly when it is absent.
2. **Which provider is production?** AC 1's enforcement is a provider behaviour, so record which
   provider each AC was proven against. Not bookkeeping: an emulator that enforces proves nothing
   about one that does not, and the reverse holds too.
3. **Scanning: enabled where?** Default-off is proposed (D60.3). If the client's deployment wants it
   on, the `FAILED` path becomes an availability question — uploads stop being usable when `clamd` is
   down. Say which side of that trade the instance is on. _(Owner input needed.)_
4. 🔴 **T60.10 is blocked on M58 T58.4, and this has been verified rather than assumed.** M35 unified
   field _types_, not compositions; reusable field sets are #193 in M58. If M58 and M60 run in
   parallel, the coordinator sequences T58.4 before T60.10 — it is a hard constraint, not a
   preference. If M58 is not scheduled, **T60.10 leaves this milestone** rather than growing a
   private field-set mechanism, which would be the second mechanism this whole task exists to
   prevent.
5. **The in-process path's long-term status.** This milestone keeps it as a first-class path. That is
   a maintenance cost paid forever, and it is the right call for a white-label product that must run
   without object storage — but it should be a stated decision rather than an accident.

**Definition of Done:**

- [ ] All ACs verified by reading, and by a second person's ability to follow them cold.
- [ ] The generated artefacts are regenerated **in dependency order** with `&&`, and committed with
      the change rather than in a follow-up.
- [ ] AC 2 is present verbatim: `SKIPPED` is not `CLEAN`, and it is stated where an operator reads a
      verdict, not only where one is written.
- [ ] No AI trace.

**Test notes:** Not test-bearing, with one exception: the generated-artefact check in the gate **is** the
test for the regeneration half, and it fails when an endpoint belongs to no bundle. Run the full gate
rather than the generator alone.
