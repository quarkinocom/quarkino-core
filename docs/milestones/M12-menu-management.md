# Milestone M12 — Menu / Navigation Management (task breakdown)

> **STATUS: DONE (2026-08-11)** — all T12.1–T12.9 shipped on `feat/menu-management`,
> full green gate. Migrations `add_menus` + `add_svg_asset_kind`. New capability
> `menus:manage` (SUPER_ADMIN + EDITOR). Admin surface `/admin/menus/*` (tag
> `admin-menus`); public `GET /menus/:slug` + `GET /menus?slugs=…` (tag `menus`),
> Redis-cached (`menu:v1:<slug>`) with a central `bustMenu` on every write + ETag.
> Icons: PNG via the image pipeline, SVG sanitized → new `AssetKind SVG` served
> under a locked-down CSP. Seed `prisma/seed/menus.ts` (header + multi-column
> footer). 🔔 lens: menu edits emit **no** notification (deliberate). Tests:
> `menu-repo`, `admin-menus`, `admin-menu-items`, `admin-menu-reorder`,
> `menu-icon-svg`, `menu-public`, `menu-cache`, `menu-seed`, `m12-e2e`
> (integration) + `menu-item-validation`, `svg-sanitizer` (unit).

> **Planning artifact** (per `milestone-breakdown`). No feature code until the
> owner approves. Goal: a precise, clean **menu manager** so the storefront's
> navigation (header, footer, and any other menus) is admin-managed instead of
> hardcoded — multi-level / mega-menu, internal & external links, per-item
> icons, reorder, per-item disable, fetch-by-slug for the frontend, cached.
>
> **Inspiration:** the owner's spec (memory `m12-menu-feature-request.md`) + the
> Quark **MenuMaker** module (`~/Projects/quark-core/Modules/MenuMaker` — menus
> carry a `locale`; items are a self-referencing tree). Best-practice research
> (Contentstack/Sanity/Prismic nav modeling; adjacency-list vs materialized-path):
> for a small, admin-edited, read-heavy tree on **PostgreSQL**, an **adjacency
> list** (`parentId` self-ref + `sortOrder`) is the clean, idiomatic choice —
> Postgres recursive CTEs make assembly cheap, and it edits trivially. We assemble
> the tree once and **cache** it, rather than paying tree cost per request.

## Recap

- **Goal (from → to):** The storefront's header/footer nav is currently fixed in
  the frontend. M12 makes menus **first-class, admin-managed records**: any
  number of menus, each with a **slug** the frontend fetches; a **nested tree**
  of items (mega-menu depth); each item an **internal** (`/about`-style path the
  frontend resolves, or a direct URL) or **external** link, or a non-link
  heading; an optional **icon** (an icon-package **slug** or an uploaded
  **SVG/PNG**); **reorderable** and individually **disable-able**; layout hints
  for mega/multi-column footers. A **public fetch-by-slug(s)** endpoint returns
  the fully-assembled object(s) in one call, **cached** and **busted on any
  change**.
- **Effort:** ~2–2.5 weeks (9 tasks).
- **Depends on:** M3 (`Asset` model + `/media` proxy, for icon uploads), M4
  (admin CRUD + settings patterns, audit log), M9 (RBAC `requireCapability`),
  the BullMQ Redis connection (reused for the menu cache).

## Grounding (verified in code, 2026-08-10)

- **Reorder pattern exists:** `reorderFields(contentTypeId, orderedFieldIds)`
  (`src/repositories/content/content-type.repository.ts`) writes `sortOrder = index`
  in a transaction — the model to copy for menu-item reordering.
- **Icons/media:** `Asset` model + WebP pipeline (`sharp`) + public proxy
  `GET /media/:assetId/:variant` (M3). PNG icons ride the existing image path;
  **SVG is new** — vector, XML, must be sanitized (can carry scripts) and served
  as-is, so it needs a dedicated asset kind + handling (see T12.5, 🔒).
