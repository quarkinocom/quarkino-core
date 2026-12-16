# Milestone M3 — Media & Content Hardening (task breakdown)

> **Planning artifact** (per `milestone-breakdown`). No code until the owner
> approves. Closes the content gaps found in the M1/M2 review: real media uploads
> (no URL entry), content-list filtering, and form-builder gaps.

## Recap

- **Goal (from → to):** Today IMAGE fields hold pasted URLs and the public content
  list has no field filtering. Target: **admins upload images/videos to our S3**
  (featured image + image album + video album + in-editor embeds), served as
  **cacheable, WebP-optimized S3 URLs**; the public content list gains **AND/OR
  field filtering**; the form-builder gains a **file-upload** field + submission
  export.
- **Effort:** ~2–2.5 weeks (9 tasks).
- **Depends on:** M1 (content engine, validation), M2 (product media fields).
- **Hard requirement (owner):** pasting a media URL is **not accepted** — all media
  is uploaded and stored on our S3.

## Owner requirements (verbatim intent)

- Product needs a **featured image**, an **image album**, and a **separate video
  album** (frontend handles video however it likes).
- Rich-text editor must upload embedded images/videos **to our server** too.
- **S3 implemented precisely & completely**; media uploaded to S3.
- Resources (list **and** single) return **S3 links**; frontend can keep **temporary
  caches**, and we serve **optimized formats** (e.g. PNG→WebP, smaller/lighter).

## Entry criteria

- [ ] M1 + M2 merged and green. S3 creds present in `.env` (Contabo, already added).

## Exit criteria (Milestone DoD)

- [ ] Admin uploads image/video via the API; the file lands in **S3**; the response
      returns an `Asset` with its public URL(s) including a **WebP** variant.
- [ ] Product **featured image / image album / video album** are asset-backed fields;
      the rich-text editor uploads embeds to S3.
- [ ] Public product/content reads return **S3 URLs** (WebP where applicable), with
      long/cacheable `Cache-Control` on content-hashed keys.
- [ ] Public content list supports **AND/OR field filtering**, injection-safe.
- [ ] Form-builder has a **file-upload** field; admin can **export** submissions.
- [ ] Full green gate; `/docs` documents every new route; docs/MCP updated.

## Task dependency order

```
T3.1 S3 service + Asset ─┬─ T3.2 image pipeline (WebP) ─┬─ T3.3 admin upload API ─┬─ T3.5 editor upload
                         │                              └─ T3.4 media field types ─┴─ T3.7 migrate + re-seed
                         └─ T3.8 form file-upload + export
T3.6 content list AND/OR filter  (independent)
T3.9 OpenAPI + e2e + gate + docs ◀── all
```

## Effort roll-up

| Task | Title                                                | Effort |
| ---- | ---------------------------------------------------- | ------ |
| T3.1 | S3 media storage service + `Asset` model             | M      |
| T3.2 | Image pipeline — WebP + sized variants (`sharp`)     | M      |
| T3.3 | Admin media upload API (image + video, multipart)    | M      |
| T3.4 | Asset-backed media field types (IMAGE/GALLERY/VIDEO) | L      |
| T3.5 | Rich-text editor media upload                        | S      |
| T3.6 | Public content list AND/OR filtering                 | M      |
| T3.7 | Migrate IMAGE fields to assets + re-seed media       | M      |
| T3.8 | Form-builder file-upload field + submission export   | M      |
| T3.9 | OpenAPI + e2e + green gate + docs                    | M      |

---

### T3.1 — S3 media storage service + `Asset` model `effort:M` · deps: M1

**Goal / why:** A clean, swappable storage layer over Contabo S3 and a first-class `Asset` record every piece of media resolves through.
**Personas:** 🗄️ Data · 🔒 Security · ⚙️ DevOps · 👨‍💻 DX
**Current state:** S3 creds sit in `.env` but nothing uses them; IMAGE fields hold raw URLs; no `Asset` table.
**Target state:** `S3_*` wired into `env.schema.ts`; `src/lib/storage/*` — an S3 adapter (AWS SDK v3 `S3Client`, path-style, Contabo endpoint) behind a small `MediaStorage` interface (`put`, `delete`, `publicUrl`, `signedUploadUrl?`); a Prisma `Asset` model.
**Asset model:** `{ id, kind (IMAGE|VIDEO), storageKey (content-addressed), mimeType, sizeBytes, width?, height?, durationSec?, originalName, checksum, variants Json ({ webp, thumb, card, full … } → keys/urls), createdAt, createdById? }`.
**Affected files:** `prisma/schema.prisma` (+migration), `src/lib/storage/s3.ts` + interface, `src/config/env.schema.ts`, `src/repositories/asset.repository.ts`.
**Sub-tasks:**

