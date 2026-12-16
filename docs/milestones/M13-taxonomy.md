# Milestone M13 — Taxonomy (nested categories + tags) (task breakdown)

> **Planning artifact** (per `milestone-breakdown`). No feature code until the
> owner approves. First milestone of the **second-client white-label program**
> (see memory `second-client-whitelabel.md`); the whole track is **content-first**.
>
> **Goal:** give the content engine a real **taxonomy** layer — hierarchical
> **categories** and flat **tags** — that any content type can be classified by,
> so the storefront/site can drive category & tag pages, filtered listings, and
> breadcrumbs. Generic + white-label: the second client (blog categories, destinations,
> …) and the first client (product categories) both attach their own vocabularies via seed.

## Design decisions (⭐ the "why", before the tasks)

- **Dedicated taxonomy models, not content-types.** A term tree is a distinct
  concern from an `Entry`: it needs cheap tree queries, per-term image/description,
  ordering, term↔entry M2M, and (M15) a spec-form attachment. Modelling terms as
  entries + references would make nesting, ordering and facet counts slow and
  awkward. So we add first-class `Taxonomy` + `Term` + `EntryTerm`.
- **Engine-native assignment via a new `TAXONOMY` field type.** Instead of a
  side-channel, a content type declares a `TAXONOMY` field (`config.taxonomyKey`);
  the entry's `data` holds selected term ids; on write we **reconcile `EntryTerm`
  rows from the data** — exactly mirroring how `syncEntryReferences`
  (`reference.service.ts`) mirrors `EntryReference` from REFERENCE fields. This
  keeps one write path, one admin form, and denormalized rows for fast reads. A
  thin direct endpoint (`PUT /admin/entries/:id/terms`) is also provided for
  content types that don't declare the field.
- **Materialized path for O(1) breadcrumbs & cheap subtrees (performance).** Each
  `Term` stores `path` (slash-joined ancestor ids, e.g. `/a/b/`) + `depth`. Then
  "all descendants of X" is a single `path LIKE '/a/b/%'` (indexed), and a
  breadcrumb is one `id IN (ancestors)` — **no recursive CTE per request**. Path
  is rebuilt for a subtree only on reparent.
- **Read-heavy → Redis cache + ETag, busted on write** — reuse the `menu-cache`
  pattern (`src/lib/cache/menu-cache.ts`) generalized to taxonomy keys.
- **Reuse existing "handwriting":** tree cycle/depth/reparent guards mirror
  `menu-item-validation.ts`; transactional reorder mirrors `reorderItems`
  (`menu.repository.ts`) / `reorderFields`; icons/images via `Asset` + `/media`
  (M3/M12 incl. sanitized SVG); slug pattern from M12; capability like
  `menus:manage`; audited via `recordAudit`; DTO mappers + `Cache-Control` like
  the public content/menu reads.
- 🔔 **Notifications lens (decided):** taxonomy/term/assignment writes are
  **internal editorial actions → NO notification** (explicit, like menu edits).

## Recap

- **Goal (from → to):** today the engine has content types + typed fields +
  entries + `EntryReference` edges, but **no taxonomy** — no way to classify an
  entry under a nested category or a tag, no category/tag pages, no faceted
  filtering. M13 adds a generic taxonomy layer (vocabularies → nested term tree →
  entry assignment) with public tree/term reads, faceted filtering, breadcrumbs,
  and caching.
- **Effort:** ~2–2.5 weeks (8 tasks).
- **Depends on:** M1 (content engine), M3 (`Asset` + `/media`), M12 (tree
  validation + reorder + `menu-cache` patterns to reuse), M9 (RBAC).

## Grounding (verified in code, 2026-08-11)

- **Field validation** (`src/services/content/field-validation.ts`): a `switch`
  over `ContentFieldType`; REFERENCE collects ids and resolves their target types
  via an **injected** `resolveReferenceTypes(ids)` callback (engine stays pure).
  A `TAXONOMY` case follows the same shape with an injected term resolver.
- **Reference reconciler** (`src/services/content/reference.service.ts`):
  `syncEntryReferences(entryId)` rebuilds the edge set from the entry's data on
  every write; `assertReferencesPublishable`, `getIncomingReferences`. The
  `EntryTerm` reconciler is a direct sibling.
- **Entry repo** (`src/repositories/content/entry.repository.ts`):
  `createEntry/updateEntry/listEntries/findPublishedEntrySummaries/
findEntriesByIds` — the term batch-resolver and term-filtered list hook in here.
- **Content list filter** (`src/services/content/content-filter.ts`, M3 T3.6):
  parameterized AND/OR jsonb filter — term filtering composes with it.
