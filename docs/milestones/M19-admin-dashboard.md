# Milestone M19 — Admin Dashboard & Widget System (task breakdown)

> **Status: ✅ DONE & GREEN (2026-08-12).** All 7 tasks shipped on branch `feat/admin-dashboard` (off `main`@`8642cb3`); full gate green (181 files / 1021 tests). Awaiting owner push + MR + merge.

> The first Phase-B (platform/admin) milestone. Turns the back-office home into a
> **per-admin, customizable dashboard** assembled from **widgets** — self-contained
> KPI cards, time-series charts, lists, tables, gauges, status tiles, and activity
> feeds — each contributed by the feature that owns its data. The headline is the
> **widget mechanism**: a self-registering registry (mirroring the M10 notification
> **events** registry) so a new feature ships a `*.widgets.ts` + a data resolver and
> the widget simply appears — no dashboard-core change. Every widget is
> capability-gated, independently unit-testable, and (optionally) **configurable**
> per admin (range, limit, metric…). Product reference: the Quark `Panel` module's
> `PanelWidgetInterface` (repoTitle/icon/hasPermit/availableSizes/content/settings)
>
> - `PanelUserWidget` per-user placement.

## Recap — goal (from → to)

**From:** the back-office (`/admin/*`, `src/routes/admin/*`) is a set of CRUD/list
endpoints (users, orders, submissions, content, notifications, audit log, …) with
**no aggregate/overview surface** — no counts, no trends, no "what needs attention",
no per-admin home. RBAC exists (`requireCapability`, `src/services/authz/capabilities.ts`);
a self-registering registry pattern already exists for notifications
(`src/services/notifications/events/{define,registry,index,*.events}.ts`); rich data
is queryable but unaggregated (User `lastLoginAt`/`createdAt`/`status`/`role`,
sessions/refresh-tokens carry `ipAddress`+`userAgent`, `FormSubmission` status/`isRead`/`ipAddress`,
orders, entries by status, notification deliveries, `AuditLog`, the M9 readiness probe).

**To:** a **widget registry** (`defineDashboardWidget` + `dashboardWidgets` registry,
self-registered from co-located `*.widgets.ts`), a per-admin **`DashboardWidget`**
layout (which widgets, order, size, per-widget config), and three endpoints:
`GET /admin/dashboard/widgets` (the **catalog / widget repository** the admin may add,
capability-filtered), `GET /admin/dashboard` (the admin's **layout with each widget's
resolved data**, batched + per-widget fail-soft), and `PUT /admin/dashboard/layout`
(save the arrangement + config). Widgets span **Users & Security/login-IP · Sales &
Orders · Leads & Forms · Content & System-health** in v1, with every other feature's
widgets addable incrementally.

**Effort:** ~8–11 dev-days across 7 tasks. **Deps:** RBAC (M9 capabilities +
`requireCapability`), the events-registry pattern (M10), readiness probe (M9 T9.1),
and the feature repos that back each widget (users/M4, orders/M6, submissions/M7,
content/M1, notifications/M10, audit/M4). No new external infra.

## Entry criteria

- M18 merged to `main` (done — MR !32, `8642cb3`).
- Green baseline: `lint`/`typecheck`/`build`/`npm test` (174 files / 971 tests)/`format:check`.
- Reusable patterns: the **events registry** (`define.ts` factory + `registry.ts`
  Map + `index.ts` aggregation — copy verbatim for widgets); `requireCapability`
  preHandler + `adminHasCapability`; the admin route group (`src/routes/admin/index.ts`,
  capability preHandlers); ETag/`private` cache (`content.routes.ts` onSend patterns);
  the readiness probe service (M9 T9.1) for the health widget; the AuditLog repo for
  the activity feed.

## Exit criteria = Milestone DoD (expanded)

- [ ] A **widget registry** exists: each widget is a typed definition (`key`, `title`,
      `icon`, `category`, `capability?`, `kind`, `sizes`+`defaultSize`, `configurable`,
      `configSchema?`, `defaultConfig?`, `resolve()`), self-registered from a co-located
      `*.widgets.ts`; the registry is validated (unique keys, valid capabilities) at load.
- [ ] `GET /admin/dashboard/widgets` returns the **catalog** — every registered widget the
      current admin may use (capability-filtered), with metadata for an "add widget" picker.
- [ ] `GET /admin/dashboard` returns the admin's **layout** with each placed widget's
      **resolved data** + config; resolution is **batched** and **fail-soft** (one widget's
      error degrades to an error placeholder, never a 500 for the whole dashboard); supports a
      global `?range=` and per-widget config.
- [ ] `PUT /admin/dashboard/layout` saves the admin's arrangement (widget keys, order, size,
      config), **validating** each key exists, the admin **has its capability**, and the config
      matches the widget's schema; a removed/forbidden widget is rejected.
- [ ] v1 widget catalog covers **Users & Security** (signups + trend, total/active, recent
      signups, **recent logins with IP + device**, my-account-security), **Sales & Orders**
      (revenue + delta, orders by status, sales time-series, recent orders), **Leads & Forms**
      (unread submissions, submissions trend, recent leads + IP), and **Content & System**
      (entries by status, recently published, readiness DB/Redis, notification failures, audit
      activity feed). Every other feature is listed as an addable widget (lower priority).