- **No shared read-cache today:** public reads use `Cache-Control` headers only;
  `content-read` uses a per-request `Map`. Redis is available (the BullMQ
  connection). A small Redis-backed cache with per-slug invalidation is the fit.
- **Admin conventions:** routes hook `authenticateAdmin` + `requireCapability`,
  audited via `recordAudit`; schemas in `src/models/*.schemas.ts`; DTO mappers.
  A new capability **`menus:manage`** slots into `capabilities.ts` (SUPER_ADMIN
  - a possible EDITOR grant — see Q6).

## ⭐ Owner decisions needed before coding (open questions)

1. **i18n / per-locale menus?** Quark keyed menus by `locale`. The first client has no i18n
   layer yet. **Recommendation:** add a nullable `locale` column now for
   forward-compat but build **single-locale** (all menus `locale = null`);
   per-locale menus become trivial later. Confirm, or drop `locale` entirely.
2. **Icon upload — SVG handling.** **Recommendation:** accept **PNG** (existing
   image pipeline) **and SVG** (new: **sanitize** the SVG — strip `<script>`,
   `on*`, external refs — store as a `RAW`/`SVG` asset, serve with
   `image/svg+xml` + a strict CSP). Or restrict icons to a slug + PNG only (no
   SVG) to avoid the SVG attack surface. Confirm.
3. **Menu layout "states."** **Recommendation:** a `Menu.layout` enum
   (`STANDARD`, `MEGA`, `MULTI_COLUMN`) + a free `config` JSON on each item for
   presentational hints the frontend interprets (`columnIndex`, `description`,
   `badge`, `featured`, `imageAssetId`). Confirm the exact set, or keep it all in
   an untyped `config` JSON.
4. **Cache backend.** **Recommendation:** **Redis** (shared across the API +
   worker processes and any future instance) keyed `menu:v1:<slug>`, invalidated
   on any write to that menu's tree; the public endpoint also sends an ETag +
   short `Cache-Control`. Confirm (vs a per-instance in-memory LRU).
5. **Nesting depth limit.** **Recommendation:** cap at **depth 3** (top → mega
   column → leaf) to bound payloads and the UI. Confirm the number.
6. **Who manages menus?** **Recommendation:** capability `menus:manage`, granted
   to SUPER_ADMIN and **EDITOR** (menus are editorial). Confirm the role set.
7. **Link model.** **Recommendation:** `linkType ∈ {INTERNAL, EXTERNAL, NONE}` +
   one `href` (INTERNAL = a site-relative path like `/about` the frontend
   resolves; EXTERNAL = a full URL; NONE = a heading/group with children only) +
   `target`/`rel`. Confirm this covers "direct link vs `/about` path".

## Entry criteria

- [ ] M11 merged + green (done — MR !24 @ `bdba78f`).
- [ ] Owner answered Q1–Q7 (or "go with the recommendations").

## Exit criteria (Milestone DoD)

- [ ] Admin can CRUD **menus** (unique slug, activate/deactivate) and their
      **nested items** (create/edit/delete, link types, icon slug or upload,
      per-item config, disable), and **reorder** items within a parent.
- [ ] A **public `GET /menus/:slug`** (and multi-slug `GET /menus?slugs=header,footer`)
      returns the fully-assembled active tree(s) in one call, in a stable
      frontend contract.
- [ ] The assembled response is **cached** and the cache is **invalidated on any
      menu/item change** (no stale nav after an edit).
- [ ] Icons resolve to a usable value: an **icon slug** passthrough or a proxied
      **`/media` URL** for an uploaded SVG/PNG (sanitized).
- [ ] Every `/admin/menus/*` route is capability-guarded (403/401) + audited.
- [ ] 🔔 **Notifications lens:** a menu change is an internal editorial action —
      **explicitly no notification** is emitted (decided, not omitted).