- **Field config validation** (`config-validation.ts`): per-type config rules —
  add the `TAXONOMY` rule (`taxonomyKey` must exist, `multiple` bool).
- **Cache/tree/reorder to reuse:** `src/lib/cache/menu-cache.ts`,
  `src/services/menu/menu-item-validation.ts`, `reorderItems` in
  `src/repositories/menu.repository.ts`.

## ⭐ Owner decisions (defaults chosen — "go with proposals")

1. **Assignment mechanism:** engine-native `TAXONOMY` field type (primary) **+** a
   direct `PUT /admin/entries/:id/terms` endpoint (secondary). ✅ both.
2. **Term depth cap:** **5** (categories can be deeper than menus). Configurable
   constant `MAX_TERM_DEPTH`.
3. **Slug scope:** unique **per taxonomy** (`@@unique([taxonomyId, slug])`) — same
   slug may exist in different vocabularies. Public URL = `(taxonomyKey, termSlug)`.
4. **Path format:** `path` = slash-joined ancestor **ids** (`/rootId/childId/`) +
   `depth` int; both maintained on create/reparent.
5. **Term media:** `imageAssetId` (→Asset, SetNull) + optional `iconSlug`
   (icon-package), like menu items; SVG allowed (sanitized, M12).
6. **i18n:** deferred — terms are single-locale now; `metadata` JSON can hold
   translations/extra (color, badge, seo) later without a migration.
7. **Capability:** `taxonomy:manage` → SUPER_ADMIN + EDITOR (editorial), like
   `menus:manage`.

## Entry criteria

- [ ] Owner approved this breakdown (or "go with the proposals").
- [ ] `main` green (M12 + tidy merged — done).

## Exit criteria (Milestone DoD)

- [ ] Admin can CRUD **taxonomies** (a vocabulary: key, name, hierarchical flag,
      which content types it applies to) and their **terms** (nested tree, slug,
      description, image/icon, metadata, order, activate) — with reparent/reorder.
- [ ] A content type can declare a **`TAXONOMY` field**; saving an entry
      reconciles its `EntryTerm` rows; a direct `PUT /admin/entries/:id/terms`
      also works. Assigning a term from another taxonomy → 400.
- [ ] **Public reads:** `GET /taxonomies/:key` (active tree), `GET
/taxonomies/:key/terms/:slug` (term + breadcrumb + children + paginated
      entries, optionally whole subtree) with **facet counts**; entry public read
      includes its resolved terms (with breadcrumb).
- [ ] Content list can **filter by term slugs** (AND/OR, optional subtree),
      composing with the existing jsonb filter.
- [ ] Taxonomy reads are **cached (Redis)** and **busted on any taxonomy/term/
      assignment write**; term pages send an ETag.
- [ ] Every `/admin/taxonomies/*` route is capability-guarded (401/403) + audited;
      🔔 no notification emitted (decided).
- [ ] Full green gate; OpenAPI (`admin-taxonomies` + `taxonomies` tags) + docs +
      MCP + memory updated; **no AI trace**.

## Task dependency order

```
T13.1 schema (Taxonomy + Term tree + EntryTerm) + repo ─┐
T13.2 admin: taxonomy CRUD (+ taxonomy:manage) ──────────┤ (deps 13.1)
T13.3 admin: term CRUD + tree guards + path maintenance ─┤ (deps 13.1)
T13.4 admin: term reorder + reparent (subtree path rebuild)┘ (deps 13.3)
T13.5 TAXONOMY field type + EntryTerm reconciler + direct assign (deps 13.1, 13.3)
T13.6 public read: tree + term page + breadcrumb + facets + entry.terms (deps 13.3, 13.5)
T13.7 content list term filter + Redis cache + ETag + bust (deps 13.6)
T13.8 seed + OpenAPI + e2e + green gate + docs (deps all)
```

## Effort roll-up

| Task  | Title                                                   | Effort |
| ----- | ------------------------------------------------------- | ------ |
| T13.1 | Prisma models (Taxonomy + Term tree + EntryTerm) + repo | M      |
| T13.2 | Admin: taxonomy CRUD + `taxonomy:manage`                | M      |
| T13.3 | Admin: term CRUD + tree guards + path maintenance       | L      |
| T13.4 | Admin: term reorder + reparent (subtree path rebuild)   | M      |
| T13.5 | `TAXONOMY` field type + `EntryTerm` reconciler + assign | L      |
| T13.6 | Public read: tree + term page + breadcrumb + facets     | M      |
| T13.7 | Content list term filter + Redis cache + ETag + bust    | M      |
| T13.8 | Seed + OpenAPI + full e2e + green gate + docs           | M      |

