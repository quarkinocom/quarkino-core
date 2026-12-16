# Milestone M14 — Content Relations & Inheritance (task breakdown)

> White-label content-core milestone #2 (after M13 Taxonomy). Turns the flat
> REFERENCE-edge model into a **relational, composable** content graph: reverse
> resolution, inheritance/override, multi-parent breadcrumbs, and a single-request
> page-composition read — the backbone of the second client's hub→pillar→leaf pages and
> the first-client storefront's related-content.

## Recap — goal (from → to)

**From:** entries carry `REFERENCE` fields that resolve **forward** to a target
summary (`buildPublicEntry` in `content-read.service.ts`), and `EntryReference`
edges are mirrored from data by `syncEntryReferences`. Incoming edges are only
exposed to **admins** (`getIncomingReferences`, `/admin/entries/:id/references/incoming`).
There is no reverse resolution in public reads, no inheritance/override, no
breadcrumb trail, and a page needs several requests to assemble.

**To:** a relational engine where a content type can declare **reverse relations**
("articles by this author", "programs using this method"), an entry can **inherit**
its content from a parent entry and only store **overrides** (Program ← Method),
an entry reachable from multiple parents yields correct **breadcrumb trails**, and
a **single composed request** returns entry + inherited fields + forward refs +
reverse listings + breadcrumbs + related — cached with ETag so SSG/ISR does one
query per page.

**Effort:** ~6–9 dev-days across 6 tasks. **Deps:** M13 (Taxonomy) merged; the
content engine (M1), references (T1.7), public read (T1.8), media (M3), SEO (M8).

## Entry criteria

- M13 merged to `main` (done — MR !27, `7a56af4`).
- Green baseline: `npm run lint/typecheck/build`, `npm test` (139 files / 801 tests), `format:check` all pass.
- Existing reference layer intact: `EntryReference` model, `syncEntryReferences`,
  `assertReferencesPublishable`, `assertNoIncomingReferences`, `buildPublicEntry`.

## Exit criteria = Milestone DoD (expanded)

- [ ] A content type can declare **reverse relations**; public reads expose them,
      published-only, paginated, batched (no N+1), and cached.
- [ ] An entry can **inherit** from a parent entry; its public `fields` are the
      deep-merge of the parent's resolved fields with the child's overrides, with
      **cycle detection** and a **depth cap**, and a **publish guard** (can't publish
      a live entry whose inheritance parent is unpublished).
- [ ] **Breadcrumb trails** resolve for entries reachable from multiple parents,
      with a `?via=` disambiguator and a deterministic default.
- [ ] A **single-request page-composition** endpoint returns entry + inherited +
      forward + reverse + breadcrumbs + related, with **ETag/304** and Redis caching
      that busts on writes to the entry **or any entry that references/inherits it**.
- [ ] Relation **integrity** enforced: target-type match, reverse-relation config
      validation, inheritance-parent type match, no cycles — all with typed errors.
- [ ] Idempotent **seed** demonstrating Country/Method/Program inheritance +
      Author→Articles reverse; OpenAPI tags/paths; docs test; **full HTTP e2e**.
- [ ] Full green gate; docs (README, this doc), MCP, memory updated; **no AI trace**;
      style matches neighbors; then push + MR (owner authorizes).

## Task dependency order

```
T14.1 (relation model + config + integrity)  ← foundation
   ├─ T14.2 (public reverse-resolution)        ← deps 14.1
   ├─ T14.3 (inheritance / override resolve)    ← deps 14.1
   └─ T14.4 (multi-parent breadcrumbs)          ← deps 14.1
            └─ T14.5 (page-composition endpoint + cache/ETag) ← deps 14.2, 14.3, 14.4
                     └─ T14.6 (seed + OpenAPI + e2e + close-out) ← deps all
```

## Effort roll-up

