# Milestone M21 — Admin-panel enablement (task breakdown)

> STATUS: ✅ DONE — all 6 tasks built + green (T21.1–T21.6); decisions locked (D1–D9).
> Phase B (Platform / Admin / Security). Follows **M20 — Account Security** (merged, MR !34).

## Recap — goal (from → to), effort, deps

**Goal.** Give the back-office frontend the cross-cutting primitives that turn a pile of
capability-guarded CRUD endpoints into an actual _admin panel_:

1. **Capability-driven navigation** — one endpoint that returns the sidebar (groups → items), already
   filtered to what the acting admin may see, with **live badges** (unread leads, pending orders,
   failed notifications).
2. **Per-admin nav preferences** — each admin may pin / reorder / hide items on top of that filtered
   tree (`AdminNavPref`).
3. **Global search** — one endpoint that searches _across_ admin resources (entries incl. drafts,
   users, orders, coupons, taxonomies, forms, submissions, media…) returning **deep-links into the
   panel**, each provider capability-gated.
4. **Saved views** — per-admin, per-resource saved filter/sort/column presets for list screens, with
   **sharing** (private / role / all) and a per-resource team default.
5. **Bulk actions** — batch a mutation across many records on a list screen, with partial-success
   isolation and per-record audit.

**From.** Today the panel can read `GET /admin/me` (identity + `capabilities[]`) and must _hardcode_
its sidebar, has only the **public** `GET /search` (published content, public URLs — no drafts, no
users/orders), no saved filters, and no batch mutations (every action is one record at a time).

**To.** New self-registering registries + endpoints under `/admin`, each reusing the existing RBAC
capability model (`services/authz/capabilities.ts`) and existing single-record services — so the panel
is data-driven and every future feature milestone contributes nav/search/bulk entries the same way it
contributes dashboard widgets today.

**Effort.** 6 tasks (M/M/M/L/L/M). **Deps:** M9 RBAC (`capabilitiesFor`, `requireCapability`), M17
admin FTS (`listEntries` search branch), M19 registry pattern (widgets) + Redis widget cache, M4 admin
user/settings services, M6 orders, M5/M7 submissions, M13 taxonomy — all merged.

## Entry criteria (must be true to start)

- `main` green at M20 merge (198 files / 1105 tests); branch `feat/admin-panel` off `main`.
- RBAC in place: `CAPABILITIES`, `capabilitiesFor(adminRole)`, `adminHasCapability`,
  `fastify.requireCapability(cap)`, `fastify.authenticateAdmin`.
- Single-record admin services exist for every resource we’ll bulk/search/navigate (verified:
  users, orders, submissions, coupons, entries, taxonomies, media, spec-forms, forms).

## Locked decisions (owner, 2026-08-13)

- **D1 — Bulk notifications:** in a bulk action, **suppress** the per-record _user_ notifications the
  single-record path fires (no 200-email flood); keep per-record **audit**; fire **one ops summary**
  when a batch is large or partially fails.
- **D2 — Bulk limits:** synchronous cap **200 ids/request**; `?dryRun=true` **in v1** (validate + report
  affected count, no mutation); async/queued bulk deferred (IDEA-21.5).
- **D3 — Nav badges v1:** **unread leads** (unread submissions), **pending orders** (paid-not-processed),
  **failed notifications** (delivery failures, SUPER_ADMIN). Resolver map stays open for more.
- **D4 — Saved views scope:** **private + shared** now — `sharedScope PRIVATE|ROLE|ALL` + a per-resource
  **team default**. (Was going to be private-only; owner pulled it into v1.)
- **D5 — Nav personalization:** **in v1** — `AdminNavPref` (pin / reorder / hide) layered over the
  capability-filtered tree. This is the owner’s “reuse MenuMaker or not?” answered: _derive the sidebar
  from RBAC, and add personal prefs on top_ (not the public MenuMaker).
- **D6 — Admin search is separate from public `/search`:** covers drafts + non-content resources, returns
  admin deep-links, capability-gated per provider.

## Exit criteria = Milestone DoD (expanded)

- [ ] `GET /admin/navigation` returns a capability-filtered sidebar with resolved, fail-soft badges, then
      the acting admin’s personal prefs applied (pins/order/hidden); an admin never sees an item they
      lack the capability for even if a stale pref references it.