---

### T13.1 — Prisma models (Taxonomy + Term tree + EntryTerm) + repository `effort:M` · deps: none

**Goal / why:** the data foundation — a vocabulary, a nested term tree with a
materialized path for cheap subtree/breadcrumb queries, and the entry↔term join.
**Personas:** 🗄️ Data · 🌐 API · 🔒 Security · ⚙️ DevOps
**Current state:** no taxonomy concept; classification only via `EntryReference`.
**Target state (Prisma + migration `add_taxonomy`):**

- `Taxonomy` — `{ id, key @unique, name, description?, hierarchical Boolean
@default(true), contentTypeKeys String[] (which types may use it), isActive
@default(true), createdAt, updatedAt }`.
- `Term` — `{ id, taxonomyId → Taxonomy (Cascade), parentId? → Term (self,
Cascade), name, slug, description?, iconSlug?, imageAssetId? → Asset (SetNull),
metadata Json @default("{}"), path String (/ancestorIds/), depth Int
@default(0), sortOrder Int @default(0), isActive @default(true), createdAt,
updatedAt }`; `@@unique([taxonomyId, slug])`, `@@index([taxonomyId, parentId,
sortOrder])`, `@@index([taxonomyId, path])`, `@@index([imageAssetId])`.
- `EntryTerm` — `{ id, entryId → Entry (Cascade), termId → Term (Cascade),
createdAt }`; `@@unique([entryId, termId])`, `@@index([termId])`.
- Back-relations on `Asset` (`termImages Term[]`) and `Entry` (`terms
EntryTerm[]`).

**Affected files:** `prisma/schema.prisma`, migration, `src/repositories/taxonomy.repository.ts`, `test/helpers/db.ts` (truncate list).
**Sub-tasks:**

- [ ] models + migration `add_taxonomy` (non-interactive diff flow) + generate.
- [ ] repo: taxonomy CRUD; term CRUD; `listTerms(taxonomyId)` (ordered);
      `findTermBySlug(taxonomyId, slug)`; `descendantsOf(term)` via `path LIKE`;
      `ancestorsOf(term)` from `path`; `assignTerms/unassignTerms(entryId, termIds)`;
      `termsForEntries(entryIds)` (batch, no N+1); `facetCounts(taxonomyId, publishedOnly)`.
- [ ] add tables to `resetDatabase` truncate list.

**Acceptance Criteria (AC):**

1. `migrate diff` + `deploy` apply cleanly on a fresh `_test` DB; client
   generates; typecheck passes.
2. `Term.slug` is unique per taxonomy (dup within a taxonomy → error; same slug in
   another taxonomy → OK); deleting a taxonomy cascades its terms + `EntryTerm`;
   deleting a parent term cascades its subtree; deleting an entry cascades its
   `EntryTerm`; `imageAssetId` set-null on asset delete.
3. A repo round-trip builds a 3-level tree, then `descendantsOf(root)` returns the
   whole subtree via `path LIKE` (asserted with the expected `path`/`depth`).
4. `assignTerms` is idempotent (re-assigning the same term is a no-op via the
   unique index); `termsForEntries([...])` resolves all in **one** query.
5. `facetCounts` returns `{ termId: count }` counting only published, non-deleted
   entries.

**DoD:** migration committed; repo helpers + repo round-trip test green; matches
neighbor conventions; no AI trace.
**Test notes:** repo integration test (real Postgres) for tree/path, cascades,
set-null, idempotent assign, batch resolve, facet counts.
**Risks / edge cases:** path integrity — always derive `path` from the parent's
`path + parentId`; never trust a client-supplied path.

---

### T13.2 — Admin: taxonomy CRUD + `taxonomy:manage` `effort:M` · deps: T13.1