- [ ] 🔒 A widget's data is only ever returned to an admin **holding its capability**; no
      customer PII leaks beyond what the owning admin area already exposes; the dashboard is
      cookie-secured (admin), `private`, and never cached by a shared cache; a widget resolver
      is read-only and bounded (indexed aggregates, capped lists).
- [ ] **Performance + caching:** each resolver is a bounded aggregate/limited query; the dashboard
      batch-resolves in parallel with a per-widget timeout/try-catch; each widget's data is
      **Redis-cached with its own `cacheTtlSeconds`** (global default otherwise); the refresh button
      drives **`soft`** (serve cache) vs **`hard`/real-time** (re-query + repopulate); every widget
      reports `cachedAt`/`stale`; results are ETagged + `private`.
- [ ] **Testability:** every resolver has a unit/integration test against seeded data; the
      registry (unique keys, capability validity) and the layout validation are tested; a full
      HTTP e2e covers catalog + layout-with-data + save + capability filtering + fail-soft.
- [ ] Idempotent **default layout** seed for a new admin; OpenAPI `admin-dashboard` tag + paths;
      docs test; full green gate; docs (README, this doc) + MCP + memory; **no AI trace**; push + MR.

## Task dependency order

```
T19.1 (widget registry + contract + types + self-registration)         ← foundation
   ├─ T19.2 (DashboardWidget model + repo + layout service + defaults)  ← deps 19.1
   ├─ T19.3 (Users & Security resolvers, incl. login IP/device)         ← deps 19.1
   │      └─ T19.4 (dashboard endpoints: catalog + layout-data + save + single)  ← deps 19.1,19.2,19.3
   ├─ T19.5 (Sales/Orders + Leads/Forms resolvers)                      ← deps 19.1 (parallel)
   └─ T19.6 (Content + System/Ops resolvers: readiness/notif/audit feed)← deps 19.1 (parallel)
          └─ T19.7 (default-layout seed + OpenAPI + e2e + green gate + close-out) ← deps all
```

## Effort roll-up

| Task  | Title                                                                    | Effort |
| ----- | ------------------------------------------------------------------------ | ------ |
| T19.1 | Widget registry + contract + types + self-registration                   | M      |
| T19.2 | `DashboardWidget` model + repo + per-admin layout service + defaults     | M      |
| T19.3 | Users & Security widgets (signups, totals, recent logins IP/device)      | M      |
| T19.4 | Dashboard endpoints (catalog + layout-with-data + save + single refresh) | L      |
| T19.5 | Sales/Orders + Leads/Forms widgets                                       | M      |
| T19.6 | Content + System/Ops widgets (readiness, notif failures, audit feed)     | M      |
| T19.7 | Default-layout seed + OpenAPI + full e2e + green gate + docs close-out   | M      |

## 🔔 Notifications sweep (milestone-wide)

The dashboard is a **read-only admin view** — no state transitions, no records created for
a customer, no approvals. **Explicit decision: no `notify()` in M19.** (Threshold alerts on a
widget — "notify me when unread leads > N" — and a scheduled email **digest** of the dashboard
are IDEA-19.5 / IDEA-19.6, and would then use `notify()`.)

## ✅ Locked decisions (owner, 2026-08-12)