- [ ] `GET /admin/search?q=` returns capability-scoped, deep-linked results across ≥ 6 resource types,
      including content **drafts**; empty `q` → 400.
- [ ] `SavedView` (private + shared + team default) CRUD, guarded by the resource’s own capability; a
      shared view is visible to its scope, editable only by its owner.
- [ ] `POST /admin/bulk/:resource` batches a registered, capability-gated action with per-record
      partial-success isolation, audit, D1 notification posture, D2 cap + dryRun.
- [ ] Every surface is **self-registering** (new features extend it via a co-located module + one
      import), guards fail closed, no capability drift.
- [ ] Full green gate, OpenAPI tags + `docs.test`, full e2e, README/MCP/memory updated,
      **no AI attribution**, style matches neighbors.

## Task dependency order

```
T21.1 (nav registry + endpoint + badges) ──► T21.2 (per-admin nav prefs)
T21.4 (saved views: private+shared) ─────────► introduces admin-resources map
T21.5 (bulk actions) ◄──────────────────────── reuses admin-resources map
T21.3 (global admin search) ── independent (RBAC only)
T21.6 (seed + OpenAPI + e2e + close-out) ◄──── depends on T21.1–T21.5
```

Recommended build order: **T21.1 → T21.2 → T21.4 → T21.5 → T21.3 → T21.6**
(do saved-views before bulk so the shared `admin-resources.ts` resource→capability map lands once).

## Effort roll-up

| Task  | Title                                                                  | Effort |
| ----- | ---------------------------------------------------------------------- | ------ |
| T21.1 | Admin navigation registry + endpoint (capability tree + 3 live badges) | M      |
| T21.2 | Per-admin nav preferences (`AdminNavPref`: pin / reorder / hide)       | M      |
| T21.3 | Global admin search (cross-resource, capability-filtered, deep-linked) | M      |
| T21.4 | Saved views — model + CRUD (private + shared + team default)           | L      |
| T21.5 | Bulk actions — self-registering engine + `POST /admin/bulk/:resource`  | L      |
| T21.6 | Seed + OpenAPI + docs-test + full e2e + green gate + close-out         | M      |

---

### T21.1 — Admin navigation registry + endpoint `effort:M` · deps: none (RBAC only)

**Goal / why:** The panel must stop hardcoding its sidebar. One capability-filtered endpoint keeps the
menu, its permissions, and its live badges in the backend where the RBAC truth already lives — add a
feature later and its menu entry ships with it, never drifting from what the routes actually allow.

**Personas:** 🧭 Product · 🏗️ Architect · 🔒 Security · 🎨 Frontend-contract · ⚡ Performance.

**Current state:** `GET /admin/me` returns `capabilities[]` only (`routes/admin/me.routes.ts`); the
frontend infers the whole sidebar itself. No nav endpoint, no badge source.

**Target state:** A **self-registering nav registry** mirroring the M19 widget registry
(`services/dashboard/widgets/{define,registry,types}.ts`). Grouped items, each declaring a
`capability` (or `null` = always shown), `icon`, `path`, `order`, optional `creatable`, and an optional
`badge` key. `GET /admin/navigation` returns the tree filtered to `capabilitiesFor(admin.adminRole)`,
with the three D3 badges resolved in parallel + **fail-soft** (a badge resolver that throws → item
shown, no count, never a 500 — the widget-compose rule).

**Affected files (likely):** `src/services/admin-nav/{define,registry,types}.ts`,
`src/services/admin-nav/nav-items.ts` (the declarative tree), `src/services/admin-nav/badges.ts`
(resolvers), `src/controllers/admin-navigation.controller.ts`,
`src/routes/admin/navigation.routes.ts`, register in `src/routes/admin/index.ts`,
`src/models/admin-nav.schemas.ts`, swagger tag in `src/plugins/swagger.plugin.ts`.

**Sub-tasks:**

- [ ] `defineNavGroup` / `defineNavItem` + registry with load-time guards (dup key, unknown capability,
      unknown badge key) — copy the widget-registry guard shape.
- [ ] Declare the v1 tree covering every existing admin group (Dashboard, Content, Catalog, Media,
      Taxonomy, Specs, Forms, Leads/Submissions, Orders, Shipping, Coupons, Newsletter, Users,
      Settings, Audit, Notifications, Security) with correct capability per item.
