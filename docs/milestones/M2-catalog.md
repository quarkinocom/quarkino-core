# Milestone M2 — Catalog (Products / Collections / Brands) (task breakdown)

> **Planning artifact** (per the `milestone-breakdown` skill). No feature code
> until the owner approves. Builds directly on the M1 content engine.

## Recap

- **Goal (from → to):** No catalog exists (Shopify products were removed). Target:
  a curated luxury catalog of **one-of-one** pieces, its collections and brands,
  and a **server-side filtered/sorted/paginated/searchable** public API the
  storefront consumes.
- **Effort:** ~1.5–2 weeks (6 tasks).
- **Depends on:** M1 (done) — products/collections/brands are **content types on
  the M1 engine**; membership uses M1 references; single-product read reuses the
  M1 public read.

### Owner decisions (this session)

1. **Product = a content type** (`product`) on the M1 engine — not dedicated
   tables. Collections and brands are content types too. Consistent with the
   feature-on-content-type vision; viable here because pieces are **one-of-one**
   (inventory is a _status_, not a decrementing counter, so JSON storage is safe)
   and the catalog is small (curated), so JSON filtering is performant.
2. **Single currency EUR, two prices.** Money is integer **cents**, currency a
   fixed `EUR` (no per-product currency, no floats). Each product carries a
   **selling price** `price_cents` (required — the price actually charged) and an
   optional **original price** `compare_at_cents` (the pre-discount / list
   price). When `compare_at_cents > price_cents` the piece is **on sale**;
   filtering and sorting operate on the effective selling price. (Whether the
   storefront _renders_ a struck-through price / discount badge is a frontend
   display choice — the frontend brand rules lean against an outlet look — but
   the backend models both prices and an `onSale` flag/filter regardless.)

### Design consequences

- **Queryability.** Filterable/sortable product attributes (price_cents, brand,
  color, material, item_type, condition, availability) live as top-level keys in
  the entry's JSON `data`. We add **jsonb GIN + expression indexes** and use a
  small amount of **raw SQL** for numeric price range/sort (Prisma JSON filters
  cover equality/containment; numeric range/order needs raw SQL). At the first client's scale
  this is fast and correct.
- **Membership.** A product references its collection(s) via M1 `REFERENCE`
  fields; a collection's products are the **incoming references** (reuse
  `EntryReference` / `listIncoming`). No new join table.
- **Single-product page** reuses M1's public read (`/content/product/:slug` shape
  already resolves fields + blocks + refs); the catalog API adds the _list/query_
  and _facets_ the single-read doesn't do, under a `/catalog` surface.
- **Inventory = status.** `availability ∈ {in_stock, reserved, sold}`, `quantity`
  defaults 1. Reserve/sell transitions come in M3/M4; M2 just models + reads them.

## Entry criteria

- [ ] M1 merged and green (content types, entries, blocks, references, public read).
- [ ] Frontend `sample-products/` (3 real pieces) available as the seed source.

## Exit criteria (Milestone DoD)

- [ ] `product`, `collection`, `brand` content types defined + seeded with the 3
      real sample pieces, their brands, and at least one collection.
- [ ] `GET /catalog/products` filters (brand, price range, color, material,
      item_type, condition, availability, collection), sorts (newest, price
      asc/desc, featured), searches (title/brand/reference), and paginates —
      server-side, indexed.
- [ ] `GET /catalog/facets` returns the available filter options (distinct
      brands/colors/materials/… with counts) for the filter UI.
- [ ] Collections and brands have list + detail endpoints; a collection detail
      returns its member products.
- [ ] `featured` / `bestSeller` are real, queryable data.
- [ ] Full green gate; `/docs` documents every catalog route; milestone + MCP
      docs updated. No AI trace.

## Task dependency order

```
T2.1 catalog content model + indexes ─┬─ T2.2 product query layer ─┬─ T2.3 products API + facets ─┐
                                       └─ T2.4 collections & brands API ──────────────────────────┤
                                          T2.5 seed sample catalog ◀── (needs T2.1)               │
                                          T2.6 OpenAPI + e2e + gate + docs ◀── all ───────────────┘
```

