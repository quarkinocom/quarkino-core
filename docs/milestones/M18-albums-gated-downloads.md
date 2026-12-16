# Milestone M18 — Media Albums & Gated Downloads (task breakdown)

> **STATUS: ✅ DONE (2026-08-12).** All 6 tasks shipped on `feat/albums-gated`
> (T18.1 `f2a2f82`, T18.2 `ccc3130`, T18.3 `10a95b9`, T18.4 `7ec15b7`,
> T18.5 `98d89e9`, T18.6 close-out). `ALBUM` field type (image/video/document,
> access public|members|lead), configurable document MIME policy, gated
> entry-scoped download endpoint, single-use IP-bound `DownloadGrant` lead flow.
> Full green gate: 174 files / 971 tests.

> Platform milestone after the content core (M13–M17). Adds a reusable **album**
> capability to the content engine — an ordered, typed collection of assets
> (images, videos, **or documents: PDF/Word/Excel/anything**) that can be attached
> **many times** to one content type, each under its own key ("image_album",
> "video_album", "attachments", "training_docs"…) so the frontend fetches each
> separately. Every album carries an **access level** — `public`, `members`
> (must be a logged-in customer), or `lead` (download in exchange for an
> email/form → tracked Lead + emailed file) — enforced by a secure, entry-scoped
> download endpoint. Rides the generic content engine (no per-type code): admin
> CRUD, validation, versioning (M16), inheritance (M14), public read all apply.

## Recap — goal (from → to)

**From:** the content engine has a `GALLERY` field — an ordered list of `IMAGE|VIDEO`
assets (`config.assetKind`, items `{ assetId, alt? }`) resolved to public `/media/:id`
proxy URLs (`content-view.ts` `resolveMediaValue`, `field-validation.ts` GALLERY case).
Documents are only supported as `RAW` assets uploaded through a **form** FILE field
(`media.service.ts` `uploadFormFile`, allowlist `FORM_FILE_MIME` = jpeg/png/webp/pdf).
The admin media library (`uploadMedia`) accepts **image/svg/video only** — no Word/Excel,
no generic documents. The public media proxy (`GET /media/:assetId`, `media.controller.ts`
`streamAsset`) is **fully public, no auth** and serves any asset by id. There is **no
gating** — nothing behind login, nothing behind an email/lead gate — and no per-album
metadata (title/caption per item).

**To:** a new **`ALBUM`** content-field type generalises the gallery: `config.assetKind`
∈ `IMAGE|VIDEO|FILE`, ordered items `{ assetId, title?, caption?, alt? }`, and
`config.access` ∈ `public|members|lead` (+ `config.leadFormKey?`, `config.allowedMime?`).
The admin media library accepts **documents** (stored as `RAW`) with a **configurable,
admin-editable** MIME allowlist (a Setting — never a hard-coded cap; supports any type on
demand). Public entry output resolves each album to a structured DTO (ordered items with
title/filename/mime/size + a per-item `downloadUrl` + the album `access`); a **gated album
never exposes a direct asset URL/id** — only the download endpoint. A secure, entry-scoped
**download endpoint** streams a file only when the access check passes: `public` → anyone,
`members` → `authenticate` (401 for guests), `lead` → a valid signed lead token minted
after the gate form is submitted (→ Lead created + file emailed + ops notified). All
document/gated downloads are served **forced-attachment** (`Content-Disposition`, `nosniff`,
locked CSP) so arbitrary uploads can never execute in our origin.

**Effort:** ~7–10 dev-days across 6 tasks. **Deps:** content engine + fields (M1), media/
assets (M3, `Asset`/`AssetKind.RAW`, `uploadMedia`, `/media` proxy), customer auth
(`authenticate`/`authenticateOptional`, auth.plugin.ts), Settings registry (M4), notifications
`notify()` (M10) + the lead/ops pattern (M7), the HMAC signed-token pattern (M16
`src/lib/preview/preview-token.ts`), public read pipeline (`content-read.service.ts`
`buildPublicEntry` + `content-view.ts` `resolveData`).

## Entry criteria

- M17 merged to `main` (done — MR !31, `962d2c9`).
- Green baseline: `lint`/`typecheck`/`build`/`npm test` (168 files / 941 tests)/`format:check`.
- Reusable patterns: field-type add + validation (M13 `add_taxonomy_field_type`
  `20260811171611`, `field-validation.ts`); media upload/dedupe/serve (`media.service.ts`,
  `media.controller.ts`, `media-view.ts`); typed Settings reader + seed (`getSeoDefaults`
  style, `prisma/seed/settings.ts`); HMAC signed token (`preview-token.ts`); `notify()` +
  co-located `*.events.ts` (M10/M11) + the M7 lead/ops notification; ETag/cache
  (`content.routes.ts` onSend); customer `authenticate` decorator.