- [ ] Full green gate; OpenAPI + docs + MCP + memory updated; **no AI trace**.

## Task dependency order

```
T12.1 schema (Menu + MenuItem adjacency list) + repo ─┐
T12.2 admin: menu CRUD ────────────────────────────────┤
T12.3 admin: item CRUD (links, icon, config, disable) ─┤ (deps 12.1)
T12.4 admin: reorder + reparent ───────────────────────┘ (deps 12.3)
T12.5 SVG/PNG icon upload (sanitized) ─────────────────(deps M3; parallel)
T12.6 public assembled read (by slug / multi-slug) ────(deps 12.1, 12.3)
T12.7 Redis cache + invalidation on write ─────────────(deps 12.6, 12.2-12.4)
T12.8 seed real header + footer menus ─────────────────(deps 12.1-12.6)
T12.9 OpenAPI + full e2e + green gate + docs ──────────(deps all)
```

## Effort roll-up

| Task  | Title                                            | Effort |
| ----- | ------------------------------------------------ | ------ |
| T12.1 | Prisma model (Menu + MenuItem tree) + repository | M      |
| T12.2 | Admin: menu CRUD (slug, activate)                | M      |
| T12.3 | Admin: item CRUD (links, icon, config, disable)  | L      |
| T12.4 | Admin: reorder within parent + reparent          | M      |
| T12.5 | Icon upload — SVG (sanitized) + PNG              | M      |
| T12.6 | Public assembled read (slug / multi-slug) + DTO  | M      |
| T12.7 | Redis cache + invalidation on any change         | M      |
| T12.8 | Seed the real header + footer menus              | S      |
| T12.9 | OpenAPI + full e2e + green gate + docs           | M      |

---

### T12.1 — Prisma model (Menu + MenuItem tree) + repository `effort:M` · deps: none

**Goal / why:** The data foundation — a menu and a self-referencing item tree,
modelled as an adjacency list (idiomatic for Postgres + trivial to edit).
**Personas:** 🗄️ Data · 🌐 API · 📊 Product · 🔒 Security
**Current state:** no menu concept exists.
**Target state (Prisma + migration `add_menus`):**

- `enum MenuLayout { STANDARD, MEGA, MULTI_COLUMN }` (Q3).
- `enum MenuLinkType { INTERNAL, EXTERNAL, NONE }` (Q7).
- `Menu` — `{ id, slug @unique, name, location? (free label e.g. "header"),
layout MenuLayout @default(STANDARD), locale? (Q1), isActive @default(true),
createdAt, updatedAt }`.
- `MenuItem` — `{ id, menuId → Menu (onDelete Cascade), parentId? → MenuItem
(self, onDelete Cascade), label, linkType MenuLinkType @default(INTERNAL),
href? (path or URL), target? , rel?, iconSlug?, iconAssetId? → Asset
(onDelete SetNull), config Json @default("{}"), isActive @default(true),
sortOrder Int @default(0), createdAt, updatedAt }`, indexed by
  `(menuId, parentId, sortOrder)`.
  **Affected files:** `prisma/schema.prisma`, migration, `src/repositories/menu.repository.ts`.
  **Acceptance Criteria (AC):**

1. `migrate diff` + `deploy` apply cleanly on a fresh `_test` DB; client
   generates; typecheck passes.
2. `Menu.slug` is unique (duplicate insert → error); deleting a menu cascades to
   its items; deleting a parent item cascades to its subtree.
3. `iconAssetId` set-null on asset delete (an icon never dangles).
4. A light repository round-trip test creates a menu + a 2-level item tree and
   reads it back ordered by `sortOrder`.
5. Enums map to snake_case (`@@map`) consistent with the codebase.

**DoD:** migration committed (non-interactive `migrate diff` flow); repo helpers
(create/find/list/update/delete for menu + item; `listItems(menuId)`); repo test
green; matches neighbor conventions.
**Risks:** cycles in the tree — guarded at the service layer (T12.3/T12.4), not
the DB; keep the schema a plain adjacency list.