- [ ] Add `S3_*` to the env schema (required in prod; the values already exist in `.env`).
- [ ] `Asset` model + migration; asset repository (create/find/list/delete/countReferences).
- [ ] S3 adapter with **content-addressed keys** (`<sha256>/<name>.<ext>`) so identical bytes dedupe and URLs are cacheable/immutable.
      **Acceptance Criteria (AC):**

1. `put(buffer, mime)` stores the object in the S3 bucket under a content-hashed key and returns the key; `publicUrl(key)` returns the correct `S3_PUBLIC_BASE_URL/<key>`.
2. `delete(key)` removes the object; a delete of a missing key is a no-op (idempotent).
3. Credentials come **only** from env; nothing secret is logged (keys/urls are fine, tokens are not).
4. The adapter sits behind an interface so a future provider swap needs no caller change.
5. Boot fails fast if a required `S3_*` is missing in production.
   **DoD:** migration applies + idempotent; adapter integration-tested against the real bucket (a small put/get/delete round-trip, gated on creds) OR a mocked S3 for CI + one live smoke; 🔒 no secret in logs; green gate.
   **Test notes:** unit-test key derivation + url building (pure); one live S3 round-trip smoke (documented), mocked in CI.
   **Risks:** Contabo path-style + region quirks — pin `forcePathStyle:true`; verify public-read ACL / bucket policy.

---

### T3.2 — Image pipeline — WebP + sized variants (`sharp`) `effort:M` · deps: T3.1

**Goal / why:** Serve light, modern images; produce WebP + sizes on upload so the frontend just picks a URL.
**Personas:** 🗄️ Data · 👨‍💻 DX · 🔒 Security
**Current state:** none.
**Target state:** `src/services/media/image-pipeline.ts` using **`sharp`**: validate (mime, dimensions, size), **strip EXIF/metadata**, produce an optimized **WebP** plus sized variants (`thumb` ~200px, `card` ~600px, `full` ~1600px), store each in S3, and return the `variants` map recorded on the `Asset`.
**Affected files:** the pipeline service (+ tests), `package.json` (`sharp`).
**Sub-tasks:**

- [ ] Validate input (allow-list `image/jpeg|png|webp`; reject SVG or sanitize; max dimensions + bytes).
- [ ] Generate WebP + variants; preserve aspect ratio; never upscale.
- [ ] Persist variants to S3 (content-hashed) + record on the asset.
      **Acceptance Criteria (AC):**

1. A PNG/JPEG upload yields a `webp` variant plus `thumb`/`card`/`full`, all stored in S3, all recorded on the asset with width/height.
2. Variants never upscale beyond the original; aspect ratio preserved.
3. EXIF/orientation metadata is stripped; orientation is normalized.
4. An oversize (bytes or px) or disallowed type (e.g. SVG) is rejected with a clear 400/422.
5. The pipeline is deterministic — same input bytes → same variant keys.
   **DoD:** unit tests over sample images (a real small PNG fixture) asserting variants + WebP + dimension bounds; green gate.
   **Test notes:** use a tiny committed fixture image; assert variant count, mime, and that WebP is smaller than source for a photographic sample.
   **Risks:** `sharp` native binary in the Docker image — ensure the build installs it (already have python/make/g++ in the Dockerfile).

---

### T3.3 — Admin media upload API (image + video, multipart) `effort:M` · deps: T3.2

**Goal / why:** The admin endpoint that accepts a file, runs the pipeline, and returns an `Asset`.
**Personas:** 🌐 API · 🔒 Security · 👨‍💻 DX
**Current state:** none.
**Target state:** `@fastify/multipart` wired; `POST /admin/media` (image → pipeline; video → validate + store as-is, no transcode in M3), `GET /admin/media` (list, paginated, filter by kind), `GET /admin/media/:id`, `DELETE /admin/media/:id` (blocked if the asset is referenced). Admin-guarded.
**Affected files:** `src/routes/admin/media.routes.ts`, controller, `src/services/media/media.service.ts`, schemas.
**Sub-tasks:**

- [ ] Register multipart with sane limits (per-file size caps: image vs video).
- [ ] Route images through the pipeline; store videos (mp4/webm) as a single asset with `durationSec?` if cheaply probeable.
- [ ] Delete-guard: refuse to delete an asset still referenced by any entry/field.
      **Acceptance Criteria (AC):**