## Effort roll-up

| Task | Title                                                  | Effort |
| ---- | ------------------------------------------------------ | ------ |
| T2.1 | Catalog content model (types + fields + jsonb indexes) | M      |
| T2.2 | Product query layer (filter/sort/search/paginate)      | L      |
| T2.3 | Public products API + facets                           | M      |
| T2.4 | Collections & brands API (+ membership, featured)      | M      |
| T2.5 | Seed the real sample catalog                           | M      |
| T2.6 | OpenAPI + e2e + green gate + docs                      | M      |

---

### T2.1 — Catalog content model (types + fields + jsonb indexes) `effort:M` · deps: M1

**Goal / why:** Define the `product`, `collection`, `brand` content types and the
indexes that make product JSON queryable.
**Personas:** 🗄️ Data · 📊 Product · 👨‍💻 DX
**Current state:** M1 engine exists; no catalog types; `entries.data` is jsonb with no expression indexes.
**Target state:** Three content types with a well-chosen field set (below), created idempotently via the seed/type-definition path, plus a migration adding jsonb indexes for the filterable/sortable product keys.
**Product field set (in `data`):** `price_cents` (NUMBER, required — selling price in EUR cents), `compare_at_cents` (NUMBER, optional — original/list price; on sale when `> price_cents`), `brand` (REFERENCE→brand), `collections` (GROUP of REFERENCE→collection, or repeated REFERENCE), `availability` (SELECT in_stock|reserved|sold), `quantity` (NUMBER, default 1), `color`/`material`/`item_type`/`condition` (SELECT), `reference` (TEXT), the 9 auth specs (TEXT), `details` (GROUP), `dimensions` (GROUP), `highlights` (GROUP), `media` (GROUP of IMAGE+alt+role), `featured`/`best_seller` (BOOLEAN), section copy (RICHTEXT). `brand` type: name(entry.title)+logo+description+slug. `collection` type: title+description+cover+slug.
**Affected files (likely):** `prisma/seed/catalog.ts` (type defs), a migration `..._catalog_indexes` (raw `CREATE INDEX` on `((data->>'price_cents')::int)`, `((data->>'compare_at_cents')::int)`, `(data->>'brand')`, `(data->>'availability')`, GIN on `data`).
**Sub-tasks:**

- [ ] Author the three type specs + field attachments (reuse the M1 seed helpers).
- [ ] Add a Prisma migration with the jsonb expression + GIN indexes.
- [ ] Decide/normalize the SELECT option sets (colors, materials, item types, conditions) from the frontend spec.
      **Acceptance Criteria (AC):**

1. Seeding creates `product`/`collection`/`brand` types with their fields; re-seeding is idempotent.
2. The migration creates the expression indexes; `EXPLAIN` shows an index scan for a `price_cents` range filter on a non-trivial dataset (documented, not asserted in CI).
3. A `product` entry with a valid `data` payload passes the M1 validation engine; an out-of-range SELECT (e.g. unknown color) is rejected 422.
4. `brand` and `collection` entries validate and publish via the existing M1 admin.
   **DoD:** migration applies + is idempotent under `migrate deploy`; types documented; green gate; no AI trace.
   **Test notes:** an integration test that seeds the types and creates/validates a product entry (happy + a bad SELECT).
   **Risks:** index choice — start with the highest-selectivity filters (brand, price, availability); add more if EXPLAIN shows scans.

---

### T2.2 — Product query layer (filter / sort / search / paginate) `effort:L` · deps: T2.1