- [ ] D3 badge resolvers: unread submissions (Leads), pending paid-not-processed orders (Orders),
      notification delivery failures (Notifications). Per-badge short-TTL cache reusing the dashboard
      Redis helper; null-Redis → live. Resolvers run **only** for items that survived the cap filter.
- [ ] `GET /admin/navigation` — `authenticateAdmin` only (no capability; it self-filters). Optional
      `?badges=false` to skip badge resolution. ETag + `private` header.
- [ ] Expose a `quickCreate[]` derived from `creatable` items the admin may use (the “+ New” menu).

**Acceptance Criteria (AC):**

1. Given a `SUPER_ADMIN`, When `GET /admin/navigation`, Then every registered group/item is present,
   grouped and ordered by `(group.order, item.order)`.
2. Given a `FULFILLMENT` admin, When they fetch navigation, Then only Dashboard + Fulfillment items
   appear and no Content/Users/Settings item is present.
3. Given an item with `capability:null` (Dashboard, own profile), Then it appears for **every** admin.
4. Given the Leads badge resolver returns 7, Then the Leads item carries `badge:7`; Given it throws,
   Then the item is still returned with no badge, HTTP 200 (fail-soft), error logged not surfaced.
5. Given a group whose every item is capability-filtered out, Then the group is omitted entirely.
6. Registering two items with the same `key`, or an item referencing an unknown `capability`/`badge`,
   throws at module load (fail-fast) — registry unit test.
7. `quickCreate` lists only `creatable` items the admin holds the capability for.
8. Response carries an ETag; matching `if-none-match` → 304; header is `private`.

**Definition of Done (DoD):**

- [ ] All ACs covered (registry unit + integration per role).
- [ ] Guards fail closed; no capability string in the tree is outside `CAPABILITIES`.
- [ ] Fail-soft, parallel badges; badge only for surviving items (no count leak).
- [ ] Swagger `admin-navigation` tag + `docs.test`; matches widget-registry handwriting; no AI trace.

**Test notes:** unit — registry guards + `filterNavForCapabilities`; integration — SUPER/EDITOR/
FULFILLMENT/SUPPORT trees, badge present/fail-soft, empty-group omission, 304.

**Risks / edge cases:** badge N+1 → resolve in parallel + cache, COUNT-only; never leak a count an admin
can’t see (resolver runs post-filter).

---

### T21.2 — Per-admin nav preferences (`AdminNavPref`) `effort:M` · deps: T21.1

**Goal / why:** Owner’s D5 — the sidebar is RBAC-derived, but each admin should be able to pin favorites,
reorder, and hide items they don’t use. Personalization layered _on top of_ the capability filter, never
bypassing it.

**Personas:** 🧭 Product · 🔒 Security · 🏗️ Architect · 🗄️ Data · 🎨 Frontend-contract.

**Current state:** None — the tree from T21.1 is identical for every admin of a role.

**Target state:** An `AdminNavPref` row per admin storing `{ pinned: string[], hidden: string[],
order: Record<groupKey, itemKey[]> }` (item keys). `GET /admin/navigation` applies it **after** the
capability filter + badges: pinned items surface into a “Pinned” pseudo-group, hidden items drop, and
custom order overrides default `order` within a group. A stale pref that names a now-forbidden or
removed item is silently ignored (fail-closed — a pref can never _reveal_ an item). `PUT
/admin/navigation/preferences` saves it (validates every referenced key exists + is currently allowed).

**Affected files (likely):** `prisma/schema.prisma` (+`AdminNavPref`, User relation, `@@unique adminId`),
`prisma/migrations/20260814xxxxxx_add_admin_nav_pref/migration.sql`,
`src/repositories/admin-nav-pref.repository.ts`, `src/services/admin-nav/nav.service.ts`
(compose = filter → badges → apply prefs), `src/controllers/admin-navigation.controller.ts` (+PUT),
`src/routes/admin/navigation.routes.ts` (+PUT), `src/models/admin-nav.schemas.ts`.

**Model (proposed):**

```
AdminNavPref { id, adminId (User, onDelete Cascade) @unique,
               pinned Json @default("[]"), hidden Json @default("[]"),
               order  Json @default("{}"), createdAt, updatedAt }
```