1. Only ADMIN can upload/list/delete; others get 401/403.
2. A valid image returns 201 with an `Asset` (kind IMAGE, variants incl. webp, public urls).
3. A valid video (mp4/webm, within cap) returns 201 with kind VIDEO + its S3 url.
4. A disallowed type or over-cap file → 400/422; nothing stored.
5. `DELETE` of a referenced asset → 409 with a message; an unreferenced asset deletes (and removes S3 objects).
6. Listing paginates and can filter by `kind`.
   **DoD:** e2e via `app.inject()` (multipart) for each AC; 🔒 admin-only + strict type/size validation; green gate; Swagger with examples.
   **Test notes:** inject multipart with a fixture image + a tiny fixture video; assert the asset shape + the S3 round-trip (mock S3 in CI).
   **Risks:** large uploads — cap sizes; stream to disk/S3, don't buffer huge videos in memory.

---

### T3.4 — Asset-backed media field types (IMAGE / GALLERY / VIDEO) `effort:L` · deps: T3.3

**Goal / why:** Replace URL-holding IMAGE fields with **asset-referenced** media, and add gallery/video field types so a product carries a featured image + image album + video album.
**Personas:** 🗄️ Data · 🌐 API · 🧪 QA · 📊 Product
**Current state:** IMAGE stores `{url, alt}` in `data`; no gallery/video field types.
**Target state:** `ContentFieldType` gains **`GALLERY`** and **`VIDEO`** (and IMAGE becomes asset-backed): `data` stores `assetId` (IMAGE/VIDEO) or an ordered `assetId[]` (GALLERY) + optional per-item alt. The validation engine checks the asset **exists and its kind matches**; the public read **resolves assetIds → `{ url, webp, variants, alt }`**. Product type: `featured_image` (IMAGE), `gallery` (GALLERY of images), `video_album` (GALLERY of videos).
**Affected files:** prisma enum (+migration), `field-validation.ts`, `config-validation.ts`, `content-view.ts` (resolve assets), `entry-mappers.ts`, catalog `catalog-view.ts` (card image from featured asset), the catalog seed field set.
**Sub-tasks:**

- [ ] Add `GALLERY`/`VIDEO` enum values; extend the validation engine (asset existence + kind via an injected resolver, like references).
- [ ] Extend the read/view layer to resolve assets to their URL set (prefer WebP).
- [ ] Add `featured_image` / `gallery` / `video_album` to the product content type.
      **Acceptance Criteria (AC):**

1. An entry with an IMAGE field storing a valid image `assetId` validates; a missing id or a VIDEO id in an IMAGE field → 422.
2. A GALLERY preserves item order and rejects a non-image asset in an image gallery.
3. Public read resolves each media field to `{ url, webp, variants, alt }` (S3 urls); the product card's image comes from `featured_image`'s WebP variant.
4. A VIDEO field resolves to the video's S3 url (+ `durationSec?`).
5. The validation resolver does **no** implicit trust — an assetId not in the DB fails.
   **DoD:** unit tests for the new field-type validation (existence + kind, gallery order) + integration for public resolution; green gate.
   **Test notes:** seed a couple of assets; assert entry validation + public resolution to S3 urls.
   **Risks:** back-compat — existing entries store `{url}`; T3.7 migrates them. Keep a tolerant read (accept legacy `{url}` OR an assetId) during migration.

---

### T3.5 — Rich-text editor media upload `effort:S` · deps: T3.3

**Goal / why:** Let the admin editor embed images/videos that live on **our** S3, not external URLs.
**Personas:** 🌐 API · 🔒 Security · 👨‍💻 DX
**Target state:** `POST /admin/media/editor` (multipart, image/video) → runs the same pipeline/storage and returns the **public S3 url** (+ assetId) for the editor to embed in a RICHTEXT field.
**Acceptance Criteria (AC):**

1. Admin-only; a valid image returns a WebP-served S3 url; a valid video returns its S3 url.
2. Disallowed type/size → 400/422.
3. The returned url is a stable, cacheable S3 url (content-hashed key).
   **DoD:** e2e inject; Swagger; green gate. (RICHTEXT stays trusted-admin; sanitization remains the separate IDEA.)
   **Risks:** editors may embed huge media — same caps as T3.3.

---

### T3.6 — Public content list AND/OR filtering `effort:M` · deps: M1