**Goal / why:** manage the vocabularies themselves (blog categories, tags, product
categories, destinations…).
**Personas:** 🌐 API · 📊 Product · 🔒 Security
**Target state:** `/admin/taxonomies` CRUD (guarded `requireCapability("taxonomy:manage")`,
audited): `GET` list, `GET /:id` (with its term tree), `POST` (key unique → 409;
key/slug format validated), `PATCH /:id` (name/description/hierarchical/isActive/
`contentTypeKeys`; key immutable), `DELETE /:id` (cascades terms + assignments).
New capability `taxonomy:manage` (SUPER_ADMIN + EDITOR). `contentTypeKeys` entries
validated to exist.
**Affected files:** `src/routes/admin/taxonomies.routes.ts`, controller, `src/services/taxonomy/taxonomy-admin.service.ts`, `src/models/taxonomy.schemas.ts`, `capabilities.ts` (+ RBAC matrix test), `audit.service.ts`.
**Acceptance Criteria (AC):**

1. Create with a unique key → 201; duplicate key → 409; bad key (spaces/upper) →
   400; unknown `contentTypeKeys` entry → 400.
2. `GET /:id` returns the taxonomy + its assembled term tree.
3. `PATCH` updates mutable fields (key immutable); `DELETE` removes taxonomy +
   terms + `EntryTerm`.
4. Non-`taxonomy:manage` admin → 403; unauthenticated → 401; every mutation
   audited; 🔔 no notification.

**DoD:** integration tests AC1–AC4; RBAC matrix extended with the `taxonomies`
group; green gate.
**Risks:** `hierarchical=false` (tags) must forbid parents in T13.3.

---

### T13.3 — Admin: term CRUD + tree guards + path maintenance `effort:L` · deps: T13.1

**Goal / why:** build the term tree — the categories/tags themselves, with image,
description, metadata, and integrity.
**Personas:** 🌐 API · 🗄️ Data · 🔒 Security · 📊 Product
**Target state:** `/admin/taxonomies/:id/terms` — `POST` (create under optional
`parentId`), `PATCH /:termId`, `DELETE /:termId` (cascades subtree). Validates:
`parentId` belongs to the same taxonomy; **no cycles**; **depth ≤ `MAX_TERM_DEPTH`
(5)**; a **non-hierarchical** taxonomy forbids any `parentId` (400); slug unique
per taxonomy (else 409); exactly one of `iconSlug`/`imageAssetId` (or neither),
`imageAssetId` references a real asset; **`path`/`depth` computed from the parent**.
`isActive=false` hides a term (and its subtree) on public read.
**Affected files:** term controller/service/schemas, taxonomy repository, `src/services/taxonomy/term-validation.ts` (mirror `menu-item-validation.ts`).
**Acceptance Criteria (AC):**

1. Create a root and a nested term (valid `parentId`) → 201 with correct
   `path`/`depth`; a `parentId` from another taxonomy → 400; exceeding depth → 400;
   a parent under a **non-hierarchical** taxonomy → 400.
2. Duplicate slug within the taxonomy → 409; a bad slug → 400.
3. Both `iconSlug` and `imageAssetId` → 400; unknown `imageAssetId` → 400.
4. `DELETE` removes the term and its descendants **and** their `EntryTerm` rows.
5. Disabling a term is reflected in the public read (T13.6).
6. Capability-guarded + audited.

**DoD:** integration tests AC1–AC6; cycle/depth/path guards unit-tested; green gate.
**Risks:** path must be recomputed if the parent path changes — reparent handled
in T13.4; create always derives from the current parent.

---

### T13.4 — Admin: term reorder + reparent (subtree path rebuild) `effort:M` · deps: T13.3

**Goal / why:** move a term's position and (optionally) its parent, keeping the
materialized `path`/`depth` correct for the whole moved subtree.
**Personas:** 🌐 API · 🗄️ Data · ⚙️ DevOps
**Target state:** `PATCH /admin/taxonomies/:id/terms/reorder` (ordered sibling ids
under a `parentId` → `sortOrder = index`, transactional, foreign id → 400 atomic);
reparent on `PATCH /:termId` (`parentId` change, re-validated for cycle/depth/
same-taxonomy) that **rebuilds `path`+`depth` for the moved term and every
descendant** in one transaction.
**Acceptance Criteria (AC):**

1. Reordering siblings persists `sortOrder`; the public tree reflects it.
2. A reorder list with an id from another parent/taxonomy → 400 (atomic).
3. Reparenting to a valid new parent moves the subtree **and rewrites every
   descendant's `path`/`depth`** (asserted); a reparent that forms a cycle or
   exceeds depth → 400 with no write.

**DoD:** integration tests (reorder, reject-foreign, reparent-ok-with-path-rebuild,
reparent-cycle, reparent-depth); green gate.
**Risks:** partial path rewrite on error — do the whole subtree in one transaction;
recompute descendant paths by prefix-replacing the old path with the new.