---

### T12.2 — Admin: menu CRUD `effort:M` · deps: T12.1

**Goal / why:** Manage the menus themselves (header, footer, …).
**Personas:** 🌐 API · 📊 Product · 🔒 Security
**Target state:** `/admin/menus` CRUD (guarded `requireCapability("menus:manage")`,
audited): `GET` list, `GET /:id` (with its item tree), `POST` (slug unique →
409; slug format validated), `PATCH /:id` (name/location/layout/isActive; slug
immutable or re-validated), `DELETE /:id` (cascades items). New capability
`menus:manage`.
**Affected files:** `src/routes/admin/menus.routes.ts`, controller, `src/services/menu/menu-admin.service.ts`, schemas, `capabilities.ts` (+ RBAC matrix test).
**Acceptance Criteria (AC):**

1. Create with a unique slug → 201; a duplicate slug → 409; a bad slug (spaces/
   uppercase) → 400.
2. `GET /:id` returns the menu + its assembled item tree.
3. `PATCH` updates mutable fields; `DELETE` removes the menu + all items.
4. Non-`menus:manage` admin → 403; unauthenticated → 401; every mutation audited.

**DoD:** integration tests for AC1–AC4; RBAC matrix extended; green gate.
**Risks:** slug collisions with reserved words — validate a slug charset.

---

### T12.3 — Admin: item CRUD (links, icon, config, disable) `effort:L` · deps: T12.1

**Goal / why:** Build the tree — add/edit/remove items with their link, icon,
presentational config, and enabled state.
**Personas:** 🌐 API · 📊 Product · 🔒 Security · 🗄️ Data
**Target state:** `/admin/menus/:id/items` — `POST` (create under an optional
`parentId`), `PATCH /:itemId`, `DELETE /:itemId` (cascades subtree). Validates:
`parentId` belongs to the same menu; **no cycles**; **depth ≤ limit** (Q5); link
shape per `linkType` (INTERNAL/EXTERNAL require `href`; NONE forbids it); exactly
one of `iconSlug` / `iconAssetId` (or neither); `iconAssetId` references a real
asset. `isActive=false` disables an item (and its subtree is treated inactive on
public read).
**Affected files:** item controller/service/schemas, menu repository.
**Acceptance Criteria (AC):**

1. Create a top-level and a nested item (valid `parentId`) → 201; a `parentId`
   from another menu → 400; a parent that would exceed the depth limit → 400.
2. INTERNAL/EXTERNAL without `href` → 400; NONE with `href` → 400.
3. Both `iconSlug` and `iconAssetId` set → 400; an unknown `iconAssetId` → 400.
4. `DELETE` removes the item and its descendants.
5. Disabling an item is reflected in the public read (T12.6).
6. Capability-guarded + audited.

**DoD:** integration tests for AC1–AC6; cycle/depth guards unit-tested; green gate.
**Risks:** a self- or ancestor-parent creating a cycle — the service walks the
ancestry to reject it.

---

### T12.4 — Admin: reorder within a parent + reparent `effort:M` · deps: T12.3

**Goal / why:** Move an item's position and (optionally) its parent.
**Personas:** 🌐 API · 📊 Product · 🗄️ Data
**Target state:** `PATCH /admin/menus/:id/items/reorder` — body a list of ordered
item ids for a given `parentId` (writes `sortOrder = index` transactionally, the
`reorderFields` pattern); and a **reparent** on `PATCH /:itemId` (`parentId`
change within the same menu, re-validated for cycles/depth). Cross-menu moves are
disallowed (Q6).
**Acceptance Criteria (AC):**

1. Reordering siblings persists the new `sortOrder`; the public tree reflects it.
2. A reorder list referencing an id from another parent/menu → 400 (atomic; no
   partial write).