**Goal / why:** The public content list (`/content/:typeKey`) must filter by field values with **AND/OR** combinations (e.g. journal by category/tag), which the review flagged missing.
**Personas:** 🌐 API · 🗄️ Data · 🧪 QA · 🔒 Security
**Current state:** `/content/:typeKey` supports pagination only.
**Target state:** a small, safe **filter engine** (mirrors the catalog query approach) accepting field predicates — `eq`, `in`, `contains`, `range` — combined with **`and` / `or`** groups, compiled to **parameterized** jsonb SQL over `entries.data`; PUBLISHED-only; pagination preserved. Add jsonb indexes for hot content keys as needed.
**Affected files:** `src/repositories/content/content-query.repository.ts` (raw parameterized SQL), extend `content-read.service.ts` + `content.routes.ts` query schema.
**Sub-tasks:**

- [ ] Define + validate a filter query shape (whitelist operators; bound depth; validate values).
- [ ] Compile to parameterized SQL (values are bind params; field keys from a per-type whitelist or `data->>` with a safe key check).
- [ ] Support `and`/`or` grouping; keep it injection-safe (proven by a test).
      **Acceptance Criteria (AC):**

1. Filtering a journal list by `category = X` returns only matching published entries.
2. **AND**: two predicates both must hold; **OR**: either holds; a nested `{and:[…], or:[…]}` composes correctly.
3. `in` and `range` (e.g. date/number) work; an unknown operator → 400.
4. A malicious filter value injects nothing (parameterized) — proven by a test.
5. Drafts/soft-deleted never appear; pagination + total stay correct under filters.
   **DoD:** integration tests over seeded content for each operator + AND/OR + an injection probe; green gate; Swagger documents the filter shape.
   **Risks:** query-shape complexity — cap nesting depth and predicate count; keep the compiler in one small, well-tested function.

---

### T3.7 — Migrate IMAGE fields to assets + re-seed media `effort:M` · deps: T3.4

**Goal / why:** Move the existing placeholder URLs (M1 header/footer logos, M2 product media) onto the asset model so everything resolves through S3/WebP.
**Personas:** 🗄️ Data · ⚙️ DevOps · 📊 Product
**Target state:** seed placeholder images as **assets** (upload a few real placeholder files to S3, or create asset rows pointing at seeded keys); update the M1/M2 seeds to reference `assetId`s; catalog card image resolves via the featured asset's WebP. Idempotent.
**Acceptance Criteria (AC):**

1. After seeding, product cards + single reads return **S3/WebP** image urls (not the old placeholder `cdn.…` strings).
2. Header/footer logos resolve through assets.
3. Re-running the seed is idempotent (assets deduped by checksum/key).
   **DoD:** idempotency asserted; catalog + content read tests updated to expect asset-resolved urls; green gate.
   **Risks:** don't break existing tests that asserted the old placeholder url shape — update them deliberately.

---

### T3.8 — Form-builder file-upload field + submission export `effort:M` · deps: T3.3

**Goal / why:** Close the form-builder gaps: forms can't accept files, and admins can't export submissions.
**Personas:** 🌐 API · 🔒 Security · 📊 Product
**Current state:** form fields are text/choice/etc.; submissions are viewable but not exportable.
**Target state:** a **`FILE`** form-field type (public submit uploads through the media service, storing an asset ref in the submission snapshot, with type/size limits); admin **CSV export** of a form's submissions.
**Acceptance Criteria (AC):**

1. A form with a FILE field accepts a valid upload on submit (public, honeypot still applies); the submission stores the asset reference.
2. Disallowed type/oversize on a FILE field → 422 with a field-scoped error.
3. `GET /admin/forms/:id/submissions/export` returns a CSV of that form's submissions (admin-only).
   **DoD:** e2e for FILE submit (valid + rejected) + CSV export; 🔒 public upload strictly validated + size-capped; green gate.
   **Risks:** public upload abuse — strict caps, rate-limit the submit route, virus-scan is a candidate idea.

---

### T3.9 — OpenAPI + e2e + green gate + docs `effort:M` · deps: all