1. **Per-admin customizable dashboard** (the Quark `PanelUserWidget` model), not a fixed
   role board. Each admin picks widgets from a **catalog/repository**, arranges them (order +
   size), and personalizes each; the layout persists in a `DashboardWidget` table. Per-widget
   config has two layers (Quark's "title, color and size are already added" + custom settings):
   (a) **standard overrides on every widget** — a custom **`title`**, a **`color`** (a
   frontend color-picker value), and **`size`**; (b) **widget-specific settings** declared by the
   widget's `configSchema` — e.g. a "user count" widget offers a **`role`** option
   (`ADMIN`|`CUSTOMER`|`all`) so the same widget counts what the admin chose. `title`/`color` are
   validated generically; the rest against the widget's schema; both live in the layout row's config.
2. **Widgets are self-registering + capability-gated (permission is enforced in THREE places).**
   The extensibility mechanism mirrors the M10 notification **events** registry: adding a widget
   (now or for a future feature) is a co-located `*.widgets.ts` + a resolver, nothing else. Each
   widget declares its `capability` and it is enforced (a) in the **catalog** (a forbidden widget is
   never even listed), (b) in **compose** (its data is never resolved/returned), and (c) on **save**
   (adding a forbidden widget → 403). Owner's rule, verbatim: an admin without shop/orders access
   (`orders:manage`) must not see or fetch the sales widget at all — same for every feature's widget.
3. **Backend serves typed data, not HTML** — a widget `resolve()` returns a typed payload
   (`{ value, delta, series[], items[], status, … }` by `kind`); the frontend renders the card/
   chart. Keeps resolvers pure and unit-testable.
4. **v1 covers all four owner-ticked categories** (Users & Security · Sales & Orders · Leads &
   Forms · Content & System-health); **every other feature is an addable widget** enumerated in
   the catalog below at lower priority (add incrementally — that's the whole point of the registry).
5. **Per-widget caching + a two-mode refresh (owner, 2026-08-12).** Some widgets are expensive
   (e.g. a month of signups grouped per day), so a resolved widget is **cached server-side (Redis)**.
   **Each widget declares its own cache TTL** (`cacheTtlSeconds`) with a **global default** when it
   doesn't. The frontend's refresh button drives two modes: **`soft`** (default) serves the cached
   value if fresh; **`hard`/real-time** bypasses the cache, re-queries the DB, and repopulates it.
   Every returned widget carries `cachedAt` + `stale` so the panel can show "updated N min ago".
   Cache key = `widgetKey + config + range` (+ the admin id for self-scoped widgets like
   `security.my_account`); a config/range change is a natural miss.
6. _(Defaults kept, not objected):_ request/response (frontend polls `GET /admin/dashboard` or a
   single-widget endpoint; a soft refresh is cheap) — real-time SSE push is IDEA-19.4; "last login +
   IP" is read from the existing session/refresh-token rows (M20 deepens it with a login-attempt log).

## Widget catalog (v1 must-haves marked ✅; others addable later ▹)

- ✅ **Users & Security** — `users.signups` (stat+trend), `users.totals` (active/total/admins),
  `users.recent_signups` (list), `security.recent_logins` (list: IP + device + time, from
  sessions), `security.my_account` (my last login/IP/active sessions).
- ✅ **Sales & Orders** — `sales.revenue` (stat+delta), `orders.by_status` (gauge/stat),
  `sales.timeseries` (chart), `orders.recent` (list).
- ✅ **Leads & Forms** — `leads.unread` (stat), `forms.submissions_timeseries` (chart),
  `leads.recent` (list: status + IP).
- ✅ **Content & System** — `content.by_status` (draft/published/scheduled), `content.recent_published`
  (list), `system.readiness` (status: DB/Redis), `system.notification_failures` (stat),
  `activity.audit_feed` (feed: recent admin actions).
- ▹ **Media/Storage** — asset count + storage used, recent uploads. · **Coupons** — active
  coupons, redemptions trend. · **Newsletter** — subscribers + confirm rate, growth chart. ·
  **Taxonomy** — terms per vocabulary, orphan terms. · **Shipping** — zones/methods count. ·
  **Specs** — spec-form usage. · **Search (M17)** — top / zero-result queries (needs IDEA-17.5
  logging). · **Downloads (M18)** — gated-download leads + top files. · **Reservations/stock**
  — held vs available. · **Personal** — "my tasks" / my recent audit actions / quick-links.

## Widget data kinds (the `kind` field → frontend render hint)

`stat` ({ value, unit?, delta?, deltaLabel?, spark?[] }) · `timeseries`
({ series: [{ t, v }], groupBy }) · `list` ({ items: [{...}] }) · `table`
({ columns[], rows[] }) · `gauge` ({ value, max, segments? }) · `status`
({ state: ok|warn|down, checks: [{ name, state, detail? }] }) · `feed`
({ events: [{ at, actor, action, target }] }).

---

### T19.1 — Widget registry + contract + types + self-registration `effort:M` · deps: M18

**Goal / why:** the extensibility spine — a typed widget definition + a self-registering
registry so every later widget (and every future feature's widget) is a drop-in.
**Personas:** 🏛️ Architect · 🌐 API · 🔒 Security
**Current state:** the notification events registry (`src/services/notifications/events/*`) is
the proven self-registration pattern (a `define*` factory, a `registry.ts` Map keyed by string,
an `index.ts` that imports every `*.events.ts` so importing the registry loads them all, a
`registry.test.ts` asserting uniqueness). Nothing analogous for the dashboard.
**Target state:**

- `src/services/dashboard/widgets/define.ts` — `defineDashboardWidget(def): DashboardWidgetDefinition`
  with fields: `key` (unique, `feature.name`), `title` (default label), `description?`, `icon`,
  `category` (`users|security|sales|leads|content|system|…`), `capability?: Capability` (null = any
  admin), `kind` (the render hint), `sizes: WidgetSize[]` + implicit default = first, `configurable:
boolean`, `configSchema?` (JSON-schema for the widget-**specific** settings — e.g. `{ role: enum }`)
  - `defaultConfig?`, **`cacheTtlSeconds?`** (this widget's cache lifetime; falls back to
    `DEFAULT_WIDGET_CACHE_TTL`), and `resolve(ctx: WidgetResolveContext): Promise<WidgetData>`.
- **Standard per-admin overrides** apply to _every_ widget regardless of `configSchema`: `title`
  (rename) + `color` (a picker value) + `size`. The layout stores them; the resolver ignores
  `title`/`color` (pure presentation, echoed back in the response for the frontend).
- `WidgetResolveContext` = `{ config, range, admin: { id, adminRole }, now }` (`config` = the merged
  widget-specific settings; `title`/`color` are NOT passed — they don't change data).
- `registry.ts` — a Map; `registerWidget`/`getWidget`/`allWidgets`/`widgetsForAdmin(capabilities)`;
  throws on a duplicate key at registration.
- `index.ts` — imports every `*.widgets.ts` (empty in T19.1; batches land in 19.3/19.5/19.6).
- `types.ts` — `WidgetData` union by `kind`, `WidgetSize`, `DashboardWidgetDefinition`,
  `WidgetCatalogItem` (the metadata-only DTO for the catalog).
- `registry.test.ts` — asserts unique keys + every `capability` is a real `Capability`.

**Affected files (likely):** `src/services/dashboard/widgets/{define,registry,index,types}.ts` (new),
`src/services/dashboard/widgets/registry.test.ts` (new).

**Sub-tasks:**

- [ ] `define.ts` factory + `types.ts` (definition, resolve context, `WidgetData` kinds).
- [ ] `registry.ts` (register/get/all/for-admin, duplicate-key guard).
- [ ] `index.ts` aggregation import; registry unit test.

**Acceptance Criteria (AC):**

1. `defineDashboardWidget` returns a frozen, typed definition; a missing required field is a type error.
2. Registering two widgets with the same `key` throws at load (fail-fast).
3. `widgetsForAdmin(caps)` returns only widgets whose `capability` is null or in `caps`
   (SUPER_ADMIN/null role → all).
4. Every registered widget's `capability` (when set) is a member of `CAPABILITIES`.
5. `sizes` is non-empty; the default size is `sizes[0]`; `configurable:false` forbids a `configSchema`.
6. A widget's effective cache TTL is `cacheTtlSeconds ?? DEFAULT_WIDGET_CACHE_TTL` (a resolved
   constant); the getter is unit-tested for both a declaring and a defaulting widget.
7. 🔒 The catalog DTO exposes only metadata (never a resolver or raw query) and is capability-filtered.

**Definition of Done (DoD):**

- [ ] all ACs verified (registry unit tests: uniqueness, capability filter, capability validity)
- [ ] mirrors the events-registry handwriting; typed; no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** pure unit tests — register a couple of stub widgets, assert filtering + duplicate
guard + capability validity. **Risks / edge cases:** import-cycle (keep resolvers importing repos,
not the registry); a widget referencing a capability that gets renamed (the validity test catches it).

---

### T19.2 — `DashboardWidget` model + repo + per-admin layout service + defaults `effort:M` · deps: T19.1

**Goal / why:** persist each admin's own arrangement and validate saves against the registry.
**Personas:** 🗄️ Data · 🏛️ Architect · 🔒 Security
**Current state:** no per-admin UI state is stored anywhere.
**Target state:**

- `DashboardWidget` model (migration `add_dashboard_widgets`): `id`, `adminId` (FK User, Cascade),
  `widgetKey`, `sortOrder`, `size` (string constrained to the widget's sizes), **`title String?`**
  (rename override), **`color String?`** (picker value), `config Json?` (widget-specific settings),
  timestamps; `@@unique([adminId, widgetKey])`, `@@index([adminId, sortOrder])`. (Or fold `title`/
  `color` into a `meta` JSON à la Quark — decide at build; the two explicit columns keep validation
  simple.)
- `src/repositories/dashboard-widget.repository.ts` — list by admin (ordered), replace-all (a save
  is a transactional replace of the admin's rows).
- `src/services/dashboard/layout.service.ts` — `getLayout(adminId)`, `saveLayout(admin, items)`:
  validates each item's `widgetKey` exists, the admin **holds the widget's capability**, `size` ∈
  the widget's `sizes`, **`title` length-bounded**, **`color` a safe token** (hex/enum, not arbitrary
  markup), and `config` validates against the widget's `configSchema` (merged over `defaultConfig`);
  rejects a forbidden/unknown widget (403/400).
- `defaultLayoutFor(adminRole)` — a sensible starter set (the widgets the role can see), used to
  seed a first-time admin and by the T19.7 seed.

**Affected files (likely):** `prisma/schema.prisma` (+ migration `add_dashboard_widgets`),
`src/repositories/dashboard-widget.repository.ts` (new), `src/services/dashboard/layout.service.ts`
(new), `test/helpers/db.ts` (truncate — rides `users`).

**Sub-tasks:**

- [ ] Model + migration (no drift) + repo (list, transactional replace-all).
- [ ] Layout service: validate keys/capability/size/config on save; merge defaults on read.
- [ ] `defaultLayoutFor(role)` helper.

**Acceptance Criteria (AC):**

1. Saving a layout of valid widgets persists them ordered; re-reading returns them in `sortOrder`.
2. Saving replaces the admin's prior layout atomically (removed widgets disappear; no orphan rows).
3. A save with an **unknown** `widgetKey` → 400; with a widget the admin **lacks the capability** for
   → 403; with a `size` not in the widget's `sizes`, or a `config` failing `configSchema` → 400.
4. Two admins keep independent layouts (no cross-admin leakage; unique per `(adminId, widgetKey)`).
5. `defaultLayoutFor(role)` returns only widgets the role can see.
6. 🔒 A layout is always scoped to the acting admin's id (never a client-supplied adminId).

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: save/replace/read; validation negatives; per-admin isolation)
- [ ] migration applies + no drift; transactional replace; typed; no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** integration against the DB — save a layout, re-read ordered, replace, and the
three validation negatives. **Risks / edge cases:** a widget removed from the registry but still in
an admin's saved layout (read-time filter it out gracefully); config drift when a widget's schema changes.

---

### T19.3 — Users & Security widgets (signups, totals, recent logins IP/device) `effort:M` · deps: T19.1

**Goal / why:** the first real widget batch + prove the resolver pattern, including the owner's
"last login + IP" data.
**Personas:** 🌐 API · 🔒 Security · 📊 Product
**Current state:** User carries `createdAt`/`lastLoginAt`/`status`/`role`/`adminRole`; sessions/
refresh-tokens carry `ipAddress`+`userAgent`+timestamps; no aggregate reads.
**Target state:** `src/services/dashboard/widgets/users.widgets.ts` registering:

- `users.signups` (`stat`+`timeseries`): new customers in `range` (default 30d) + a per-day series +
  a delta vs the previous period. Capability `users:manage`.
- `users.count` (`stat`): a single count with a **`role` config option** (`ADMIN`|`CUSTOMER`|`all`,
  default `all`) — the owner's worked example that the same widget counts what the admin picked; the
  admin can also rename it + set a color (standard overrides). Short-ish `cacheTtlSeconds`. `users:manage`.
- `users.totals` (`stat`): total / active / admins at a glance. `users:manage`.
- `users.recent_signups` (`list`): the last N signups (name/email/created). `users:manage`.
- `security.recent_logins` (`list`): the most recent logins across accounts — **IP + device
  (user-agent) + time** — from the session/refresh-token rows. `users:manage`.
- `security.my_account` (`stat`/`list`): the **acting admin's** own last login, IP, and active
  sessions. No capability (any admin sees their own).
- Resolvers live in a `users`/`security` dashboard read repo (`dashboard-users.repository.ts`) with
  bounded aggregate queries (COUNT grouped by day, LIMIT lists).

**Affected files (likely):** `src/services/dashboard/widgets/users.widgets.ts` (new),
`src/repositories/dashboard/dashboard-users.repository.ts` (new; or raw grouped SQL like the M17
FTS reads), wired into `widgets/index.ts`.

**Sub-tasks:**

- [ ] Signup stat + per-day series + previous-period delta (bounded date query).
- [ ] Totals + recent signups list.
- [ ] Recent logins list (IP + device) from sessions; my-account widget (self-scoped).

**Acceptance Criteria (AC):**

1. `users.signups` over a seeded set returns the correct count for `range`, a per-day series, and a
   delta vs the prior equal period.
2. `users.recent_signups` returns the newest-first N with no soft-deleted users.
3. `security.recent_logins` returns rows carrying `ipAddress` + `userAgent` + time, newest first,
   capped; `security.my_account` returns **only the acting admin's** sessions.
4. `?range=` (7/30/90) changes the signup window; an out-of-range value clamps to a default.
5. `users.count` with `config.role=ADMIN` counts only admins, `=CUSTOMER` only customers, `=all`
   (default) everyone — the same widget, different result per the admin's saved config; a custom
   `title`/`color` round-trips in the response without affecting the count.
6. 🔒 Every widget except `security.my_account` requires `users:manage`; `my_account` never returns
   another admin's session; no password/hash or token value is ever included.
7. Non-functional: each query is bounded (grouped aggregate / `LIMIT`), index-backed.

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: seed users/sessions across days → assert counts/series/delta/lists)
- [ ] resolvers pure + registered; capability set; no `any`; parameterized SQL
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** seed users with spread `createdAt` + session rows with IPs → call each resolver
directly, assert shapes/counts. **Risks / edge cases:** timezone of the day-bucketing (document UTC);
`lastLoginAt` vs session rows (prefer session rows for IP/device); empty ranges → zeroed series.

---

### T19.4 — Dashboard endpoints (catalog + layout-with-data + save + single refresh) `effort:L` · deps: T19.1, T19.2, T19.3

**Goal / why:** the API the admin panel consumes — the catalog to build the "add widget" picker,
the composed dashboard, the save, and a single-widget refresh for light polling.
**Personas:** 🌐 API · 🔒 Security · ⚙️ DevOps · 🎨 UX
**Current state:** none.
**Target state:**

- `GET /admin/dashboard/widgets` → the **catalog**: `widgetsForAdmin(caps)` mapped to metadata DTOs
  (key/title/desc/icon/category/kind/sizes/configurable/configSchema).
- `GET /admin/dashboard?range=&refresh=soft|hard` → the acting admin's **layout** (or the role
  default if none saved), each item resolved to `{ key, size, title, color, config, kind, icon,
data, cachedAt, stale }`. Resolution is **batched** (`Promise.allSettled`) with a per-widget
  try/catch + soft timeout → a failed widget returns `{ error: true }` in place, never a 500.
  `private, no-store` + ETag.
- **Per-widget server-side cache (Redis).** Each widget's resolved data is cached under
  `dash:v1:<widgetKey>:<hash(config)>:<range>[:<adminId> for self-scoped]` with the widget's TTL
  (`cacheTtlSeconds ?? DEFAULT_WIDGET_CACHE_TTL`). **`refresh=soft`** (default) serves a fresh cache
  hit and only re-resolves on a miss; **`refresh=hard`** (real-time) bypasses the cache, re-queries,
  and repopulates. Every widget response carries `cachedAt` + `stale`. Reuse the existing Redis cache
  helper pattern (`taxonomy-cache`/`menu-cache`/`spec-cache`); a null Redis (tests) degrades to no-cache.
- `PUT /admin/dashboard/layout` → `saveLayout` (T19.2); returns the saved layout (metadata, no data).
  A changed `config`/`size` naturally re-keys the cache; `title`/`color` don't touch the data cache.
- `GET /admin/dashboard/widgets/:key?config=…&range=&refresh=soft|hard` → resolve **one** widget (the
  card's refresh button — soft reads cache, hard hits the DB); 404 unknown, 403 lacking capability.
- New `src/controllers/admin-dashboard.controller.ts`, `src/routes/admin/dashboard.routes.ts`
  registered in `src/routes/admin/index.ts` under `/dashboard`; a light capability posture — the
  endpoints require an authenticated admin (any adminRole); per-widget capability is enforced in the
  resolver/catalog filter (so a SUPPORT admin simply sees fewer widgets). Swagger tag `admin-dashboard`.

**Affected files (likely):** `src/controllers/admin-dashboard.controller.ts` (new),
`src/routes/admin/dashboard.routes.ts` (new) + `routes/admin/index.ts`, `src/models/dashboard.schemas.ts`
(new), `src/services/dashboard/dashboard.service.ts` (new — compose layout + batched resolve),
`src/plugins/swagger.plugin.ts` (tag).

**Sub-tasks:**

- [ ] Per-widget Redis cache wrapper (key by widgetKey+config+range[+adminId]; TTL = widget's or default).
- [ ] Catalog endpoint (capability-filtered metadata).
- [ ] Composed dashboard endpoint (batched, fail-soft, range, `refresh=soft|hard`, `cachedAt`/`stale`) + ETag/private.
- [ ] Save-layout endpoint (validation via T19.2).
- [ ] Single-widget refresh endpoint (soft/hard); register routes + swagger tag.

**Acceptance Criteria (AC):**

1. `GET …/widgets` for a SUPER_ADMIN lists all registered widgets; for an EDITOR/SUPPORT lists only
   those matching their capabilities (fewer).
2. `GET /admin/dashboard` returns the saved layout (or the role default) with each widget's resolved
   `data`; a widget whose resolver throws appears as `{ error: true }` and the others still return 200.
3. `PUT …/layout` persists and is reflected on the next `GET`; an invalid save is rejected (per T19.2).
4. `GET …/widgets/:key` resolves one widget; unknown → 404; lacking capability → 403.
5. **Cache + refresh:** a `refresh=soft` (default) request serves a fresh cache hit without
   re-querying; `refresh=hard` bypasses + re-queries + repopulates the cache. Each widget response
   carries `cachedAt` + `stale`. A widget respects its own `cacheTtlSeconds` (a short-TTL widget
   re-resolves sooner than a long-TTL one). A changed `config`/`range` is a cache miss (new key);
   `title`/`color` changes don't invalidate the data cache. With Redis absent (tests) it degrades to
   always-resolve (no crash).
6. 🔒 All four are **admin cookie-secured**; a customer/guest → 401/403; responses are `private` and
   never shared-cached; a widget's data never appears for an admin lacking its capability (catalog +
   compose both filter); a self-scoped widget's cache key includes the admin id (no cross-admin bleed).
7. Non-functional: the composed dashboard resolves widgets in parallel and is bounded by the layout
   size; ETag enables a 304 on an unchanged dashboard.

**Definition of Done (DoD):**

- [ ] all ACs verified (e2e: catalog per role, compose with a deliberately-failing widget, save→get,
      single refresh, auth posture)
- [ ] typed DTOs; batched + fail-soft; ETag/private; no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** the milestone's integration anchor — seed an admin + a couple widgets (one that
throws) → assert fail-soft + capability filtering + save round-trip. **Risks / edge cases:** a slow
resolver (add a soft per-widget timeout); ETag stability across resolver data changes (hash the
composed payload); default-layout when nothing is saved.

---

### T19.5 — Sales/Orders + Leads/Forms widgets `effort:M` · deps: T19.1

**Goal / why:** the commercial + lead-gen KPIs — the numbers an operator checks first.
**Personas:** 🌐 API · 📊 Product · 🔒 Security
**Current state:** orders (status/totals/paidAt), submissions (status/isRead/ipAddress) are queryable
but unaggregated.
**Target state:** `sales.widgets.ts` + `leads.widgets.ts` registering:

- `sales.revenue` (`stat`+delta): paid revenue in `range` vs the prior period (VAT-inclusive money
  per the commerce rules). `orders:manage`.
- `orders.by_status` (`gauge`/`stat`): counts per order status. `orders:manage`.
- `sales.timeseries` (`timeseries`): revenue/orders per day. `orders:manage`.
- `orders.recent` (`list`): the last N orders (number/status/total/customer). `orders:manage`.
- `leads.unread` (`stat`): unread `FormSubmission`s (+ NEW-status count). `submissions:manage`.
- `forms.submissions_timeseries` (`timeseries`): submissions per day. `submissions:manage`.
- `leads.recent` (`list`): the last N submissions (form/status/IP/created). `submissions:manage`.
- Bounded aggregate queries in a `dashboard-commerce.repository.ts` / reuse existing order/submission repos.

**Affected files (likely):** `src/services/dashboard/widgets/{sales,leads}.widgets.ts` (new),
`src/repositories/dashboard/dashboard-commerce.repository.ts` (new or reuse), `widgets/index.ts`.

**Acceptance Criteria (AC):**

1. `sales.revenue` sums only **paid** orders in `range` and computes a correct prior-period delta;
   money is integer-cents, VAT-inclusive.
2. `orders.by_status` returns a count per status covering all statuses (zeros included).
3. `leads.unread` counts `isRead=false` (and reports NEW-status) accurately; `leads.recent` includes
   `ipAddress` + status, newest first, capped.
4. Time-series widgets return a per-day series over `range` with zero-filled gaps.
5. 🔒 Order/lead widgets require `orders:manage` / `submissions:manage` respectively; no card number or
   secret ever appears (orders never stored card data anyway).

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: seed orders across statuses/days + submissions → assert sums/series/lists)
- [ ] resolvers registered + capability-gated; parameterized; no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace
      **Test notes:** seed paid/unpaid orders + submissions across days; assert revenue excludes unpaid,
      delta math, zero-filled series. **Risks / edge cases:** money rounding (cents, no floats); status enum
      coverage; large ranges stay bounded (grouped aggregate, not row scans).

