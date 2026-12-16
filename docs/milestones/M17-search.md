# Milestone M17 — Global / full-text search (task breakdown)

> **STATUS: ✅ DONE (2026-08-12).** All 5 tasks shipped on `feat/search`
> (T17.1 `a1ef3c9`, T17.2 `8c7bf50`, T17.3 `0ab7915`, T17.4 `5d0e9e6`,
> T17.5 close-out). Postgres FTS (tsvector + GIN + trigger), locale-driven config,
> ranked list `?q`, unified `GET /search`, `ContentType.searchable` flag.
> Full green gate: 168 files / 941 tests. EXPLAIN proves GIN usage.

> Platform milestone #1 after the content core (M13–M16). Replaces the current
> `ILIKE '%q%'` substring search with real **Postgres full-text search** (tsvector
>
> - GIN, weighted, ranked, prefix-aware) over content entries **and** taxonomy
>   terms, and adds a **unified public `/search`** endpoint. No new infra — Postgres
>   FTS keeps a white-label instance self-contained (Meilisearch stays an
>   IDEA/future swap). Generic: every content-type (products included, since a
>   product is an `entry`) becomes searchable with zero per-type code.

## Recap — goal (from → to)

**From:** search is a naive `contains … mode:"insensitive"` (ILIKE) on `title`/`slug`
(admin `listEntries`, `entry.repository.ts`) and `data ->> field ILIKE '%s%'` for field
filters (`content-filter.ts`). No ranking, no relevance, no body/field-value search, no
cross-type search, no snippets. A public content-type list has an optional `?q` that only
matches the title/slug substring; there is **no site-wide search** across types + taxonomy.

**To:** each `entries` row carries a maintained **`search_vector tsvector`** (weighted:
title = A, taxonomy/tags = B, field text from `data` = C, SEO = D) with a **GIN** index; the
same for `terms` (name/description). The public content list's `?q` becomes a ranked FTS
query; a new **`GET /search?q=…&types=…`** returns a ranked, snippeted, paginated result set
merging **published, routable** entries and **active** terms — injection-safe
(`websearch_to_tsquery`), published-only (no draft/noindex leak), and index-backed.

**Effort:** ~6–9 dev-days across 5 tasks. **Deps:** content engine (M1), taxonomy (M13,
`terms`), catalog (M2 — products are entries; the raw-index migration pattern in
`20260806090000_catalog_indexes`), settings (M4 — optional search-language config),
public read patterns (M8/M13 ETag + `content.routes.ts` caching).

## Entry criteria

- M16 merged to `main` (done — MR !30, `95f5233`).
- Green baseline: `lint`/`typecheck`/`build`/`npm test` (162 files / 908 tests)/`format:check`.
- Reusable patterns: raw index/DDL migrations (`prisma/migrations/*/migration.sql`, e.g.
  `catalog_indexes`), parameterized raw SQL via `Prisma.sql`/`$queryRaw`
  (`content-query.repository.ts`), the public content list pipeline
  (`content-read.service.ts` `listPublishedEntries` + `findFilteredPublishedEntryIds` +
  `findEntriesByIds`), ETag/`sendCacheable` + short public `Cache-Control`
  (`content.routes.ts` onSend), typed settings reader (`getSeoDefaults` style).

## Exit criteria = Milestone DoD (expanded)

- [ ] `entries` and `terms` each carry a **`search_vector`** kept in sync by a DB trigger,
      with a **GIN** index; existing rows are backfilled; `prisma migrate diff` shows no drift
      (the column is a Prisma `Unsupported("tsvector")?`; the GIN index + trigger are raw).
- [ ] The public content-type list `?q` (and admin `listEntries` `?q`) uses **FTS with
      ranking** (`search_vector @@ websearch_to_tsquery(cfg, q)`, `ORDER BY ts_rank DESC`),
      not ILIKE — matching field/body text, not just title/slug.