---

### T13.5 — `TAXONOMY` field type + `EntryTerm` reconciler + direct assign `effort:L` · deps: T13.1, T13.3

**Goal / why:** classify entries the engine-native way — a content type declares a
`TAXONOMY` field, and saving an entry keeps `EntryTerm` in sync (like references).
**Personas:** 🌐 API · 🗄️ Data · 🔒 Security
**Current state:** `field-validation.ts` handles REFERENCE via an injected
`resolveReferenceTypes`; `reference.service.ts` reconciles `EntryReference`.
**Target state:**

- New `ContentFieldType` **`TAXONOMY`** (migration/enum add); `config` =
  `{ taxonomyKey, multiple? (default true) }`. `config-validation.ts` validates
  `taxonomyKey` exists.
- `field-validation.ts` gains a `TAXONOMY` case: value = term id or id[]; validated
  against terms that **exist and belong to `config.taxonomyKey`** via an injected
  `resolveTermTaxonomies(ids)` resolver (engine stays pure).
- `EntryTerm` reconciler `syncEntryTerms(entryId)` (sibling of `syncEntryReferences`)
  rebuilds the join rows from the entry's TAXONOMY-field values on every
  create/update; wired into `entry-admin.service.ts` next to the reference sync.
- Direct endpoint `PUT /admin/entries/:id/terms { termIds[] }` for content types
  without the field (validated same way, audited).
  **Acceptance Criteria (AC):**

1. An entry with a `TAXONOMY` field saving valid term ids → `EntryTerm` rows match
   exactly (added/removed on re-save); ids from a **different** taxonomy → 422.
2. A non-existent term id → 422; a `multiple:false` field with an array → 422.
3. `PUT /admin/entries/:id/terms` sets the assignment set idempotently; a term from
   a taxonomy not applicable to the entry's content type → 400.
4. Deleting a term removes its `EntryTerm` rows (FK cascade) and the entry's next
   read no longer lists it.
5. Capability-guarded (entry admin caps) + audited.

**DoD:** unit tests for the `TAXONOMY` validation case + reconciler diff; integration
tests for AC1–AC5; green gate.
**Risks:** keep the resolver injected (no repo import inside the pure engine);
reconcile in the same transaction as the entry write where practical.

---

### T13.6 — Public read: tree + term page + breadcrumb + facets `effort:M` · deps: T13.3, T13.5

**Goal / why:** the tokenless reads the frontend uses for category/tag pages and
breadcrumbs.
**Personas:** 🌐 API · 📊 Product
**Target state:**

- `GET /taxonomies/:key` → the taxonomy + its **active** term tree (ordered),
  each term resolved to `{ name, slug, description, icon:{slug?|url?}, metadata,
count?, children[] }`.
- `GET /taxonomies/:key/terms/:slug` → the term + **breadcrumb** (ancestors) +
  **children** + a **paginated list of published entries** in the term, with
  `?includeSubtree=true` to include descendants (via `path LIKE`), and **facet
  counts**.
- Entry public read (`content-read.service.ts`) includes the entry's resolved
  `terms` (grouped by taxonomy, each with its breadcrumb) — batched, no N+1.
- Tokenless + `Cache-Control`; unknown key/slug → 404; inactive term → 404/omitted.
  **Acceptance Criteria (AC):**

1. `GET /taxonomies/blog_category` returns the nested active tree ordered by
   `sortOrder`; a disabled term (and its subtree) is absent.
2. `GET /taxonomies/blog_category/terms/:slug` returns the term + breadcrumb +
   children + first page of published entries; `includeSubtree=true` includes
   descendants' entries.
3. Facet counts reflect only published, non-deleted entries.
4. An entry's public read lists its terms with breadcrumbs, resolved in one batch
   (asserted no N+1 via query count/spy).
5. Contract shape stable + documented.

**DoD:** integration tests (tree, disabled-omitted, term page + breadcrumb +
subtree, facets, entry.terms); `Cache-Control` set; green gate.
**Risks:** N+1 on term resolution — use `termsForEntries` batch + `ancestorsOf`
from `path`.

---

### T13.7 — Content list term filter + Redis cache + ETag + bust `effort:M` · deps: T13.6 ✅ DONE

**Goal / why:** filtered listing pages ("blog posts in category X (+subcategories)")
and never rebuilding hot taxonomy reads.
**Personas:** ⚙️ DevOps · 🌐 API · 🗄️ Data
**Target state:**