**Sub-tasks:**

- [ ] Migration + repo (get-by-admin, upsert).
- [ ] `applyNavPrefs(tree, pref, allowedItemKeys)` pure function: drop hidden, hoist pinned, reorder;
      ignore unknown/forbidden keys.
- [ ] Wire into the navigation compose after capability-filter + badges.
- [ ] `PUT /admin/navigation/preferences` — `authenticateAdmin`; validate keys exist + are allowed (400
      on an unknown/forbidden key); upsert; return the recomposed tree.

**Acceptance Criteria (AC):**

1. Given an admin pins `orders.list` and reorders Content, When they GET navigation, Then a “Pinned”
   group leads with orders.list and Content items follow their custom order.
2. Given an admin hides `newsletter.list`, Then it’s absent from their tree (but still present for others).
3. Given a pref references an item the admin **lacks the capability** for (e.g. after a demotion), Then
   that key is ignored — it is **never** shown (fail-closed), asserted by a test.
4. Given a `PUT` body with an unknown item key, Then 400 and nothing is saved.
5. Given two admins, each pref is isolated (no cross-admin leakage); deleting the user cascades the pref.
6. Given no pref saved, Then the tree is exactly the T21.1 default (backward-compatible).

**Definition of Done (DoD):**

- [ ] All ACs covered (integration + pure `applyNavPrefs` unit).
- [ ] Personalization can only **hide/reorder/pin**, never reveal a forbidden item (security-critical).
- [ ] Migration applied, no drift; swagger + `docs.test` updated; no AI trace.

**Test notes:** unit — `applyNavPrefs` with hidden/pinned/reorder + forbidden-key drop; integration —
save + recompose, cross-admin isolation, demotion drops a stale pin.

**Risks / edge cases:** the fail-closed rule is the whole security story — re-check capability at compose
time, don’t trust stored keys. Bound `pinned`/`hidden`/`order` sizes.

---

### T21.3 — Global admin search `effort:M` · deps: none (RBAC; reuses M17 admin FTS)

**Goal / why:** Admins need one search box that jumps to _any_ record — a draft entry, a customer by
email, an order by number, a coupon by code — not just published public content. Powers the panel’s
command palette / top-bar search.

**Personas:** 🧭 Product · 🔒 Security · 🏗️ Architect · ⚡ Performance · 🎨 Frontend-contract.

**Current state:** Only the **public** `GET /search` (`services/search/search.service.ts`) — searchable
**published** entries + active terms, public URLs, tokenless. Excludes drafts, users, orders, everything
non-content.

**Target state:** A **self-registering search-provider registry**
(`src/services/admin-search/{define,registry,types}.ts` + `*.search.ts`). Each provider:
`{ key, capability, label, run(query, limit) → AdminSearchHit[] }`, a hit `{ id, title, subtitle?,
type, adminPath }` (a deep-link into the panel, **not** a public URL). `GET /admin/search?q=&types=&limit=`
runs only providers whose capability the admin holds, in parallel (`Promise.allSettled`, fail-soft), caps
hits per provider, groups by provider. Empty/blank `q` → 400.

**Affected files (likely):** `src/services/admin-search/{define,registry,types}.ts`,
providers `entries.search.ts` (reuse admin `listEntries` FTS — includes drafts), `users.search.ts`
(email/name, exclude soft-deleted), `orders.search.ts` (by number), `coupons.search.ts` (by code),
`taxonomy.search.ts` (terms), `submissions.search.ts`, `media.search.ts` (filename);
`src/controllers/admin-search.controller.ts`, `src/routes/admin/search.routes.ts`,
`src/models/admin-search.schemas.ts`, register + swagger tag.

**Sub-tasks:**

- [ ] `defineAdminSearchProvider` + registry (dup-key / unknown-capability guards).
- [ ] ≥ 6 providers, each returning its correct `adminPath` (`/content/entries/:id`, `/users/:id`,
      `/orders/:id`, `/coupons/:id`, …).
- [ ] Controller: parse `q` (400 if empty), `?types=` filter, `?limit=` per-provider cap (default 5,
      max 20); run allowed providers in parallel, fail-soft; group + total.
- [ ] Reuse M17 admin entry FTS so entry search is ranked and covers drafts.

