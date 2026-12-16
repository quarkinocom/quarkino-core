# Milestone M36 — Media Policies & Attachments (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 13 of 13 issues closed. The status line below is the one this document carried while the milestone was built.
>
> Status: **APPROVED and briefed, 2026-08-28.** Every open question this document ended with is
> answered in `## Decisions taken, 2026-08-28`, and the answers are folded into the tasks they
> affect as numbered acceptance criteria. Read that section before any task.
>
> **T36.3 (presigned uploads) is deferred** — see D36.1, which also records the one
> acceptance criterion that keeps it an addition rather than a rewrite.
>
> Issues #48–#52 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T36.<n><letter>`.

## Recap — goal (from → to)

- **From:** media rules are two global settings (`media_document_max_bytes`,
  `media_document_allowed_mime`) plus whatever each of three upload paths decided for itself —
  `uploadMedia`, `uploadFormFile` and the UGC attachment service. A product photo and a passport scan
  are governed by the same two numbers. Nothing records under which rules an asset was accepted.
- **To:** named policies an operator creates once and selects wherever an upload happens, enforced
  server-side at the storage boundary; one polymorphic attachment table instead of six private JSON
  shapes; presigned direct-to-storage uploads; and managed renditions with batch regeneration.

**Effort:** L. **Deps:** M35 T35.2 (the item field-set drives per-attachment metadata), M33 T33.2
(policies are permission-gated). **Needed by:** M38, M40, M42 — each adds another upload path.

## What the Quark precedent actually shows

The epic calls media "the best product idea and the worst implementation". Both halves check out.

**The idea, and it is already a table.** `uploader_rules`:

| Column                                       | Ours                                                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `slug` (unique)                              | `key` — same                                                                                                                                     |
| `min_files` / `max_files` (tinyint)          | same                                                                                                                                             |
| `min_size` / `max_size` — **`float`, in MB** | ⚠️ **bytes as integer.** A float megabyte is an odd unit for a hard security limit; `10.0` MB is not a number of bytes anyone can assert against |
| `private` (bool)                             | same                                                                                                                                             |

**Two things that table does _not_ have, and both are gaps we must not inherit:**

1. **No allowed formats.** The extension list lives in an untyped **meta bag**
   (`UploaderRule::extensionsArray()` reads `$this->getMeta("extensions")`). The most
   security-relevant field of an upload policy is stored untyped and unvalidated. Ours is a
   first-class, schema-validated column.
2. **`uploader_attachments` has no `sort_order`** — `file_id`, `model_id`, `model_name`, `group` and
   nothing else. A gallery's order is therefore unstorable. And `group` is a bare
   `string(...)->index()` with no constraint, which is precisely why #49 says the free-form group
   names "made the data unqueryable". Ours are **declared per owner type**.

**The implementation mistake, read rather than recalled.** `Modules/Uploader/Services/ChunkedSaver.php`
writes each chunk to storage, then on the final chunk **pulls every chunk back down**, merges them
into a **local temp file** (`tempnam(sys_get_temp_dir(), 'merged_chunk_')`), and only then processes
it. Every byte therefore transits the application process twice, a local temp file exists per upload,
and an upload whose last chunk never arrives leaves both the chunks and the temp file behind. That is
the whole argument for T36.3.

**Also worth taking:** `versions` (the rendition set) is declared **per rule**, which is exactly the
shape T36.4 needs — a policy knows which renditions it implies.

## Entry criteria

- [x] M35 T35.2 merged (2026-08-28, !85) — the item field-set exists, so per-attachment metadata is
      not deferred.
- [x] Owner decision on T36.3 — **deferred**, see below.
- [x] Owner approves this breakdown.

## Decisions taken, 2026-08-28

Every open question this document ended with is answered here, before any code. A milestone is
handed to a session as a BRIEF, not as a plan with holes in it: a session that meets an unanswered
question either stalls or guesses, and guessing is how a codebase acquires its second way of doing
something.

Each decision is written with what it costs LATER, because three of the five are choices to build
less now — and building less is only safe when the thing you did build does not have to be undone.

### D36.1 — Presigned uploads (T36.3a/b/c) are deferred, and the door is held open

