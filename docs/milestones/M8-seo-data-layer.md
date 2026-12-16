# Milestone M8 — SEO data layer (task breakdown)

> **Planning artifact** (per `milestone-breakdown`). No feature code until the
> owner approves. This milestone gives the storefront the SEO **data** it needs
> to render `<head>` metadata, structured data, sitemap, and robots — the
> backend produces data; the Next.js frontend renders the tags.

## Recap

- **Goal (from → to):** Today every published entry already carries a free-form
  `Entry.seo` JSON blob that the public read passes through **raw** — no
  validation, no fallbacks, no image resolution — and there is **no structured
  data (JSON-LD), no sitemap, and no robots**. M8 turns that into a real SEO
  layer: a **typed, validated SEO object** with sensible fallbacks and a resolved
  (absolute, proxied) OG image; **site-wide SEO defaults** from settings;
  **JSON-LD** for Organization/WebSite (site-wide) and Product/Article/
  BreadcrumbList (per entry); and **sitemap + robots data** endpoints.
- **Effort:** ~1.5–2 weeks (6 tasks).
- **Depends on:** M1 (content engine + public read + `Entry.seo`), M2 (catalog
  product fields for Product JSON-LD), M3 (media proxy for OG image resolution),
  M4 (settings store for site-wide defaults + Organization data).

## Grounding (verified in code, 2026-08-10)

- **`Entry.seo Json?`** exists (`prisma/schema.prisma`: "{ title, description,
  ogImage, ... } — populated in M6"). It is **read raw** — `content-read.service.ts`
  → `seo: entry.seo == null ? null : asRecord(entry.seo)` — and written **without
  validation** (`entry-admin.service.ts` casts `body.seo` straight to JSON). The
  public schema types it as `nullableJsonObject` (`content-public.schemas.ts`).
- **Catalog reuses it:** `catalog-read.service.ts` calls `getPublishedEntry(
"product"|"collection"|"brand", slug, locale, baseUrl)`, so products/collections/
  brands already return `seo` — they'll inherit every M8 improvement for free.
- **`baseUrl` is already threaded** through the public reads (used to build
  proxied `/media/...` URLs), so resolving an OG image assetId → absolute URL fits
  the existing pattern (media fields already do this via `resolveData`).
- **Settings store (M4)** holds `legal_name`, `vat_number`, `legal_address`,
  social links, and logo assets — the raw material for Organization/WebSite
  JSON-LD and site-wide meta defaults. **No `seo_*` settings exist yet.**
- **No `sitemap`/`robots` anywhere** (`grep` clean). Public routes are registered
  in `src/routes/index.ts` with per-feature prefixes — a new `/seo` (or
  `/sitemap` + `/robots`) router slots in there.
- **Publish gating already exists:** the public read returns PUBLISHED-only
  entries, so "unpublished" is handled; M8 adds an explicit per-entry **`noindex`**
  that also drops an entry from the sitemap.

## ⭐ Owner decisions needed before coding (open questions)

1. **Sitemap / robots format.** Return **JSON data** for the frontend to render
   (`GET /sitemap` → `[{ loc, lastmod, changefreq?, priority? }]`; `GET /robots`
   → `{ rules, sitemapUrl }`), **or** have the backend serve ready
   `sitemap.xml` / `robots.txt` directly? The roadmap says "data the frontend
   renders" → _proposed: JSON data endpoints_ (frontend owns the XML/txt).
2. **JSON-LD delivery.** Embed per-entry JSON-LD **inside the existing public
   read** payload (e.g. `seo.jsonLd: [...]`), **or** a separate
   `GET /seo/jsonld/:typeKey/:slug`? _Proposed: embed_ (one round-trip; the
   frontend already fetches the entry).
3. **SEO field set.** Confirm the typed shape (aligned loosely with the Next.js
   Metadata API): `metaTitle`, `metaDescription`, `ogImage` (assetId), `ogType`,
   `canonicalPath`, `noindex` (bool), `keywords` (string[]), `twitterCard`. Any
   extras (per-locale overrides, `ogImageAlt`)? _Proposed: that set; per-locale
   is already handled by the entry's own `locale`._
4. **Backward-compatibility of existing `seo` blobs.** The current seed/entries
   store `{ title, description, ogImage }`. Proposed mapping: `title→metaTitle`,
   `description→metaDescription`, `ogImage→ogImage`, tolerated on read so nothing
   breaks; admin writes go through the new validated shape. Confirm.