3. Reparenting to a valid new parent moves the subtree; a reparent that forms a
   cycle or exceeds depth → 400.

**DoD:** integration tests (reorder, reject-foreign-id, reparent-ok,
reparent-cycle); green gate.
**Risks:** partial reorder on error — do it in one transaction.

---

### T12.5 — Icon upload: SVG (sanitized) + PNG `effort:M` · deps: M3 · 🔒

**Goal / why:** Let admins upload an icon (SVG or PNG) used by a menu item, safely.
**Personas:** 🔒 Security · 🗄️ Data · ⚙️ DevOps
**Current state:** the media pipeline handles raster (PNG via `sharp`) + video;
**SVG is not supported** and is an XSS vector if served unsanitized.
**Target state:** an admin icon-upload path (reuse `/admin/media` or a dedicated
`/admin/menus/icons`): **PNG** → existing image pipeline; **SVG** → **sanitized**
(strip `<script>`, `on*`, external `href`/`xlink`, `<foreignObject>`; allowlist
tags/attrs), stored as a new `AssetKind` (`SVG` or reuse `RAW`), served by the
`/media` proxy with `Content-Type: image/svg+xml` and a strict CSP. Returns an
`assetId` the item stores in `iconAssetId`.
**Acceptance Criteria (AC):**

1. A PNG upload yields an asset + proxied URL usable as an icon.
2. An SVG upload is sanitized (a `<script>`/`onload` SVG is stripped/rejected)
   and served with the SVG content-type.
3. A non-image/oversized file → 422; type + size validated.
4. The stored icon never executes script when rendered (sanitizer asserted).

**DoD:** unit tests for the SVG sanitizer (allow/deny matrix) + an upload
integration test; served content-type asserted; green gate.
**Risks:** SVG sanitization gaps — use a vetted allowlist approach; if the risk
is unacceptable, fall back to slug + PNG only (Q2).

---

### T12.6 — Public assembled read (slug / multi-slug) + DTO `effort:M` · deps: T12.1, T12.3

**Goal / why:** One tokenless call the frontend uses to render nav.
**Personas:** 🌐 API · 📊 Product
**Target state:** `GET /menus/:slug` → the menu + its **active** item tree
(inactive items and their subtrees omitted), each item resolved to a stable
contract `{ label, linkType, href, target, rel, icon: { slug? , url? }, config,
children[] }`; icons resolved to a proxied `/media` URL (uploaded) or the raw
slug. `GET /menus?slugs=header,footer` returns a keyed object `{ header: {...},
footer: {...} }` in one call. Tokenless + cacheable; unknown slug → 404 (single)
or omitted/null (multi).
**Acceptance Criteria (AC):**

1. `GET /menus/header` returns the nested active tree, ordered by `sortOrder`.
2. A disabled item (and its descendants) is absent from the response.
3. Multi-slug returns all requested menus in one payload; a missing slug is
   null/omitted, not a 500.
4. Icons resolve to a `/media` URL (uploaded) or a passthrough slug.
5. The contract shape is stable + documented (frontend depends on it).

**DoD:** integration tests (tree shape, disabled-omitted, multi-slug, icon
resolution); `Cache-Control` set; green gate.
**Risks:** N+1 when assembling — load the whole item set for the menu in one
query and build the tree in memory.

---

### T12.7 — Redis cache + invalidation on any change `effort:M` · deps: T12.6, T12.2–T12.4

**Goal / why:** Don't rebuild the tree every request; never serve stale nav.
**Personas:** ⚙️ DevOps · 🌐 API · 🗄️ Data
**Target state:** a tiny cache helper over the existing Redis connection
(`menu:v1:<slug>` → assembled JSON, with a TTL safety net). The public read
checks the cache first; a miss builds + stores. **Every admin mutation** (menu
or item create/update/delete/reorder/reparent/disable) **busts** the affected
menu's key(s). The public endpoint also emits an **ETag** so the CDN/browser can
`304`.
**Affected files:** `src/lib/cache/menu-cache.ts`, wired into the public read +
every admin write.
**Acceptance Criteria (AC):**