| Task  | Title                                                         | Effort |
| ----- | ------------------------------------------------------------- | ------ |
| T14.1 | Relation model: type-level config + integrity + validation    | M      |
| T14.2 | Public reverse-resolution (reverse relations in reads)        | M      |
| T14.3 | Inheritance / override resolution (Program ← Method)          | L      |
| T14.4 | Multi-parent breadcrumb / trail resolution                    | M      |
| T14.5 | Single-request page-composition endpoint + Redis cache + ETag | L      |
| T14.6 | Seed + OpenAPI + full e2e + green gate + docs close-out       | M      |

## 🔔 Notifications sweep (milestone-wide)

M14 is a **read-model / relations** milestone — it adds resolution and composition,
not new state transitions. Content edits are already **audited** (`audit.service.ts`);
publish/schedule notifications belong to **M16 (Workflow)**. **Explicit decision: no
`notify()` calls in M14.** The one ripple effect — editing a parent/target changes
what inheritors/referrers render — is handled by **cache invalidation** (T14.5), not
a notification. Recorded so it's not an oversight.

---

### T14.1 — Relation model: type-level config + integrity + validation `effort:M` · deps: M13 ✅ DONE

**Goal / why:** give content types a place to declare inheritance and reverse
relations, and harden reference integrity — the foundation every other task builds
on. Without a typed declaration, reverse/inheritance resolution would be guesswork.
**Personas:** 🏛️ Architect · 🗄️ Data · 🔒 Security · 🌐 API
**Current state:**

- `ContentType` (in `prisma/schema.prisma`) has **no** generic config column.
- `ContentFieldConfig` (`src/models/content/field.types.ts`) carries per-field
  extras (`refContentTypeKey`, `taxonomyKey`, …). REFERENCE config is validated in
  `config-validation.ts` (requires `refContentTypeKey`) but **the target entry's
  actual type is never enforced** at write — a REFERENCE can point at any type.
- Edges live in `EntryReference` (`from_entry_id`, `to_entry_id`, `field_key`,
  indexed by `to_entry_id`); mirrored by `syncEntryReferences`.

**Target state:**