5. **Frontend SEO contract.** Is there a field-name contract in the frontend
   project (the first client's repository) we must match exactly? If so,
   share it and I'll align T8.1 names before coding.

## Entry criteria

- [ ] M7 merged + green (done — MR !20 @ `913a6e6`).
- [ ] Owner has answered the 5 decisions above.

## Exit criteria (Milestone DoD)

- [ ] Every published entry/product returns a **validated, fallback-filled** SEO
      object (title/description always present) with an **absolute, proxied OG
      image** when set.
- [ ] Site-wide SEO **defaults** (title template, default description, default OG
      image, twitter handle) come from settings and fill gaps per entry.
- [ ] **JSON-LD** is available: Organization + WebSite (site-wide) and
      Product/Article/BreadcrumbList (per entry), valid schema.org shapes.
- [ ] **Sitemap** data lists every indexable published URL with `lastmod` and
      **excludes** `noindex`/unpublished; **robots** data comes from settings.
- [ ] Full green gate; `/docs` documents every new route; docs + MCP + memory
      updated; **no AI trace**.

## Task dependency order

```
T8.1 SEO schema + validation + fallbacks ──┬─ T8.2 OG-image resolution + settings defaults
                                           │
                                           ├─ T8.4 per-entry JSON-LD (Product/Article/Breadcrumb)
T8.3 Organization/WebSite JSON-LD (settings)┘
T8.5 sitemap + robots data
T8.6 OpenAPI + full e2e + gate + docs  ◀── all
```

## Effort roll-up

| Task | Title                                                    | Effort |
| ---- | -------------------------------------------------------- | ------ |
| T8.1 | Typed SEO field: schema, validation, read-time fallbacks | M      |
| T8.2 | OG-image resolution + site-wide SEO default settings     | M      |
| T8.3 | Organization + WebSite JSON-LD (from settings)           | S      |
| T8.4 | Per-entry JSON-LD: Product / Article / BreadcrumbList    | L      |
| T8.5 | Sitemap + robots data endpoints                          | M      |
| T8.6 | OpenAPI + full e2e + green gate + docs                   | M      |

---

### T8.1 — Typed SEO field: schema, validation, read-time fallbacks `effort:M` · deps: none (decisions 3,4)

**Goal / why:** Turn the free-form `Entry.seo` blob into a validated, predictable
object so the storefront always has a title and description to render.
**Personas:** 🗄️ Data · 🌐 API · 📊 Product · 🔒 Security
**Current state:** `entry-admin.service.ts` writes `body.seo` unvalidated; the
public read passes it through raw.
**Target state:** a typed SEO shape (decision 3) validated on admin create/update
(reject unknown keys, bad types, over-length meta) via a pure
`validateSeo`/`normalizeSeo` module; on public read, a `resolveSeo(entry,
defaults)` fills fallbacks (`metaTitle ← entry.title`, `metaDescription ← first
text field/excerpt`, `canonicalPath` default, `noindex` default false) and
tolerates the legacy `{title,description,ogImage}` blob (decision 4). Public
schema tightened from `nullableJsonObject` to the typed object.
**Affected files:** `src/services/content/seo/seo-validation.ts` (new),
`src/services/content/seo/seo-resolve.ts` (new), `entry-admin.service.ts`,
`content-read.service.ts`, `content-public.schemas.ts`, `content-entry.schemas.ts`.
**Acceptance Criteria (AC):**

1. Admin create/update with a valid SEO object persists it; an unknown key or a
   too-long `metaTitle`/`metaDescription` → 422 with a field message.
2. A published entry with **no** `seo` still returns `metaTitle` (= title) and a
   `metaDescription` fallback; `noindex` defaults to `false`.
3. A legacy `{title,description,ogImage}` blob resolves to the new shape without
   error (back-compat).
4. `canonicalPath`, `keywords`, `ogType`, `twitterCard` round-trip unchanged.
   **DoD:** unit tests for validate + resolve (valid, invalid, empty→fallback,
   legacy blob); integration test on the public read; green gate.
   **Risks:** breaking existing seeded `seo` — the legacy tolerance path covers it.

---

### T8.2 — OG-image resolution + site-wide SEO default settings `effort:M` · deps: T8.1, M3, M4

**Goal / why:** An OG image must be an absolute, cache-friendly URL, and every
page needs sane global fallbacks (brand title template, default share image).
**Personas:** 🌐 API · 🗄️ Data · 📊 Product
**Target state:** on public read, resolve `seo.ogImage` (an assetId) to the
absolute proxied `/media/:assetId/:variant` URL (reuse the media-resolution the
content fields already use), returning `ogImageUrl`. Seed **`seo_*` settings**
(group `seo`): `seo_default_title`, `seo_title_template` (e.g. `"%s · <brand name>"`), `seo_default_description`, `seo_default_og_image` (asset),
`seo_twitter_handle`; a `getSeoDefaults()` reader (beside `getCheckoutConfig`)
that `resolveSeo` merges under per-entry values.
**Affected files:** `src/services/content/seo/seo-resolve.ts`,
`src/services/settings/seo-settings.ts` (new), `prisma/seed/settings.ts`,
`content-read.service.ts`.
**Acceptance Criteria (AC):**

1. An entry with `ogImage = <assetId>` returns an absolute `ogImageUrl` under the
   request's base URL; an unset OG image falls back to `seo_default_og_image`.
2. `metaTitle` is wrapped by `seo_title_template` when the template is set (and
   the entry didn't supply a full title); a missing description falls back to
   `seo_default_description`.
3. Public `GET /settings` continues to expose only curated public keys (the new
   `seo_*` public ones included); non-public ones stay hidden.
   **DoD:** integration tests (asset→URL, default fallback, title template);
   seed test; green gate.
   **Risks:** an ogImage assetId pointing at a deleted asset → fall back to default,
   never a broken link.

---

### T8.3 — Organization + WebSite JSON-LD (from settings) `effort:S` · deps: M4

**Goal / why:** Site-wide structured data (brand identity + search box) that the
frontend embeds on every page.
**Personas:** 🌐 API · 📊 Product
**Target state:** a builder that assembles schema.org **Organization** (name,
url, logo, sameAs = social links, contact) and **WebSite** (name, url,
potentialAction search) from the settings store, exposed at `GET /seo/site` (or
folded into the existing public site-config if one exists). Tokenless, cacheable.
**Affected files:** `src/services/seo/site-jsonld.service.ts` (new),
`src/controllers/seo.controller.ts` (new), `src/routes/seo.routes.ts` (new),
`src/models/seo.schemas.ts` (new).
**Acceptance Criteria (AC):**

1. `GET /seo/site` returns valid Organization + WebSite JSON-LD populated from
   settings (name/logo/sameAs); missing optional settings are omitted, never
   `null`-filled.
2. Tokenless + cache-control; no admin-only data leaks.
   **DoD:** integration test asserting `@context`/`@type` and populated fields;
   green gate.
   **Risks:** none material.

---

### T8.4 — Per-entry JSON-LD: Product / Article / BreadcrumbList `effort:L` · deps: T8.1, T8.2, M2

**Goal / why:** Rich results for products (price/availability), journal articles,
and breadcrumb trails — the highest-SEO-value piece.
**Personas:** 🌐 API · 🗄️ Data · 📊 Product · 🧪 QA
**Target state:** a registry of per-content-type JSON-LD builders that the public
read invokes to attach `seo.jsonLd` (decision 2): **Product** (name, image, brand
from the brand reference, offers = price from `price_cents`/currency +
availability from the `availability` field, sku from `reference`), **Article**
(journal: headline, image, datePublished = `publishedAt`, author/publisher),
**BreadcrumbList** (Home → collection (from membership) → product; or type-based
trail). Unknown types attach none (never throw). Built server-side from the
already-resolved fields so the numbers match the storefront.
**Affected files:** `src/services/content/seo/jsonld/*` (registry + product/
article/breadcrumb builders), `content-read.service.ts`, `catalog-read.service.ts`
(ensure product detail carries it), public schemas.
**Acceptance Criteria (AC):**

1. A product entry returns a valid `Product` JSON-LD with `offers.price` (major
   units), `priceCurrency=EUR`, and `availability` mapped to a schema.org URL
   (InStock/OutOfStock/SoldOut per the piece state).
2. A journal entry returns `Article` JSON-LD with `datePublished` = `publishedAt`.
3. A product in a collection returns a `BreadcrumbList` reflecting the membership
   trail; a standalone entry returns a minimal trail (Home → self).
4. An entry of a type with no builder returns `jsonLd: []` (no error).
5. Prices/availability in JSON-LD **exactly match** the catalog card/detail
   figures (single source of truth — built from the resolved fields).
   **DoD:** unit tests per builder + integration on product/journal reads; green
   gate.
   **Risks:** price/availability drift — derive from the same resolved fields the
   catalog uses, never a second computation.

---

### T8.5 — Sitemap + robots data endpoints `effort:M` · deps: T8.1 (noindex), decision 1

**Goal / why:** Search engines need the full indexable URL set and crawl rules.
**Personas:** 🌐 API · ⚙️ DevOps · 📊 Product
**Target state:** `GET /sitemap` returns every **published, non-`noindex`** URL —
products, collections, brands, journal entries, and public singletons — each with
`loc` (absolute) + `lastmod` (`updatedAt`/`publishedAt`), paginated or chunked if
large; `GET /robots` returns crawl rules + the sitemap URL from settings
(`robots_allow`/`robots_disallow`, seeded). Format per decision 1 (JSON data by
default). A dedicated read query lists slugs/timestamps efficiently (no full
hydration).
**Affected files:** `src/services/seo/sitemap.service.ts` (new),
`src/repositories/content/entry.repository.ts` (a light `listIndexableEntries`),
`seo.controller.ts`, `seo.routes.ts`, `prisma/seed/settings.ts` (robots settings).
**Acceptance Criteria (AC):**

1. `GET /sitemap` includes a published product and excludes a draft one and a
   `noindex` one; each item has an absolute `loc` + `lastmod`.
2. New content types with public reads are included by configuration, not
   hard-coding one type at a time (data-driven where feasible).
3. `GET /robots` returns the disallow list + absolute sitemap URL from settings.
4. Both are tokenless + cacheable; neither exposes unpublished slugs.
   **DoD:** integration tests (published in / draft + noindex out, robots
   content); green gate.
   **Risks:** a huge catalog → keep the query lean (select slug/updatedAt only);
   chunk if needed.

---

### T8.6 — OpenAPI + full e2e + green gate + docs `effort:M` · deps: all

**Goal / why:** Close the milestone: document the SEO surface and prove it end to
end.
**Personas:** 🌐 API · 🧪 QA · 📊 Product
**Target state:** a `seo` Swagger tag + summaries on every new route; extend
`docs.test.ts` for the new tag + paths (`/seo/site`, `/sitemap`, `/robots`, and
the enriched content/catalog SEO shape); a full e2e: seed an entry with SEO →
public read returns resolved meta + ogImageUrl + jsonLd → it appears in
`/sitemap` (and a `noindex` one does not) → `/seo/site` + `/robots` populated from
settings. Docs (`README`, this doc) + MCP + memory updated; roadmap → M9 next.
**Acceptance Criteria (AC):**

1. `/docs` lists every M8 route with a summary + the error component; the docs
   test asserts the `seo` tag + key paths.
2. The full-flow e2e passes deterministically.
3. Full green gate; docs + MCP updated; no AI trace.
   **DoD:** green gate; docs/MCP updated; then push + merge (glab MR like !20).

---

## Delivery notes (2026-08-10) — M8 DONE, T8.1–T8.6 on `feat/seo-data-layer`

All six tasks shipped, per-task committed, **614 tests green** (lint + typecheck +
build + prettier + tests). Owner approved my proposed decisions (JSON sitemap/
robots; embed JSON-LD in `seo.jsonLd`; the proposed field set; legacy-blob
tolerant; no external frontend contract → Next.js-aligned names). Notes:

- **Typed SEO (T8.1):** `seo-validation.ts` (write) + `seo-resolve.ts` (read).
  Public `seo` is now a typed object, not a free-form blob; catalog inherits it.
- **OG + defaults (T8.2):** `ogImageUrl` resolved from the asset (batched); `seo_*`
  settings via `getSeoDefaults()`; title template wraps a bare title.
- **Site JSON-LD (T8.3):** `GET /seo/site` (Organization + WebSite) from settings;
  missing optionals omitted, not null-filled.
- **Entry JSON-LD (T8.4):** `entry-jsonld.ts` registry by content-type key
  (`product`, `blog-post`); Product offers/availability/brand, Article
  datePublished, BreadcrumbList from membership. Threaded `webUrl` through the
  content + catalog reads (URLs use `canonicalPath` else `/{slug}`; omitted when
  `webUrl` unknown).
- **Sitemap/robots (T8.5):** endpoints live under **`/seo/sitemap`** and
  **`/seo/robots`** (grouped with `/seo/site`), not top-level — data-driven off
  `contentType.isRoutable`; robots from `robots_disallow`/`robots_allow` settings.
- **Closer (T8.6):** docs test asserts the `seo` tag + 3 paths; `m8-e2e.test.ts`
  covers read → sitemap → site JSON-LD → robots.
- No Prisma migration this milestone (SEO rides the existing `Entry.seo` JSON;
  only new seed settings).

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-8.1: Served `sitemap.xml` / `robots.txt`** — if the frontend would rather
  proxy ready files than render JSON, add XML/txt renderers over the same data. ·
  M8/M9 · small.
- **IDEA-8.2: `hreflang` / multi-locale sitemap** — emit alternate-locale links
  once multiple locales ship. · later · medium.
- **IDEA-8.3: OG image auto-generation** — render a branded share image per
  product/article. · later · medium.
- **IDEA-8.4: Redirects map** — a settings/admin-managed 301 map surfaced for the
  frontend/CDN. · M9 · small–medium.
- **IDEA-8.5: Sitemap index + gzip** for very large catalogs. · later · small.

## Risks & open questions

1. **Format (T8.5)** — JSON data vs served XML/txt: see decision 1.
2. **JSON-LD delivery (T8.4)** — embed vs endpoint: see decision 2.
3. **Field names (T8.1)** — align with the frontend Metadata contract if one
   exists: see decisions 3 & 5.
4. **Legacy `seo` blobs (T8.1)** — tolerate + map on read: see decision 4.