---

### T19.6 — Content + System/Ops widgets (readiness, notif failures, audit feed) `effort:M` · deps: T19.1

**Goal / why:** editorial overview + the ops "is everything healthy / what happened" tiles.
**Personas:** 🌐 API · ⚙️ DevOps · 🔒 Security · 📊 Product
**Current state:** entries have `status`/`publishedAt`; the M9 readiness probe checks DB+Redis;
notification deliveries have a status/failure; `AuditLog` records admin actions.
**Target state:** `content.widgets.ts` + `system.widgets.ts` registering:

- `content.by_status` (`stat`/`gauge`): draft / published / scheduled / archived counts. `content:manage`.
- `content.recent_published` (`list`): the last N published entries (title/type/publishedAt). `content:manage`.
- `system.readiness` (`status`): DB + Redis health via the M9 readiness probe. `settings:manage` (ops).
- `system.notification_failures` (`stat`): failed/dead-letter deliveries in `range`. `notifications:manage`.
- `activity.audit_feed` (`feed`): the last N `AuditLog` entries (actor/action/target/at). `audit:read`.

**Affected files (likely):** `src/services/dashboard/widgets/{content,system}.widgets.ts` (new),
`src/repositories/dashboard/dashboard-ops.repository.ts` (new or reuse audit/notification repos +
the readiness service), `widgets/index.ts`.

