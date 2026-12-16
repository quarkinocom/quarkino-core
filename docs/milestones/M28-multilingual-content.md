# Milestone M28 — Multilingual Content & Data (task breakdown)

> Status: **DONE** (2026-08-18) — all 12 tasks (T28.1–T28.12) committed on `feat/multilingual-content`; full green gate. Deviations (accepted): term per-locale url-key deferred (terms addressed by slug); EntryVersion doesn't snapshot url_encode (rollback keeps the current stable key, D5c); urlEncode carries a cuid() client-default safety net; admin translate for the T28.8 models is served by the unified T28.9 surface (no bespoke per-model endpoints). T28.12 also fixed a latent M27 gap: the public entry/taxonomy read controllers now resolve the request locale in-handler (they previously read the unresolved `request.localeCode`, defaulting to `en`).

## Recap — goal (from → to)

- **From:** M27 gave us a fully localized _system_ surface — error messages, validation, notifications, and admin/user locale preferences are all catalog-driven and negotiated per request (`?locale` → `Accept-Language` → `preferredLocale`/`panelLocale` → default). But **domain data is still monolingual**: an `Entry` has a `locale` column yet its sister-in-another-language rows are unlinked; a `Term`/`Taxonomy`/`SpecKey`/`ContentType`/`Form`/`Coupon`/`Setting` label is one hardcoded string with no translations.
- **To:** every piece of author-managed content and reference data is properly multilingual — the storefront serves the negotiated locale (with graceful fallback), the admin can translate any record side-by-side, and "the same content in another language" is a first-class, linkable, discoverable thing. Categories, tags, specs, product/collection names, coupon copy, shipping names, and setting labels are all localizable **without a per-model migration each time**.

**Effort:** L (largest content milestone since M15/M17). ~12 tasks, ≈ 12–16 dev-days.
**Deps:** M27 (i18n Core) ✅ DONE + MERGED — provides the locale registry (`src/i18n/locales.ts`), enabled/default resolution + write-guard (`src/services/i18n/locale-settings.ts`), per-request negotiation (`request.localeCode`, `src/i18n/request-locale.ts`), `Content-Language`/`Vary` plugin, the message catalog, and the `en-XA` pseudo-locale QA net. M13 (Taxonomy), M15 (Specs), M1/M2 (Content/Catalog) provide the target models.

---

## Entry criteria (must be true to start)

- [x] M27 merged to `main`; locale negotiation writes `request.localeCode` on every request.
- [x] `getEnabledLocales()` / `getDefaultLocale()` / `assertEnabledLocale()` available and cache-backed.
- [x] Initial enabled set is `en` + `fa`, `en` default (owner-locked; more languages added later purely via data + trans files).
- [x] `Entry` already carries `locale` + `@@unique([contentTypeId, locale, slug])` and every content read path already threads a `locale` (verified in `entry.repository.ts`, `content-read.service.ts`, `content-page.service.ts`).

---

## Exit criteria = Milestone DoD (expanded)