- Add a nullable **`config Json?`** column to `ContentType` (`@map("config")`),
  holding type-level relation settings:
  - `reverseRelations: [{ key, fromTypeKey, fromFieldKey, label? }]` — named
    incoming views (e.g. `articles` ← `blog-post.author`).
  - `inheritsFrom: { fieldKey } | null` — which of this type's REFERENCE fields
    designates the **inheritance parent** (Program's `method` field).
- A typed accessor + validation module `content-relations.config.ts` (parse/guard
  the JSON; reject unknown/malformed shapes with `BadRequestError`).
- **Integrity at write** (extend the entry create/update path in
  `entry-admin.service.ts`): every REFERENCE value must resolve to an entry whose
  content type equals the field's `refContentTypeKey` → else `ValidationError` (422),
  keyed by field. Applies inside GROUPs too (reuse `walkRefs`).
- Admin CRUD to read/set `ContentType.config` (extend the content-type admin
  update in `content-admin.service.ts` + its schema), guarded by the existing
  content capability.

**Affected files (likely):** `prisma/schema.prisma` (+ migration `add_content_type_config`),
`src/models/content/field.types.ts`, `src/models/content/content-relations.config.ts` (new),
`src/services/content/config-validation.ts`, `src/services/content/entry-admin.service.ts`,
`src/services/content/content-admin.service.ts`, `src/models/content/content-admin.schemas.ts`,
`src/repositories/content/content-type.repository.ts`.

**Sub-tasks:**

- [ ] Migration: add `ContentType.config Json?` (non-interactive diff flow).
- [ ] `content-relations.config.ts`: typed parse + validate `reverseRelations` / `inheritsFrom`.
- [ ] Validate on content-type write: `fromTypeKey`/`fromFieldKey` reference real
      types/fields; `inheritsFrom.fieldKey` is a REFERENCE field of this type.
- [ ] Enforce REFERENCE target-type at entry write (incl. GROUP-nested).
- [ ] Admin read/set of `config`; audit the change.

**Acceptance Criteria (AC):**

1. Given a content type, When an admin sets `config.reverseRelations=[{key:"articles",fromTypeKey:"blog-post",fromFieldKey:"author"}]`, Then it persists and is returned on read.
2. Given `config.reverseRelations` naming a non-existent `fromTypeKey` or `fromFieldKey`, When saved, Then a `400` with a field-specific message; nothing persists.
3. Given `config.inheritsFrom.fieldKey` that is **not** a REFERENCE field of the type, When saved, Then `400`.
4. Given a REFERENCE field with `refContentTypeKey:"method"`, When an entry is saved with that field pointing at a `country` entry, Then `422` keyed by the field; the entry is not written.
5. AC-4 also holds for a REFERENCE nested inside a `GROUP`.
6. Given a REFERENCE pointing at a non-existent entry id, When saved, Then `422` (existing reference-integrity behavior preserved).
7. 🔒 `config` is only writable through the capability-guarded admin route; the public reads never accept it as input.
8. Backward-compat: existing content types with `config = null` behave exactly as today (no reverse/inherit); all current tests stay green.

**Definition of Done (DoD):**

- [ ] all ACs verified by tests
- [ ] migration applies cleanly; `prisma migrate diff` shows no drift afterward
- [ ] typed config module with no `any`; errors are typed (`BadRequestError`/`ValidationError`)
- [ ] audit entry emitted on `config` change (reuse `audit.service.ts`)
- [ ] lint/typecheck/build/test/format green; no AI trace; style matches neighbors

**Test notes:** unit tests for `content-relations.config.ts` (valid/invalid shapes);
integration tests for content-type config CRUD + reference target-type enforcement
(top-level and GROUP-nested).
**Risks / edge cases:** a field renamed/removed after being referenced in `config`
→ validate on type-write and tolerate at read (skip unknown reverse keys, don't 500);
`config` JSON must never be trusted from public input.

---

### T14.2 — Public reverse-resolution (reverse relations in reads) `effort:M` · deps: T14.1 ✅ DONE

**Goal / why:** deliver "articles by this author", "programs using this method",
"testimonials for this program" — the reverse listings the second client's Author/Method
pages and the first client's related-content need, published-only and paginated.
**Personas:** 🌐 API · 🗄️ Data · ⚙️ DevOps (perf) · 🔒 Security
**Current state:** reverse edges exist (`EntryReference.toEntryId`, indexed) and are
exposed **admin-only** via `getIncomingReferences`. `buildPublicEntry` resolves only
**outgoing** refs to summaries. No public reverse view; no pagination; no batching.
**Target state:**

- A repository query: given a `toEntryId` (or a batch of them) + `fromTypeKey` +
  `fromFieldKey`, return **published, non-deleted** referrers as summaries, ordered
  and paginated. Batched variant keyed by target id for no-N+1.
- A read service `content-reverse.service.ts` that reads a type's
  `config.reverseRelations` and resolves each declared reverse key to a paginated
  summary list.
- Surface reverse relations on the public entry read (opt-in, see T14.5 for the
  full page compose) **and** as a standalone endpoint
  `GET /content/:typeKey/:slug/reverse/:relationKey?page&pageSize` for lazy loading.

**Affected files (likely):** `src/repositories/content/entry-reference.repository.ts`,
`src/repositories/content/entry.repository.ts` (`findPublishedEntrySummaries` reuse),
`src/services/content/content-reverse.service.ts` (new),
`src/controllers/content-public.controller.ts`, `src/routes/content.routes.ts`,
`src/models/content/content-public.schemas.ts`.

**Sub-tasks:**

- [ ] Repo: `listPublishedReferrers({toEntryId, fromTypeKey, fromFieldKey, skip, take})` + count.
- [ ] Repo: batch `referrersForTargets(ids[], fromTypeKey, fromFieldKey)` → Map<id, summary[]>.
- [ ] Service: resolve one/all reverse relations from `config`.
- [ ] Public endpoint + schema; pagination bounds (default 20, max 100).

**Acceptance Criteria (AC):**

1. Given `author` A referenced by 3 published `blog-post` entries and 1 draft, When `GET /content/author/{slug}/reverse/articles`, Then exactly the 3 published are returned, newest-first, with `total=3`.
2. Given `pageSize=2`, When paging, Then page 1 has 2 and page 2 has 1; `page`/`pageSize`/`total` are echoed.
3. Given a relation key not declared in `config.reverseRelations`, When requested, Then `404`.
4. 🔒 A **draft or soft-deleted** referrer never appears in any reverse listing.
5. 🔒 The reverse of a **draft/soft-deleted target** entry itself returns `404` (public reads never expose non-published entries).
6. Non-functional: resolving reverse listings for N targets issues **O(1)** referrer queries per relation (batched), not O(N) — asserted via a query-count spy or by construction in the batch repo.
7. Ordering is deterministic (`publishedAt desc, createdAt desc, id asc`).

**Definition of Done (DoD):**

- [ ] all ACs verified by tests
- [ ] batched repo proven no-N+1 (test asserts single query per relation for a batch)
- [ ] pagination bounded; summaries reuse the existing `PublicEntrySummary` shape
- [ ] lint/typecheck/build/test/format green; no AI trace; style matches neighbors

**Test notes:** integration tests seeding an author + mixed-status articles; assert
published-only, ordering, pagination, unknown-key 404, draft-target 404.
**Risks / edge cases:** a referrer that references the target via **two** fields —
scope strictly by `fromFieldKey`; large fan-in (author with thousands of articles)
→ pagination + index on `to_entry_id` (already present) keep it bounded.

---

### T14.3 — Inheritance / override resolution (Program ← Method) `effort:L` · deps: T14.1 ✅ DONE

> Scope note: T14.3 ships **field** inheritance (the Program←Method requirement — shared
> structured fields). **Block** inheritance is deferred (a child renders its own blocks);
> tracked as IDEA-14.7. Merge rule + cycle/depth/publish guards are as specified below.

**Goal / why:** the milestone's headline pattern — a `Program` inherits shared
content from its `Method` and stores only country-specific **overrides**, removing
redundancy and simplifying the admin. The frontend renders the **effective** merge.
**Personas:** 🏛️ Architect · 🌐 API · 🔒 Security · 🎨 UX (admin editing)
**Current state:** none. Every entry's public `fields` come solely from its own
`data` (`resolveData` in `content-view.ts`). No parent concept, no merge.
**Target state:**

- Read-time resolution: if the entry's type has `config.inheritsFrom.fieldKey`, load
  the parent entry (the target of that REFERENCE), resolve **its** effective fields
  first (recursively, up to a **depth cap**), then **deep-merge** the child's own
  non-empty fields over the parent's. Blocks: child blocks **replace** parent blocks
  when present, else inherit (documented rule).
- **Cycle detection**: A→B→A (or self) throws/– at write (guard) and is defended at
  read (bounded depth, never infinite).
- **Publish guard**: extend `assertReferencesPublishable` semantics so a live entry
  whose inheritance parent is unpublished/soft-deleted **cannot be published** (422).
- Admin: an endpoint/field to fetch **effective vs own** so the editor can show
  "inherited (from Method)" vs "overridden here".

**Affected files (likely):** `src/services/content/content-inherit.service.ts` (new),
`src/services/content/content-read.service.ts` (`buildPublicEntry`),
`src/services/content/content-view.ts` (merge helper),
`src/services/content/reference.service.ts` (publish guard extension),
`src/services/content/entry-admin.service.ts` (cycle guard at write),
`src/controllers/content-entry-admin.controller.ts` (effective-vs-own read).

**Sub-tasks:**

- [ ] Merge helper: deep-merge parent effective fields ⊕ child overrides (define
      "override" = key present & non-null/non-empty; arrays replace, objects merge).
- [ ] Recursive effective-fields resolver with `MAX_INHERIT_DEPTH` (e.g. 5) + cycle set.
- [ ] Wire into `buildPublicEntry` so public reads return the merged `fields`.
- [ ] Write-time cycle guard; publish-time parent-published guard.
- [ ] Admin `GET /admin/entries/:id/effective` (own + inherited + effective).

**Acceptance Criteria (AC):**

1. Given `Method M` with `{overview, steps, cost}` and `Program P` inheriting M with only `{cost}` overridden, When `GET /content/program/{slug}`, Then `fields.overview`/`fields.steps` come from M and `fields.cost` from P.
2. Given P overrides a field with an **explicit empty**/null intent, Then the documented rule is applied consistently (empty string does **not** silently fall back unless the rule says so) — covered by a test that pins the chosen semantics.
3. Given a 2-level chain (Base ← Method ← Program), When resolved, Then fields cascade top-down within `MAX_INHERIT_DEPTH`.
4. 🔒 Given a cycle P→Q→P introduced via edit, When saved, Then `400/422` (write guard); and a public read of any node in a pre-existing cycle terminates at the depth cap with no crash (defense in depth).
5. 🔒 Given P is PUBLISHED and its parent M is DRAFT, When publishing P, Then `422` (can't publish with an unpublished inheritance parent); the child's read never leaks the draft parent's data.
6. Given `config.inheritsFrom` unset, Then behavior is identical to today (no merge) — backward-compatible.
7. `GET /admin/entries/:id/effective` returns `own`, `inherited`, and `effective` field maps for the editor; capability-guarded.
8. Non-functional: parent resolution is memoized per request (no repeated fetch of the same ancestor).

**Definition of Done (DoD):**

- [ ] all ACs verified by tests
- [ ] merge semantics documented in code + this doc (single source of truth)
- [ ] cycle + depth bounded (unit-tested with a crafted cycle)
- [ ] publish guard extends existing reference guard consistently
- [ ] lint/typecheck/build/test/format green; no AI trace; style matches neighbors

**Test notes:** unit tests for the merge helper (override/inherit/array-replace/
nested); integration for public merged read, cycle guard, publish guard, effective
endpoint.
**Risks / edge cases:** define "override" precisely (nullable vs absent vs empty-string)
— this is the subtle correctness knob; blocks inherit-vs-replace must be explicit;
inheritance across **different locales** (out of scope — same-locale only, note it).

---

### T14.4 — Multi-parent breadcrumb / trail resolution `effort:M` · deps: T14.1 ✅ DONE

**Goal / why:** a `Program` is reached from **both** the Country hub and the Method
pillar; articles from category/tag/author. The frontend needs the correct breadcrumb
trail for the path the visitor took, plus a deterministic default.
**Personas:** 🌐 API · 🎨 UX · 🗄️ Data
**Current state:** none for content entries. (Taxonomy T13.6 builds term breadcrumbs
from the materialized path, but entries have no parent-trail concept.)
**Target state:**

- Designate a type's **primary parent** via `config` (reuse `inheritsFrom.fieldKey`
  as the default parent, or a dedicated `breadcrumbParentField`), and allow
  **alternate parents** (other REFERENCE fields, and taxonomy terms) as `?via=`.
- A resolver: given an entry (+ optional `via`), walk parent links up to a **depth
  cap**, producing an ordered trail `[{typeKey, slug, title}]`, root-first, ending at
  the entry. Published-only; cycle-safe.
- `?via=<typeKey:slug | term:taxonomyKey/slug>` selects which parent chain to climb;
  default = primary parent; taxonomy parent reuses T13 breadcrumb.

**Affected files (likely):** `src/services/content/content-breadcrumb.service.ts` (new),
`src/repositories/content/entry.repository.ts` (parent lookups),
`src/services/taxonomy/taxonomy-read.service.ts` (reuse term breadcrumb for `via=term:`),
`src/controllers/content-public.controller.ts`, `src/routes/content.routes.ts`.

**Sub-tasks:**

- [ ] Resolver: climb the designated parent field to build the trail (depth-capped, cycle-safe).
- [ ] `?via=` disambiguation (alternate REFERENCE parent or taxonomy term).
- [ ] Deterministic default when `via` absent.
- [ ] Expose in the compose endpoint (T14.5) and/or a `.../breadcrumb` sub-read.

**Acceptance Criteria (AC):**

1. Given Program P whose primary parent is Country C (via `country` field), When breadcrumb resolved with no `via`, Then `[C, P]` (root-first).
2. Given `?via=method:{methodSlug}` where P also references Method M, When resolved, Then `[M, P]`.
3. Given `?via=term:blog_category/{slug}` for an article, When resolved, Then the taxonomy term breadcrumb (T13) + the article, e.g. `[Guides, Visas, {article}]`.
4. 🔒 A trail never includes a **draft/soft-deleted** ancestor (it stops or skips per the documented rule) and never exposes non-published entries.
5. Given a parent cycle, When resolved, Then the walk terminates at the depth cap without a crash.
6. Given an entry with no parent, Then the trail is just `[entry]`.
7. Given a `via` that doesn't actually reference the entry, Then `400` (invalid path) rather than a misleading trail.

**Definition of Done (DoD):**

- [ ] all ACs verified by tests
- [ ] depth cap + cycle safety unit-tested
- [ ] taxonomy `via` reuses T13 breadcrumb (no duplication)
- [ ] lint/typecheck/build/test/format green; no AI trace; style matches neighbors

**Test notes:** integration seeding Country/Method/Program with both parents; assert
default vs `via` trails, taxonomy `via`, draft-ancestor handling, cycle safety.
**Risks / edge cases:** multiple candidate parents on the same field (a REFERENCE
array) → pick by `via` or the first published; keep the default deterministic and documented.

---

### T14.5 — Single-request page-composition endpoint + Redis cache + ETag `effort:L` · deps: T14.2, T14.3, T14.4 ✅ DONE

**Goal / why:** the delivery target is **1 composed query per page** at build/ISR
time. This endpoint returns everything a page needs in one shot, cached and
revalidatable — the seam the frontend's `revalidateTag`/`revalidatePath` (M16) will
bust.
**Personas:** ⚙️ DevOps · 🌐 API · 🔒 Security
**Current state:** the storefront must call the entry read, then (for related content)
additional reads; reverse/inheritance/breadcrumbs don't exist yet. No content-page cache.
**Target state:**

- `GET /content/:typeKey/:slug/page` returning a composed document:
  `{ entry (inherited+resolved fields, blocks), breadcrumbs, reverse: {relationKey: page}, related, seo }`.
  Reverse listings use a small default page size (e.g. 6) with a link to the full
  `.../reverse/:relationKey` (T14.2) for more.
- **Redis cache** (`content-page-cache.ts`, mirroring `taxonomy-cache.ts`): key
  `page:v1:<typeKey>:<slug>`; **ETag/304**; graceful-degrade.
- **Invalidation** (`bustContentPage`): on any admin write to the entry, **and** on
  writes to entries it inherits from or that reference it — resolve affected target
  pages via `EntryReference.toEntryId`/inheritance parent and bust them. Wire into
  `entry-admin.service.ts` / `entry-block-admin.service.ts` write paths.

**Affected files (likely):** `src/services/content/content-page.service.ts` (new),
`src/lib/cache/content-page-cache.ts` (new), `src/controllers/content-public.controller.ts`,
`src/routes/content.routes.ts`, `src/models/content/content-public.schemas.ts`,
`src/services/content/entry-admin.service.ts`, `src/services/content/entry-block-admin.service.ts`.

**Sub-tasks:**

- [ ] Compose service: assemble entry(inherited) + breadcrumbs + reverse + related + seo.
- [ ] Cache helper (get/set/bust) + ETag/304 in the controller.
- [ ] Bust on entry write **and** on writes to referrers/parents (fan-out invalidation).
- [ ] Schema + OpenAPI; pagination bounds on embedded reverse lists.

**Acceptance Criteria (AC):**

1. Given a published Program with a Method parent + Country breadcrumb + testimonials referencing it, When `GET /content/program/{slug}/page`, Then one response contains merged `fields`, `breadcrumbs`, `reverse.testimonials`, and `seo`.
2. A second identical request is served from cache; the response carries a strong **ETag** and a matching `If-None-Match` yields **304**.
3. Given an admin edit to the **Method parent**, When re-fetched, Then the Program's page is **fresh** (cache busted via inheritance fan-out) — no stale inherited fields.
4. Given an admin edit to a **referrer** (a new testimonial referencing the Program), When re-fetched, Then the reverse list is fresh (busted via `EntryReference` fan-out).
5. 🔒 A draft/soft-deleted entry's page returns `404`; no draft data leaks through inheritance or reverse.
6. Given Redis down, Then the endpoint still returns a correct live-built page (graceful degrade); ETag still works.
7. Non-functional: the composed read issues a bounded, batched set of queries (no N+1 across reverse relations / refs).

**Definition of Done (DoD):**

- [ ] all ACs verified by tests (incl. a cache-hit + fan-out-bust test with a fake-redis, mirroring `taxonomy-cache.test.ts`)
- [ ] ETag/304 identical pattern to `menu.controller.ts`/`taxonomy.controller.ts`
- [ ] fan-out invalidation covers entry + parents + referrers
- [ ] lint/typecheck/build/test/format green; no AI trace; style matches neighbors

**Test notes:** integration for compose shape, cache-hit staleness, inheritance-bust,
referrer-bust, ETag/304, draft 404, Redis-down degrade.
**Risks / edge cases:** fan-out over a very large referrer set — bound it (bust by
target key, not per-referrer); cache key must include locale if multi-locale pages
are later added (note: single-locale for now).

---

### T14.6 — Seed + OpenAPI + full e2e + green gate + docs close-out `effort:M` · deps: all ✅ DONE

**Goal / why:** ship a believable relational demo, document + prove the surface, and
close the milestone.
**Personas:** 🌐 API · 🧪 QA · 📊 Product
**Current state:** M13 close-out pattern established (`prisma/seed/taxonomy.ts`,
swagger tags, `docs.test.ts`, `taxonomy-e2e.test.ts`).
**Target state:** idempotent seed `prisma/seed/relations.ts` — a `country`, a `method`
(parent with shared content), a `program` inheriting the method + overriding one
field and referencing the country, an `author` with 3 `blog-post` articles (reverse);
wire into `prisma/seed.ts`. OpenAPI: document the new public routes
(`/content/:typeKey/:slug/page`, `.../reverse/:relationKey`, breadcrumb) + the admin
config/effective routes under existing tags (`content`, `admin-content`); extend
`docs.test.ts`. A **full HTTP e2e** (`content-relations-e2e.test.ts`): create types
with `config` → build Method → Program(inherit+override) → publish → assert merged
page; Author → articles → reverse listing; multi-parent breadcrumb (default + `via`);
cache bust on parent edit. Docs (README, this doc), MCP, memory updated.

**Affected files (likely):** `prisma/seed/relations.ts` (new), `prisma/seed.ts`,
`src/plugins/swagger.plugin.ts`, `test/integration/docs.test.ts`,
`test/integration/content-relations-e2e.test.ts` (new), `README.md`, this doc.

**Sub-tasks:**

- [ ] Idempotent seed (upsert by key/slug); verify stable across re-runs.
- [ ] OpenAPI tags/paths + `docs.test.ts` assertions (paths + secured/public posture).
- [ ] Full e2e covering inherit+override, reverse, breadcrumb(default+via), cache-bust.
- [ ] README relations/inheritance surface; MCP doc + memory; full green gate.

**Acceptance Criteria (AC):**

1. `/docs` documents the new public + admin routes; the docs test asserts them + public/secured posture.
2. The e2e deterministically covers: type-config → inherit+override merged page → reverse listing (published-only) → breadcrumb (default + `via`) → cache freshness after a parent edit.
3. Seed is idempotent (re-run yields no duplicates; verified by count).
4. Full green gate; docs + MCP + memory updated; no AI trace.

**Definition of Done (DoD):**

- [ ] green gate (lint + typecheck + build + `npm test` + format)
- [ ] docs/MCP/memory updated; README surface added
- [ ] no AI trace; then push + MR (owner authorizes)

**Test notes:** the e2e is the milestone anchor — admin authoring → public composed
read, exactly like `taxonomy-e2e.test.ts`.
**Risks / edge cases:** seed ordering (parents before children; content types before
entries; `config` referencing real type/field keys — same class of gotcha as M13's
`contentTypeKeys` needing the type to exist first).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-14.1: Bi-directional relation auto-declare** — when a REFERENCE field is
  created, offer to auto-add the matching `reverseRelation` on the target type
  (one click), so reverse views appear without hand-editing `config`. · M14+ polish · S.
- **IDEA-14.2: Relation-aware sitemap/JSON-LD** — feed breadcrumbs into
  `BreadcrumbList` JSON-LD (M8) and multi-parent URLs into the sitemap, improving SEO
  for hub→leaf pages. · with M16/SEO · M.
- **IDEA-14.3: Inheritance diff view** — an admin view highlighting exactly which
  fields a Program overrides vs inherits (visual diff), on top of T14.3's effective
  endpoint. · admin-panel (M21) · S.
- **IDEA-14.4: "Related content" by shared taxonomy** — compute `related` from shared
  terms (T13) when no explicit relation exists (content discovery). · M14+ or M17 · M.
- **IDEA-14.5: Ordered/curated relation lists** — let an editor manually order a
  reverse/related list (pinning) rather than pure `publishedAt` ordering. · later · M.
- **IDEA-14.7: Block inheritance** — let a child inherit its parent's block
  composition when it defines none (child blocks replace, else inherit). Deferred
  from T14.3 (which does field inheritance). · M14+ or M16 · M.
- **IDEA-14.6: Cross-type polymorphic references** — a REFERENCE that accepts several
  target types (union), for "related: article|program|faq". · later · M.

## Risks & open questions

1. **Where inheritance is declared** — proposed: type-level `ContentType.config.inheritsFrom.fieldKey`
   pointing at an existing REFERENCE field (vs a per-field `inheritParent` flag).
   **Recommend the type-level config** (single source, easy to validate). _Owner decision welcome._
2. **Override semantics** — the precise rule for "child overrides parent" (absent vs
   null vs empty-string; arrays replace vs merge; blocks inherit vs replace). Proposed:
   _present & non-null overrides; arrays replace; nested objects deep-merge; child
   blocks (if any) replace parent blocks entirely._ Pinned by an AC/test so it's explicit.
3. **Reverse declaration source** — type-level `config.reverseRelations` resolved at
   read (no new edges; reuse `EntryReference.toEntryId` index). No schema growth beyond
   the `config` column. Confirmed lowest-risk.
4. **Locale** — inheritance, reverse, and breadcrumbs are **same-locale** in M14;
   cross-locale inheritance is out of scope (revisit with an i18n milestone).
5. **Cache fan-out cost** — busting referrers/parents on every write; bounded by
   busting **target keys** (not per-referrer) and the TTL safety net. Acceptable.
6. **No `notify()`** in M14 (recorded above); publish/schedule notifications land in M16.