**Acceptance Criteria (AC):**

1. Given a `SUPER_ADMIN` searching “rome”, Then results include matching entries **incl. DRAFTS** plus
   matching users/orders, each with an `adminPath` deep-link and a `type`.
2. Given an `EDITOR` (no `users:manage`/`orders:manage`), Then those providers **don’t run** and their
   results never appear — only content/media/taxonomy/specs providers do.
3. Given `?types=users`, Then only the users provider runs (still capability-checked).
4. Given empty/whitespace `q`, Then 400 (no match-everything scan).
5. Given one provider throws, Then 200 with the others’ results (fail-soft) + logged failure.
6. Per-provider hit count ≤ `limit`; `total` = summed returned hits.
7. Results never include soft-deleted users/entries; drafts appear only on this _admin_ surface (public
   `/search` still excludes them — regression-guarded).
8. Every hit path is an `/admin`-relative deep-link; no public URLs leak.

**Definition of Done (DoD):**

- [ ] All ACs covered (integration per role + registry unit).
- [ ] Capability enforced **per provider** (forbidden provider never executes — no enumeration leak).
- [ ] Parallel + fail-soft; empty-q 400; per-provider cap.
- [ ] Swagger `admin-search` tag (distinct from public `search`) + `docs.test`; no AI trace.

**Test notes:** integration — role scoping, draft inclusion, empty-q 400, provider fail-soft, `?types=`,
soft-delete exclusion. Unit — registry guards.

**Risks / edge cases:** no enumeration (an EDITOR must not discover a customer via search); each provider
query indexed/bounded; entry provider reuses FTS, not a new full-table ILIKE.

---

### T21.4 — Saved views: model + CRUD (private + shared + team default) `effort:L` · deps: none

**Goal / why:** List screens need saved presets — “my open EU orders”, “drafts I own” — and per D4 they
should be **shareable** (with the role or the whole team) plus a per-resource **team default**. Also
seeds the shared `admin-resources.ts` map that T21.5 reuses.

**Personas:** 🧭 Product · 🔒 Security · 🏗️ Architect · 🗄️ Data.

**Current state:** None. Filters live only in query strings the frontend rebuilds each visit.

**Target state:** A `SavedView` model + migration and `/admin/saved-views` CRUD, per admin + per resource,
guarded by the **resource’s own capability**. `sharedScope`: `PRIVATE` (owner only), `ROLE` (admins of
the owner’s `adminRole`), `ALL` (every admin who holds the resource capability). Exactly one **default**
per (resource, audience): a per-resource team default (`isDefault` on a shared view) plus each admin’s
own private default. `query` is opaque JSON the backend stores + echoes.

**Affected files (likely):** `prisma/schema.prisma` (+`SavedView`, User relation, `SavedViewScope` enum),
`prisma/migrations/20260814xxxxxx_add_saved_view/migration.sql`,
`src/services/admin/admin-resources.ts` (resource→capability map + `assertResourceAllowed`),
`src/repositories/saved-view.repository.ts`, `src/services/admin/saved-view.service.ts`,
`src/controllers/admin-saved-view.controller.ts`, `src/routes/admin/saved-views.routes.ts`,
`src/models/saved-view.schemas.ts`, register + swagger tag.

**Model (proposed):**

```
enum SavedViewScope { PRIVATE ROLE ALL }
SavedView { id, ownerId (User, onDelete Cascade), resource String, name String,
            query Json, scope SavedViewScope @default(PRIVATE),
            isDefault Boolean @default(false), createdAt, updatedAt
            @@unique([ownerId, resource, name]); @@index([resource, scope]) }
```

**Sub-tasks:**

- [ ] `admin-resources.ts`: canonical `resource → capability` map (users→users:manage,
      orders→orders:manage, entries→content:manage, submissions→submissions:manage,
      coupons→coupons:manage, taxonomies→taxonomy:manage, media→media:manage, forms→forms:manage,
      specs→specs:manage) + `assertResourceAllowed(resource, adminRole)` (400 unknown / 403 forbidden).
- [ ] Migration + repo (list-visible-to(admin, resource) = own ∪ ROLE-of-role ∪ ALL; create/update/
      delete; atomic set-default scoped to its audience).