## Exit criteria = Milestone DoD (expanded)

- [ ] A content type can carry **multiple `ALBUM` fields**, each with its own key/label and
      `config.assetKind` (`IMAGE|VIDEO|FILE`) + `config.access` (`public|members|lead`); the
      frontend receives each album separately in the entry payload.
- [ ] **Documents** (PDF/Word/Excel/…) upload through the admin media library as `RAW` assets,
      gated by an **admin-editable MIME allowlist Setting** (no hard-coded restriction — any
      type can be enabled on demand); dedupe-by-checksum still holds.
- [ ] Public entry output exposes each album as ordered items with `title`/`caption`/`filename`/
      `mimeType`/`sizeBytes` + a per-item **`downloadUrl`** + album `access`. A `members`/`lead`
      album **never leaks a direct `/media/:id` URL or the raw asset id**.
- [ ] The **download endpoint** enforces access in one place: `public` → open; `members` →
      `authenticate` (401 for a guest / inactive account); `lead` → a valid, short-lived,
      HMAC-signed lead token (bound to entry+field+index+email). All downloads are
      **forced-attachment** (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`,
      locked CSP) — never inline-rendered.
- [ ] The **lead** flow: submitting the gate (email + consent [+ optional form fields]) creates a
      tracked **Lead** and a **single-use `DownloadGrant`** (bound to entry+field+index+email+**IP**),
      **emails the tokenized link to the user**, and **notifies ops** (`notify()`), all idempotently.
- [ ] 🔒 The gated (lead) download link is **one-time-use** (consumed on first successful download),
      **expiring**, **unforgeable** (a 256-bit random token stored only as a hash), and **IP-bound**
      (the grant records the requester’s IP and the download is checked/logged against it). No IDOR (a
      token/URL for one entry+field+index can’t fetch another’s file); a draft/soft-deleted entry’s
      album is never downloadable publicly; arbitrary uploads can’t XSS our origin (forced attachment +
      nosniff + CSP); download endpoints are rate-limited.
- [ ] Album fields ride **versioning** (a snapshot restores the album) and **inheritance**
      (an inherited album resolves published-only); `prisma migrate diff` shows no drift.
- [ ] Idempotent seed (a sample content type with image/video/file albums + one gated),
      OpenAPI `content`/`media` additions + a documented download path, docs test, **full HTTP
      e2e**, full green gate; docs (README, this doc) + MCP + memory; **no AI trace**; then push + MR.

## Task dependency order

```
T18.1 (ALBUM field type + config + validation + admin attach)        ← foundation
   ├─ T18.2 (document uploads: configurable MIME allowlist Setting + RAW + proxy hardening)  ← deps 18.1
   └─ T18.3 (public album read DTO + gated URL/id stripping)          ← deps 18.1
          └─ T18.4 (gated download endpoint: public + members)        ← deps 18.1, 18.2, 18.3
                 └─ T18.5 (lead-magnet gate: Lead + token + email + ops notify)  ← deps 18.4
                        └─ T18.6 (seed + OpenAPI + full e2e + green gate + docs close-out)  ← deps all
```

## Effort roll-up

| Task  | Title                                                                   | Effort |
| ----- | ----------------------------------------------------------------------- | ------ |
| T18.1 | `ALBUM` field type + config (assetKind/access/leadForm) + validation    | L      |
| T18.2 | Document uploads: configurable MIME allowlist Setting + RAW + hardening | M      |
| T18.3 | Public album read DTO (+ gated URL/id stripping)                        | M      |
| T18.4 | Gated download endpoint (public + members, forced-attachment)           | L      |
| T18.5 | Lead gate: Lead + single-use IP-bound grant + emailed link + ops notify | L      |
| T18.6 | Seed + OpenAPI + full e2e + green gate + docs close-out                 | M      |

## 🔔 Notifications sweep (milestone-wide)

- **`lead` download requested** → **user**: email the file (or a tokenized download link) — the
  lead-magnet delivery (`notify()` new event `content.gated_download`). → **ops**: a new-lead
  notification (reuse the M7 lead/ops pattern) so sales sees the captured contact.
- **`members` download**: **no notification** (a pure access check). A "downloads per asset/day"
  admin report is IDEA-18.5 (analytics, not a notification).
- **Album content edits / uploads**: no notification (content-authoring, silent — consistent with
  M13–M16). Recorded decision.

## ✅ Locked decisions (owner, 2026-08-12)

1. **Album = a content field** (not a first-class model). Reuse the whole content engine — admin
   CRUD, validation, versioning, inheritance, public read. New field type **`ALBUM`**; the legacy
   `GALLERY` stays working (image/video, ungated) for back-compat.
2. **Three access levels:** `public` (anyone) · `members` (a logged-in ACTIVE customer — existing
   `authenticate`; "become a member" = register/login via OTP/Google, no new model) · `lead`
   (download in exchange for an email/form → tracked Lead + emailed file + ops notify).
3. **MIME allowlist is configurable, not hard-coded.** A `media_document_allowed_mime` Setting
   (admin-editable, sensible broad-but-safe default; `["*"]` allows any type) gates document
   uploads — "support any file type on demand." Safety is preserved by **forced-attachment +
   nosniff + CSP** on serve (never inline), plus existing SVG sanitisation.
4. **Gated (lead) download links are one-time-use, IP-bound, and unforgeable (owner, 2026-08-12).**
   A DB-backed **`DownloadGrant`** (not a stateless HMAC) holds a 256-bit random token **stored only
   as a SHA-256 hash**, bound to (entry, field, index, email) + the requester’s **IP**, with
   `expiresAt` and a `usedAt` consumed atomically on first successful download. The link works exactly
   once; a second attempt → 410/403. The download is verified/logged against the recorded IP (strict
   bind by default via a `gated_download_bind_ip` Setting, so it can be relaxed for mobile-IP churn).

---

### T18.1 — `ALBUM` field type + config + validation + admin attach `effort:L` · deps: M17

**Goal / why:** the reusable, gating-aware album primitive every later task builds on — one
content type can carry many albums, each single-kind and independently keyed.
**Personas:** 🗄️ Data · 🏛️ Architect · 🌐 API · 🔒 Security
**Current state:** `ContentFieldType` has `GALLERY` (IMAGE|VIDEO ordered assets, items
`{assetId, alt?}`, `config.assetKind`); validated in `field-validation.ts` (GALLERY case ~L313,
`collectMediaAssetIds` ~L144); field config is a generic JSON on the type↔field attachment.
**Target state:**

- New enum member **`ALBUM`** on `ContentFieldType` (migration `add_album_field_type`, hand-authored
  like `20260811171611_add_taxonomy_field_type`).
- Config shape (validated in the field-attach/normalize path): `assetKind: "IMAGE"|"VIDEO"|"FILE"`
  (default `IMAGE`), `access: "public"|"members"|"lead"` (default `public`), `leadFormKey?: string`
  (a real active Form, required-ish when `access==="lead"`), `allowedMime?: string[]` (optional
  per-album narrowing of the global Setting).
- Item value shape: ordered `[{ assetId, title?, caption?, alt? }]`. For `FILE` albums the asset
  must be a document (`kind ∈ RAW|SVG` — i.e. non-`IMAGE`/non-`VIDEO`, or any once T18.2 lands);
  for `IMAGE`/`VIDEO` the asset kind must match (reuse `validateMediaValue`).
- `collectMediaAssetIds` includes `ALBUM` items so media resolution + versioning see album assets.
- The admin content-type field CRUD accepts + validates the `ALBUM` config (schema + service).

**Affected files (likely):** `prisma/schema.prisma` (+ migration `add_album_field_type`),
`src/services/content/field-validation.ts` (ALBUM validate + collect), `src/models/content/
content-admin.{types,schemas}.ts` (config shape + field-type enum), `src/services/content/
content-field-admin.service.ts` (config normalize/validate, leadFormKey ref check like
`config.specFormKey`), `test/helpers/db.ts` (unaffected).

**Sub-tasks:**

- [ ] Add `ALBUM` to the enum + migration; regenerate; confirm no drift.
- [ ] Validate ALBUM items (kind match, title/caption strings, order preserved) + collect asset ids.
- [ ] Validate config (assetKind/access enums; `leadFormKey` → real active Form when `access=lead`).
- [ ] Admin field-type enum + config schema accept `ALBUM`.

**Acceptance Criteria (AC):**

1. A content type accepts **multiple** `ALBUM` fields with distinct keys (`image_album`,
   `video_album`, `attachments`, `training_docs`), each with its own `assetKind`/`access`.
2. A valid `IMAGE` album (`[{assetId,alt}]`) and a valid `FILE` album (`[{assetId,title,caption}]`)
   persist; item order is preserved on read.
3. An item whose asset kind mismatches `assetKind` (e.g. an image in a `FILE` album) → a field
   validation error (422), not a silent accept.
4. An item referencing a non-existent asset id → validation error.
5. `access` defaults to `public`; an invalid `access`/`assetKind` value is rejected by the schema.
6. `access==="lead"` with a `leadFormKey` that isn’t a real active Form → 400 (mirrors
   `config.specFormKey` validation).
7. `collectMediaAssetIds` returns album asset ids (so a versioned snapshot and media resolution
   include them).
8. 🔒 `title`/`caption`/`alt` are length-bounded strings; the config enums are closed sets; no raw
   asset id is trusted without an existence + kind check.

**Definition of Done (DoD):**

- [ ] all ACs verified (unit: validation happy/negative; integration: create a type with 3+ albums)
- [ ] migration applies + no drift; `ALBUM` modelled in the enum
- [ ] `GALLERY` behaviour unchanged (regression); typed config; no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace; matches the field-type handwriting

**Test notes:** unit-test the ALBUM validate branch (kind match, negative cases) + config
normalize (leadFormKey ref); integration create a content type with image/video/file albums.
**Risks / edge cases:** back-compat with `GALLERY` (keep both paths); a `FILE` album referencing a
future arbitrary-mime RAW asset (T18.2); depth/size of the album list (bound item count, e.g. ≤ 200).

---

### T18.2 — Document uploads: configurable MIME allowlist Setting + RAW + proxy hardening `effort:M` · deps: T18.1

**Goal / why:** let editors upload the actual files (PDF/Word/Excel/anything the owner needs)
into `FILE` albums, without a hard-coded type cap, and make serving them safe.
**Personas:** 🗄️ Data · ⚙️ DevOps · 🔒 Security · 🎨 UX
**Current state:** `uploadMedia` (`media.service.ts`) accepts image/svg/video only; documents only
enter via `uploadFormFile` (`FORM_FILE_MIME` hard-coded jpeg/png/webp/pdf). `streamAsset`
(`media.controller.ts`) serves any asset with an immutable cache, only SVG gets a locked CSP;
non-image types are **not** forced to download.
**Target state:**

- A **Setting** `media_document_allowed_mime` (group `media`) — a JSON string array, **admin-editable**,
  default a broad-but-safe set (`application/pdf`, `application/msword`,
  `…wordprocessingml.document` [.docx], `application/vnd.ms-excel`, `…spreadsheetml.sheet` [.xlsx],
  `…presentationml.presentation` [.pptx], `text/plain`, `text/csv`, `application/zip`). `["*"]`
  means "allow any type." Read via a typed reader (`getMediaUploadPolicy()` — `getSeoDefaults` style).
- `uploadMedia` accepts a document when its MIME is allowed by the policy (and not an image/video/svg
  handled by the existing pipelines) → stored untouched as a **`RAW`** asset (dedupe by checksum),
  with a document size cap Setting (`media_document_max_bytes`, default e.g. 25 MB).
- **Serve hardening (`streamAsset`):** for any non-`IMAGE` asset (RAW/document), set
  `Content-Disposition: attachment; filename="<originalName>"`, `X-Content-Type-Options: nosniff`,
  and a locked CSP (`default-src 'none'; sandbox`) so a downloaded/opened file never executes in our
  origin. Images/videos keep their current inline, cacheable behaviour.

**Affected files (likely):** `src/services/media/media.service.ts` (`uploadMedia` + policy),
`src/services/settings/*` + `src/repositories/setting.repository.ts` (typed reader),
`prisma/seed/settings.ts` (defaults), `src/controllers/media.controller.ts` (`streamAsset` hardening),
`src/models/media/media.schemas.ts` (admin upload docs), maybe `src/services/media/media.service.ts`
`FORM_FILE_MIME` left as-is (form path unchanged).

**Sub-tasks:**

- [ ] `media_document_allowed_mime` + `media_document_max_bytes` Settings + typed reader + seed.
- [ ] `uploadMedia`: allow policy-approved documents → `RAW` asset (dedupe, size cap).
- [ ] `streamAsset`: forced-attachment + nosniff + locked CSP for non-image assets.
- [ ] Admin upload schema/docs mention the configurable policy.

**Acceptance Criteria (AC):**

1. With the default policy, uploading a PDF, a `.docx`, and an `.xlsx` through the admin media
   library each creates a `RAW` asset (correct `mimeType`, `originalName`, `sizeBytes`); re-uploading
   identical bytes dedupes.
2. A type **not** in the allowlist is rejected (422 `UnsupportedMediaError`) — **until** an admin adds
   it to `media_document_allowed_mime`, after which the same upload succeeds (proves it’s configurable,
   not hard-coded).
3. `["*"]` policy accepts any MIME (still stored as `RAW`, still served forced-attachment).
4. A document over `media_document_max_bytes` → 413/422 (typed `MediaTooLargeError`).
5. 🔒 Serving a `RAW`/document asset sets `Content-Disposition: attachment`, `X-Content-Type-Options:
nosniff`, and a locked CSP; an uploaded `.html`/`.svg`-ish document can’t execute script when
   fetched from our origin. Images stay inline + cacheable (no regression).
6. Image/video/SVG uploads are unchanged (still pipeline-processed / sanitised).

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: upload each doc type; policy add/remove; oversize; header assertions)
- [ ] policy is a Setting (admin-editable), not a constant; typed reader; seed idempotent
- [ ] lint/typecheck/build/test/format green; no AI trace
      **Test notes:** integration upload with a fake storage (existing media tests pattern) asserting the
      asset kind/mime + response headers; a policy-driven allow/deny toggle.
      **Risks / edge cases:** MIME spoofing (validate the declared content-type; consider a magic-byte
      sniff as IDEA-18.6); very large files vs the multipart limit; keep `uploadFormFile` (form path)
      behaviour intact.

---

### T18.3 — Public album read DTO (+ gated URL/id stripping) `effort:M` · deps: T18.1

**Goal / why:** the frontend receives each album as a clean, ordered list it can render and lay out
per key — and a gated album leaks **nothing** downloadable.
**Personas:** 🌐 API · 🎨 UX · 🔒 Security
**Current state:** `buildPublicEntry` (`content-read.service.ts`) → `resolveData`
(`content-view.ts`) maps GALLERY assets to `{ url, … }` via `resolveMediaValue` using the batched
`assets` DTO map (public `/media/:id` URLs). No album metadata, no access notion.
**Target state:**

- Resolve each `ALBUM` field to `{ key, access, assetKind, items: [{ index, title?, caption?, filename,
mimeType, sizeBytes, kind, downloadUrl, previewUrl? }] }`.
- `public` album: `downloadUrl` = the album download endpoint (T18.4); for `IMAGE`/`VIDEO` also a
  `previewUrl`/render URL as today.
- `members`/`lead` album: expose item **metadata only** + `downloadUrl` (the gated endpoint) + `access`
  - a boolean like `requiresAuth`/`gate`. **Never** include the raw `assetId` or a `/media/:id` URL
    (so the bytes are unreachable except through the enforced endpoint). No image preview for gated
    albums in M18 (a blurred/low-res preview is IDEA-18.2).
- `downloadUrl` shape (entry-scoped, no asset id): `${baseUrl}/content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download`.

**Affected files (likely):** `src/services/content/content-view.ts` (album resolver),
`src/services/content/content-read.service.ts` (`buildPublicEntry` — pass typeKey/slug/baseUrl for
`downloadUrl`), `src/models/content/content-public.schemas.ts` (album item shape in `publicEntrySchema`).

**Sub-tasks:**

- [ ] Album resolver: metadata + per-item `downloadUrl` + `access`.
- [ ] Strip asset id / `/media` URL for `members`/`lead` albums.
- [ ] Extend the public entry response schema.

**Acceptance Criteria (AC):**

1. A public `IMAGE` album returns ordered items each with a render/`previewUrl` + `downloadUrl`,
   in the authored order.
2. A `FILE` album returns each item’s `title`/`filename`/`mimeType`/`sizeBytes` + `downloadUrl`.
3. A `members`/`lead` album returns items **without** any `assetId` or `/media/:id` URL — only
   metadata + `downloadUrl` + `access` (+ `requiresAuth`).
4. Multiple albums on one entry appear under their own keys and are independently consumable.
5. An inherited album (M14) resolves published-only (a draft parent’s album never leaks).
6. 🔒 The public payload for a gated album is not directly fetchable — asserting no `assetId`/proxy
   URL is present anywhere in the item.

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: public read of image/file/gated albums; ordering; no leak)
- [ ] response schema documents the album shape; typed DTOs; no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace
      **Test notes:** integration seeding an entry with a public image album + a members file album → assert
      shapes, ordering, and the absence of asset ids/`/media` URLs in the gated one.
      **Risks / edge cases:** ETag stability (the album DTO changes when items change — fine); large albums
      (bounded); back-compat — `GALLERY` output unchanged.

---

### T18.4 — Gated download endpoint (public + members, forced-attachment) `effort:L` · deps: T18.1, T18.2, T18.3

**Goal / why:** one enforced code path that turns an (entry, album, index) into a byte stream only
when the access check passes.
**Personas:** 🌐 API · 🔒 Security · ⚙️ DevOps
**Current state:** downloads only via the open, unauthenticated `/media/:assetId` proxy.
**Target state:**

- `GET /content/:typeKey/:slug/albums/:fieldKey/:index/download` (register under `/content`, e.g.
  `album.routes.ts` or in `content.routes.ts`). Uses `authenticateOptional` by default and enforces
  per the album’s `access`:
  - resolve the **published, non-deleted** entry by (typeKey, slug, locale?) → its `ALBUM` field by
    key → the item at `index` → the asset. 404 for any miss.
  - `access==="public"` → stream to anyone.
  - `access==="members"` → require a live ACTIVE customer (`authenticate`); **401** for a guest/inactive.
  - `access==="lead"` → require a valid lead token (T18.5); **401/403** otherwise.
  - Stream **forced-attachment** (`Content-Disposition: attachment; filename="<originalName>"`,
    `X-Content-Type-Options: nosniff`, locked CSP). `Cache-Control: private, no-store` for gated;
    a short public cache is acceptable for `public`.
- Rate-limit the endpoint (reuse the sensitive-route limiter) to deter scraping.

**Affected files (likely):** `src/controllers/album.controller.ts` (new), `src/routes/album.routes.ts`
(new) or `content.routes.ts`, `src/services/content/album-download.service.ts` (new — resolve +
authorize + fetch bytes via `getMediaStorage().getObject`), `src/models/content/*` (params schema),
`src/routes/index.ts` (if a new router).

**Sub-tasks:**

- [ ] Resolver: (typeKey, slug, fieldKey, index) → published entry → album → item → asset (404 chain).
- [ ] Access enforcement: public / members (`authenticate`) branches.
- [ ] Forced-attachment streaming + headers + `private,no-store` for gated.
- [ ] Rate-limit + register route + params schema.

**Acceptance Criteria (AC):**

1. A `public` album item downloads for a guest with `Content-Disposition: attachment` + the correct
   `filename` + bytes.
2. A `members` album item: **401** for a guest; **200 + bytes** for a logged-in ACTIVE customer; **401**
   for a deactivated/deleted account (session hardening still applies).
3. A wrong `index`, unknown `fieldKey`, non-`ALBUM` field, or a **draft/soft-deleted** entry → 404
   (no existence oracle beyond published content).
4. 🔒 **No IDOR:** the entry-scoped URL for entry A can’t return entry B’s file; the endpoint never
   accepts a raw `assetId`; a `members` file is unreachable without auth even if the asset id is known
   elsewhere (it isn’t emitted for gated albums).
5. 🔒 Every download is forced-attachment + `nosniff` + locked CSP; gated downloads are `private,
no-store` (never cached by shared caches).
6. Non-functional: the endpoint is rate-limited; streaming doesn’t buffer the whole file needlessly
   (pass through the storage stream/body).

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: public ok; members 401→200; draft 404; IDOR; header assertions)
- [ ] access enforced in the service (single path); typed; no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace
      **Test notes:** integration with the fake storage + a seeded published entry with a public and a
      members album; assert status codes, headers, and byte length; a cross-entry IDOR attempt.
      **Risks / edge cases:** locale disambiguation (default `en`; a `?locale=`); range requests / large
      files (basic full-stream in M18; range = IDEA); an asset deleted after publish (404, no dangling).

---

### T18.5 — Lead-magnet gate: Lead + single-use IP-bound grant + emailed link + ops notify `effort:L` · deps: T18.4

**Goal / why:** the classic "download in exchange for your email" — capture a lead, hand back a
**one-time-use, IP-bound, unforgeable** link, deliver the file, tell sales.
**Personas:** 🌐 API · 🔒 Security · 📊 Product · 🔔 Notifications
**Current state:** no gated-lead flow; leads exist via form submissions (M7 lead pipeline/ops
notifications) and `notify()` (M10); tokenized single-use links exist (newsletter unsubscribe, M7 T7.4).
**Target state:**

- New **`DownloadGrant`** model + migration `add_download_grant`: `id`, `entryId` (FK, Cascade),
  `fieldKey`, `itemIndex`, `email`, `requestIp`, `tokenHash @unique` (SHA-256 of a 256-bit random
  token — the raw token is never stored), `createdAt`, `expiresAt`, `usedAt?`, `usedIp?`, optional
  `submissionRef?` (link to the created lead/submission). Indexes on `tokenHash`, `entryId`.
- `POST /content/:typeKey/:slug/albums/:fieldKey/lead` (album `access==="lead"` only) with
  `{ email, name?, consent: true, itemIndex?, formData? }`:
  - validate (email format, `consent` required); if the album has a `leadFormKey`, validate `formData`
    against that form (reuse the form validation engine) → create a tracked **Lead** (reuse the
    form-submission/lead pipeline with a `GATED_DOWNLOAD` source; reuse over a new model).
  - generate a 256-bit random token, store `sha256(token)` in a `DownloadGrant` bound to
    (entry, fieldKey, itemIndex, email, **request IP**) with `expiresAt = now + gated_download_ttl`
    (Setting, e.g. 24h) and `usedAt = null`.
  - **email the user** the tokenized `downloadUrl` (`…/download?token=<raw>`) via `notify()`
    (`content.gated_download`) — never the raw bytes in the response.
  - **notify ops** of the new lead (reuse the M7 lead/ops notification).
  - respond 200 `{ ok: true }` (uniform, to avoid email enumeration).
- The T18.4 download endpoint, for a `lead` album + `?token=`: hash the token, look up the grant, verify
  it matches this (entry, fieldKey, itemIndex), is **not expired**, is **not used**, and (when
  `gated_download_bind_ip`) the **request IP equals `requestIp`**; then **atomically consume** it
  (`updateMany where usedAt IS NULL set usedAt=now, usedIp=ip` — a 0-row result = already used → 410),
  and stream. A second use → **410 Gone**; wrong/forged/expired/other-entry token → 403.

**Affected files (likely):** `prisma/schema.prisma` (+ migration `add_download_grant`),
`src/repositories/download-grant.repository.ts` (new — create + atomic consume),
`src/services/content/album-lead.service.ts` (new), `src/lib/tokens/*` (random token + sha256 helper,
mirroring the unsubscribe-token pattern), `src/controllers/album.controller.ts` (+ lead handler + token
branch in download), lead/form repos + `notify()` events (`*.events.ts` + registry),
`src/models/content/*` (lead body schema), Settings `gated_download_ttl` + `gated_download_bind_ip`
(+ seed).

**Sub-tasks:**

- [ ] `DownloadGrant` model + migration + repository (create; atomic single-use consume).
- [ ] Lead body validation (+ optional `leadFormKey` form validation) → create Lead + grant (bind IP).
- [ ] Random token + sha256 store; email the user the tokenized link (`notify()`).
- [ ] Ops lead notification (`notify()`), idempotent.
- [ ] Download endpoint: `lead` token branch — verify binding/expiry/IP + atomic consume + 410 on reuse.

**Acceptance Criteria (AC):**

1. `POST …/lead` with a valid email + consent on a `lead` album → 200 `{ ok: true }`, creates a Lead +
   a `DownloadGrant` (token stored only as a hash), sends the user email (queued), enqueues the ops
   notification.
2. The emailed `?token=` link downloads the file via the T18.4 endpoint **exactly once**; a **second**
   use of the same link → **410 Gone** (single-use, consumed atomically — concurrent double-clicks yield
   one success).
3. **IP bind:** with `gated_download_bind_ip` on, a download from a different IP than the grant’s
   `requestIp` → 403; `usedIp` is recorded on success.
4. An **expired** grant → 403; a **forged/tampered** token (no matching hash) → 403; a valid token for a
   **different** entry/field/index → 403 (binding enforced, no IDOR).
5. Missing `consent` or an invalid email → 422; posting to a non-`lead` album → 400/404.
6. If `leadFormKey` is set, `formData` is validated against that form; invalid → 422.
7. 🔒 The raw token is never stored (only its SHA-256) and never logged; the `POST` never returns bytes
   (no bypass); the grant is single-use, expiring, IP-bound; responses are uniform (no email enumeration).
8. 🔔 A user email + an ops notification fire exactly once per successful lead.

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: lead → grant → download once → 410; IP bind; expiry; tamper; IDOR; notify enqueued)
- [ ] token stored hashed; single-use consume is atomic; reuse of lead/notify pipelines; migration no drift
- [ ] typed; no `any`; parameterized; lint/typecheck/build/test/format green; no AI trace
      **Test notes:** integration mock the queue (`vi.mock` transactional email); assert a `DownloadGrant`
      row (hash, not raw), the round-trip download, the 410 on reuse (call twice), the 403 on a foreign IP
      (inject `x-forwarded-for` / request ip), and expiry via an injected clock.
      **Risks / edge cases:** IP churn (mobile) → the `gated_download_bind_ip` escape hatch; proxy IP
      resolution (trustProxy already configured — use `request.ip`); double-submit lead idempotency; GDPR/
      consent + IP storage (a personal datum — note retention); large-file email vs link (link only).

---

### T18.6 — Seed + OpenAPI + full e2e + green gate + docs close-out `effort:M` · deps: all

**Goal / why:** prove the album + gating contract end-to-end and close the milestone.
**Personas:** 🌐 API · 🧪 QA · ⚙️ DevOps · 📊 Product
**Current state:** the M13–M17 close-out pattern (`docs.test.ts`, swagger tags, e2e, README, MCP).
**Target state:** a sample content type with image/video/file albums (one `public`, one `members`, one
`lead`) in the seed (idempotent); OpenAPI documents the album item shape, the `…/albums/:field/:index/
download` path, and the `…/albums/:field/lead` path (+ the admin `ALBUM` config + document upload
policy); `docs.test.ts` asserts them + the public/gated posture. A **full HTTP e2e** (`albums-e2e.test.ts`):
create a type with 3 albums → upload an image + a PDF (+ a policy-added type) → author an entry → public
read shows the albums (gated one leaks no asset id) → public download works, members download is 401
for a guest / 200 for a customer → lead submit creates a Lead + a token that downloads → an injection/
IDOR attempt is safe. README media/album surface; MCP + memory updated; full green gate.

**Affected files (likely):** `prisma/seed/*` (+ wire into `prisma/seed.ts`),
`src/plugins/swagger.plugin.ts`, `test/integration/docs.test.ts`, `test/integration/albums-e2e.test.ts`
(new), `README.md`, this doc.

**Sub-tasks:**

- [ ] Seed a sample album-carrying content type + assets (idempotent).
- [ ] OpenAPI: album shape + download + lead paths + admin config/upload policy; `docs.test` assertions.
- [ ] Full e2e: upload → author → public read → public/members/lead download → IDOR-safe.
- [ ] README album/gated-download surface; MCP doc + memory; full green gate.

**Acceptance Criteria (AC):**

1. `/docs` documents the album item shape, the download path, and the lead path; the docs test asserts
   them + that the download/lead endpoints’ public/gated posture is correct.
2. The e2e deterministically covers: multi-album entry, image + document upload (incl. a policy-added
   type), public download, members 401→200, lead → Lead + token → download, and an IDOR/injection attempt.
3. Full green gate; docs + MCP + memory updated; no AI trace.

**Definition of Done (DoD):**

- [ ] green gate (lint + typecheck + build + `npm test` + format); e2e builds fixtures once (rate-limit safe)
- [ ] docs/MCP/memory updated; README surface added
- [ ] no AI trace; then push + MR (owner authorizes)
      **Test notes:** the e2e is the milestone anchor — album shape + access enforcement + lead round-trip +
      safety. **Risks / edge cases:** e2e request count vs the 100/min limiter (seed once in `beforeAll`);
      fake storage for uploads/downloads.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-18.1: Paid / tiered membership gate** — beyond `members` (any logged-in user), gate an album
  behind a subscription tier or a purchased product (ties commerce + gating). · later · L.
- **IDEA-18.2: Gated image previews** — a blurred/low-res watermarked preview for `members`/`lead`
  image albums (a public thumbnail without the full asset). · S–M.
- **IDEA-18.3: Signed time-limited CDN URLs** — instead of streaming through the app, mint short-lived
  S3 presigned URLs for large public/members downloads (offload bandwidth). · perf · M.
- **IDEA-18.4: Per-album ZIP download** — "download all" for an album as a streamed zip. · S.
- **IDEA-18.5: Download analytics** — count downloads per asset/entry/day for an admin report (+ top
  lead magnets). · platform · S.
- **IDEA-18.6: Magic-byte MIME sniff + AV hook** — verify declared content-type against file magic
  bytes, and an optional antivirus scan hook for arbitrary uploads. · security · M.
- **IDEA-18.7: Album cover + description** — an album-level cover asset + description (needs a small
  per-album config object beyond the field label). · S.
- **IDEA-18.8: Range requests / resumable downloads** — `Accept-Ranges` for large media/video. · S.

## Risks & open questions

> **Items 1–3 are RESOLVED — see "✅ Locked decisions".**

1. **Album model** — ✅ LOCKED: a content field (`ALBUM`), not a first-class model.
2. **Gate types** — ✅ LOCKED: `public` / `members` (login) / `lead` (email → Lead + emailed file).
3. **MIME policy** — ✅ LOCKED: configurable `media_document_allowed_mime` Setting (no hard-coded cap;
   `["*"]` allows all), safe-served forced-attachment.
4. **Open proxy vs gated files** — proposed: gated albums never emit the `assetId`/`/media` URL, and
   documents/RAW are served forced-attachment; a stronger option is to **block RAW at the public
   `/media/:id` proxy entirely** and route all document bytes through the album endpoint — confirm
   during T18.2/T18.4 whether any existing flow (e.g. admin viewing a form-submission PDF) relies on
   `/media/:id` for RAW.
5. **Lead storage** — proposed: reuse the form-submission/lead pipeline (source `GATED_DOWNLOAD`) over a
   new model. Acceptable, or a dedicated `GatedDownloadLead`?
6. **`members` = any logged-in user** — no tier/paywall in M18 (that’s IDEA-18.1). Confirm.
7. **Token delivery** — proposed: email a tokenized link (not the raw bytes) for `lead`; small files
   could be attached. Link-only OK?
8. **Versioning scope** — album field data is part of the entry `data` JSON, so it rides M16 snapshots
   automatically (a rollback restores the album). No extra work; confirm that’s the desired behaviour.
9. **Migration/back-compat** — additive enum + Settings + endpoints; `GALLERY` untouched; no data loss.