1. **Sisterhood works end-to-end.** Every new `Entry` auto-gets a `translationGroupId` (D4); an `Entry` can be linked/unlinked to its translations at or after creation; the public entry read exposes the **availability resource** (`availableLocales`), and admin reads expose `availableLocales` + `missingLocales` (D6).
2. **Mapping works end-to-end.** Every small-model translatable field (enumerated in T28.2's registry) resolves to the negotiated locale on read, falls back to default when a translation is missing, and can be authored per-locale in the admin.
3. **One generic translation mechanism**, not N bespoke ones — a single storage + repository + batched-loader + admin-glue seam covers all small models; adding a new translatable field is a registry entry, not a migration.
4. **Nothing user-facing is monolingual by omission.** A milestone-level guard/inventory proves every enumerated translatable field is wired (mirrors M27's "nothing hardcoded" guard, adapted to "nothing untranslatable").
5. **No N×M explosion.** Adding a 3rd language later requires **zero schema changes** — only new translation rows / trans files. Verified by a test that enables a mock 3rd locale and round-trips a translated record.
6. **Performance NFR held.** Locale hydration for a list/detail read is O(1) additional queries (batched loader, not per-row N+1); public reads stay within their existing budgets; hot reads are cache-keyed by locale. Proven with EXPLAIN / query-count assertions.
7. **Fallback obeys D2.** _Attribute/label_ fields degrade default→base, never 500, never blank. _Whole-page Entry content_ does **NOT** cross-locale fallback: a missing-locale entry returns a 404-style `NotFoundError` **plus** `availableLocales`, and the front decides.
8. **`urlEncode` is live + stable + queryable (D5).** Every Entry and Term has a title-derived, indexed, percent-encoded `urlEncode`; public "fetch by url-key" endpoints resolve within the negotiated locale; editing a title after publish does **not** change the url-key (proven by test); the sitemap emits url-keys per locale.
9. **Docs + OpenAPI updated**, seed carries `fa` translations + url-keys for all seeded content/terms, green gate passes, no AI trace.

---

## Design decision to ratify (architectural — please approve in review)

**How to store the "mapping" translations for small models.** Three options; **T28.1 recommends Option B** and everything downstream assumes it unless you choose otherwise:

|                        | A — JSON map column per model                              | **B — one generic `Translation` table (RECOMMENDED)**                   | C — per-model sister rows                              |
| ---------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------ |
| Shape                  | add `nameI18n Json`, `descriptionI18n Json`… to each model | one table keyed `(entityType, entityId, field, locale) → value`         | duplicate each small model row-per-locale (like Entry) |
| New translatable field | migration each time                                        | **registry entry, no migration**                                        | migration each time                                    |
| Query/slug uniqueness  | awkward (JSON)                                             | clean (rows)                                                            | collides with existing unique indexes                  |
| Coupling               | bloats every model                                         | **isolated seam, clean core**                                           | heavy                                                  |
| Hydration cost         | free (colocated)                                           | 1 batched query per entity-type per request (cache-keyed)               | joins                                                  |
| Matches                | —                                                          | Quark's **Label module** spirit; our "clean core / low coupling" vision | Quark's **sisterhood** (we keep this for `Entry` only) |

**RATIFIED (owner, 2026-08-17): B (generic `Translation` table) for all small models + keep sisterhood for `Entry`** (row-per-locale is right when the _whole record_ — data blob, blocks, SEO, slug, url-key, spec values — differs by language, which is exactly `Entry`; it's overkill for a 3-field `Term`). _mapping = generic Translation table._ Chosen for: full standardization, backward-compat (no per-model churn), zero-migration new-language onboarding, and batched O(1) performance.

**Owner decisions locked this session (verbatim intent — binding):**

- **D1 — slug stays canonical, keys stay machine-stable.** Translate `name`/`description`/label copy; **do not** translate `Term.slug` or any `key`. Human-language URLs are served by the new `urlEncode` field (below), not by translating slugs.
- **D2 — NO cross-locale content fallback for Entry pages.** ⭐ _If `/about` is requested in English but the English entry does not exist, we must NOT serve the Persian one — showing a Persian About page on an English site is wrong._ The backend returns **"not available in this locale"** (404-style, `NotFoundError`) **plus the availability resource** (`availableLocales`) so the **frontend decides** what to do (offer the other language, redirect, show a notice). The only difference from a plain 404 is the availability payload. → drives T28.5.
  - _This applies to whole-page Entry content only._ **Label/attribute fields** (term name, spec label, setting label, shipping/type names, coupon copy) **still fall back** default→base so an attribute is never blank — a fallback label is standard; a fallback _page_ is not.
- **D3 — Setting translation = labels + SELECT option labels only.** Setting **values** (URLs, secrets, numbers) are never translated; a public setting whose value is _copy_ (e.g. a tagline) becomes a registered translatable field explicitly, never by default.
- **D4 — Sisterhood auto-fills on entry creation.** ⭐ Every new entry gets its `translationGroupId` **automatically** at create time (its own singleton group). The admin can, at creation time or later, **link** an entry to an existing one as its translation. → drives T28.3 + T28.4.
- **D5 — NEW first-class `urlEncode` (a.k.a. "link") field — queryable, distinct from `slug`.** ⭐ For **everything listable/single-gettable** (Entry = content/product/collection/brand, and Term = category/tag), a URL-encoded key **derived from the human title/name** that the **frontend and sitemap use to fetch** the resource. Requirements: (a) generated from the title on save; (b) **queryable/indexed** — public "fetch by urlEncode" is a first-class read; (c) **stable / backward-compatible** — it does NOT silently change when the title is edited after publish (regenerate only on explicit request), so existing links/sitemaps never break; (d) unique per `(resource-scope, locale)`; (e) percent-encoded, URL-safe. → drives the new **§ URL-key** design + T28.3/T28.5/T28.6.
- **D6 — `availableLocales` / `missingLocales` are a first-class resource.** ⭐ Public read exposes **which other locales this resource exists in** (so the front can offer a language switch). Admin read exposes **exists + missing** so the panel can send the editor to _edit_ an existing translation or _create_ a missing one. → drives T28.5 (public) + T28.4/T28.9 (admin).

**Cross-cutting NFRs (owner-emphasised, apply to every task's DoD):** ① fully **standard** approach · ② **backward-compatible** for future development (additive columns, stable url-keys, versioned cache keys) · ③ **new languages add with zero schema change** (data/trans-files only) · ④ **performance is critical** — every localized read is batched (no N+1), indexed, and cache-keyed by locale; proven with query-count/EXPLAIN assertions.

---

## § URL-key (`urlEncode`) — cross-cutting design (D5)

A resource has three distinct addressing fields after M28; keeping them separate is the standard, backward-compatible choice:

| field                      | who sets it                                 | mutable?                   | purpose                                                                                             |
| -------------------------- | ------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------- |
| `slug`                     | admin (machine-ish, existing)               | rarely                     | internal/admin addressing; unique per `(type, locale)`; **unchanged by M28**                        |
| **`urlEncode`** (NEW)      | auto from `title`/`name`, admin-overridable | **stable after publish**   | the **public fetch key** the frontend + sitemap use; percent-encoded human title; queryable/indexed |
| `translationGroupId` (NEW) | server, auto                                | never (except link/unlink) | ties sisters together (Entry only)                                                                  |

**Generation:** a shared pure util `buildUrlKey(title, { existing?, locale })` → NFC-normalise → trim → collapse whitespace to a single separator → strip unsafe chars → `encodeURIComponent` the human string (Persian titles survive as `%…` sequences) → ensure uniqueness within scope by suffixing `-2`, `-3`… on collision. Deterministic + side-effect-free (unit-testable in isolation).

**Stability (backward-compat, D5c):** `urlEncode` is generated **once** on first save. Editing the title later does **not** regenerate it (existing links must never break); an explicit admin action (`regenerateUrlKey: true`, or editing the field directly) is the only way to change it, and doing so is audited. On DRAFT-before-first-publish an auto-refresh from title is allowed; once `publishedAt` is set it freezes.

**Query surface:** public `GET /{type}/by-url/{urlEncode}` (Entry) and `GET /taxonomy/{key}/terms/by-url/{urlEncode}` (Term) resolve a resource **by url-key within the negotiated locale**. For Entry it's an indexed column lookup; for Term (mapping-based) it's an indexed `Translation`-row lookup (`entityType, field='urlEncode', locale, value`). Sitemap (M8) emits `urlEncode`-based URLs per locale.

**Scope:** Entry (content, products, collections, brands, landing — all Entries) + Term (categories, tags). Non-addressable resources (Setting, Coupon, ShippingMethod, SpecKey…) get **no** `urlEncode` — they are never fetched by a public URL segment.

---

## Task dependency order

```
T28.1  Translation storage engine (generic table + repo + batched loader + cache)   ─┐
T28.2  Translatable-field registry + resolve/merge/validate seam                     ─┤ foundation
T28.3  Entry sisterhood: translationGroupId + migration + backfill + repo helpers    ─┘
        │
        ├── T28.4  Entry translation admin API (create/link/unlink/list sisters)
        ├── T28.5  Entry public locale surface (availableLocales + fallback)
        │
T28.2 ──┼── T28.6  Mapping i18n — Taxonomy + Term
        ├── T28.7  Mapping i18n — Specs (Form/Group/Key + option labels)
        └── T28.8  Mapping i18n — ContentType / Form / Coupon / Shipping / Setting
                    │
                    ├── T28.9   Admin side-by-side translation UX API + coverage report
                    ├── T28.10  Seed fa translations + coverage dashboard widget
                    └── T28.11  Notifications sweep + missing-default-locale guard
                                 │
                                 └── T28.12  OpenAPI + e2e + perf + green gate + docs close-out
```

## Effort roll-up

| Task  | Effort |     | Task   | Effort |
| ----- | ------ | --- | ------ | ------ |
| T28.1 | M      |     | T28.7  | M      |
| T28.2 | M      |     | T28.8  | L      |
| T28.3 | M      |     | T28.9  | M      |
| T28.4 | L      |     | T28.10 | S      |
| T28.5 | M      |     | T28.11 | S      |
| T28.6 | M      |     | T28.12 | M      |

---

### T28.1 — Translation storage engine (generic table + repository + batched loader + cache) `effort:M` · deps: none

**Goal / why:** One normalized place to store every small-model translation so adding a translatable field is a registry entry, not a migration. This is the mapping engine the whole milestone rides on.
**Personas:** 🏗️ Architect · 🔒 Security · ⚡ Performance · 🧰 Maintainer
**Current state:** No translation storage exists for domain data. `Term.metadata Json` reserves "future i18n" but nothing uses it. M27 catalogs cover _system strings_ only (`src/i18n/messages/**`), not author content.
**Target state:** A `Translation` table `(entityType, entityId, field, locale) → value` with a repository and a **batched loader** (`loadTranslations(entityType, ids[], locales[])` → nested map) so a list read hydrates every row's translations in **one** query, plus a per-`(entityType, locale)` Redis cache with targeted busting on write.
**Affected files (likely):** `prisma/schema.prisma` (+`Translation` model), `prisma/migrations/<ts>_add_translation_table/migration.sql`, `src/repositories/i18n/translation.repository.ts` (new), `src/lib/cache/translation-cache.ts` (new), `test/integration/translation-store.test.ts` (new).
**Sub-tasks:**

- [ ] Add `Translation { id, entityType String, entityId String, field String, locale String, value String, createdAt, updatedAt }` with `@@unique([entityType, entityId, field, locale])`, `@@index([entityType, entityId])` (batched hydration), `@@index([entityType, locale])` (coverage scans), and `@@index([entityType, field, locale, value])` (**reverse lookup — fetch a Term by its `urlEncode` value within a locale, D5**).
- [ ] Hand-author the migration SQL; `prisma migrate deploy` → `generate` → `migrate status` clean.
- [ ] Repository: `upsertTranslation`, `deleteTranslation`, `deleteForEntity(entityType, entityId)` (cascade on parent delete — called from parents' delete paths), `findForEntity`, and the batched `loadTranslations(entityType, ids, locales)`.
- [ ] Redis cache keyed `i18n:tr:<entityType>:<locale>` (or per-entity for large sets — pick by cardinality; document the choice), busted on any upsert/delete for that `(entityType[, entityId])`.
- [ ] `value` stored as text; JSON-typed fields (e.g. SELECT option arrays) are handled by the registry's serializer in T28.2, not here.
      **Acceptance Criteria (AC):**

1. Given a translation upsert for `(term, <id>, name, fa) = "کفش"`, When `findForEntity(term, <id>)` runs, Then it returns the fa value; a second upsert for the same tuple **updates** (no dup, unique index holds).
2. Given 50 terms and locales `[fa]`, When `loadTranslations(term, ids, [fa])` runs, Then exactly **one** SQL query executes (assert via query spy / `$on('query')`), returning a `Map<id, Map<field, value>>`.
3. Given a cached `(term, fa)` set, When any term translation is upserted, Then the cache key is busted and the next load reflects the new value (no stale read).
4. Given `deleteForEntity(term, <id>)`, Then all fields×locales for that entity are removed in one statement.
5. **Security:** `value` is treated as opaque author text — never interpolated into SQL (parameterized), never used as a cache-key segment unescaped; `entityType`/`field` are constrained to the registry allow-list at the service layer (T28.2), never free-form from a request.
6. **Perf:** the unique index supports point upserts; the `(entityType, entityId)` index supports the batched `IN (...)` load; EXPLAIN shows index usage, no seq scan on the hot path.
   **Definition of Done (DoD):**

- [ ] all ACs covered by `translation-store.test.ts` (incl. the single-query assertion).
- [ ] migration applies with no drift; `migrate status` clean; schema comment explains the table's role.
- [ ] cache busting proven; no `any`; typed repository; matches neighbor repo style.
- [ ] 🔒 no injection surface; 🧰 doc-comment on the table + loader; no AI trace.
      **Test notes:** integration (real DB) for the store + query-count; unit for the cache key/bust logic.
      **Risks / edge cases:** cache granularity (per-locale bucket vs per-entity) — choose by measured cardinality; very large `entityType` (e.g. all settings) should use per-entity keys to avoid a hot mega-key.

---

### T28.2 — Translatable-field registry + resolve/merge/validate seam `effort:M` · deps: T28.1

**Goal / why:** A single declarative source of truth for **which `(model, field)` pairs are translatable**, their kind (plain text / rich text / JSON option-list), and their length/shape validation — plus the pure helper that merges base-column values with translations for a negotiated locale (with fallback). This keeps the mechanism out of every service.
**Personas:** 🏗️ Architect · 🧰 Maintainer · 🔒 Security · 👤 UX
**Current state:** No registry. Each model exposes its base string columns directly in its mappers.
**Target state:** `src/i18n/translatable.ts` exporting `TRANSLATABLE` — e.g. `{ term: [{ field: "name", kind: "text", maxLength: 200 }, { field: "description", kind: "text" }], specKey: [{ field: "label" }, { field: "unit" }, { field: "options", kind: "json-labels" }], ... }` — and pure helpers: `resolveField(base, translations, field, locale, defaultLocale)` (translation → default → base), `mergeRecord(baseRow, loaded, entityType, locale, defaultLocale)`, `validateTranslationValue(entityType, field, value)`.
**Affected files (likely):** `src/i18n/translatable.ts` (new), `src/services/i18n/translate.service.ts` (new — write-side: validate + assertEnabledLocale + upsert via T28.1), `test/unit/translatable.test.ts` (new), `test/integration/i18n-batch-e.test.ts` (new — the milestone guard).
**Sub-tasks:**

- [ ] Author `TRANSLATABLE` covering every model in scope (Entry handled by sisterhood, so NOT here): `contentType.name`; `taxonomy.name/description`; `term.name/description`; `specForm.name/description`; `specGroup.name/description`; `specKey.label/unit/options(labels)`; `form.title/description/ackSubject/ackHeadline/ackBody`; `coupon.description`; `shippingZone.name`; `shippingMethod.title/description`; `setting.label` + `setting.config` SELECT option labels. (Slugs/keys excluded per D1.)
- [ ] Pure `resolveField` + `mergeRecord` (fallback chain: requested locale → default locale → base column; never empty).
- [ ] `validateTranslationValue` enforces kind + maxLength + (for `json-labels`) that the translated option set matches the source option **values** 1:1 (translate labels, not the value set).
- [ ] Write-side service: `assertEnabledLocale(locale, "locale")` (reuse M27), registry membership check, validate, then `upsertTranslation`.
- [ ] **Milestone guard test** (`i18n-batch-e`): assert every `(entityType, field)` in `TRANSLATABLE` is actually wired into a public read mapper (scan the read services for a `mergeRecord(...entityType...)` call, or maintain a wired-list the test cross-checks) — the "nothing untranslatable by omission" guarantee (DoD #4).
      **Acceptance Criteria (AC):**

1. Given a base term `{name:"Shoes"}` + fa translation `{name:"کفش"}`, When `resolveField` runs for `fa`, Then `"کفش"`; for `de` (no translation), Then default/base `"Shoes"`; never `""` or `undefined`.
2. Given a translation write for a `(model, field)` **not** in the registry, Then the write-side service rejects with a `ValidationError` (keyed) — free-form fields can't be written.
3. Given a translation write for a **disabled** locale, Then 422 via `assertEnabledLocale` (reuses M27 behavior + key `locale.not_enabled`).
4. Given a `json-labels` write whose option values don't match the source key's `options`, Then rejected (you may relabel, not re-shape).
5. Given a `text` write exceeding `maxLength`, Then rejected with the field + `{max}` param.
6. **Guard:** the `i18n-batch-e` test fails if any registered field lacks a wired read path (fails CI, exactly like M27's hardcoded-string guard).
7. **Security:** registry is the allow-list; a request can never cause a write to an arbitrary `entityType/field`; rich-text (`kind:"rich"`, if used) is sanitized on the same path as base content (reuse existing content sanitizer — no new XSS surface).
   **Definition of Done (DoD):**

- [ ] pure helpers 100%-branch unit-tested (fallback matrix incl. missing/empty/disabled locale).
- [ ] guard test green and demonstrably red if a field is un-wired (prove by temporarily un-wiring in a scratch run).
- [ ] write-side validation + security ACs covered; keyed errors (no hardcoded strings — respects M27 guard).
- [ ] 🔒 allow-list enforced; 🧰 adding a field = one registry line (documented); no AI trace.
      **Test notes:** unit for helpers; integration for write-side + guard.
      **Risks / edge cases:** `json-labels` for `SpecKey.options` and `Setting.config` SELECT options need a stable value↔label contract; document it. Keep `kind:"rich"` only if a translatable field is actually rich text (currently none are — all are short labels/plain copy), else drop to avoid dead sanitizer paths.

---

### T28.3 — Entry sisterhood (`translationGroupId`) + `urlEncode` column + shared URL-key generator `effort:M` · deps: none (parallel with T28.1/2)

**Goal / why:** Two Entry-schema additions that ship together (one migration): (a) **sisterhood** so per-locale rows link into a group (D4), and (b) the **`urlEncode`** public fetch-key derived from the title (D5). Plus the shared, pure `buildUrlKey` util that Term (T28.6) reuses.
**Personas:** 🏗️ Architect · ⚡ Performance · 🔍 SEO · 🔒 Security · 🧰 Maintainer
**Current state:** `Entry` has `locale` + `@@unique([contentTypeId, locale, slug])`, but sister rows are **unlinked** and there is no title-derived public fetch key (the front currently addresses by `slug`). Quark links translations with an indexed `sisterhood` token.
**Target state:**

- `Entry.translationGroupId String` (indexed, cuid) — sisters share one id; **auto-assigned on create (D4)**. Repo helpers `findSisters`/`findSisterInLocale`/`assignGroup`/`joinGroup`/`leaveGroup`.
- `Entry.urlEncode String` (indexed, unique per `(contentTypeId, locale)`) — generated from `title` via `buildUrlKey`, **stable after publish (D5c)**, admin-overridable.
- `src/lib/url-key.ts` — pure `buildUrlKey(source, { existing?[] })` (NFC → normalise → `encodeURIComponent` → collision-suffix), unit-tested, reused by Term.
- Backfill: each existing entry gets its own group id **and** a `urlEncode` derived from its current title (unique-suffixed).
  **Affected files (likely):** `prisma/schema.prisma` (Entry +`translationGroupId` +`urlEncode`, indexes), `prisma/migrations/<ts>_add_entry_translation_group_and_url_key/migration.sql`, `src/lib/url-key.ts` (new), `src/repositories/content/entry.repository.ts` (helpers + include on create + findByUrlEncode), `src/services/content/entry-admin.service.ts` (assign group + generate/freeze url-key), `test/unit/url-key.test.ts` (new), `test/integration/entry-sisterhood.test.ts` (new).
  **Sub-tasks:**
- [ ] Schema: `translationGroupId String @map("translation_group_id")` + `@@index`; `urlEncode String @map("url_encode")` + `@@unique([contentTypeId, locale, urlEncode])` + `@@index([contentTypeId, locale, urlEncode])`.
- [ ] Migration: add both cols nullable → backfill `translation_group_id = id` and `url_encode` from title (dedupe within `(contentTypeId, locale)`) → `SET NOT NULL` on both. Hand-authored SQL.
- [ ] `src/lib/url-key.ts`: pure generator (deterministic, no I/O); caller supplies the existing keys in scope for collision-suffixing.
- [ ] `createEntry` assigns a fresh group id when none supplied; accepts an explicit group id + locale when creating-as-translation (T28.4); generates `urlEncode` from title.
- [ ] **Stability**: on update, `urlEncode` is NOT regenerated from a changed title once `publishedAt` is set, unless `regenerateUrlKey:true` or an explicit `urlEncode` is passed (audited). Pre-publish DRAFT may auto-refresh.
- [ ] Repo `findByUrlEncode(contentTypeId, locale, urlEncode)` (indexed) for the public fetch-by-url-key (T28.5).
- [ ] One-locale-per-group is a service-layer invariant (T28.4); document that the existing slug-unique index does not enforce it.
- [ ] Ensure `EntryVersion` snapshots include `urlEncode` (add to the snapshot columns) so rollback restores the url-key; group id is row metadata (document).
      **Acceptance Criteria (AC):**

0. Given a title `"سلام دنیا"`, When `buildUrlKey` runs, Then a percent-encoded URL-safe key; given a collision in scope, Then a `-2`/`-3` suffix; deterministic for the same input; no I/O. Given a new entry, its `translationGroupId` is auto-set and `findSisters` returns `[itself]` (D4).
   0b. Given a **published** entry whose title is later edited, When saved without `regenerateUrlKey`, Then `urlEncode` is **unchanged** (D5c backward-compat); with `regenerateUrlKey:true`, Then it regenerates + audits.
1. Given the migration runs on a DB with N existing entries, Then all N have a non-null unique `translationGroupId` (each its own group) **and** a non-null `urlEncode` unique within `(contentTypeId, locale)`; no two share one; no data loss.
2. Given a new entry created via admin, Then it gets a fresh `translationGroupId` and `findSisters(groupId)` returns exactly `[itself]`.
3. Given two entries sharing a group in `en`+`fa`, When `findSisterInLocale(groupId, "fa")` runs, Then the fa row (one indexed query); `findSisters` returns both ordered deterministically (e.g. by locale).
4. **Perf:** `findSisters`/`findSisterInLocale` hit `@@index([translationGroupId])` (EXPLAIN: index scan, no seq scan).
5. **Integrity:** soft-deleting one sister (`deletedAt`) does not remove others; `findSisters` can filter deleted; hard delete of a group member leaves the group otherwise intact.
6. **Security:** `translationGroupId` is server-assigned/validated — a client cannot inject an arbitrary group id to hijack another content type's entries (T28.4 validates same-contentType membership).
   **Definition of Done (DoD):**

- [ ] migration applies + backfills + NOT NULL with zero drift; `migrate status` clean; re-runnable idempotence considered.
- [ ] repo helpers typed + indexed; create-path assigns groups; ACs covered by `entry-sisterhood.test.ts`.
- [ ] 🔒 group membership can't cross content types; ⚡ index proven; no AI trace.
      **Test notes:** integration incl. the backfill (seed rows before, assert after) + EXPLAIN/index assertion.
      **Risks / edge cases:** the existing `@@unique([contentTypeId, locale, slug])` already prevents two same-locale rows with the same slug, but NOT two same-locale sisters with different slugs — so the "one locale per group" rule is a **service-layer** invariant (T28.4), tested explicitly.

---

### T28.4 — Entry translation admin API (create / link / unlink / list sisters) `effort:L` · deps: T28.3

**Goal / why:** Let admins author and manage an entry's translations: create a translation (optionally cloning the source's data/blocks/SEO as a starting draft), link two existing entries as sisters, unlink one, and list a group's coverage.
**Personas:** 👤 Admin-Experience · 🏗️ Architect · 🔒 Security · 🧪 QA
**Current state:** Entry admin CRUD exists (`entry-admin.service.ts`) but is locale-blind beyond storing `locale`; no concept of creating "the fa version of this entry".
**Target state:** Admin endpoints under the existing entry admin surface:

- `POST /admin/content/:typeKey/entries/:id/translations` `{ locale, slug?, mode: "clone" | "blank" }` → creates a sister in `locale`, same `translationGroupId`, status `DRAFT`; `clone` copies `data`/`blocks`/`seo`/terms/specs as a starting point, `blank` starts empty.
- `POST /admin/content/entries/:id/translations/link` `{ targetEntryId }` → merges two singleton groups into one (validates same contentType, distinct locales).
- `DELETE /admin/content/entries/:id/translations/link` → detaches this entry into its own new group.
- **Link at creation (D4):** the normal entry-create body accepts an optional `translationOf` (a source entry id) → the new entry is created directly into that entry's group in its own locale (equivalent to create-translation but from the create screen). No separate call needed.
- `GET /admin/content/entries/:id/translations` → the **availability resource (D6)**: per-existing-locale `{ id, locale, slug, urlEncode, status, title, updatedAt }` + `missingLocales` (enabled locales with no sister) — so the panel routes the editor to _edit_ an existing translation or _create_ a missing one.
  **Affected files (likely):** `src/services/content/entry-admin.service.ts` (+ new `entry-translation.service.ts`), `src/controllers/content/*`, `src/routes/content/*`, `src/schemas/content/*`, `prisma/…` none, `test/integration/entry-translation-admin.test.ts` (new).
  **Sub-tasks:**
- [ ] `createTranslation(sourceId, {locale, slug, mode})`: `assertEnabledLocale`; reject if a sister already exists in that locale (409 `ConflictError`, keyed); `clone` deep-copies data/blocks/terms/specs (reuse existing clone/version helpers where possible), `blank` seeds empty valid `data`.
- [ ] `linkAsSisters(aId, bId)`: validate same `contentTypeId`, distinct locales, neither already grouped with a same-locale conflict; pick a surviving group id, re-point the other group's members.
- [ ] `unlink(id)`: assign the entry a fresh group id (becomes a singleton), leaving siblings grouped.
- [ ] `getGroup(id)`: sisters (incl. `urlEncode`) + `missingLocales` from `getEnabledLocales()`.
- [ ] Extend the normal `createEntry` path to accept `translationOf` and join that group at creation (D4), reusing the same one-locale-per-group + same-contentType guards.
- [ ] Wire capability (`content:manage` or the existing entry-admin capability) + audit-log entries for link/unlink/create-translation.
      **Acceptance Criteria (AC):**

1. Given an `en` entry, When `POST …/translations {locale:"fa", mode:"clone"}`, Then a new `fa` DRAFT sister exists in the same group with copied `data`/blocks/terms/specs and a distinct (or provided) slug; `GET …/translations` shows both.
2. Given a sister already exists in `fa`, When creating another `fa` translation, Then **409** `ConflictError` (keyed) — one locale per group.
3. Given `mode:"blank"`, Then the new sister has empty-but-valid `data` (passes content validation) and no copied blocks/terms/specs.
4. Given two singleton entries of the **same** content type in `en` and `fa`, When linked, Then they share one group; When linked but **same** locale, Then 409; When linked across **different** content types, Then 422 (keyed).
5. Given a grouped entry, When `DELETE …/link`, Then it becomes its own singleton group and its former siblings remain grouped together.
6. Given a create-translation for a **disabled** locale, Then 422 via `assertEnabledLocale`.
7. **Security:** every mutation requires the entry-admin capability; group operations validate the caller may edit _both_ entries; audit log records actor + before/after group ids; a forged `targetEntryId` of another type/tenant is rejected, not silently linked.
8. **Idempotence/perf:** re-linking already-grouped sisters is a no-op success; group re-point is a single bulk `updateMany`.
9. **Link at creation (D4):** creating an entry with `translationOf:<enId>` in `fa` places it in the en entry's group; `translationOf` pointing at a different content type or a locale already present in the group is rejected (422/409, keyed).
   **Definition of Done (DoD):**

- [ ] all ACs covered by `entry-translation-admin.test.ts` (happy + 409 + 422 + auth + audit).
- [ ] clone reuses existing deep-copy/version logic (no divergent second implementation).
- [ ] keyed errors only; capability + audit wired; OpenAPI stubs added (full doc in T28.12).
- [ ] 🔒 cross-type/cross-owner link blocked; 🧪 negative paths tested; no AI trace.
      **Test notes:** integration-heavy; assert group topology after each op; assert audit rows.
      **Risks / edge cases:** cloning must NOT copy the source slug verbatim into the same `(contentTypeId, locale)` if it would collide — derive a safe slug or require one. Cloning spec values/terms that reference locale-agnostic ids is fine; document that translated spec **labels** come from T28.7, not the clone.

---

### T28.5 — Entry public locale surface: availability resource + fetch-by-url-key + NO content fallback (D2/D5/D6) `effort:M` · deps: T28.3

**Goal / why:** The storefront (a) fetches an entry by its `urlEncode` within the requested locale, (b) gets an **honest 404 + availability list** when that locale's entry doesn't exist (so IT decides — never a Persian page on an English site, D2), and (c) learns which other locales the content exists in for the language switcher (D6). The SEO layer gets per-locale alternates.
**Personas:** 👤 UX · 🔍 SEO · ⚡ Performance · 🔒 Security
**Current state:** Public reads (`content-read.service.ts`, `content-page.service.ts`) accept a `locale`, query the locale-scoped row by `slug`, and plain-404 when absent — returning nothing about other locales.
**Target state:**

- **No cross-locale content fallback (D2).** If the requested locale has no published entry in the group, respond `404 NotFoundError` **with an availability payload** `availableLocales:[{ locale, urlEncode, slug, direction }]` (published sisters only) so the front can offer/redirect. Never serve another locale's body under the requested locale.
- **Fetch by url-key (D5).** New `GET /{type}/by-url/{urlEncode}` (and the existing slug path stays) resolve within `request.localeCode`.
- **Availability resource (D6).** Entry/page DTOs carry `locale`, `direction`, and `availableLocales` (published sisters).
- **SEO.** hreflang alternates emitted from `availableLocales` (per-locale `urlEncode` URLs) into the M8 meta/JSON-LD + sitemap.
  **Affected files (likely):** `src/services/content/content-read.service.ts`, `content-page.service.ts`, `content-breadcrumb.service.ts` (locale-aware term names via T28.6), `src/services/content/seo/*` (hreflang + sitemap url-keys), `src/services/content/entry-mappers.ts`, controllers/routes (by-url), `test/integration/entry-locale-read.test.ts` (new).
  **Sub-tasks:**
- [ ] `getPublishedEntry` resolves **strictly** in the requested locale (by slug or url-key); on miss, load the group's published sisters and throw `NotFoundError` carrying `availableLocales` in `details` (keyed message) — no silent locale swap.
- [ ] `findByUrlEncode` public read path + `GET /{type}/by-url/{urlEncode}` route; url-key is the front's canonical fetch key.
- [ ] Add `availableLocales` (published sisters only, minimal cols) to entry + page DTOs; each carries its own `urlEncode`/`slug`/`direction` (`localeDirection`).
- [ ] `Content-Language` reflects the actual served locale (which == requested, since we never swap).
- [ ] SEO: hreflang alternates + per-locale sitemap URLs from `urlEncode`; single-locale content → self/x-default only.
- [ ] Public list reads attach `availableLocales` via the **batched** sisterhood loader (group ids IN (...)) — no N+1; ETag/cache keyed by locale.
      **Acceptance Criteria (AC):**

1. Given `en`+`fa` published sisters, When `GET /{type}/by-url/{faUrlEncode}?locale=fa`, Then the fa entry with `availableLocales` listing both (each own `urlEncode`/slug/direction) and `Content-Language: fa`.
2. ⭐ Given only an `en` sister published, When requested with `?locale=fa`, Then **404 `NotFoundError`** whose `details.availableLocales` = `[{ locale:"en", urlEncode, … }]` — the fa body is **never** served, the front decides (D2).
3. Given the whole group is unpublished/absent, Then 404 with empty `availableLocales`.
4. Given a draft fa sister + published en, When an anonymous read requests fa, Then 404 (draft not published) + `availableLocales:[en]`; the draft slug/url-key never leaks; a preview/admin read (M16 draft mode) may see the draft.
5. **SEO:** a 2-locale entry exposes 2 hreflang alternates at each locale's `urlEncode` URL; the sitemap lists both; single-locale exposes self/x-default only.
6. **Perf:** availability for a detail read is **one** extra indexed query on `translationGroupId` (published, minimal cols); list reads use the batched loader (no N+1); fetch-by-url-key hits `@@index([contentTypeId, locale, urlEncode])` (EXPLAIN: index scan); ETag/cache keyed by locale.
7. **Security:** `availableLocales` exposes only **published** sisters to anonymous callers; draft url-keys/slugs never leak; the 404-with-availability reveals only public metadata (locale + public url-key), no draft/internal data.
   **Definition of Done (DoD):**

- [ ] ACs covered by `entry-locale-read.test.ts` (no-fallback 404+availability, url-key fetch, draft-leak, hreflang, header).
- [ ] cache/ETag keyed by locale (no bleed) — regression-tested; cache-key version bumped so pre-i18n payloads aren't served.
- [ ] ⚡ query-count + EXPLAIN asserted; 🔍 hreflang + sitemap url-keys wired into M8; 🔒 draft isolation; no AI trace.
      **Test notes:** integration; assert the 404 body carries `availableLocales`; include same-slug-different-locale and url-key-collision cases.
      **Risks / edge cases:** breadcrumb + related-content names localize via T28.6 (sequence before close-out). The 404-with-availability shape must be a documented, stable contract the front relies on (spec it in OpenAPI, T28.12).
      **Risks / edge cases:** breadcrumb + related-content names must localize (depends on T28.6); until then they show source language — sequence T28.6 before final close-out. Watch cache-key changes for existing public-read caches (bump version to avoid serving pre-i18n cached payloads).

---

### T28.6 — Mapping i18n — Taxonomy + Term `effort:M` · deps: T28.2

**Goal / why:** Categories and tags are the most visible reference data; they must show in the reader's language everywhere (facets, breadcrumbs, term pages, admin pickers).
**Personas:** 👤 UX · 🏗️ Architect · ⚡ Performance · 🔍 SEO
**Current state:** `Taxonomy.name/description` and `Term.name/description` are single strings; `taxonomy-read.service.ts` returns them verbatim; breadcrumbs use `Term.name` directly.
**Target state:** Read paths hydrate `name`/`description` for the negotiated locale via the batched loader + `mergeRecord` (fallback to default→base — _attribute fallback is allowed, D2_). **Per-locale `urlEncode` for terms (D5)**: a term's url-key is a registered translatable field stored per locale in the `Translation` table, generated from the localized `name` via `buildUrlKey`, queryable via the reverse index, resolving `GET /taxonomy/:key/terms/by-url/:urlEncode` within the negotiated locale. Admin gains translate endpoints. `slug` stays canonical (D1). Term FTS stays source-locale (documented; per-locale FTS is a candidate idea).
**Affected files (likely):** `src/services/taxonomy/taxonomy-read.service.ts`, `taxonomy-admin.service.ts`, `term-admin.service.ts`, `src/services/content/content-breadcrumb.service.ts`, `src/repositories/i18n/translation.repository.ts` (reverse lookup for url-key), `src/lib/url-key.ts` (reuse from T28.3), `src/controllers/taxonomy/*` + routes/schemas, `test/integration/taxonomy-i18n.test.ts` (new).
**Sub-tasks:**

- [ ] Public term/taxonomy DTOs run through `mergeRecord("term"/"taxonomy", loaded, locale, default)`; list endpoints (facets, children, breadcrumbs) use `loadTranslations` batched by the set of term ids — one query.
- [ ] Per-locale `urlEncode`: on term create/translate, generate `urlEncode` from the localized `name` (`buildUrlKey`, unique within `(taxonomyId, locale)`), store as a `Translation` field; **stable after first set** (backward-compat, D5c); expose in the term DTO.
- [ ] `findTermByUrlEncode(taxonomyId, locale, urlEncode)` via the reverse index + `GET /taxonomy/:key/terms/by-url/:urlEncode`.
- [ ] Admin translate endpoints for `name/description` (mechanism here, exposed via T28.9); setting a localized `name` refreshes its `urlEncode` only if not yet frozen.
- [ ] Breadcrumbs + related-content term names localize (fixes the T28.5 gap).
- [ ] Document FTS remains source-locale; ensure a fa query still matches (existing `simple` config on terms is locale-agnostic — verify).
      **Acceptance Criteria (AC):**

1. Given a term `{name:"Shoes"}` + fa `{name:"کفش"}`, When the public term page / facet list is read with `?locale=fa`, Then `name:"کفش"`; with `?locale=de`, Then `"Shoes"` (default fallback — attributes may fall back, D2).
2. Given a category tree of 30 terms read with `?locale=fa`, Then translations (name + url-key) hydrate in **one** batched query (no N+1) — asserted.
3. Given breadcrumbs across 4 ancestor terms, When read in fa, Then every crumb name is localized (fixes T28.5).
4. Given an admin sets a fa `name` for a term, Then it persists via the T28.1 store, busts the term cache, and appears immediately on the next fa read.
5. Given no translation, the response never returns `""`/`null` for `name` — always the base value.
6. **URL-key:** `GET /taxonomy/:key/terms/by-url/:faUrlEncode?locale=fa` resolves the term via the reverse index (EXPLAIN: index scan); the url-key is unique per `(taxonomyId, locale)`; renaming a term after freeze does not change it (D5c).
7. **Security:** translate endpoints require the taxonomy-admin capability; writes validated + keyed; slug unaffected (still unique per taxonomy).
8. **Perf:** term-list and term-page reads stay within existing budgets; cache keys include locale.
   **Definition of Done (DoD):**

- [ ] ACs in `taxonomy-i18n.test.ts` (fallback, batched-query count, breadcrumb, admin round-trip).
- [ ] caches locale-keyed + busted on translate; no N+1 (asserted).
- [ ] 🔒 capability + keyed validation; 🔍 FTS behavior documented; no AI trace.
      **Test notes:** integration; assert query count on the tree read; include a fa breadcrumb.
      **Risks / edge cases:** the M17 term FTS is `simple`-config and locale-agnostic — confirm a fa search over base names still works; per-locale term search is out of scope (candidate idea). Facet counts must not double-count sisters.

---

### T28.7 — Mapping i18n — Specs (SpecForm / SpecGroup / SpecKey + option labels) `effort:M` · deps: T28.2

**Goal / why:** Spec sheets (the Digikala/Amazon "Specifications" tables, the second client's requirement tables) must render group names, key labels, units, and SELECT option labels in the reader's language — on both the single sheet and the comparison matrix.
**Personas:** 👤 UX · 🏗️ Architect · ⚡ Performance
**Current state:** `spec-read.service.ts` returns `name`/`label`/`unit` verbatim; `spec-compare.service.ts` builds the matrix from the same source strings; `SpecKey.options` is a JSON string array (values used as labels).
**Target state:** Spec read + compare hydrate `SpecForm.name/description`, `SpecGroup.name/description`, `SpecKey.label/unit`, and `SpecKey.options` **labels** (value→label map per locale) for the negotiated locale with fallback. Admin translate endpoints for these fields (exposed via T28.9). Spec **values** the entry filled stay as authored unless the value itself is a select-option (then the localized option label is shown).
**Affected files (likely):** `src/services/spec/spec-read.service.ts`, `spec-compare.service.ts`, `spec-admin.service.ts`, `spec-validation.ts` (option-label parity), controllers/routes/schemas, `test/integration/spec-i18n.test.ts` (new).
**Sub-tasks:**

- [ ] Batched-load translations for all `specForm/specGroup/specKey` ids in a sheet/matrix; `mergeRecord` each; map `options` values→localized labels via the `json-labels` kind.
- [ ] Comparison matrix: localize row headers (key labels), units, and any select-value cells.
- [ ] Admin translate endpoints (mechanism here, UX via T28.9); `validateTranslationValue` enforces option-value parity (relabel only).
- [ ] Document: numeric/text spec **values** are author data, not translated; only labels/units/option-labels are.
      **Acceptance Criteria (AC):**

1. Given a spec key `{label:"RAM", unit:"GB"}` + fa `{label:"حافظه", unit:"گیگابایت"}`, When the sheet is read in fa, Then the localized label+unit; missing → base.
2. Given a SELECT key with options `["new","used"]` + fa labels `{"new":"نو","used":"کارکرده"}`, When an entry's value is `"used"`, Then the fa sheet shows `"کارکرده"` (value stays `"used"` internally).
3. Given a comparison of 3 entries in fa, Then all row headers/units/option-cells localize in **one** batched translation load per entity-type (no per-cell query).
4. Given an admin adds a fa option label whose value isn't in the source options, Then rejected (parity).
5. Fallback never yields `""`; unknown locale → default.
6. **Perf:** sheet + compare reads add O(1) translation queries (batched by form/group/key id sets), stay within existing ETag/cache budgets; cache keyed by locale.
   **Definition of Done (DoD):**

- [ ] ACs in `spec-i18n.test.ts` (label/unit/option/compare/fallback/parity).
- [ ] compare matrix localizes with no N+1 (asserted); caches locale-keyed.
- [ ] option value↔label contract documented; keyed validation; no AI trace.
      **Test notes:** integration; a compare across ≥3 entries with a SELECT key.
      **Risks / edge cases:** `options` label mapping must survive an option-set edit (adding a source option leaves it untranslated → falls back to the value, never breaks). Keep the value the canonical join key everywhere.

---

### T28.8 — Mapping i18n — ContentType / Form / Coupon / Shipping / Setting `effort:L` · deps: T28.2

**Goal / why:** The remaining author-managed labels that surface to users or admins: product-/collection-type display names, public form titles/descriptions + acknowledgement copy, coupon descriptions, shipping option names, and setting labels + SELECT option labels. One mechanism, five models.
**Personas:** 👤 UX · 👤 Admin-Experience · 🏗️ Architect · 🔒 Security
**Current state:** All single-string. `ContentType.name`, `Form.title/description/ackSubject/ackHeadline/ackBody`, `Coupon.description`, `ShippingZone.name`, `ShippingMethod.title/description`, `Setting.label` + `config` SELECT options are returned verbatim by their read/admin services.
**Target state:** Each read path hydrates its registered fields for the negotiated locale (fallback→default→base) via the batched loader; admin translate endpoints (via T28.9). Public form render (`GET /forms/:slug`) shows localized title/description; the ack email uses the **submission locale** (ties to M27's locale-at-send) for `ackSubject/Headline/Body`. Public checkout shows localized shipping option names. Public curated settings (`GET /settings`) return localized labels; secrets/URLs/numbers never translated (D3).
**Affected files (likely):** `src/services/content/content-type-admin.service.ts` + content read/page; `src/services/form/*` (public form render + ack build); `src/services/coupon/*` (validate/apply response copy); `src/services/shipping/*` (public offers); `src/services/settings/*` (public read + admin); controllers/routes/schemas; `test/integration/mapping-i18n-batch.test.ts` (new, covers all five).
**Sub-tasks:**

- [ ] Wire `mergeRecord` into each model's read/DTO path; batch-load per request.
- [ ] Form: public render localizes `title/description`; ack builder resolves copy in the submission's locale (fallback default) — reuse M27 send-locale plumbing.
- [ ] Shipping: public offers localize `ShippingMethod.title/description` + `ShippingZone.name` (admin-facing).
- [ ] Coupon: localize `description` where surfaced to the customer (validate/apply responses); coupon **code** never translated.
- [ ] Settings: localize `label` + SELECT option labels on admin + public curated read; enforce D3 (values excluded unless the field is a registered translatable "copy" setting).
- [ ] ContentType: localize `name` where shown (admin lists, public type-labeled surfaces); `key` never translated.
      **Acceptance Criteria (AC):**

1. Given a form with fa `title/description`, When `GET /forms/:slug` in fa, Then localized; the ack email for a fa submission uses fa `ackSubject/Headline/Body` (falls back to default copy when absent).
2. Given a coupon with fa `description`, When applied on a fa cart, Then the response copy is fa; the `code` is unchanged.
3. Given a shipping method with fa `title`, When public offers are read in fa, Then localized names; rate math unchanged.
4. Given a setting `{label:"Site title"}` + fa label, When admin settings read in fa (panelLocale), Then fa label; a SELECT setting shows fa option labels; the setting **value** (e.g. a URL/secret) is never translated.
5. Every field falls back default→base; never `""`.
6. **Security:** each translate write requires that model's admin capability; settings **values** cannot be written through the translation path (only labels/registered copy fields); coupon/shipping math and codes are never affected by translation data.
7. **Perf:** each read hydrates via batched loader; public form/offers/settings stay within budgets; caches locale-keyed.
   **Definition of Done (DoD):**

- [ ] ACs in `mapping-i18n-batch.test.ts` across all five models (localized + fallback + security-exclusion).
- [ ] ack-email locale ties to M27 send-locale (verified end-to-end for one event).
- [ ] D3 enforced (no value translation); keyed validation; caches busted on write; no AI trace.
      **Test notes:** integration per model; one full form-submit→ack fa flow.
      **Risks / edge cases:** settings is high-cardinality — use per-entity cache keys (T28.1). Don't accidentally expose admin-only setting labels through the public curated read (respect `isPublic`). Coupon description may be empty/optional — fallback must handle nulls.

---

### T28.9 — Admin side-by-side translation UX API + coverage report `effort:M` · deps: T28.6, T28.7, T28.8

**Goal / why:** The admin panel needs ONE consistent way to translate any record — a source-vs-target editor — rather than bespoke endpoints per model. Plus a "what's missing" report so the owner can drive content to 100% coverage.
**Personas:** 👤 Admin-Experience · 🧪 QA · 🏗️ Architect · 🔒 Security
**Current state:** Per-model translate mechanisms exist (T28.6–8) but there's no uniform surface or coverage visibility.
**Target state:**

- `GET /admin/i18n/translatable/:entityType/:id` → `{ fields:[{ field, kind, source, values:{ <locale>: value } }], enabledLocales, defaultLocale }` — everything the side-by-side editor renders.
- `PUT /admin/i18n/translatable/:entityType/:id` `{ locale, values:{ field: value } }` → validates (registry + `assertEnabledLocale` + parity/length) and upserts atomically.
- `GET /admin/i18n/coverage?entityType=&locale=` → per-entity completeness: `{ total, translated, missing:[{ id, missingFields }] }` (drives the dashboard widget + owner reporting).
- Entry sisterhood is exposed here too for symmetry (`entityType:"entry"` returns the group + per-locale status from T28.4).
  **Affected files (likely):** `src/services/i18n/translate.service.ts` (extend), `src/services/i18n/coverage.service.ts` (new), controllers/routes/schemas under `/admin/i18n/*`, `test/integration/admin-i18n-ux.test.ts` (new).
  **Sub-tasks:**
- [ ] Unified read/write endpoints driven by the `TRANSLATABLE` registry (any registered entityType works with no new code — a new model is a registry line).
- [ ] Coverage service: for an entityType+locale, count entities missing any registered field (batched, indexed).
- [ ] Capability check maps entityType→required capability (e.g. `term`→taxonomy-admin, `setting`→settings-admin) so the unified surface still enforces per-model authz.
- [ ] Atomic multi-field write (one transaction) + cache bust.
      **Acceptance Criteria (AC):**

1. Given `GET /admin/i18n/translatable/term/:id`, Then it returns each translatable field with its source value + current per-locale values + `enabledLocales`/`defaultLocale`.
2. Given `PUT …/term/:id {locale:"fa", values:{name:"کفش", description:"…"}}`, Then both fields upsert atomically, cache busts, and a re-read reflects them.
3. Given an unregistered `entityType` or `field`, Then 404/422 (never a free-form write).
4. Given `GET /admin/i18n/coverage?entityType=term&locale=fa`, Then `{ total, translated, missing:[…] }` correctly identifies terms lacking a fa `name`.
5. **Security:** the caller must hold the capability mapped to `entityType`; a settings-admin can't translate terms via the unified endpoint unless authorized; writes to disabled locales 422; values validated per registry.
6. **Perf:** coverage is computed with batched/aggregate queries (no per-entity round-trip); the editor read is O(1) queries.
   **Definition of Done (DoD):**

- [ ] ACs in `admin-i18n-ux.test.ts` (read shape, atomic write, unregistered reject, coverage math, per-entityType authz).
- [ ] adding a model to `TRANSLATABLE` makes it work here with **no** endpoint change (prove with a test using a registry-only entity).
- [ ] 🔒 per-entityType capability enforced; keyed errors; no AI trace.
      **Test notes:** integration; include a capability-mismatch 403 and a coverage-with-gaps case.
      **Risks / edge cases:** the entityType→capability map must be exhaustive and default-deny (an unmapped entityType is rejected, never open). Coverage over high-cardinality settings should paginate `missing`.

---

### T28.10 — Seed `fa` translations + translation-coverage dashboard widget `effort:S` · deps: T28.9

**Goal / why:** Ship the instance already bilingual: every seeded entry has an fa sister, every seeded term/spec/setting/type/form/coupon/shipping label has an fa translation, and the owner can see coverage at a glance (ties to M19 dashboard).
**Personas:** 🧪 QA · 👤 Admin-Experience · 📈 Owner
**Current state:** Seeds create en-only content (`prisma/seed/*`). M19 dashboard widgets exist; none report i18n.
**Target state:** Seed adds fa sisters for the demo entries (linked via sisterhood) + fa mapping translations for all seeded reference data; a new `i18n.coverage` dashboard widget shows per-locale completeness.
**Affected files (likely):** `prisma/seed/*` (content, taxonomy, specs, settings, forms, shipping, coupons), `prisma/seed.ts` (wire), `src/services/dashboard/widgets/*` (new i18n-coverage widget + registry), `test/integration/seed-i18n.test.ts` (new) / extend dashboard widget tests.
**Sub-tasks:**

- [ ] Seed fa sisters for demo COLLECTION/SINGLETON entries (grouped, published) with translated `data` where practical (or clone + fa title/slug).
- [ ] Seed fa mapping translations for taxonomy/terms, specs (labels/units/options), settings labels, content-type names, form titles/ack copy, coupon descriptions, shipping names.
- [ ] i18n-coverage dashboard widget (self-registered per M19 pattern) → per-enabled-locale % + top missing.
- [ ] Idempotent seed (re-runnable, no dup translations — upserts).
      **Acceptance Criteria (AC):**

1. After `prisma db seed`, every seeded routable entry has an fa published sister in its group; `GET …?locale=fa` serves fa without fallback.
2. After seed, coverage for `fa` across terms/specs/settings is 100% for seeded data (asserted by `seed-i18n.test.ts`).
3. The `i18n.coverage` widget returns per-locale completeness and appears in the widget catalog (capability-gated).
4. Re-running the seed is idempotent (no duplicate `Translation` rows, no duplicate sisters).
   **Definition of Done (DoD):**

- [ ] seed idempotent + fa-complete for demo data; ACs covered.
- [ ] widget self-registers + tested; matches M19 widget conventions.
- [ ] no AI trace.
      **Test notes:** integration; assert coverage=100% post-seed + a fa entry read with no fallback.
      **Risks / edge cases:** keep the seed fast; don't translate every field of large demo blobs — translate the visible ones + rely on fallback for the rest, and document that.

---

### T28.11 — Notifications sweep + missing-default-locale publish guard `effort:S` · deps: T28.4, T28.8

**Goal / why:** M28 is mostly read-shape, but a few state changes deserve notifications (or an explicit "no notification" decision), and one genuine data-integrity/SEO risk deserves a guard.
**Personas:** 🔔 Notifications · 🔒 Security · 🔍 SEO · 📈 Owner
**Current state:** Notifications engine (M10/M11/M27) supports per-`(event,channel,audience,locale)` templates + send-locale. No i18n-specific events.
**Target state:** Explicit notification decisions for every M28 state change + one new optional ops event.

- **Enumerated decisions:**
  - Translation created/updated (term/spec/setting/etc.) → **no notification** (high-frequency author action; audit-log only).
  - Entry translation created / linked / unlinked → **audit-log only, no notification** (author workflow).
  - **NEW (opt-in) ops event `content.published.missing_default_locale`:** when a routable entry is published while its **default-locale** sister is missing/unpublished, notify the ops inbox (SEO/UX risk: the canonical language is absent). Gated by a setting (default off) + de-duped per group.
  - Ack email locale (forms) → already handled via M27 send-locale + T28.8 (no new event, but verify).
    **Affected files (likely):** `src/services/notifications/events/*` (register the new event), `src/services/content/content-schedule.service.ts` + publish path (fire the check), settings (the on/off + threshold), `test/integration/i18n-notifications.test.ts` (new).
    **Sub-tasks:**
- [ ] Register `content.published.missing_default_locale` (ops audience) with en+fa templates (respects M27 catalog + locale-at-send for ops).
- [ ] Fire it from the publish/scheduled-publish path when the default-locale sister is absent/unpublished; de-dupe per `translationGroupId`; gate behind a setting (default off).
- [ ] Document the explicit "no notification" decisions in the milestone doc + code comments.
      **Acceptance Criteria (AC):**

1. Given the guard setting is ON and a routable `fa` entry is published while no published `en` (default) sister exists, Then one ops notification fires (deduped per group); with the `en` sister present, Then none.
2. Given the setting is OFF (default), Then the event never fires.
3. Translation create/update fires **no** notification but **does** write an audit-log row.
4. The new event has en+fa templates and honors ops send-locale (M27).
5. **Security:** the event payload carries ids/locales only (no secret/PII); ops-only audience.
   **Definition of Done (DoD):**

- [ ] ACs in `i18n-notifications.test.ts` (fires/deduped/off/audit-only).
- [ ] event registered + templated (en+fa) + seeded; explicit no-notify decisions documented.
- [ ] 🔔 sweep complete for every M28 state change; no AI trace.
      **Test notes:** integration; toggle the setting; assert dedupe across two publishes in one group.
      **Risks / edge cases:** don't spam on bulk publishes — dedupe per group and consider a short suppression window. Keep it strictly opt-in so quiet instances aren't noisy.

---

### T28.12 — OpenAPI + full e2e + perf + green gate + docs close-out `effort:M` · deps: all

**Goal / why:** Freeze the multilingual contract, prove it end-to-end and within budget, and leave the docs/knowledge current.
**Personas:** 🧪 QA · ⚡ Performance · 📖 Docs · 🔒 Security
**Current state:** Endpoints/DTOs land across T28.4–9 with stub docs.
**Target state:** OpenAPI documents every new endpoint + the new response fields (`availableLocales`, localized labels, `Content-Language`), regenerated `docs/endpoints/*`, a full multilingual e2e, a perf check (no N+1, budgets held), README + milestone doc updated, MCP note appended.
**Affected files (likely):** `src/plugins/swagger.plugin.ts` (i18n content section), all new routes' OpenAPI, `docs/endpoints/*` (regen via `gen:inventory`), `README.md`, `docs/milestones/M28-multilingual-content.md` (status → DONE), `test/integration/i18n-e2e-content.test.ts` (new), `test/integration/docs.test.ts` (assert i18n content docs).
**Sub-tasks:**

- [ ] OpenAPI for all new endpoints + new fields + examples (en+fa); regenerate endpoint inventory.
- [ ] OpenAPI must spec the **404-with-`availableLocales`** contract (D2) as a stable response shape the front relies on, and the `by-url/{urlEncode}` endpoints (D5).
- [ ] Full e2e: enable a **mock 3rd locale** in a test → create translations → prove **zero** schema change needed (DoD #5); create an entry + fa sister → assert **no cross-locale fallback** (missing-locale = 404 + availability) → fetch by url-key → **rename a published entry and assert its url-key is unchanged (D5c)** → translate a term/spec/setting → read localized.
- [ ] Perf: query-count/EXPLAIN assertions on the hottest localized reads (entry list+detail, term tree, spec compare, by-url) proving batched (no N+1) + index scans; ETag/cache keyed by locale.
- [ ] Update README i18n section (content layer) + milestone doc status + MCP note.
      **Acceptance Criteria (AC):**

1. `GET /docs` renders; docs-test asserts the i18n content additions (incl. the 404+availability shape + by-url endpoints); inventory regenerated (all new endpoints present).
2. The 3rd-locale e2e passes **without** any migration (proves the mapping engine's no-N×M claim, cross-cutting NFR ③).
3. Perf assertions: entry-list, term-tree, spec-compare, and by-url localized reads each add **O(1)** translation/sisterhood queries with index scans (asserted); no read exceeds its existing budget (NFR ④).
4. **D2 contract:** the e2e proves a missing-locale entry returns 404 + `availableLocales` (never another locale's body); **D5c** proves url-key stability across a post-publish title edit.
5. Full green gate: lint + typecheck + build + `npm test` + format, all clean.
6. **Security:** a final scan confirms no translate path bypasses capability/`assertEnabledLocale`, no draft/secret leaks through localized reads or the 404-availability payload.
   **Definition of Done (DoD):**

- [ ] all milestone ACs verified; green gate green; docs + inventory + README + MCP updated.
- [ ] the "nothing untranslatable by omission" guard (T28.2) green; the no-N×M e2e green.
- [ ] 🔒 final security pass; no AI trace anywhere (commits + docs); style matches neighbors.
      **Test notes:** the milestone's integration capstone; run the full suite (~6 min) before the close-out commit.
      **Risks / edge cases:** cache-key version bumps from T28.5–8 must be verified not to serve stale pre-i18n payloads; regenerate inventory carefully (merge-preserving, per M25 tooling).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-28.1 — Machine-translation draft seam.** A provider port (DeepL/Google/Azure) that fills a _draft_ translation for human review (never auto-publishes). Massive time-saver for the second client's long program pages. · suggested M28.5 or M31 · effort M.
- **IDEA-28.2 — Translation memory + glossary.** Reuse prior translations of identical source strings; enforce a brand glossary (e.g. never translate "<brand name>"). · effort M.
- **IDEA-28.3 — Per-locale _slugs_ (beyond url-key).** M28 already ships per-locale `urlEncode` for human-language URLs (D5); this idea is only if we later also want the internal `slug` itself per-locale (rarely needed once url-key exists). · effort M · likely unnecessary.
- **IDEA-28.4 — Per-locale full-text search.** Locale-specific `search_vector`/config for entries+terms so fa search stems fa. Extends M17. · effort M–L.
- **IDEA-28.5 — Translation import/export (CSV/XLIFF/PO).** Hand a file to an external translator, import it back. Standard localization ops. · effort M.
- **IDEA-28.6 — Coverage gate on publish.** Optional rule: block/warn publishing a routable entry below X% translation coverage of enabled locales. · effort S.
- **IDEA-28.7 — hreflang + canonical automation.** Auto-emit full hreflang alternate sets + x-default from sisterhood into the M8 SEO layer + sitemap (per-locale URLs). · effort S–M.
- **IDEA-28.8 — fa slug transliteration helper.** Auto-suggest a latin/clean slug when creating an fa translation. · effort S.
- **IDEA-28.9 — Pseudo-locale content QA.** Reuse M27's `en-XA` to render bracketed/accented content so untranslated author fields are visually obvious in staging. · effort S.
- **IDEA-28.10 — RTL-aware content linting.** Warn when fa content contains unbidi'd latin runs / mixed-direction issues. · effort S.

---

## Risks & open questions

**All D-decisions RATIFIED by the owner 2026-08-17** (see decisions block): storage = generic `Translation` table (B) + Entry sisterhood; D1 slug canonical / keys stable; **D2 no cross-locale content fallback — 404 + availability, front decides**; D3 labels + option-labels only; D4 sisterhood auto-fills on create + admin links; D5 `urlEncode` queryable/stable/title-derived; D6 availability resource public+admin. Cross-cutting NFRs ①–④ (standard, backward-compatible, zero-migration new languages, performance) are in every task DoD.

Remaining risks to watch during build:

- **FTS locale-awareness** is explicitly deferred (IDEA-28.4) — accepted for launch (fa search over base strings still works; term FTS is `simple`-config).
- **Cache-key migration:** localized read caches change shape — bump the cache-key version so no stale pre-i18n payloads are served (T28.5–8, verified T28.12).
- **url-key stability vs. edits:** the freeze-after-publish rule (D5c) must be enforced consistently across Entry (column) and Term (mapping field) — one shared `buildUrlKey` + one freeze rule, tested in both.
- **Attribute vs. page fallback distinction (D2):** labels fall back to default; whole pages do not — keep this boundary crisp in code + tests so it can't drift.
- **Performance NFR** (cross-cutting, owner-locked "VERY high"): every localized read must be batched; T28.12 enforces with query-count/EXPLAIN assertions.