- [ ] Service: enforce resource capability; only the **owner** may edit/delete/share a view; `ROLE`/`ALL`
      require the resource capability to _read_; unique name per (owner, resource) → 409; `query` size cap;
      default toggle in a txn.
- [ ] Routes: `GET /admin/saved-views?resource=` (returns visible set, marking `mine`/`shared`/`default`),
      `POST`, `PATCH /:id`, `DELETE /:id`, `POST /:id/default`.

**Acceptance Criteria (AC):**

1. Given an admin with `users:manage` creating a PRIVATE `users` view, Then it persists to them and no
   other admin sees it.
2. Given an admin shares a view `scope:ALL`, Then every admin holding `users:manage` sees it (marked
   `shared`, owner-only editable); an EDITOR (no `users:manage`) still never sees it.
3. Given `scope:ROLE`, Then only admins with the **same** `adminRole` (and the capability) see it.
4. Given a non-owner tries to `PATCH`/`DELETE`/re-share a shared view, Then 403.
5. Given an unknown `resource` → 400; a resource the admin lacks the capability for → 403.
6. Given a duplicate `(ownerId, resource, name)` → 409.
7. Given `POST /:id/default` on a shared (`ALL`) view, Then it becomes the **team default** for that
   resource and any prior team default is cleared (atomic); a private default is independent per admin.
8. Deleting the owning user cascades their views; a shared view they owned disappears for everyone
   (documented behavior).
9. `query` over the size cap → 400; stored/echoed verbatim otherwise.

**Definition of Done (DoD):**

- [ ] All ACs covered (integration: private/role/all visibility, owner-only mutation, default invariants,
      capability gating, 409, cascade).
- [ ] Migration applied, no drift; `admin-resources.ts` is the single source T21.5 also consumes.
- [ ] Capability re-checked at request time (a demoted admin can’t use a stale view).
- [ ] Swagger `admin-saved-views` tag + `docs.test`; no AI trace.

**Test notes:** integration — scope visibility matrix (PRIVATE/ROLE/ALL × role), owner-only edit 403,
team-default vs private-default invariants, unknown/forbidden resource, unique-name 409, cascade. Unit —
`assertResourceAllowed`, visibility predicate.

**Risks / edge cases:** sharing is the added risk surface — a `ROLE`/`ALL` view must never expose a
resource an admin can’t already reach (visibility is capability-gated on read, not just at save). Bound
`query` size. Decide + document what happens to shared views when their owner is deleted (cascade away).

---

### T21.5 — Bulk actions engine + `POST /admin/bulk/:resource` `effort:L` · deps: T21.4 (resource map)

**Goal / why:** Selecting 50 rows and clicking “Publish” / “Deactivate” / “Mark read” is table stakes for
a panel. One generic, capability-gated, partial-success bulk engine that **reuses the existing
single-record services** rather than duplicating their logic.

**Personas:** 🔒 Security (primary) · 🧭 Product · 🏗️ Architect · 🗄️ Data · ⚡ Performance · 🔔 Notifications.

**Current state:** Every mutation is one record (`PATCH /admin/orders/:id/status`,
`POST /admin/entries/:id/publish`, `PATCH /admin/users/:id/deactivate`, `PATCH /admin/submissions/:id/*`,
`DELETE /admin/coupons/:id`, …). No batch path.

**Target state:** A **self-registering bulk-action registry**
(`src/services/admin-bulk/{define,registry,types}.ts` + `*.bulk.ts`). Each action:
`{ key, resource, capability, run(id, params, ctx) → void }` delegating to the existing service.
`POST /admin/bulk/:resource` body `{ action, ids[], params? }` runs each id in isolation → returns
`{ processed, succeeded, failed, results:[{ id, ok, error? }] }` with **HTTP 200** (partial success in
the body). Enforced: the action’s `capability`, the D2 `ids` cap (200), the existing M20 step-up wall
(a bulk mutation under `/admin` is already gated when policy = `required`). Per D1: **suppress**
per-record user notifications, keep per-record audit, emit **one** ops summary on a large/partially-failed
batch; a summary audit `bulk.<resource>.<action>` records the counts. `?dryRun=true` (D2) validates +
returns the affected count without mutating.