**Goal / why:** The heart of M2 — turn a filter/sort/search request into an efficient query over product entries.
**Personas:** 🗄️ Data · 🌐 API · 🧪 QA · 👨‍💻 DX
**Current state:** M1 `listEntries` filters only by type/status/`q`(title/slug) and paginates; no attribute filters, no numeric range, no facets.
**Target state:** `src/repositories/content/product-query.repository.ts` (raw SQL, parameterized) + `src/services/catalog/product-query.service.ts` producing a typed, validated query with: filters (brand, price min/max on the selling price `price_cents`, `onSale` = `compare_at_cents > price_cents`, color, material, item_type, condition, availability, collectionId), sort (newest|price_asc|price_desc|featured), full-text-ish search (title/brand/reference ILIKE), cursor/offset pagination, and a **facets** aggregation (distinct values + counts for the filter UI). PUBLISHED-only.
**Affected files (likely):** the two files above (+ tests); a shared query-params type/validator.
**Sub-tasks:**

- [ ] Define + validate the query params (whitelist filter keys; clamp page size; validate sort enum; parse price ints).
- [ ] Build a parameterized SQL `WHERE`/`ORDER BY` against `entries` (contentType=product, status=PUBLISHED, deletedAt null) using `data->>` expressions; never string-concatenate user input.
- [ ] Collection filter via the `entry_references` edges (products referencing the collection).
- [ ] Facets query (grouped counts of brand/color/material/item_type/availability).
      **Acceptance Criteria (AC):**

1. Filtering by `brand` returns only that brand's published products; combining filters ANDs them.
2. `priceMin`/`priceMax` filter on `price_cents` (selling price, inclusive integer cents); a non-numeric price param is rejected 400.
3. Sort `price_asc`/`price_desc` orders by `price_cents`; `newest` by `publishedAt,id`; results are deterministic (stable tiebreaker).
4. `onSale=true` returns only pieces where `compare_at_cents > price_cents`; the card exposes both prices so the frontend can render the saving if it chooses.
5. `collectionId` filter returns exactly the products that reference that collection.
6. Search matches title/brand/reference case-insensitively; empty/whitespace search is ignored.
7. Pagination returns `total` and the correct slice; page size is clamped (e.g. ≤ 100).
8. Facets return each filter dimension's distinct values with correct counts over the current filter set.
9. **Security:** all SQL is parameterized; a filter value containing `' OR 1=1` changes nothing and injects nothing (test it).
10. DRAFT/soft-deleted products never appear.
    **DoD:** raw SQL parameterized (proven by an injection test); scenario list first; integration tests against real Postgres for every filter/sort/facet/pagination path; green gate.
    **Test notes:** integration tier — seed a handful of products spanning brands/prices/colors/availability, then assert each filter/sort/facet.
    **Risks:** raw SQL correctness — keep it in one small, well-tested repository function; map columns explicitly.

---

### T2.3 — Public products API + facets `effort:M` · deps: T2.2

**Goal / why:** Expose the query layer as the storefront's catalog listing + single-product read.
**Personas:** 🌐 API · 👨‍💻 DX · 🧪 QA
**Current state:** M1 serves a single entry by type+slug; no `/catalog` surface, no list-with-filters, no facets.
**Target state:** Public `GET /catalog/products` (query params → filtered/sorted/paginated list of product cards), `GET /catalog/products/:slug` (full product via M1 read), `GET /catalog/facets` (filter options). Cache-Control; no cookies.
**Affected files (likely):** `src/routes/catalog.routes.ts`, controller, `src/models/catalog/*.schemas.ts`, a product **card** DTO (compact: id, slug, brand, title, `priceCents`, `compareAtCents`, `onSale`, image, availability, badges).
**Sub-tasks:**

- [ ] Query-string schema (filters/sort/search/page) with coercion + bounds.
- [ ] Card DTO mapper (list) vs full read (detail, reuse M1).
- [ ] Facets endpoint shape for the filter sidebar.
- [ ] Cache-Control + no-cookie; register under `/catalog`.
      **Acceptance Criteria (AC):**