The epic itself says the in-process path "is acceptable for the current file sizes and is not
currently failing". Three tasks of real risk — presigned conditions, confirm consistency, an orphan
sweep — bought against a problem nobody has. **T36.3 leaves this milestone**, which takes it from
twelve tasks to nine.

**What this costs later, and how it is paid now.** A presigned upload enforces its policy at a
different moment: the browser sends the bytes straight to storage, and the server checks afterwards.
If `T36.1c` writes enforcement as something that only works while holding the request body, the
later work is a rewrite rather than an addition. So T36.1c gains an acceptance criterion:

> **AC (added):** enforcement is a pure function of `(policyId, declaredSize, declaredMime,
observedBytes)`, callable both from an in-process upload and from a later confirm step, with no
> reference to the HTTP request. A test calls it directly, with no request in scope.

That one line is what makes T36.3 additive whenever it is wanted.

### D36.2 — Deleting an attached asset is REFUSED, with its usages named

Not cascaded. Three reasons, and they agree:

1. **It is what content systems do.** The pattern across CMS products is to warn and list the
   references rather than to delete through them — Cascade CMS shows "which webpages are linking to
   that asset" and asks the operator to unlink first.
2. **It is already this repository's answer.** T35.2c refuses to remove an item field that still
   holds values, names the affected count, and audits the forced path. One rule in two places beats
   two rules.
3. **Content-addressed keys make cascade unsafe.** Two assets may share bytes through the checksum
   dedupe, so deleting the object because one asset went is how the other one breaks.

`GET /admin/media/:id/usages` names every owner type and id. A `force` flag proceeds and is audited,
in the same shape as `content.item_field_removed`.

### D36.3 — Policies are instance-wide, and would be overlaid rather than scoped

A policy is part of the MODEL of an upload, not a tenant's data — which is exactly why
`TABLE_SCOPE` classifies `ContentType` as global while its entries are scoped. `UploadPolicy` joins
it, with the reason recorded there.