**Acceptance Criteria (AC):**

1. `content.by_status` returns accurate counts per `EntryStatus` (soft-deleted excluded), including
   a "scheduled" count (entries with a future `scheduledPublishAt`).
2. `content.recent_published` lists newest-published-first, published-only, capped.
3. `system.readiness` reports `ok|down` per check (DB, Redis), reusing the M9 probe (no duplicate logic).
4. `system.notification_failures` counts failed/dead-letter deliveries in `range`.
5. `activity.audit_feed` returns the last N audit entries newest-first with actor/action/target.
6. 🔒 Each widget requires its stated capability; the audit feed exposes only the non-sensitive
   `AuditLog` fields (ids/flags), never secret metadata.

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: seed entries/audit/notifications → assert counts/feed/status)
- [ ] readiness reuses the M9 probe; registered + capability-gated; no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace
      **Test notes:** seed entries across statuses + audit rows + a failed delivery; assert each resolver.
      **Risks / edge cases:** readiness must stay cheap (the probe already is); the audit feed is capped;
      "scheduled" derived from `scheduledPublishAt` (M16), not a status.

---

### T19.7 — Default-layout seed + OpenAPI + full e2e + green gate + docs close-out `effort:M` · deps: all

**Goal / why:** ship a sensible first-run dashboard, document the contract, prove it end-to-end.
**Personas:** 🌐 API · 🧪 QA · ⚙️ DevOps · 📊 Product
**Current state:** the M13–M18 close-out pattern (`docs.test.ts`, swagger tags, e2e, README, MCP).
**Target state:** an idempotent **default-layout** seed (a starter dashboard for the seeded admin,
via `defaultLayoutFor`); OpenAPI `admin-dashboard` tag + the four paths (catalog, dashboard, layout,
single) documented + secured; `docs.test.ts` asserts them + the cookie-secured posture; a **full HTTP
e2e** (`admin-dashboard-e2e.test.ts`): seed data across features → the catalog is capability-filtered
per role → the composed dashboard returns each widget's data → a save reorders/reconfigures and the
next GET reflects it → a deliberately-failing widget degrades soft → a lower-privilege admin can't add
or see a forbidden widget. README dashboard section; MCP + memory updated; full green gate.