1. `GET /catalog/products?brand=…&priceMin=…&sort=price_asc&page=2` returns the correct filtered/sorted/paginated cards + `total`.
2. `GET /catalog/products/:slug` returns the full published product (fields/blocks/refs resolved) or 404 for draft/unknown.
3. `GET /catalog/facets` returns brands/colors/materials/item_types/availability with counts.
4. Invalid query params (bad sort, non-numeric price, oversize page) → 400 with the shared error envelope.
5. Responses are cacheable and set no cookie; only PUBLISHED products appear.
   **DoD:** e2e via `app.inject()` for each AC; card DTO is a pure tested mapper; Swagger documents every route with examples; green gate.
   **Test notes:** e2e over a seeded catalog; assert card shape + filter/sort/facet wiring end-to-end.
   **Risks:** contract drift with the frontend product card — snapshot the card shape.

---

### T2.4 — Collections & brands API (+ membership, featured) `effort:M` · deps: T2.2

**Goal / why:** Brand and collection listing/detail pages, with a collection's member products and the featured/bestseller surfaces.
**Personas:** 🌐 API · 📊 Product · 🗄️ Data
**Current state:** none.
**Target state:** `GET /catalog/collections`, `GET /catalog/collections/:slug` (collection + its published member products, paginated), `GET /catalog/brands`, `GET /catalog/brands/:slug` (brand + its products). `GET /catalog/products?featured=true` / a `featured`/`bestSeller` surface for the home page.
**Affected files (likely):** extend catalog routes/controllers/services; reuse T2.2 query for member products (filter by collectionId / brand).
**Sub-tasks:**

- [ ] Collection list + detail (detail = collection fields + its products via the reference edges, paginated).
- [ ] Brand list + detail (detail = brand fields + its products).
- [ ] `featured`/`best_seller` filter on the products query; a home "curated" list.
      **Acceptance Criteria (AC):**

1. `GET /catalog/collections/:slug` returns the published collection and only its **published** member products, paginated.
2. `GET /catalog/brands/:slug` returns the brand and its published products.
3. `?featured=true` (or a dedicated route) returns only products flagged featured.
4. Unknown/draft collection or brand → 404.
5. Only PUBLISHED entities are ever returned.
   **DoD:** e2e for membership (product↔collection via references), featured filter, 404s; green gate; Swagger.
   **Test notes:** seed 2 collections + 2 brands + products spanning them; assert membership + featured.
   **Risks:** membership correctness — the reference-edge direction (product→collection) must be the query basis; test it explicitly.

---

### T2.5 — Seed the real sample catalog `effort:M` · deps: T2.1

**Goal / why:** Populate the 3 real sample pieces (from the frontend `sample-products/`), their brands, and a collection, so the API + storefront render real data.
**Personas:** 📊 Product · 🗄️ Data · 🧪 QA
**Current state:** M1 content seed exists; no catalog data.
**Target state:** `prisma/seed/catalog.ts` seeds brands, collections, and the 3 products (published) with real copy/specs/media paths from `sample-products/` in the first client's repository. Idempotent. Wired into `prisma/seed.ts`.
**Sub-tasks:**

- [ ] Transcribe the 3 pieces' fields (title, price_cents, brand, specs, details, dimensions, media, collection) from the sample txts.
- [ ] Seed brands + one/two collections; link products via references.
- [ ] Idempotent upsert by slug; publish.
      **Acceptance Criteria (AC):**

1. Re-running the seed keeps row counts stable (idempotent).
2. After seed, `GET /catalog/products` returns the 3 pieces with correct price/brand/availability; `:slug` returns full detail.
3. Collection/brand detail returns the seeded members.
4. Copy contains no Shopify/AI trace and matches brand voice.
   **DoD:** idempotency asserted; green gate; keys/slugs match the frontend's expectations.
   **Test notes:** seed → assert the 3 products queryable + filterable by their real brand/price.
   **Risks:** price placeholders — the spec marks prices TBD; use agreed placeholder cents with an internal note, or omit price + mark availability, per owner.

---

### T2.6 — OpenAPI + e2e + green gate + docs `effort:M` · deps: all