- Extend the public content list to accept `?terms=slugA,slugB` (+ `termMode=and|or`,
  `includeSubtree`), joining `EntryTerm` (+ `path LIKE` for subtree), composing
  with the existing `content-filter.ts` jsonb filter.
- A taxonomy cache helper over Redis (generalize `menu-cache.ts`): keys
  `taxonomy:v1:<key>` (tree), `term:v1:<taxonomyKey>:<slug>` (term page + facets);
  graceful-degrade. **Every** taxonomy/term/assignment write calls a central
  `bustTaxonomy(taxonomyKey)`; the term/tree reads emit an **ETag** (304).
  **Acceptance Criteria (AC):**

1. `GET /content/blog-post?terms=news&termMode=or` returns only entries assigned
   `news`; `includeSubtree=true` includes descendant terms' entries.
2. `termMode=and` requires all listed terms; unknown term slug → empty (not 500).
3. A second identical taxonomy read is served from cache; any taxonomy/term/
   assignment write busts it → the next read is fresh (no stale tree/facets).
4. A Redis outage degrades to a live build; the ETag changes when the taxonomy
   changes and enables a 304.

**DoD:** integration tests (term filter and/or/subtree, cache-hit, bust-on-write,
ETag); green gate.
**Risks:** stale facets after an assignment write — assignment writes must also
`bustTaxonomy` for every affected taxonomy.

---

### T13.8 — Seed + OpenAPI + full e2e + green gate + docs `effort:M` · deps: all ✅ DONE

**Goal / why:** ship demo vocabularies, document + prove the surface, close out.
**Personas:** 🌐 API · 🧪 QA · 📊 Product
**Target state:** idempotent seed (`prisma/seed/taxonomy.ts`) creating a demo
`blog_category` (nested) + `blog_tag` (flat) upserted by key/slug; Swagger for
every `/admin/taxonomies/*` (tag `admin-taxonomies`) + public `/taxonomies` (tag
`taxonomies`); `docs.test.ts` asserts the new tags/paths + security posture; a full
e2e: create taxonomy → build a 3-level tree → attach a `TAXONOMY` field to a type →
assign terms to an entry → fetch tree + term page (breadcrumb + facets + subtree) →
reorder/reparent (assert path rebuild + cache bust) → filter a content list by
term. Docs (`README`, this doc), MCP, memory updated → milestone done, then push +
merge (owner authorizes).
**Acceptance Criteria (AC):**

1. `/docs` documents all new routes + the error component; the docs test asserts
   them + public/secured posture.
2. The e2e covers build→tree→attach→assign→read→facet→reorder/reparent→filter
   deterministically.
3. Full green gate; docs + MCP updated; no AI trace.

**DoD:** green gate; docs/MCP updated; then push + merge.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-13.1: Term-attached SpecForm** — a `Term.specFormId` so a category
  auto-selects a technical-spec form on product/content edit (the owner's "attach
  specs to a category" idea). · **M15 (Specs)** · S (just the FK + wire).
- **IDEA-13.2: Term merge** — merge term A into B, reassigning all `EntryTerm`
  rows, for taxonomy cleanup. · later · M.
- **IDEA-13.3: Localized terms (i18n)** — per-locale name/slug/description once the
  content i18n layer lands. · later · M.
- **IDEA-13.4: Term-level SEO + slug-change redirects** — a term SEO block + a
  301 map when a slug changes (protects rankings). · with M16 workflow · M.
- **IDEA-13.5: Featured / pinned terms + term-level access rules** (e.g. VIP-only
  category). · later · S/M.
- **IDEA-13.6: AI auto-tagging suggestions** — suggest terms for an entry from its
  text (accept/reject), removing the "admin fills manually" pain. · later · M.
- **IDEA-13.7: Term synonyms** feeding search relevance. · later · S.

## Risks & open questions

1. **Materialized-path maintenance** (T13.4) — the sharpest complexity; rebuild the
   whole moved subtree in one transaction, prefix-replacing the old path.
2. **Facet performance at scale** — cache facet maps in Redis (T13.7); the live
   query stays an indexed `EntryTerm` join.
3. **Engine purity** — the `TAXONOMY` field validator must use an **injected**
   resolver, never import the repo (matches REFERENCE).
4. **Slug scope** — unique per taxonomy; the public URL carries the taxonomy key,
   so cross-taxonomy slug collisions are fine.
5. **Notifications** — explicitly none for taxonomy edits (🔔 lens decision).