- [ ] `GET /search?q=…[&types=a,b][&page=][&pageSize=]` returns a **ranked** result set across
      **published, routable** entries + **active** terms, each with a **snippet** (`ts_headline`),
      `kind`, type/taxonomy, slug, title, and score; paginated with a total.
- [ ] 🔒 Search never returns drafts, soft-deleted, non-routable, or `seo.noindex` entries; the
      query is **parameterized** (no SQL injection through `q`); an empty/whitespace `q` → 400 or
      an empty result (documented), never a full-table scan of everything.
- [ ] **Performance:** the GIN index is used (EXPLAIN shows a bitmap index scan, not a seq scan);
      `/search` is a bounded, paginated, index-backed query; results are ETagged + short-cached.
- [ ] Idempotent (no seed data needed — uses existing content), OpenAPI `search` tag + path,
      docs test, **full HTTP e2e**; full green gate; docs (README, this doc) + MCP + memory;
      **no AI trace**; then push + MR.

## Task dependency order

```
T17.1 (entries.search_vector + trigger + GIN + backfill)   ← foundation
   ├─ T17.2 (content list ?q → FTS + ranking; public + admin)   ← deps 17.1
   └─ T17.3 (terms.search_vector + trigger + GIN + backfill)     ← deps none (parallel to 17.2)
          └─ T17.4 (unified GET /search across entries + terms)  ← deps 17.1, 17.3
                 └─ T17.5 (OpenAPI + e2e + perf check + close-out) ← deps all
```

## Effort roll-up

| Task  | Title                                                             | Effort |
| ----- | ----------------------------------------------------------------- | ------ |
| T17.1 | `entries.search_vector` (weighted) + trigger + GIN + backfill     | L      |
| T17.2 | Content list `?q` → FTS + ranking (public + admin)                | M      |
| T17.3 | `terms.search_vector` + trigger + GIN + backfill                  | M      |
| T17.4 | Unified public `GET /search` (entries + terms, ranked, snippet)   | L      |
| T17.5 | OpenAPI + full e2e + perf (EXPLAIN) + green gate + docs close-out | M      |

## 🔔 Notifications sweep (milestone-wide)