**Goal / why:** Close the milestone.
**Target state:** `media` Swagger tag on all media routes with examples; a full e2e (upload image → attach as a product's featured image → public read returns the WebP S3 url; a content-list AND/OR query); ratchet/notes; docs + MCP updated to "M3 done, M4 next".
**Acceptance Criteria (AC):**

1. `/docs` lists every media/editor/content-filter route with examples + the shared error component.
2. The full-flow e2e passes deterministically (S3 mocked in CI, one live smoke documented).
3. Full green gate; docs/MCP reflect M3 done.
   **DoD:** green gate; docs updated; no AI trace.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-M3.1: Video transcoding** — normalize uploads to web-friendly H.264/VP9 + poster frames (ffmpeg worker). M3 stores video as-is. · later · large.
- **IDEA-M3.2: Presigned direct-to-S3 uploads** — browser → S3 directly (bypassing our server for big files), with a confirm-callback. · optimization · medium.
- **IDEA-M3.3: On-the-fly image resizing** — a signed image proxy for arbitrary sizes instead of fixed variants. · later · medium.
- **IDEA-M3.4: RICHTEXT sanitization** (carried from M1 IDEA-1.1) — becomes more relevant now that editors embed media. · security · small. _Done 2026-09-28 as #1285 (BUG-CONTENT-01)._
- **IDEA-M3.5: Virus/malware scan** on public form uploads. · security · medium.
- **IDEA-M3.6: CDN in front of S3** — Cloudflare/Fastly for edge caching of media. · Ops · small.

## Risks & open questions

1. **Bucket public-read policy.** Confirm the Contabo bucket serves objects publicly at `S3_PUBLIC_BASE_URL` (the account-id:bucket path form). If not public, we need a signed-url or proxy read path — decide at T3.1.
2. **Caching.** Content-hashed keys + long `Cache-Control: public, max-age=31536000, immutable` on media objects give the frontend/CDN safe long caches; API JSON stays short-cached.
3. **`sharp`/native deps in Docker** — verify the image build; already have build tools in the Dockerfile.
4. **Video scope** — M3 stores + serves video; transcoding/posters are deferred (IDEA-M3.1). Confirm that's acceptable for launch.

---

## Decisions & additions (owner, 2026-08-06)

- **S3 serving = WE PROXY (not direct public links).** The bucket is public, but per
  best practice media is served through **our own domain** via a public
  `GET /media/:assetId/:variant?` route that streams from S3 (or 302-redirects) with
  **immutable, long `Cache-Control`** on content-hashed keys. Reasons: keeps the
  bucket URL/structure private, lets us control cache/CORS headers, add a CDN on our
  domain, and switch to signed access later without changing the frontend contract.
  `Asset.publicUrl` therefore returns **our `/media/...` URL**, not the raw S3 URL.
  (This resolves open question #1 — no direct bucket links in responses.)
- **Video** stored & served as-is in M3 (frontend handles playback). **Transcoding +
  poster frames are NOT needed** — the client will be instructed to upload
  web-friendly formats (H.264 MP4 / WebM). We still validate mime + size caps on upload.
- **Testing discipline (reaffirmed):** every task ships with its tests; **if a task
  touches an existing file that lacks tests, write those tests then.** No separate
  "coverage-gate milestone" — coverage grows with each task (a formal CI threshold
  can be locked in M8 Ops).
- **NEW — T3.10: Countries & provinces reference data.** We need a DB table of
  **countries + each country's provinces/states** (needed by addresses now and
  shipping zones in M5). See the new task below.

### T3.10 — Countries & provinces reference data + endpoint `effort:M` · deps: none

**Goal / why:** A reliable, seeded reference of countries and their subdivisions for
address forms (now) and shipping zones (M5, incl. the EU-free vs outside-EU rule).
**Personas:** 🗄️ Data · 🌐 API · 📊 Product
**Target state:** `Country { code (ISO 3166-1 alpha-2, PK), name, region?, isEu Boolean }`
and `Province { id, countryCode, code (ISO 3166-2), name }`, seeded from a maintained
**ISO 3166-1 / 3166-2** dataset; a public `GET /reference/countries` and
`GET /reference/countries/:code/provinces`; the `isEu` flag drives the EU-free
shipping rule. Idempotent seed.
**Data source:** seed from the **`country-state-city`** (or `iso-3166-2`) npm dataset
or the Debian `iso-codes` JSON — a static, versioned import committed to the seed;
document how to refresh it periodically. (No live third-party API at runtime.)
**Acceptance Criteria (AC):**

1. Seeding populates ~250 countries (alpha-2 + name + `isEu`) and their ISO-3166-2
   provinces/states; re-seeding is idempotent.
2. `GET /reference/countries` returns the list; `:code/provinces` returns that
   country's subdivisions (or empty for countries without formal subdivisions).
3. The `isEu` set matches the current 27 EU members (used by M5 shipping).
4. The existing address book's `countryCode` validates against this table.
   **DoD:** idempotent seed; endpoints + Swagger; cacheable (long cache — reference data
   rarely changes); tests (seed count + endpoint shape); green gate.
   **Risks:** subdivision completeness varies by country — accept the ISO dataset as the
   source of truth; note the refresh procedure.