1. A second identical public read is served from cache (no rebuild — asserted via
   a spy/timing or a cache-hit flag).
2. Any admin change to a menu invalidates its cached entry — the next public read
   reflects the change immediately (no stale nav).
3. A Redis outage degrades gracefully to a live build (cache is an optimization,
   never a hard dependency).
4. The ETag changes when the menu changes and enables a `304`.

**DoD:** integration tests (cache-hit, bust-on-write, graceful-miss, ETag);
green gate.
**Risks:** stale cache after a write — centralize invalidation so every write
path calls it (a single `bustMenu(slug)` used by all mutations).

---

### T12.8 — Seed the real header + footer menus `effort:S` · deps: T12.1–T12.6

**Goal / why:** Ship with the storefront's actual nav so the frontend can switch
over immediately.
**Personas:** 📊 Product · 🗄️ Data
**Target state:** an idempotent seed (`prisma/seed/menus.ts`) creating a `header`
menu and a (multi-column) `footer` menu with the real first-client links (from the
storefront), upserted by slug so a re-seed never clobbers admin edits.
**Acceptance Criteria (AC):**

1. Seeding creates `header` + `footer` menus with their items; re-running is
   idempotent (no duplicates, preserves edits).
2. `GET /menus?slugs=header,footer` returns both fully assembled.

**DoD:** seed wired into `prisma/seed.ts`; a smoke test asserts the two menus
resolve; green gate.
**Risks:** guessing the nav — mirror the frontend's current header/footer.

---

### T12.9 — OpenAPI + full e2e + green gate + docs `effort:M` · deps: all

**Goal / why:** Document + prove the surface and close the milestone.
**Personas:** 🌐 API · 🧪 QA · 📊 Product
**Target state:** Swagger for every `/admin/menus/*` (tag `admin-menus`) + the
public `/menus` (tag `menus`); `docs.test.ts` asserts the new tags/paths +
security; a full e2e: create a menu → nest items (incl. an external link + an
icon) → reorder → disable one → fetch by slug (assert tree + omission + cache
hit) → edit → assert cache busted. Docs (`README`, this doc), MCP, memory
updated → milestone done, then push + merge.
**Acceptance Criteria (AC):**

1. `/docs` documents all new routes with summaries + the error component; the
   docs test asserts them + public/secured posture.
2. The e2e covers build→nest→reorder→disable→fetch→cache→bust deterministically.
3. Full green gate; docs + MCP updated; no AI trace.

**DoD:** green gate; docs/MCP updated; then push + merge (owner authorizes).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-12.1: Per-locale menus** — activate the `locale` column with a
  locale-aware fetch once the first client gets an i18n layer. · later · M.
- **IDEA-12.2: Link targets to internal records** — an item that points at a
  content entry/product by id and resolves its live slug (auto-updates if the
  slug changes), beyond a free `/path`. · next · M.
- **IDEA-12.3: Scheduled/visibility rules** — show an item only in a date window
  or to a segment (e.g., VIP). · later · M.
- **IDEA-12.4: Draft/publish for menus** — edit a draft tree and publish
  atomically, like content entries. · later · M.
- **IDEA-12.5: Menu item click analytics.** · later · S.

## Risks & open questions

1. **SVG security** (Q2) — the sharpest risk; sanitize or restrict to slug+PNG.
2. **Tree integrity** — cycles/depth guarded in the service on every write.
3. **Cache staleness** (T12.7) — one centralized `bustMenu` on all write paths.
4. **i18n shape** (Q1) — forward-compat `locale` vs YAGNI.
5. **Layout modelling** (Q3) — typed enum + `config` JSON vs all-untyped config.
6. **Notifications** — explicitly none for menu edits (🔔 lens decision).