Search is a **read-only public** feature — no state transitions, no records created, no
approvals. **Explicit decision: no `notify()` in M17.** (A future "top / zero-result search
terms" admin analytics view is IDEA-17.5 — a report, not a notification.)

## ✅ Locked decisions (owner, 2026-08-12)

1. **Language config = locale-driven (the "combine both" the owner asked for).** The trigger
   picks the regconfig from the row's `locale`: **`en` → `english`** (stemming), **everything
   else (incl. `fa`/Persian) → `simple`** (tokenise + lowercase, no stemming). A tiny
   `configFor(locale)` map, extensible. **Reads query with the SAME config as the searched
   locale** (a tsvector built with one config only matches a tsquery parsed with that config),
   so reads are **locale-scoped** (the list already takes `locale` default `en`; `/search`
   takes an optional `?locale`, default `en`). English content gets stemming, Persian content
   gets `simple` — one column, no double vectors. Real Persian stemming later = IDEA-17.2/17.3
   (an extension). (Resolves Risk #1.)
2. **`/search` scope = a Quark-style `ContentType.searchable` flag**, NOT `isRoutable`. New
   `ContentType.searchable Boolean @default(false)`, admin-toggled. Give a type key/slug (the
   list `?q`, or `/search?types=`) → search **that** type; give none (`/search`) → search **all
   `searchable` content types**. So a "landing" type left non-searchable never pollutes global
   search. Security scope still applies on top: published + non-deleted + non-`seo.noindex`.
   **Taxonomy terms are always searchable** in `/search` (owner confirmed: "everything we can
   should be searchable — the query may hit a category/title/body/tag/anything"; terms are
   navigational, not gated by the content-type flag). (Resolves Risk #4 fully.)
3. **Prefix = last-token `:*`** for as-you-type; full typo-tolerance later via `pg_trgm`
   (IDEA-17.3). (Resolves Risk #5.)
4. **Engine = Postgres FTS, NOT Meilisearch.** Meilisearch was only a comparison; Postgres
   (unlike the Quark MySQL setup) has strong native FTS, and staying Postgres-only keeps a
   white-label instance zero-infra. A pluggable search port to swap in Meilisearch/Typesense for
   typo-tolerant instant search stays **IDEA-17.4** (a later, per-instance infra choice).
5. _(Defaults kept, not objected):_ trigger-maintained `Unsupported("tsvector")?` column (not a
   generated column); GIN index + trigger raw; empty `q` on `/search` → 400; ETag + short public
   cache; products included (they're searchable entries); additive migration + backfill.

---

### T17.1 — `entries.search_vector` (weighted, locale-config) + `ContentType.searchable` + trigger + GIN + backfill `effort:L` · deps: M16

**Goal / why:** the searchable, ranked representation of every entry — the foundation all
search reads sit on. Get the weighting, the maintenance trigger, and the index right so
search is one index scan and never drifts.
**Personas:** 🗄️ Data · 🏛️ Architect · ⚙️ DevOps · 🔒 Security
**Current state:** `entries` (`prisma/schema.prisma`) has `title`/`slug`/`data (jsonb)`/`seo
(jsonb?)`; the only text search is ILIKE on title/slug. Raw DDL migrations already exist
(`catalog_indexes` — GIN on `data`, expression indexes left un-modelled).
**Target state:**

- New column **`search_vector Unsupported("tsvector")?`** on `Entry` in `prisma/schema.prisma`
  (so Prisma knows it exists → no drift), populated by a **trigger**, not a generated column
  (a trigger sidesteps the `jsonb_to_tsvector` IMMUTABLE requirement and Prisma's lack of
  generated-column support).
- Raw migration `add_entry_search`:
  - `ALTER TABLE entries ADD COLUMN search_vector tsvector;`
  - a trigger function `entries_search_vector_update()` that picks the regconfig from the row's
    **`locale`** (`en → 'english'`, else `'simple'` — locked decision #1) into a `cfg` variable,
    then builds:
    `setweight(to_tsvector(cfg, coalesce(title,'')), 'A')` ‖
    `setweight(jsonb_to_tsvector(cfg, coalesce(data,'{}'::jsonb), '["string"]'), 'C')` ‖
    `setweight(to_tsvector(cfg, coalesce(seo->>'metaTitle','') || ' ' || coalesce(seo->>'metaDescription','')), 'D')`.
  - **`ContentType.searchable Boolean @default(false)`** added (Prisma-modelled; drives `/search`
    gating in T17.4). The admin content-type PATCH accepts it (T17.4).
  - `CREATE TRIGGER … BEFORE INSERT OR UPDATE OF title, slug, data, seo ON entries FOR EACH ROW EXECUTE FUNCTION entries_search_vector_update();`
  - `CREATE INDEX entries_search_vector_gin_idx ON entries USING GIN (search_vector);` (raw —
    Prisma can't model a GIN on an Unsupported column, so it's left untouched like the
    expression indexes).
  - **Backfill:** `UPDATE entries SET search_vector = … ;` (or a no-op touch that fires the
    trigger) so existing rows are indexed.
- The regconfig is centralised (a single SQL constant / helper) so T17.2/T17.4 query with the
  **same** config — a mismatch silently returns nothing.

**Affected files (likely):** `prisma/schema.prisma` (+ migration `add_entry_search`),
`test/helpers/db.ts` (truncate unaffected — column rides `entries`), a small SQL constant in
`src/repositories/content/search.repository.ts` (new) or a shared `search-sql.ts`.

**Sub-tasks:**

- [ ] Add the `Unsupported("tsvector")?` column to `Entry`; write the raw migration (column + trigger fn + trigger + GIN + backfill) via the non-interactive diff flow (hand-author the DDL, like `catalog_indexes`).
- [ ] Centralise the regconfig + the vector expression so reads reuse it.
- [ ] Regenerate the client; confirm no drift.

**Acceptance Criteria (AC):**

1. Migration applies cleanly; `prisma migrate diff` shows **no drift** after; the regenerated client compiles (the `Unsupported` column is not selectable in Prisma's typed API — reads use raw SQL, asserted).
2. Inserting an entry populates `search_vector` (non-null, contains title lexemes) without any app code writing it (the trigger fires).
3. Updating `title`/`data`/`seo` refreshes `search_vector`; a word added to a `data` field becomes findable.
4. A word only in a `data` field value (not title/slug) is present in the vector at weight C; a title word is weight A (verified via `ts_rank` ordering in T17.2's tests, or a direct `search_vector @@ to_tsquery` check).
5. Backfill: an entry that existed **before** the migration is searchable afterward (its vector is non-null).
6. Non-functional: `EXPLAIN` of a `search_vector @@ websearch_to_tsquery('simple', 'x')` query uses the **GIN index** (bitmap index scan), not a seq scan (asserted in T17.5).
7. 🔒 The trigger uses a **constant** regconfig (immutability/safety); no user input reaches DDL; `data` is read as JSONB (no string interpolation).

**Definition of Done (DoD):**

- [ ] all ACs verified (repository integration tests hitting the real DB: insert→vector, update→refresh, backfill)
- [ ] migration applies + no drift; GIN index + trigger present; column modelled as `Unsupported`
- [ ] regconfig centralised + reused; no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace; matches the `catalog_indexes` raw-DDL handwriting

**Test notes:** integration (real Postgres): create an entry via the repo → assert
`search_vector` non-null via `$queryRaw`; update a `data` field → assert the new lexeme matches;
a pre-existing row (insert with a NULL vector then run the backfill statement) becomes matchable.
**Risks / edge cases:** `jsonb_to_tsvector` immutability (the trigger avoids the generated-column
constraint); very large `data` (bounded — tsvector is compact); the **language/config** choice
(open question — `simple` is multilingual-safe for Farsi, `english` stems); Prisma trying to
manage the GIN index (keep it raw, not in schema); `seo` may be null (coalesce).

---

### T17.2 — Content list `?q` → FTS + ranking (public + admin) `effort:M` · deps: T17.1

**Goal / why:** the existing `?q` should find body/field text and rank by relevance, not just
match a title substring.
**Personas:** 🌐 API · ⚙️ DevOps · 🎨 UX · 🔒 Security
**Current state:** public list resolves ids via `findFilteredPublishedEntryIds`
(`content-query.repository.ts`, raw SQL, ordered `sort_order, created_at, id`) — it has **no
`q`**; the admin `listEntries` (`entry.repository.ts`) does ILIKE on title/slug. The public
`listPublishedEntries` (`content-read.service.ts`) composes filter + terms.
**Target state:**

- Extend the public list to accept **`?q`**: when present, add
  `search_vector @@ websearch_to_tsquery('simple', :q)` to the WHERE and order by
  `ts_rank(search_vector, query) DESC` (then the existing stable tiebreakers). Compose with the
  existing field-filter (`filterSql`) + taxonomy groups (still AND-ed).
- **Prefix / as-you-type:** normalise `q` so the **last token** gets a `:*` prefix match
  (build the tsquery safely — use `websearch_to_tsquery` for the phrase, OR a controlled
  prefix variant; never string-concat raw `q`).
- Upgrade admin `listEntries` `?q` to the same FTS (drop ILIKE) so the back-office search is
  consistent (admin sees all statuses; still parameterized).
- Empty/whitespace `q` → treated as "no q" (or 400 — documented; proposed: ignored = no filter),
  never a match-everything scan.

**Affected files (likely):** `src/repositories/content/content-query.repository.ts` (add the
FTS predicate + rank order), `src/repositories/content/entry.repository.ts` (`listEntries` FTS),
`src/services/content/content-read.service.ts` (`listPublishedEntries` threads `q`),
`src/models/content/content-public.schemas.ts` (public list `q` param), the public list
controller/route (`?q`), `src/repositories/content/search.repository.ts` (shared tsquery
builder from T17.1).

**Sub-tasks:**

- [ ] Safe `q → tsquery` builder (parameterized; last-token prefix; empty → null).
- [ ] Public `findFilteredPublishedEntryIds` + `listPublishedEntries`: FTS predicate + `ts_rank` order when `q` present.
- [ ] Admin `listEntries`: replace ILIKE with FTS.
- [ ] Document `?q` on the public list schema.

**Acceptance Criteria (AC):**

1. Given two published entries, one with the term only in a `data` field, When `?q=<that term>`, Then both the title-match and the field-match are returned (ILIKE-on-title would have missed the field one).
2. Results are **ranked**: an entry with the query in its **title** (weight A) ranks above one with it only in a field (weight C).
3. `?q` composes with `?filter=` and `?terms=` (all still AND-ed) — a query + a field filter returns only rows matching both.
4. A multi-word `q` matches entries containing those words (websearch semantics: `foo bar` = both); a quoted phrase `"foo bar"` matches the phrase.
5. Prefix: `?q=lapt` matches an entry titled "Laptop" (last-token prefix), for as-you-type.
6. 🔒 A `q` containing SQL/tsquery metacharacters (`' ) | & : *`) neither errors nor injects — it's parameterized; a nonsense `q` returns an empty set, not an error.
7. Only **published, non-deleted** entries are returned by the public list (unchanged scope); admin list still shows all statuses.
8. Non-functional: the query uses the GIN index (no seq scan) and stays paginated.

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: field-match, ranking order, compose-with-filter, prefix, injection-safe, published-only)
- [ ] ILIKE removed from the entry search paths; single shared tsquery builder
- [ ] typed; no `any`; parameterized SQL only
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** integration seeding entries with the query term in different positions
(title vs field) → assert both returned and the title one ranks first; compose with a field
filter; a prefix query; an injection-y `q` returns `[]`.
**Risks / edge cases:** ranking vs the existing `sort_order` (search overrides order — document);
`websearch_to_tsquery` returns an empty query for pure punctuation (→ no rows); keep the
non-`q` path byte-for-byte unchanged (no perf regression on browse).

---

### T17.3 — `terms.search_vector` + trigger + GIN + backfill `effort:M` · deps: none (parallel to T17.2)

**Goal / why:** taxonomy terms (categories/tags) are first-class search targets ("show me the
'Work visa' category") — the same FTS treatment as entries.
**Personas:** 🗄️ Data · 🌐 API · ⚙️ DevOps
**Current state:** `terms` (`prisma/schema.prisma`, M13) has `name`/`description`/`slug`; no
search vector.
**Target state:** mirror T17.1 for `terms`:

- `search_vector Unsupported("tsvector")?` on `Term`; raw migration `add_term_search` with a
  trigger `terms_search_vector_update()` = `setweight(to_tsvector('simple', coalesce(name,'')),'A') ‖ setweight(to_tsvector('simple', coalesce(description,'')),'C')`,
  a `BEFORE INSERT OR UPDATE OF name, description` trigger, a raw GIN index, and a backfill.
- Reuse the shared regconfig constant from T17.1.

**Affected files (likely):** `prisma/schema.prisma` (+ migration `add_term_search`),
`src/repositories/content/search.repository.ts` (term vector reused).

**Sub-tasks:**

- [ ] `Unsupported("tsvector")?` on `Term`; raw migration (column + trigger + GIN + backfill).
- [ ] Reuse the shared config; regenerate; confirm no drift.

**Acceptance Criteria (AC):**

1. Migration applies; no drift; client compiles.
2. Creating/updating a term populates/refreshes its `search_vector` (name at A, description at C) via the trigger — no app code writes it.
3. Backfill: a term that existed before the migration becomes searchable.
4. `EXPLAIN` of a term FTS query uses the term GIN index (asserted in T17.5).
5. 🔒 Constant regconfig; JSONB/text read safely; no user input in DDL.

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: insert/update→vector, backfill)
- [ ] migration applies + no drift; GIN + trigger present; `Unsupported` column
- [ ] shared config reused; lint/typecheck/build/test/format green; no AI trace

**Test notes:** integration creating a term via the taxonomy repo → assert `search_vector`
non-null + matches the name; backfill an older row.
**Risks / edge cases:** same immutability/Prisma-drift notes as T17.1; description may be null
(coalesce); a term's activeness is applied at read time (T17.4), not in the vector.

---

### T17.4 — Unified public `GET /search` (entries + terms, ranked, snippet) `effort:L` · deps: T17.1, T17.3

**Goal / why:** one site-wide search box → ranked results across all content types + taxonomy,
the headline user-facing deliverable.
**Personas:** 🌐 API · 🎨 UX · ⚙️ DevOps · 🔒 Security · 📊 Product
**Current state:** none — there is no cross-type search endpoint or router.
**Target state:**

- `GET /search?q=…[&types=a,b][&locale=en][&page=1][&pageSize=20]`:
  - **Entries**: published, non-deleted, **`ContentType.searchable = true`** (locked decision #2),
    **not** `seo.noindex`, of the requested `locale` (default `en`), optionally narrowed by
    `types` (content-type keys — still must be searchable), matching
    `search_vector @@ websearch_to_tsquery(configFor(locale), q)`, with `ts_rank`.
  - Also expose **`searchable`** on the admin content-type PATCH (a small add here) so an editor
    can toggle a type into/out of global search (the Quark "searchable content-type" pattern).
  - **Terms**: **active** terms (and their taxonomy active), matching their `search_vector`.
  - Merge both by score into a single ranked, paginated list; each result:
    `{ kind: 'entry'|'term', type|taxonomy, slug, title, url, snippet, score }` where `snippet`
    comes from **`ts_headline`** over the best text and `url` is the public path (canonicalPath
    else `/{typeKey}/{slug}` for entries; the term page path for terms).
  - Bounded `pageSize` (e.g. ≤ 50); empty `q` → 400 (documented).
- New `src/services/search/search.service.ts` (+ `search.repository.ts` raw queries),
  `src/controllers/search.controller.ts`, `src/routes/search.routes.ts` registered in
  `routes/index.ts` under `/search`; tag `search`; ETag + short `Cache-Control` (mirror the
  content router).

**Affected files (likely):** `src/repositories/content/search.repository.ts` (new — entry +
term ranked queries), `src/services/search/search.service.ts` (new), `src/controllers/
search.controller.ts` (new), `src/routes/search.routes.ts` (new) + `routes/index.ts`,
`src/models/search.schemas.ts` (new), `src/plugins/swagger.plugin.ts` (`search` tag).

**Sub-tasks:**

- [ ] Ranked entry query (published + routable + non-noindex + optional `types`) with `ts_headline` snippet.
- [ ] Ranked term query (active term + active taxonomy) with snippet.
- [ ] Merge + globally rank + paginate + total; build public `url` per result.
- [ ] Route + controller + schema + ETag/short-cache; register; swagger tag.

**Acceptance Criteria (AC):**

1. `GET /search?q=<term>` returns a ranked list mixing matching entries and terms; a title-match outranks a body-match; each result carries `kind`, `slug`, `title`, `url`, and a `snippet`.
2. `snippet` highlights the query (`ts_headline`), and is derived from the matched text (title/field for entries, name/description for terms).
3. `?types=product,article` restricts entry results to those content types; terms are unaffected by `types` (or excluded when `types` is entry-only — documented).
4. Pagination: `page`/`pageSize` page a stable, ranked ordering with a correct `total`; `pageSize` over the cap is clamped.
5. 🔒 A **draft**, soft-deleted, **non-routable**, or `seo.noindex` entry never appears; an **inactive** term (or term of an inactive taxonomy) never appears; `q` is fully parameterized (injection-safe); the endpoint is **tokenless/public** and sets no cookie.
6. Empty/whitespace `q` → **400**; a `q` with no matches → `200` with an empty list + `total: 0`.
7. Non-functional: entries and terms are each an index-backed query (GIN, no seq scan — EXPLAIN in T17.5); the response is ETagged + short-cached (`public, max-age=…`).

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: mixed ranked results, snippet, `types` filter, pagination+total, noindex/draft/inactive exclusion, injection, empty-q 400, ETag)
- [ ] published/routable/active scoping enforced in SQL; single shared tsquery builder + regconfig
- [ ] typed DTOs; no `any`; parameterized SQL; ETag mirrors the content/menu controllers
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** integration seeding a routable + a non-routable type, a noindex entry, an
inactive term → assert only the eligible ones surface, ranked, with snippets; a `types` filter;
pagination totals; an empty `q` → 400.
**Risks / edge cases:** merging two ranked sets fairly (normalise `ts_rank` across the two
queries — or `UNION ALL` + single `ORDER BY rank`); `ts_headline` cost on large text (bounded
options); multi-locale (single-locale now — note); products appear automatically (they're
routable entries) — confirm desired.

---

### T17.5 — OpenAPI + full e2e + perf (EXPLAIN) + green gate + docs close-out `effort:M` · deps: all

**Goal / why:** prove relevance, index usage, and the public contract; close the milestone.
**Personas:** 🌐 API · 🧪 QA · ⚙️ DevOps · 📊 Product
**Current state:** M13–M16 close-out pattern (`docs.test.ts`, swagger tags, e2e, README, MCP).
**Target state:** OpenAPI `search` tag + `/search` path (+ the public list's new `?q` param);
`docs.test.ts` asserts them + the tokenless posture. A **full HTTP e2e** (`search-e2e.test.ts`):
seed a couple of content types + entries (title vs field-value matches) + terms → `/search`
returns them ranked with snippets → `?types=` narrows → a noindex/draft/inactive one is absent
→ the per-type list `?q` finds a field match → an injection-y `q` is safe. A **perf assertion**:
`EXPLAIN` (via `$queryRaw`) of the entry + term FTS queries shows a GIN/bitmap index scan (not a
seq scan). No new seed data file needed (reuse existing seeds). Docs (README, this doc), MCP,
memory updated.

**Affected files (likely):** `src/plugins/swagger.plugin.ts`, `test/integration/docs.test.ts`,
`test/integration/search-e2e.test.ts` (new), `test/integration/search-explain.test.ts` (new or
folded in), `README.md`, this doc.

**Sub-tasks:**

- [ ] OpenAPI `search` tag/path + `?q` on the content list; `docs.test.ts` assertions (path + tokenless).
- [ ] Full e2e: mixed ranked results + snippet + `types` + exclusion + list `?q` + injection-safe.
- [ ] EXPLAIN test: entry + term FTS queries use the GIN index.
- [ ] README search surface; MCP doc + memory; full green gate.

**Acceptance Criteria (AC):**

1. `/docs` documents the `search` tag + `/search` path + the list `?q`; the docs test asserts them + `/search` is not cookie-secured.
2. The e2e deterministically covers: title-match outranks field-match, snippet present, `types` filter, noindex/draft/inactive excluded, list `?q` finds a field match, injection-safe `q`.
3. The EXPLAIN test proves the GIN index is used for both the entry and term FTS queries.
4. Full green gate; docs + MCP + memory updated; no AI trace.

**Definition of Done (DoD):**

- [ ] green gate (lint + typecheck + build + `npm test` + format); e2e stays under the global rate limit (build fixtures once)
- [ ] docs/MCP/memory updated; README surface added
- [ ] no AI trace; then push + MR (owner authorizes)

**Test notes:** the e2e is the milestone anchor — relevance + scoping + safety; the EXPLAIN test
guards against a future change silently dropping the index.
**Risks / edge cases:** EXPLAIN output format across PG versions (match on `idx`/`Bitmap`
loosely); the e2e's request count vs the 100/min limiter (seed once in `beforeAll`).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-17.1: Spec-faceted / field search integration** — let `/search` also filter by spec
  values or content facets (RAM ≥ 8GB) — ties M15 specs + M17 into product discovery. · later · L.
- **IDEA-17.2: Search-language setting + per-locale vectors** — a `search_language` setting
  (`simple`/`english`/…) and, once i18n lands, a per-locale `search_vector`. Needed for real
  Persian stemming (a `pg_trgm` or an ICU/Persian dictionary extension). · with i18n · M.
- **IDEA-17.3: Typo tolerance / fuzzy (`pg_trgm`)** — a trigram similarity fallback so a
  misspelled query still matches (Postgres `pg_trgm`, no new infra). Bridges the gap to
  Meilisearch-grade fuzziness. · M17+ · M.
- **IDEA-17.4: Meilisearch swap (pluggable search port)** — abstract search behind an interface
  so an instance can opt into Meilisearch/Typesense for typo-tolerance + instant relevance,
  keeping Postgres FTS as the zero-infra default. · later/perf · L.
- **IDEA-17.5: Search analytics** — log queries (+ zero-result ones) to an admin report for
  content-gap insight. A report, not a notification. · platform · S.
- **IDEA-17.6: Autocomplete / suggestions endpoint** — a lightweight `GET /search/suggest?q=`
  returning top titles/terms for a typeahead, cached. · M17+ · S.
- **IDEA-17.7: Synonyms / weighting config** — an admin-editable synonym dictionary + tunable
  A/B/C/D weights per content type. · later · M.
- **IDEA-17.8: Highlight-aware result cards** — return structured match positions (not just an
  HTML snippet) so the frontend can render its own highlight styling. · S.

## Risks & open questions

> **Items 1, 4, 5 are RESOLVED — see "✅ Locked decisions (owner, 2026-08-12)" above.** The
> menu is kept for the record. One sub-question stays open: whether taxonomy **terms** should
> also be gated by a searchable flag (proposed: no — terms are always searchable).

1. **Text-search config (language)** — ✅ LOCKED: **locale-driven** (`en → english`, else
   `simple`); reads locale-scoped. _(was: single `simple` vs `english`)_
2. **Vector maintenance** — proposed **trigger** (`BEFORE INSERT/UPDATE`), not a generated
   STORED column (avoids `jsonb_to_tsvector` IMMUTABLE constraints + Prisma's lack of generated
   support). Confirm.
3. **Prisma modelling** — the tsvector column is `Unsupported("tsvector")?` (Prisma knows it,
   won't drop it); the GIN index + trigger are **raw** (like the catalog expression indexes,
   Prisma leaves them). Reads use `$queryRaw`. Confirm this matches the project's DDL handwriting.
4. **/search scope** — ✅ LOCKED: gated by a **`ContentType.searchable`** admin flag (Quark
   pattern), + published/non-deleted/non-noindex; terms always searchable. _(was: `isRoutable`)_
5. **Prefix / typo** — ✅ LOCKED: **last-token prefix (`:*`)**; full typo tolerance = IDEA-17.3
   (`pg_trgm`).
6. **Products in global search** — products are `entries` of a routable `product` type → they
   appear in `/search` automatically. Confirm desired (proposed: yes).
7. **Ranking merge** — entries and terms are two queries; proposed `UNION ALL` + a single
   `ORDER BY ts_rank DESC` with a small `kind` tiebreak. Acceptable?
8. **Empty `q`** — proposed **400** on `/search` (a search needs a query); the list `?q` empty is
   simply ignored (browse). Confirm.
9. **Caching** — proposed ETag + short `public, max-age=30–60`; open-ended queries have low cache
   hit, so no Redis result cache (the GIN index is the perf story). Confirm.
10. **Migration/back-compat** — additive columns + indexes + backfill; the non-`q` browse path is
    byte-for-byte unchanged (no perf regression). No data loss.