**Affected files (likely):** `src/services/admin-bulk/{define,registry,types}.ts`,
providers `entries.bulk.ts` (publish/unpublish/delete), `users.bulk.ts` (deactivate/reactivate/delete),
`submissions.bulk.ts` (mark_read/mark_unread/set_status), `orders.bulk.ts` (advance_status),
`coupons.bulk.ts` (delete); `src/services/admin/bulk.service.ts` (runner),
`src/controllers/admin-bulk.controller.ts`, `src/routes/admin/bulk.routes.ts`,
`src/models/admin-bulk.schemas.ts`, register + swagger tag; reuse `admin-resources.ts`.

**Sub-tasks:**

- [ ] `defineBulkAction` + registry keyed by `(resource, action)` (dup + unknown-capability guards).
- [ ] Providers delegating to existing services (no re-implemented business rules); pass a `ctx` that
      carries a `suppressUserNotifications` flag the underlying service honors (or the runner scopes the
      notify no-op) per D1.
- [ ] Runner: validate resource+action exist, capability held, `ids` deduped + ≤ cap; run each guarded
      (collect `{id,ok,error}`); summary audit; ops summary on large/partial-failure.
- [ ] Endpoint: `POST /admin/bulk/:resource` + `GET /admin/bulk/:resource/actions` (actions the admin may
      run on that resource, for the bulk menu). `?dryRun=true` support.

**Acceptance Criteria (AC):**

1. Given `POST /admin/bulk/entries {action:"publish", ids:[a,b,c]}` by a `content:manage` admin, Then all
   three publish → `{processed:3, succeeded:3, failed:0, results:[…ok]}`.
2. Given one id doesn’t exist / is in a terminal state, Then that id’s result is `{id, ok:false, error}`
   while the others succeed, HTTP 200 (partial success).
3. Given an admin lacking the action’s capability → 403 and **nothing** mutates.
4. Given an unknown `resource` or unknown `action` for that resource → 400.
5. Given `ids.length` > 200 → 400 before any mutation.
6. Given duplicate ids → de-duped, processed once.
7. Given policy = `required` + no fresh step-up → 403 `STEP_UP_REQUIRED` (inherits the M20 wall).
8. Per-record **user notifications are suppressed** (D1) — asserted: a bulk of N does **not** enqueue N
   user emails — while each record still yields its normal audit entry, plus one `bulk.<resource>.<action>`
   summary audit; a large/partially-failed batch emits one ops summary notification.
9. Given `?dryRun=true`, Then no record changes and the response reports the affected count only.
10. `GET /admin/bulk/:resource/actions` lists only actions whose capability the admin holds.

**Definition of Done (DoD):**

- [ ] All ACs covered (integration per resource + partial-success + capability + cap + step-up + audit +
      notification-suppression + dryRun).
- [ ] Bulk actions delegate to existing services — no duplicated business logic (verified by reading).
- [ ] Failure isolation proven (one bad id can’t abort the batch or 500 the request).
- [ ] D1 posture implemented + asserted (no per-record flood; one ops summary).
- [ ] Swagger `admin-bulk` tag + `docs.test`; no AI trace.

**Test notes:** integration — happy batch, mixed success/failure, capability 403, cap 400, dedupe,
step-up wall, audit rows, suppressed notifications, dryRun. Unit — registry guards + runner isolation
with a stub action.

**Risks / edge cases:** keep the cap modest (200) and each action a single indexed write; thousands →
queued async (IDEA-21.5). **Per-record** transaction posture (a batch is intentionally _not_
all-or-nothing). Guard a bulk delete of the acting admin / the last SUPER_ADMIN (reuse the single-record
user service’s existing guard).

---

### T21.6 — Seed + OpenAPI + docs-test + full e2e + green gate + close-out `effort:M` · deps: T21.1–T21.5

**Goal / why:** Ship the milestone: documented, end-to-end verified, knowledge persisted.

**Personas:** 🧭 Product · 🔒 Security · 📚 Docs · ✅ QA.

**Target state:** Swagger tags (`admin-navigation`, `admin-search`, `admin-saved-views`, `admin-bulk`)
present with correct posture; `docs.test` asserts their paths + `cookieAuth`; one full e2e drives the
whole surface across two roles; README + MCP note + memory updated; full gate green.