**What this costs later.** If per-organisation policies are ever wanted, the shape is the
`OrganizationSetting` overlay (#153) — a tenant answering a key differently — never a scoping column
added to `UploadPolicy`. An overlay is additive; a scoping column rewrites every row and every read.
Recorded here so the later decision is not re-argued from scratch.

### D36.4 — The two global settings are seeded into a `default` policy and retired

`media_document_max_bytes` and `media_document_allowed_mime` become the seed values of a policy named
`default`, and the settings are removed. Keeping both would leave two sources of truth for one
number, which is the failure this milestone exists to end.

**The migration reads the current values rather than hardcoding them.** An instance that raised its
limit must keep the raised limit; a seed that writes the shipped default would silently lower it.
That is an acceptance criterion on T36.1a, not a note.

### D36.5 — Sizes are integer bytes

Confirmed. The document already argues it against the precedent's `float` megabytes: a hard security
limit expressed as `10.0` MB is not a number of bytes anyone can assert against.

## Exit criteria — the milestone DoD

1. An operator creates a named policy and selects it by name on a field; the server enforces exactly
   what the stored policy declares, looked up by id — never a client-supplied constraint.
2. Every asset records the policy it was accepted under.
3. One attachment table serves every domain, with declared group names and stable ordering.
4. Renditions are declared by policy and regenerable in batch without re-uploading.
5. Seeded defaults reproduce today's effective limits — nothing changes on upgrade.
6. Green gate on every commit; no AI trace.

## Task dependency order

```
T36.1a ─→ T36.1b ─→ T36.1c ─→ T36.1d
              │
              ├─→ T36.2a ─→ T36.2b ─→ T36.2c
              ├─→ T36.4a ─→ T36.4b
              └─→ T36.3a ─→ T36.3b ─→ T36.3c        (DEFERRED — D36.1)
```

## Effort roll-up

| Group                   | Sub-tasks | Effort |
| ----------------------- | --------- | ------ |
| T36.1 named policies    | 4         | L      |
| T36.2 attachments       | 3         | M      |
| T36.3 presigned uploads | 3         | L      |
| T36.4 renditions        | 2         | M      |
| **Total**               | **12**    | **L**  |

---

### T36.1a — The UploadPolicy model `effort:M` · deps: none

**Goal / why:** Make an upload rule a named object rather than two global numbers. Model and seed
only — no enforcement yet — so the seeded defaults can be proved to reproduce today's behaviour
before anything starts reading them.

**Personas:** 🗄️ Data · 🔒 Security · 📊 Product

**Current state:** `src/services/settings/media-settings.ts` holds `media_document_max_bytes` and
`media_document_allowed_mime` globally (plus `gated_download_ttl_hours`, `gated_download_bind_ip` for
M18). `Asset` records `kind`, `mimeType`, `sizeBytes`, `isPrivate`, `checksum` and a `variants` JSON
map — but nothing records the rules it was accepted under.

**Target state:** `UploadPolicy(key, name, description, minFiles, maxFiles, minBytes, maxBytes,
allowedMimeTypes, allowedExtensions, allowedKinds, isPrivate, renditionSet, titles)` +
`Asset.uploadPolicyId`. **Sizes in bytes as integers**, not float megabytes. Allowed formats are a
validated column, not a meta bag.

**Affected files (likely):** `prisma/schema.prisma` + migration, `prisma/seed/media.ts`.

**Sub-tasks:**

- [ ] Model `UploadPolicy`; `Asset.uploadPolicyId` nullable with an index.
- [ ] Seed default policies reproducing today's effective limits, derived **from the current settings
      values** so the seed cannot disagree with what it replaces.
- [ ] Per-locale display titles through the existing i18n mechanism.
- [ ] Backfill `Asset.uploadPolicyId` to the matching default policy where derivable, null otherwise.

**Acceptance Criteria (AC):**

1. Given the seed, then a policy exists whose limits equal the current `media_document_max_bytes` and
   `media_document_allowed_mime`, asserted against those settings rather than hardcoded.
2. Given `minBytes`/`maxBytes`, then they are integers — a test asserts no float size field exists.
3. Given `allowedMimeTypes`, then it is validated on write: an unparseable MIME is refused 422.
4. Given the migration, then existing assets keep working and the pre-existing suite passes unmodified.
5. Given a policy key, then it is unique and immutable after creation.
6. Given `maxFiles < minFiles` or `maxBytes < minBytes`, then the write is refused with a keyed 422.

**Acceptance Criteria (AC) — added 2026-08-28 (D36.4):**

7. Given an instance that changed `media_document_max_bytes` or `media_document_allowed_mime`, then
   the seeded `default` policy carries **its** values, read by the migration — never the shipped
   defaults. An instance that raised its limit keeps the raised limit.
8. Given the seeded `default` policy, then the two settings are removed in the same migration, so no
   number has two sources.

**Definition of Done (DoD):**

- [ ] All ACs verified; the seed derived from live settings
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 is the upgrade-safety net — write it as "the seeded policy equals the setting",
not as a literal.

**Risks / edge cases:** a policy that is stricter than an existing asset would make that asset
un-reuploadable. Backfill records history; it must not retroactively invalidate.

---

### T36.1b — Policy selection as field configuration `effort:M` · deps: T36.1a

**Goal / why:** A policy is chosen once, on the field, and applies everywhere that field is used.

**Personas:** 🎨 Admin experience · 🌐 API

**Current state:** IMAGE, GALLERY, ALBUM and form FILE fields carry their own ad-hoc config; nothing
names a policy.

**Target state:** An IMAGE/GALLERY/ALBUM/FILE field names its policy by key in its config; forms and
UGC attachment contexts do the same. Validated at definition-write time against the M35 registry's
config schema.

**Affected files (likely):** `src/services/content/config-validation.ts`, `src/services/fields/`,
`src/services/form/form-admin.service.ts`, `src/services/ugc/ugc-config.service.ts`.

**Sub-tasks:**

- [ ] `uploadPolicyKey` in the config schema of each media-bearing field type.
- [ ] Validate at definition-write time that the policy exists.
- [ ] Default policy per field type where none is named.

**Acceptance Criteria (AC):**

1. Given a field naming an unknown policy, then the definition write is refused 422 naming the key.
2. Given a field with no policy named, then the documented default applies and is tested.
3. Given a policy referenced by a field, then deleting it is refused with a keyed 409 naming the
   referencing fields.
4. Given a field's policy changed, then it applies to subsequent uploads only — existing assets keep
   their recorded policy.
5. Given a form file field and a UGC attachment context, then each names a policy the same way.

**Definition of Done (DoD):**

- [ ] All ACs verified across all three upload contexts
- [ ] Green gate; no AI trace

**Test notes:** AC3 is the referential-integrity case people forget on a config-only relation.

**Risks / edge cases:** a policy deleted while referenced silently reverts uploads to a default —
refuse instead.

---

### T36.1c — One enforcement path `effort:L` · deps: T36.1b

**Goal / why:** Collapse three upload paths into one enforcement point that reads the **stored**
policy by id. This is the security substance of the milestone.

**Personas:** 🔒 Security (the policy is the upload's security boundary) · 🧪 QA

**Current state:** `uploadMedia` and `uploadFormFile` in `src/services/media/media.service.ts` each
have their own checks; `src/services/ugc/ugc-attachment.service.ts` is a third. The M18 document path
adds magic-byte sniffing that the others lack.

**Target state:** One `enforcePolicy(policyId, file)` all three call: count, size, MIME **sniffed
from bytes not trusted from the header**, extension, kind, private flag. The client never carries
constraints, and there is no signed constraint blob round-tripping through the browser.

**Affected files (likely):** new `src/services/media/policy-enforcement.ts`,
`src/services/media/media.service.ts`, `src/services/ugc/ugc-attachment.service.ts`.

**Sub-tasks:**

- [ ] The single enforcement function, policy looked up by id server-side.
- [ ] Magic-byte sniffing for every path, not only documents.
- [ ] Route all three call sites through it; delete the per-path checks.
- [ ] A meta-test: no upload path writes an `Asset` without going through it.

**Acceptance Criteria (AC):**

1. Given a file whose declared MIME differs from its sniffed bytes, then it is refused — asserted with
   a real polyglot/renamed file, not a header edit.
2. Given a file exceeding `maxBytes`, then it is refused **before** the whole body is buffered.
3. Given a count outside `minFiles`/`maxFiles`, then it is refused with a keyed 422 naming the bound.
4. Given a client-supplied limit in the request, then it is ignored entirely — asserted by sending a
   larger one and still being refused.
5. Given each of the three upload paths, then the same file is accepted or refused identically.
6. Given a new upload path that bypasses the enforcer, then the meta-test fails naming it.
7. Given an accepted asset, then `Asset.uploadPolicyId` records the policy it passed.

**Acceptance Criteria (AC) — added 2026-08-28 (D36.1):**

6. Given the enforcement function, then it is a pure function of `(policyId, declaredSize,
declaredMime, observedBytes)` and holds no reference to the HTTP request — asserted by a test that
   calls it directly with no request in scope. This is what makes the deferred presigned path
   (T36.3) an addition rather than a rewrite.

**Definition of Done (DoD):**

- [ ] All ACs verified, per upload path
- [ ] 🔒 Security review recorded on the MR
- [ ] Green gate; no AI trace

**Test notes:** AC1 needs real fixture bytes — a PNG renamed `.pdf` and a file with a valid PDF header
and a script payload.

**Risks / edge cases:** AC2 is the one that matters operationally — a size check after buffering is a
memory-exhaustion vector, not a validation.

---

### T36.1d — Policy admin API `effort:M` · deps: T36.1c

**Goal / why:** The operator surface, permission-gated and audited.

**Personas:** 🎨 Admin experience · 🌐 API · 🔒 Security

**Current state:** Limits are edited as global settings.

**Target state:** `/admin/upload-policies` CRUD behind `media.config`, using the T30.6 `describeCrud`
kit, with localised titles.

**Affected files (likely):** new `src/routes/admin/upload-policies.routes.ts`,
`src/services/media/policy-admin.service.ts`.

**Sub-tasks:**

- [ ] CRUD + list; system policies non-deletable.
- [ ] Audit every policy change (it changes a security boundary).
- [ ] Endpoint scenarios via `describeCrud`.

**Acceptance Criteria (AC):**

1. Given a policy edited, then an `AuditLog` row records actor, policy and the before/after limits.
2. Given a seeded system policy, then delete is refused with a keyed 409.
3. Given a caller without `media.config`, then 403; anonymous, then 401.
4. Given a policy loosened, then it applies to subsequent uploads only.
5. Given `describeCrud`, then the generic classes pass unmodified.

**Definition of Done (DoD):**

- [ ] All ACs verified; audit asserted by reading the row back
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** the before/after in the audit row is what makes a loosened limit traceable.

**Risks / edge cases:** loosening a policy is a security-relevant act; it must be as auditable as a
permission grant.

---

### T36.2a — The Attachment join `effort:M` · deps: T36.1a

**Goal / why:** One queryable place for "this record's media", so search thumbnails, notification
imagery, exports and the sitemap stop needing to know each domain's private JSON layout.

**Personas:** 🗄️ Data · 🌐 API

**Current state:** Content entries hold `{ assetId }` inside JSON field values; albums hold ordered
item arrays; UGC attachments have their own service; case documents are their own model
(`CaseDocument`). No shared notion of a cover image exists.

**Target state:** `Attachment(assetId, ownerType, ownerId, group, sortOrder, metadata)` with
`(ownerType, ownerId, group, sortOrder)` indexed. Group names are **declared per owner type**, not
free strings — the gap `uploader_attachments` has.

**Affected files (likely):** `prisma/schema.prisma` + migration, new
`src/services/media/attachments/`.

**Sub-tasks:**

- [ ] Model + indexes; `sortOrder` is not optional.
- [ ] A registry of declared groups per owner type, following the house registry pattern.
- [ ] Boot guard: an undeclared group cannot be used.

**Acceptance Criteria (AC):**

1. Given an undeclared group name, then attaching is refused — group names are a closed set per owner
   type, asserted by a negative test.
2. Given a group, then its attachments have a stable order that survives insert and removal.
3. Given the index, then "this record's cover" is a single indexed lookup, asserted by the query plan.
4. Given a duplicate `(assetId, ownerType, ownerId, group)`, then it is refused.
5. Given the registry, then a boot guard fails on a duplicate group declaration.

**Definition of Done (DoD):**

- [ ] All ACs verified; query plan recorded
- [ ] Green gate; no AI trace

**Test notes:** AC1 is the whole difference from the precedent — write it first.

**Risks / edge cases:** free-form groups are the failure mode being avoided; the guard is the feature.

---

### T36.2b — attach / sync / detach and the content mirror `effort:M` · deps: T36.2a

**Goal / why:** One shared operation set, and keep content's JSON field values working by mirroring
into the attachment table the way `EntryReference` already mirrors reference fields.

**Personas:** 🗄️ Data · 🌐 API

**Current state:** `EntryReference` is the existing, working precedent for mirroring a JSON field
into a queryable join on write.

**Target state:** `attach`, `sync` (replace a group), `detach`, `detachAll`, `listByGroup`. Content
JSON stays authoritative; the attachment row is the derived index, reconciled on every entry write.

**Affected files (likely):** `src/services/media/attachments/`,
`src/services/content/entry-admin.service.ts`, `src/repositories/content/entry.repository.ts`.

**Sub-tasks:**

- [ ] The operation set with `sync` replacing a whole group atomically.
- [ ] Reconciler on entry write, modelled on the `EntryReference` reconciler.
- [ ] Backfill existing entries, albums, UGC attachments and case documents.

**Acceptance Criteria (AC):**

1. Given an entry whose media field changes, then the attachment rows for that group match the JSON
   exactly after the write — asserted by round-trip, both directions.
2. Given `sync`, then it is atomic: a failure leaves the previous group intact.
3. Given the backfill, then every existing asset reference produces an attachment row and the
   pre-existing suite passes unmodified.
4. Given an entry deleted, then its attachments are removed.
5. Given reordering in the JSON, then `sortOrder` follows.

**Definition of Done (DoD):**

- [ ] All ACs verified; the reconciler mirrors `EntryReference`'s shape
- [ ] Green gate; no AI trace

**Test notes:** AC1 must assert both directions — JSON → rows and rows-absent-when-removed.

**Risks / edge cases:** a mirror that drifts is worse than no mirror. Reconcile on every write, never
incrementally patch.

---

### T36.2c — Asset deletion rules `effort:S` · deps: T36.2b

**Goal / why:** Decide, once, what happens when an asset that is still attached is deleted.

**Personas:** 🗄️ Data · 🔒 Security

**Current state:** `Asset.isPrivate` exists (M22) and gated downloads check it; deletion semantics
across domains are per-service.

**Target state:** A documented rule — refuse while attached, or cascade — enforced in one place, with
an operator-visible list of what an asset is attached to.

**Affected files (likely):** `src/services/media/media.service.ts`, `src/routes/admin/media.routes.ts`.

**Decided 2026-08-28 (D36.2): REFUSE, with the usages named.** Not cascaded — content-addressed
keys mean two assets may share bytes, so deleting the object because one asset went is how the other
breaks. A `force` flag proceeds and is audited, in the same shape as `content.item_field_removed`.

**Sub-tasks:**

- [ ] `GET /admin/media/:id/usages` listing attachments.
- [ ] Refuse deletion while attached, naming the count; `force` proceeds and is audited.
- [ ] Enforce in one place.

**Acceptance Criteria (AC):**

1. Given an attached asset, when deletion is attempted, then the recorded rule applies and the
   response names the attachment count.
2. Given `usages`, then it lists every owner type and id the asset is attached to.
3. Given an unattached asset, then deletion removes both the row and the stored object.
4. Given deletion, then the storage object is removed only after the row, and a failure leaves no
   dangling row.

**Definition of Done (DoD):**

- [ ] All ACs verified; the rule recorded in `docs/`
- [ ] Green gate; no AI trace

**Test notes:** AC4 is the ordering that prevents a row pointing at nothing.

**Risks / edge cases:** content-addressed keys mean two assets may share bytes; deleting the object
must respect the checksum dedupe.

---

### T36.3a — Presigned grants `effort:M` · deps: T36.1c · ⏸️ **DEFERRED (D36.1)**

**Goal / why:** Stop routing bytes through the application process. Quark's chunked path merges via a
local temp file after pulling every chunk back — the failure this avoids.

**Personas:** 🔒 Security (a presigned grant is a capability) · ⚙️ DevOps

**Current state:** Uploads are multipart, handled in-process. Storage keys are already
content-addressed (`media/<sha256>.<ext>`) with checksum dedupe — the right foundation for a
confirm-based flow. The epic notes the current path is not failing.

**Target state:** `POST /media/uploads` returns a presigned grant for a named policy: target key,
method, expiry, and **storage-enforced** conditions for content length and content type derived from
the policy.

**Affected files (likely):** `src/lib/storage/s3-storage.ts`, new
`src/services/media/presign.service.ts`, `src/routes/media/`.

**Sub-tasks:**

- [ ] Presigned PUT/POST with policy-derived conditions enforced by the storage provider.
- [ ] Short expiry; grant recorded with its policy and requester.
- [ ] Rate-limited and permission-gated.

**Acceptance Criteria (AC):**

1. Given a grant, then its content-length and content-type conditions are enforced **by storage** —
   asserted by uploading an oversized object and having storage reject it.
2. Given an expired grant, then upload fails.
3. Given a grant for policy A, then it cannot be used to write outside A's key prefix.
4. Given a caller without permission for the policy's context, then no grant is issued.
5. Given the grant response, then it contains no long-lived credential.

**Definition of Done (DoD):**

- [ ] All ACs verified against real storage, not a mock
- [ ] 🔒 Security review recorded
- [ ] Green gate; no AI trace

**Test notes:** AC1 must hit real storage — a mocked presign proves nothing about enforcement.

**Risks / edge cases:** a grant whose conditions are not actually enforced by the provider is a blank
cheque. Verify per provider.

---

### T36.3b — The confirm step `effort:M` · deps: T36.3a · ⏸️ **DEFERRED (D36.1)**

**Goal / why:** Consistency is won or lost here: the server must verify the object before an `Asset`
becomes usable.

**Personas:** 🗄️ Data · 🔒 Security

**Current state:** N/A.

**Target state:** `POST /media/uploads/:id/confirm` verifies existence, size, checksum and **sniffed**
content type against the policy, then creates the `Asset`.

**Affected files (likely):** `src/services/media/presign.service.ts`, `src/services/media/media.service.ts`.

**Sub-tasks:**

- [ ] Verify against the stored policy, re-sniffing from the stored object.
- [ ] Checksum dedupe reusing the existing content-addressed logic.
- [ ] Idempotent confirm.

**Acceptance Criteria (AC):**

1. Given an object whose sniffed type violates the policy, then confirm fails and **no `Asset` row is
   created**, and the object is scheduled for removal.
2. Given confirm called twice, then it is idempotent — one asset.
3. Given a checksum matching an existing asset, then dedupe applies as it does today.
4. Given confirm for a grant that was never uploaded to, then it fails cleanly.
5. Given a successful confirm, then `uploadPolicyId` is recorded and renditions are queued.

**Definition of Done (DoD):**

- [ ] All ACs verified
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 is the one that stops storage becoming an unvalidated dumping ground.

**Risks / edge cases:** a confirmed-but-unverified object is worse than the in-process path it
replaces.

---

### T36.3c — Orphan sweep `effort:S` · deps: T36.3b · ⏸️ **DEFERRED (D36.1)**

**Goal / why:** Unconfirmed grants leave objects behind. Quark's chunk path left both chunks and temp
files; this is the same failure in a new shape, so it ships with its cleanup.

**Personas:** ⚙️ DevOps · 🗄️ Data

**Current state:** N/A. The worker and repeatable-job machinery exist.

**Target state:** A scheduled sweep removing objects for grants that expired unconfirmed, with a
documented window.

**Affected files (likely):** `src/lib/queue/queues.ts`, new worker,
`src/services/media/presign.service.ts`.

**Sub-tasks:**

- [ ] Grant records with status and expiry.
- [ ] Repeatable sweep job with a documented window.
- [ ] Metrics: count swept per run.

**Acceptance Criteria (AC):**

1. Given a grant expired unconfirmed, then after the window its object is removed and the grant row is
   marked swept.
2. Given a confirmed grant, then the sweep never touches its object — asserted directly.
3. Given the sweep run twice, then it is idempotent.
4. Given a sweep failure on one object, then the others still proceed.

**Definition of Done (DoD):**

- [ ] All ACs verified
- [ ] Green gate; no AI trace

**Test notes:** AC2 is the dangerous one — a sweep that deletes live assets is a data-loss bug.

**Risks / edge cases:** content-addressed dedupe means an "orphan" key may be shared with a live
asset. Check references before deleting bytes.

---

### T36.4a — Rendition sets declared by policy `effort:M` · deps: T36.1a

**Goal / why:** A policy already knows what it is for, so it should declare which renditions it
implies — the shape Quark's per-rule `versions` arrived at.

**Personas:** 📊 Product · ⚙️ DevOps

**Current state:** `src/services/media/image-pipeline.ts` derives the same variant set for every
context; `Asset.variants` is a JSON map.

**Target state:** Named renditions (`thumb`, `card`, `full`) with dimensions and format declared on
the policy; the pipeline reads them. Video posters included.

**Affected files (likely):** `src/services/media/image-pipeline.ts`, `src/services/media/video.ts`.

**Sub-tasks:**

- [ ] Rendition set on the policy, schema-validated.
- [ ] Pipeline reads the policy's set instead of a constant.
- [ ] Video poster as a declared rendition.

**Acceptance Criteria (AC):**

1. Given a policy declaring thumb/card/full, then exactly those variants are produced.
2. Given a policy declaring none, then no variants are produced and the original is served.
3. Given today's default policy, then the variant set is identical to what is produced now — asserted
   against the current constant.
4. Given a video policy with a poster rendition, then a poster is produced.
5. Given an invalid rendition spec, then the policy write is refused 422.

**Definition of Done (DoD):**

- [ ] All ACs verified; AC3 asserted against the existing constant
- [ ] Green gate; no AI trace

**Test notes:** AC3 is the no-change-on-upgrade proof.

**Risks / edge cases:** an unbounded rendition set is a CPU and storage multiplier. Cap the count.

---

### T36.4b — Batch regeneration `effort:M` · deps: T36.4a

**Goal / why:** Change a policy's renditions and rebuild without re-uploading — the reason
`Asset.uploadPolicyId` exists.

**Personas:** ⚙️ DevOps · 🎨 Admin experience

**Current state:** Variants are produced once at upload; there is no regeneration path.

**Target state:** An admin-triggered, queued regeneration scoped by policy, resumable and
progress-reporting.

**Affected files (likely):** new worker, `src/routes/admin/media.routes.ts`.

**Sub-tasks:**

- [ ] Queued job over assets of a policy.
- [ ] Progress + resumability; safe to re-run.
- [ ] 🔔 Notify the operator on completion, with counts.

**Acceptance Criteria (AC):**

1. Given a policy whose rendition set changed, when regeneration runs, then every asset of that policy
   gains the new variants and loses removed ones.
2. Given regeneration interrupted, then re-running completes without redoing finished work.
3. Given an asset whose original is missing, then it is skipped and reported, not fatal.
4. Given completion, then the operator is notified with processed/skipped/failed counts.
5. Given regeneration, then the originals are never modified.

**Definition of Done (DoD):**

- [ ] All ACs verified; the notification asserted
- [ ] Green gate; no AI trace

**Test notes:** AC5 deserves an explicit assertion — a regeneration that touches originals is
unrecoverable.

**Risks / edge cases:** regenerating a large library is a sustained CPU load; make it rate-limited and
interruptible.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-36.1 — Focal point per image:** store a crop anchor so renditions crop sensibly instead of
  centring. The single most common complaint about automated thumbnails · target M36 follow-up · effort S.
- **IDEA-36.2 — Virus scanning at the confirm step:** T36.3b already re-reads the object, which is the
  natural place to hand it to a scanner · target M36+ · effort M.
- **IDEA-36.3 — Per-policy storage backend:** let a policy name its bucket, so private documents and
  public images can live in different places with different retention · target M40 · effort M.
- **IDEA-36.4 — `fee_unit`-style measured media:** Quark's rules carry `cover_time` for video poster
  extraction; a policy could declare poster timing rather than defaulting · target M36 · effort S.
- **IDEA-36.5 — Attachment metadata from the item field-set:** once M35 T35.2 lands, an attachment's
  metadata is a field-set, so a "photographer" on a gallery item and on an attachment are one
  mechanism · target M36 · effort M.
- **IDEA-36.6 — Orphan asset report:** assets with no attachment after the mirror lands are either
  dead weight or a bug; a report makes the difference visible · target M43 · effort S.
- **IDEA-36.7 — Policy simulation endpoint:** given a policy and a file's metadata, answer "would this
  be accepted and why not" — turns an upload failure into a self-serve answer · target M36 follow-up · effort S.

## Risks & open questions

1. ~~**T36.3 is the one to question.**~~ **Answered 2026-08-28 — deferred (D36.1).** The risk it
   would have added is now the risk of building it later against an enforcement path that assumed a
   request body, which is why T36.1c gained AC 6.
2. **T36.1c is the milestone's security substance.** Three upload paths becoming one enforcement
   point is where a mistake would be a real vulnerability. The meta-test is what keeps a fourth path
   from appearing.
3. **The backfill in T36.2b touches every domain that holds an asset id.** Its correctness is proved
   by the pre-existing suite passing unmodified, not by review.
4. ~~**Open question:** refuse or cascade?~~ **Answered — refuse (D36.2).** It does differ by
   domain, and that is the argument FOR one rule: a per-domain answer is six rules nobody can
   summarise, and the one that gets it wrong deletes a case document.
5. ~~**Open question:** organisation-scoped policies?~~ **Answered — instance-wide (D36.3),** with
   the overlay shape recorded so the later decision is additive rather than a rewrite.