**Goal / why:** Close the milestone: docs, a full catalog e2e, and updated knowledge.
**Personas:** ⚙️ DevOps · 🧪 QA · 👨‍💻 DX
**Target state:** `catalog` Swagger tag on every route with examples; one full e2e (seed → filter → facets → collection → single product); milestone + MCP/roadmap docs updated to "M2 done, M3 next".
**Acceptance Criteria (AC):**

1. `/docs` lists every `/catalog` route with request/response examples + the shared error component.
2. The full-flow e2e passes deterministically against real Postgres.
3. `lint && typecheck && build && test && format:check` all green.
4. MCP/roadmap docs reflect M2 done.
   **DoD:** full green gate; docs + MCP updated; no AI trace; milestone DoD checked.
   **Risks:** none beyond keeping the catalog contract in step with the frontend.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-2.1: Related-products algorithm** — replace "latest N" with real similarity (brand/collection/price band). · M6+ · medium.
- **IDEA-2.2: Saved searches / wishlist** — user-scoped favourites (the spec flags a wishlist). · with M4 account · medium.
- **IDEA-2.3: Product media as managed uploads** — tie the `media` field to the S3 uploader (creds already in `.env`). · uploader milestone · medium.
- **IDEA-2.4: Multi-variant products** — the current model is one-of-one; a future line may need real variants/stock counters. · later · large.
- **IDEA-2.5: Full-text search (Postgres `tsvector`)** — upgrade ILIKE search to ranked FTS as the catalog grows. · later · small–medium.
- **IDEA-2.6: Price history / provenance timeline** — audit of price/status changes (ties to Quark Histories). · M7 · medium.

## Risks & open questions

1. **Two prices, EUR cents.** `price_cents` (selling, required) + `compare_at_cents` (original, optional). Filter/sort use the selling price; `onSale` derives from the pair. The seed uses real values the owner provides. The storefront decides whether to _show_ the struck-through original / discount — the backend always models both.
2. **JSON query performance.** Fine at curated scale; if the catalog grows large, promote the hottest filter keys to generated columns (Postgres `GENERATED ... STORED`) with btree indexes — a clean, later optimization that needs no API change.
3. **Card contract.** The storefront product card shape must be snapshot-locked (T2.3) to avoid drift.
4. **Collection membership direction.** Modeled as product→collection references; the collection page reads incoming edges. Keep this single source of truth (don't also store a products[] list on the collection).

---

## Delivery notes (what shipped)

**M2 DONE** — T2.1–T2.6 on `feat/catalog`, each its own commit, full green gate throughout (final suite: **276 tests**). Products/collections/brands are content types on the M1 engine; the catalog surface is a `/catalog` read API over them.

- **T2.1** — `brand`/`collection`/`product` content types + product field set; jsonb GIN + expression indexes migration (`price_cents`, `compare_at_cents`, `brand`, `availability`).
- **T2.2** — parameterized raw-SQL query layer (filters incl. price-range + `onSale` + collection membership via reference edges; sort; ILIKE search; pagination) + facets; injection-safe.
- **T2.3** — public `GET /catalog/products` (cards), `/catalog/facets`, `/catalog/products/:slug` (M1 read).
- **T2.4** — `/catalog/collections(/:slug)` + `/catalog/brands(/:slug)` with member products; `featured` via the products filter.
- **T2.5** — real seed: two real fashion houses, four collections, the 3 sample pieces (placeholder EUR prices + placeholder media URLs).
- **T2.6** — full catalog e2e; Swagger documents all 7 `/catalog` routes; docs updated.

**Deviations / notes:**

- **Prices & media are placeholders** in the seed (owner to supply real figures; images await the media/uploader milestone — S3 creds already in `.env`).
- **Coverage ratchet still deferred** (same as M1 — a DevOps-milestone concern); coverage comes from the scenario-driven suites.
- Added a **`saddle`** `item_type` option for the saddle bag.
- The single-product page reuses the M1 public read as-is (`/catalog/products/:slug` returns the same shape as `/content/product/:slug`).