**Affected files (likely):** `src/plugins/swagger.plugin.ts`, `test/integration/docs.test.ts`,
`test/integration/admin-panel-e2e.test.ts` (new), `README.md`, `tools/project-mcp/knowledge/*` (note),
memory files. Seed: likely **none** (nav/search/bulk are registry-driven; saved views + nav prefs are
per-admin) — if we seed a couple of demo shared saved views, put them in a dedicated idempotent seed and
wire into `prisma/seed.ts`. Decide explicitly.

**Sub-tasks:**

- [ ] Swagger tags + ensure every new route carries `security:[{cookieAuth:[]}]`.
- [ ] Extend `docs.test.ts`: the four tags + representative paths + secured posture; admin-search is a
      distinct tag from public `search`.
- [ ] `admin-panel-e2e.test.ts`: SUPER_ADMIN → navigation (tree + a badge) → save a nav pref (pin/hide) →
      re-fetch reflects it → global search (draft + user) → create a shared saved view + set team default →
      bulk-publish entries with a mixed success/failure; then EDITOR → narrower nav, search hides
      users/orders, a `users` saved view is 403, bulk on a forbidden resource is 403, and a stale pinned
      forbidden item is not revealed.
- [ ] README “Admin panel” feature bullet + API rows; MCP note; memory (`current-position`,
      `second-client-whitelabel` M21 → done).
- [ ] Full gate: `lint · typecheck · build · vitest (background) · format:check`.

**Acceptance Criteria (AC):**

1. `/docs` (dev) shows all four tags; `docs.test` passes asserting their paths + `cookieAuth`.
2. The e2e drives all five surfaces green for SUPER_ADMIN and proves the EDITOR is correctly narrowed
   (incl. the fail-closed nav-pref rule).
3. Full gate green; endpoint-count doc updated; no drift.
4. No AI attribution anywhere; docs/README reflect the new surface.

**Definition of Done (DoD):**

- [ ] All ACs verified; gate green; OpenAPI + docs-test + e2e in place.
- [ ] Seed decision recorded; if added, idempotent + wired + asserted.
- [ ] MCP + memory updated so the next `/compact` resumes cleanly; branch ready to push (ASK first).

**Test notes:** the e2e is the milestone anchor — one file, two roles, all five surfaces. Keep it under
the login rate-limit (distinct IPs per login, < 10/IP — carried M20 gotcha).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-21.1 — Command palette bundle:** `GET /admin/command-palette?q=` fusing nav targets +
  global-search hits + recent items into one ranked Cmd-K list. · M22+ · S.
- **IDEA-21.2 — Recently-viewed / “jump back in”:** per-admin recent-records ring buffer. · S.
- **IDEA-21.3 — Content calendar endpoint:** `GET /admin/calendar` over M16
  `scheduledPublishAt/UnpublishAt`. · S.
- **IDEA-21.4 — Admin notification center / inbox:** per-admin unread ops notifications (bell + feed) on
  the M10 engine — likely its **own milestone**. · M.
- **IDEA-21.5 — Async bulk for very large sets:** queue + progress endpoint when `ids` exceeds the sync
  cap. · M.
- **IDEA-21.6 — Impersonation (“view as user”) with hard audit + time-box:** the owner’s
  “impersonation-with-care” — standalone, tightly-audited feature. · M.
- **IDEA-21.7 — Saved-view → scheduled CSV export / email digest:** run a saved view on a schedule and
  email the result (reuses M4 CSV export + M10 notify). · M.
- **IDEA-21.8 — Global-search analytics + fuzzy:** log admin searches; add `pg_trgm` fuzzy. · S.
- **IDEA-21.9 — Nav badge → threshold alert:** when a badge crosses N, escalate via `notify()` to ops. · S.

## Locked decisions (cont.) — the former open questions (owner: “use your best recommendation”)

- **D7 — admin-search v1 resources:** entries (incl. drafts), users, orders, coupons, taxonomy terms,
  submissions, **media (filename)**, **spec-forms** — all eight (each cheap + indexed).
- **D8 — endpoint naming:** `/admin/navigation` (+ `/admin/navigation/preferences`), `/admin/search`,
  `/admin/saved-views`, `/admin/bulk/:resource`.
- **D9 — shared-view on owner delete:** cascade — a deleted owner’s views (private and shared) are removed
  for everyone (GDPR-clean; no orphan re-ownership).

_(All D1–D9 locked. No open questions remain.)_