**Affected files (likely):** `prisma/seed/dashboard.ts` (new) + `prisma/seed.ts`,
`src/plugins/swagger.plugin.ts`, `test/integration/docs.test.ts`,
`test/integration/admin-dashboard-e2e.test.ts` (new), `README.md`, this doc.

**Sub-tasks:**

- [ ] Default-layout seed (idempotent) for the seeded admin.
- [ ] OpenAPI tag + paths + `docs.test` assertions (paths + admin-secured).
- [ ] Full e2e: catalog-per-role + compose-with-data + save→get + fail-soft + capability enforcement.
- [ ] README dashboard/widget surface; MCP + memory; full green gate.

**Acceptance Criteria (AC):**

1. `/docs` documents the `admin-dashboard` tag + all four paths; the docs test asserts them + that they
   are cookie-secured (not public).
2. The e2e deterministically covers: role-filtered catalog, composed data, save round-trip, fail-soft,
   and a forbidden-widget rejection.
3. Re-running the seed is idempotent (the default layout isn't duplicated).
4. Full green gate; docs + MCP + memory updated; no AI trace.

**Definition of Done (DoD):**

- [ ] green gate (lint + typecheck + build + `npm test` + format); e2e builds fixtures once (rate-limit safe)
- [ ] docs/MCP/memory updated; README surface added
- [ ] no AI trace; then push + MR (owner authorizes)
      **Test notes:** the e2e is the anchor — the registry + per-admin layout + capability + fail-soft all in
      one flow. **Risks / edge cases:** seed order (needs an admin to attach a layout to); e2e request count
      vs the limiter (seed once in `beforeAll`).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-19.1: Widget config UI schema hints** — richer `configSchema` metadata (widget/enum/labels) so
  the panel auto-renders a settings form (the Quark `settingsForm` equivalent). · S–M.
- **IDEA-19.2: Comparison / period-over-period everywhere** — a standard `delta` + sparkline on every
  `stat` widget (▲12% vs last period), with a selectable comparison window. · S.
- **IDEA-19.3: Drill-down links** — each widget carries a `href` into the underlying admin list
  (filtered), so a card is a jumping-off point; ties to M21 admin-nav + saved views. · S.
- **IDEA-19.4: Real-time widgets (SSE)** — a push channel so live tiles (readiness, unread leads,
  revenue) update without polling. · M.
- **IDEA-19.5: Threshold alerts** — a per-widget rule ("unread leads > 20 → turn red / notify ops")
  wired to `notify()`. · M.
- **IDEA-19.6: Scheduled dashboard digest** — a daily/weekly email summarizing the admin's dashboard
  (reuse `notify()` + a repeatable worker). · M.
- **IDEA-19.7: Pin-to-dashboard** — from any admin list, pin a saved filter/view as a widget (a "saved
  query" widget kind); pairs with M21 saved views. · M.
- **IDEA-19.8: Widget data export** — per-widget CSV/JSON export + a drill-down to the underlying
  admin list. (Server-side per-widget Redis caching + soft/hard refresh is now **core**, in T19.4.) · S.
- **IDEA-19.9: Geo/heatmap widgets** — signups/orders by country from IP (light GeoIP), a map/heatmap
  render kind. · M.
- **IDEA-19.10: More feature widgets** — media/storage, coupons, newsletter, taxonomy, shipping, specs,
  search analytics (needs IDEA-17.5), gated-download leads (M18), reservations/stock — each a drop-in
  `*.widgets.ts` (the registry makes these near-free). · incremental.

## Risks & open questions

> **Items 1–4 are RESOLVED — see "✅ Locked decisions".**

1. **Dashboard model** — ✅ LOCKED: per-admin customizable (Quark `PanelUserWidget` model).
2. **Extensibility** — ✅ LOCKED: self-registering registry mirroring the notification-events pattern;
   capability-gated widgets.
3. **Data vs render** — ✅ LOCKED: backend serves typed data; the frontend renders.
4. **v1 scope** — ✅ LOCKED: all four ticked categories; other features addable later (catalog above).
5. **"Last login + IP" source** — proposed: the existing **session/refresh-token** rows (they carry
   `ipAddress`+`userAgent`+time); M20's dedicated login-attempt log will deepen it. Confirm this is
   enough for v1 (vs waiting for M20).
6. **Capability posture of the endpoints** — proposed: any authenticated admin may open the dashboard;
   per-widget capability filters what they see/add (a SUPPORT admin gets a leaner board). Acceptable, or
   gate the whole dashboard behind a dedicated `dashboard:view` capability?
7. **Config validation** — proposed: validate a widget's saved `config` against its `configSchema`
   (Ajv, as the route schemas already use). OK to reuse the Fastify/Ajv validator standalone?
8. **Caching** — proposed: `private` + ETag per admin+range (open aggregates change often; no shared
   cache). A short Redis cache for heavy aggregates is IDEA-19.8. Confirm.
9. **Timezone** — proposed: day-bucketing in **UTC** (document it); a per-instance TZ setting is later.
10. **Migration/back-compat** — additive (`DashboardWidget` table only); no change to existing admin
    endpoints; a new admin with no saved layout falls back to the role default.
