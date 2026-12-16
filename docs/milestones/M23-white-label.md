# Milestone M23 — White-label feature toggles & instance provisioning (task breakdown)

> STATUS: ✅ DONE — all 7 tasks (T23.1–T23.7) built + committed + green on branch `feat/white-label`. Phase B (Platform). Follows **M22 — Case engine** (merged, MR !36). Owner decisions D1 (FeatureFlag model), full secret provisioning, and Q7 (block 2FA disable) locked.

## Recap — goal (from → to), effort, deps

**Goal.** Turn the one shared, generic codebase into a **white-label platform** where each client
instance (the second client, the first client, …) **enables/disables features and brands itself entirely from the admin
panel — no core forking, no code change, no redeploy.** A self-registering **feature registry** + a
panel-editable **flag store** gates the whole surface (routes, nav, search, bulk, widgets,
notifications); a single public **`/config`** call gives the frontend the enabled features + branding
theme; and **per-instance secrets auto-provision** on first run so a fresh instance never shares a key.

**Why now.** This is the owner's north-star (memory `[[user-vision-quark-grievances]]`): "a clean core
the author is never afraid to touch; features enabled/disabled **from the admin panel**, not CLI; a
sanctioned extension mechanism **without forking the core**." M22 already proved the pattern at the
content-type level (`config.case` toggle); M23 lifts it to a **platform-wide module toggle**. It also
closes the long-deferred **white-label secret bootstrap** (`[[white-label-secret-provisioning]]`).

**From.** Features are always-on: every route group in `routes/index.ts` + `routes/admin/index.ts` is
registered unconditionally; the M21 registries (nav/search/bulk/widgets) gate only by **capability**,
never by whether the feature is even active on this instance. Branding is a handful of `general` /
`branding` settings (`site_title`, `logo`). The 3 env secrets (`JWT_SECRET`, `COOKIE_SECRET`,
`ENCRYPTION_KEY`) are hand-set in `.env`; only M16's two DB-stored secrets auto-generate (seed).

**To.** A `FeatureDefinition` registry (mirrors the M10 events / M19 widgets / M21 nav registries) is
the catalog of optional modules. A Settings-backed **flag store** (`features` group, seeded from
registry defaults) is panel-editable under a new `features:manage` capability, with **dependency
integrity** (can't enable a feature whose dependency is off; can't disable one with active dependents).
A `isFeatureEnabled(key)` reader (cached) drives a `requireFeature` route guard and threads
feature-awareness through nav/search/bulk/widgets so a disabled feature **disappears from the entire
surface** and its public routes **404**. A public **`GET /config`** returns enabled features + a
branding **theme** (colors/fonts/favicon/locale/direction + logo + curated public settings) in one
call. Finally, secrets **self-provision**: a generalized `ensureSecret` + a `bootstrap-secrets` step
generate any missing secret on first run, idempotently, never overwriting.

**Effort.** 7 tasks (M/M/M/L/M/M/M). **Deps:** M4 Settings registry + `setting-value` validator +
`getPublicSettings`; M9 RBAC (`capabilities.ts`, `requireCapability`); M10 secret-box
(`encryptSecret`) + notification events registry (the self-registration pattern to mirror) +
`notify()`; M16 DB-stored-secret auto-gen (`prisma/seed/settings.ts` lines ~342–355 — the pattern to
generalize); M21 self-registering registries (`admin-nav`, `admin-search`, `admin-bulk`,
`dashboard/widgets`) + `admin-resources.ts`; M22 `config.case` (the content-type-level precedent).

## Entry criteria

- `main` green at M22 merge (217 files / 1215 tests); branch `feat/white-label` off `main`.
- Reuse verified read-only: `Setting` model (`key`/`group`/`type`/`value`/`isPublic`),
  `settings.service.ts` (`getPublicSettings`, `updateSettingForAdmin`), `setting-value.ts`
  (BOOLEAN handling), `capabilities.ts` (`CAPABILITIES` + `capabilitiesFor` + `requireCapability`),
  `routes/index.ts` + `routes/admin/index.ts` (registration points), the four M21 registries, and the
  M16 seed secret-gen block.

## Locked decisions (owner-confirmed 2026-08-13)

- **D1 — Flag storage = a dedicated `FeatureFlag` model** (owner's call), NOT the Settings table. One
  row per feature key `{ key @id, enabled Boolean, updatedById?, updatedAt }`; the **registry** stays
  the source of truth for _metadata_ (label, description, group, deps, capability, core, default), the
  table holds only _state_ (+ who/when, which gives a built-in change trail and unlocks IDEA-23.4
  cheaply). A migration `add_feature_flags` is required; the seed upserts defaults from the registry.
- **D2 — Dependency integrity = hard block (409)**, not silent cascade: enabling a feature whose
  dependency is off → 409 naming the missing dep; disabling one with active dependents → 409 naming
  them. Explicit and safe (no surprise mass-disable).
- **D3 — Disabled public routes → 404** (hide existence), disabled admin routes → 404 too; the nav /
  search / bulk / widgets simply omit the feature (as if never installed).
- **D4 — New capability `features:manage` → SUPER_ADMIN only.** Toggling modules is higher-stakes than
  editing settings.
- **D5 — Core (non-disable-able) features:** `auth`, `content`, `media`, `users`, `settings`,
  `notifications`, `search`(?) are **always on** (the registry marks them `core: true`; the toggle
  service refuses to disable a core feature). **Optional:** cases, albums, specs, catalog, cart,
  checkout, shipping, coupons, newsletter, forms, two-factor, dashboard-widgets, admin-search,
  saved-views, bulk-actions. (Confirm the exact split — Q6.)
- **D6 — Secret bootstrap in scope (T23.6)** — the deferred `[[white-label-secret-provisioning]]` item
  finds its home here.

## Exit criteria = Milestone DoD (expanded)

- [ ] A SUPER_ADMIN sees the feature catalog (grouped, with descriptions + dependency hints), toggles a
      feature, and the change takes effect with **no redeploy and no migration**.
- [ ] Disabling a feature: its public + admin routes **404**, and it vanishes from nav, admin-search,
      saved-views, bulk actions, and dashboard widgets; re-enabling restores all of it.
- [ ] Dependency integrity holds: enabling with a disabled dep → 409; disabling with active dependents
      → 409; a core feature can never be disabled.
- [ ] `GET /config` returns, in one cached call, the enabled **public** features + a branding **theme**
      (logo, colors, fonts, favicon, locale, direction) + curated public settings.
- [ ] A fresh instance **self-provisions** every secret on first run (idempotent, never overwriting);
      `ENCRYPTION_KEY` rotation is refused (would orphan encrypted data).
- [ ] Full green gate, OpenAPI + `docs.test`, full e2e, README white-label section, MCP + memory,
      **no AI attribution**.

## Task dependency order

```
T23.1 (Feature registry + contract + self-registration)
   └─► T23.2 (Flag store + toggle service + isFeatureEnabled reader + dependency integrity)
          ├─► T23.3 (Admin feature-management API + features:manage capability)
          └─► T23.4 (Feature gating: requireFeature route guard + thread through nav/search/bulk/widgets)
                 └─► T23.5 (Public GET /config bootstrap + branding theme expansion)
   T23.6 (Per-instance secret auto-provisioning) ◄── independent (uses M10/M16), can land anytime
   T23.7 (Seed + OpenAPI + docs-test + full e2e + green gate + close-out) ◄── all
```

## Effort roll-up

| Task  | Title                                                                           | Effort |
| ----- | ------------------------------------------------------------------------------- | ------ |
| T23.1 | Feature registry + contract + self-registration                                 | M      |
| T23.2 | Flag store + toggle service + `isFeatureEnabled` + dependency integrity         | M      |
| T23.3 | Admin feature-management API + `features:manage` capability                     | M      |
| T23.4 | Feature gating: `requireFeature` guard + thread through nav/search/bulk/widgets | L      |
| T23.5 | Public `GET /config` bootstrap + branding theme expansion                       | M      |
| T23.6 | Per-instance secret auto-provisioning (bootstrap + generalized `ensureSecret`)  | M      |
| T23.7 | Seed + OpenAPI + docs-test + full e2e + green gate + close-out                  | M      |

---

### T23.1 — Feature registry + contract + self-registration `effort:M` · deps: none

**Goal / why:** The single, type-safe catalog of every optional module — the source of truth the whole
milestone keys off. Mirrors the events/widgets/nav registries so "add a feature" is a co-located file

- one import.

**Personas:** 🏗️ Architect · 🧭 Product · 🔒 Security.

**Current state:** No feature concept exists. The closest precedents are
`src/services/notifications/events/{define,registry,index}.ts` and `src/services/dashboard/widgets/*`
(self-registering, load-time-guarded registries).

**Target state:** `src/services/features/{define,registry,types,index}.ts` +
co-located `*.features.ts` batches. A `FeatureDefinition`:

```
{
  key: string;                 // stable snake_case, e.g. "cases", "albums", "two_factor"
  label: string; description: string; group: string;   // panel grouping (commerce/content/security/…)
  core?: boolean;              // true = always on, cannot be disabled (D5)
  defaultEnabled: boolean;     // seed default when the flag is unset
  dependsOn?: string[];        // other feature keys required for this to function (D2)
  capability?: Capability | null;  // the admin capability the feature's screens use (for nav coherence)
  public?: boolean;            // whether it surfaces in the public GET /config feature list
  tags?: string[];
}
```

`defineFeature(def)` validates + freezes at load; `buildRegistry` enforces **unique keys**,
**deps reference known features**, and **no dependency cycles** (topological check). A `resolveOrder`
helper exposes the dependency DAG for T23.2's integrity checks.

**Affected files (likely):** `src/services/features/define.ts`, `registry.ts`, `types.ts`, `index.ts`,
`*.features.ts` (commerce/content/engagement/security/platform batches).

**Sub-tasks:**

- [ ] `FeatureDefinition` type + `defineFeature` factory (fail-fast validation).
- [ ] Registry builder with unique-key + known-deps + **cycle-detection** guards.
- [ ] The v1 feature catalog (one `*.features.ts` per group), each mapped to its real route
      group / capability.
- [ ] `resolveOrder` / `dependentsOf` / `dependenciesOf` pure helpers.

**Acceptance Criteria:**

1. `defineFeature` freezes the def; a non-snake_case key, an unknown `capability`, or an empty
   label/description throws at module load.
2. Building the registry with a duplicate key throws; with a `dependsOn` pointing at an unknown feature
   throws; with a dependency **cycle** (A→B→A) throws — all at load.
3. Every optional route group in `routes/index.ts` + `routes/admin/index.ts` has a matching feature
   entry (a review checklist test asserts coverage of the agreed optional set).
4. `dependentsOf("content")` returns every feature transitively depending on content; pure + covered.
5. Core features are marked `core:true` and carry `defaultEnabled:true`.

**DoD:** registry + guards + catalog + helpers with unit coverage; no drift; no AI trace.

**Test notes:** pure unit tests (registry guards, cycle detection, dependency helpers). No DB.

**Risks:** getting the dependency graph wrong (e.g. checkout depends on cart + shipping) — encode
carefully and test `resolveOrder`.

---

### T23.2 — Flag store + toggle service + `isFeatureEnabled` + dependency integrity `effort:M` · deps: T23.1

**Goal / why:** The runtime state layer — read "is X on?" fast everywhere, and change it safely with
dependency + core-feature guards.

**Personas:** 🏗️ Architect · 🔒 Security · ⚡ Performance.

**Current state:** No feature-state store. Prisma models live in `prisma/schema.prisma`; the migration
flow is hand-authored SQL → `migrate deploy` + `generate` → `migrate status` no-drift (48 migrations).
`setting-value.ts` handles BOOLEAN elsewhere but flags now have their own table (D1).

**Target state (D1 — `FeatureFlag` model + repo):**

```
FeatureFlag { key String @id, enabled Boolean, updatedById String?, updatedAt DateTime @updatedAt }
```

Migration `add_feature_flags`; `src/repositories/feature-flag.repository.ts` (findAll / upsert). Then a
`feature-flags.service.ts`:

- `isFeatureEnabled(key): Promise<boolean>` — reads the row, falling back to the **registry default**
  when the row is absent; **cached** (Redis, short TTL, busted on any toggle; null-Redis in tests →
  read-through). A `core` feature always resolves `true` regardless of the stored value.
- `getFeatureStates(): Promise<Record<key, boolean>>` — the whole map (registry defaults ← rows), one
  query, cached.
- `setFeature(key, enabled, actor)` — the write path enforcing integrity (D2/D5/Q7): **refuse to disable
  a `core` feature (409)**; refuse to **enable** when any `dependsOn` is disabled (409, lists them);
  refuse to **disable** when an enabled feature depends on it (409, lists dependents); **refuse to
  disable `two_factor` while any admin role's M20 2FA policy = `required` (409)** so admins can't be
  stranded; on success upsert the row (`updatedById`), **bust the cache**, `recordAudit`, and fire
  `admin.feature_toggled`.
- `assertFeatureEnabled(key)` throwing `NotFoundError` (→ the 404 posture, D3) — the guard primitive.

**Affected files (likely):** `prisma/schema.prisma` + migration `add_feature_flags`,
`src/repositories/feature-flag.repository.ts`, `src/services/features/feature-flags.service.ts`, a small
`src/lib/cache/feature-flags-cache.ts` (mirrors `nav-badge-cache.ts`), reuse M20
`security-settings`/`two_factor_policy` reader for the Q7 guard.

**Sub-tasks:**

- [ ] `FeatureFlag` model + migration + repo (findAll / upsert), no drift.
- [ ] `isFeatureEnabled` / `getFeatureStates` with Redis cache + registry-default fallback.
- [ ] `setFeature` with dependency + core guards, audit, cache-bust, ops notify.
- [ ] `assertFeatureEnabled` (404) primitive for the route guard.
- [ ] **Q7 guard (confirmed):** disabling `two_factor` while any admin role policy = `required` → 409.

**Acceptance Criteria:**

1. An unset flag resolves to the registry `defaultEnabled`; a stored `false` disables an optional
   feature; a stored `false` on a **core** feature is ignored (still `true`).
2. Enabling `checkout` while `cart` is off → 409 listing `cart`; after enabling `cart`, it succeeds.
3. Disabling `content` (a dependency of `cases`, `specs`, …) while those are on → 409 listing
   dependents; disabling a leaf feature succeeds.
4. Disabling a `core` feature → 409 always.
5. A toggle writes an audit row + fires `admin.feature_toggled` once, and **busts the cache** so the
   next `isFeatureEnabled` reflects it immediately.
6. Cache is fail-safe: a Redis outage falls back to a live DB read (never throws), and tests with null
   Redis still resolve correctly.

**DoD:** reader + writer + integrity + cache covered (unit + integration); audit + notify verified; no
AI trace.

**Test notes:** integration for the toggle matrix (enable/disable with deps, core refusal, cache bust);
unit for the default-fallback logic.

**Risks:** cache staleness across instances → bust on write + short TTL; a wrong dependency edge
blocking a legitimate toggle.

---

### T23.3 — Admin feature-management API + `features:manage` capability `effort:M` · deps: T23.2

**Goal / why:** The panel screen's backend — list the catalog with current state, toggle one, bulk-set
many — behind a dedicated high-privilege capability.

**Personas:** 🧭 Product · 🔒 Security · 🎨 Frontend-contract · 🔔 Notifications.

**Current state:** `CAPABILITIES` in `capabilities.ts` has 16 entries; admin route groups register under
`requireCapability(...)` in `routes/admin/index.ts`.

**Target state:** a new `features:manage` capability (SUPER_ADMIN only — D4). Routes under
`/admin/features` (guarded):

- `GET /admin/features` — the catalog grouped, each item `{key,label,description,group,core,enabled,
dependsOn,dependents,capability}` (merges registry metadata + live state).
- `PATCH /admin/features/:key` — `{enabled}` → `setFeature` (409 on integrity violation, 404 on unknown
  key, 400 on disabling a core feature? — core → 409 per D5).
- `PUT /admin/features` — bulk set `{ [key]: boolean }` applied in **dependency order** with
  per-key partial-success (mirrors the M21 bulk posture) so one bad key doesn't abort the batch.

**Affected files (likely):** `src/services/authz/capabilities.ts` (+`features:manage`),
`src/controllers/admin-feature.controller.ts`, `src/routes/admin/features.routes.ts`,
`src/routes/admin/index.ts` (register), `src/models/feature.schemas.ts`, a new
`admin.feature_toggled` event in `notifications/events/ops.events.ts`, swagger tag `admin-features`.

**Sub-tasks:**

- [ ] `features:manage` capability (SUPER_ADMIN); RBAC matrix test.
- [ ] Catalog read (registry × live state, grouped, with dependents computed).
- [ ] Single toggle + bulk set (dependency-ordered, partial success).
- [ ] `admin.feature_toggled` ops event (audience admin) → registry count bump.

**Acceptance Criteria:**

1. Only SUPER_ADMIN reaches `/admin/features`; every other role → 403 on all three routes.
2. `GET` returns the full catalog with accurate `enabled` + computed `dependents`; a core feature is
   flagged and shows `enabled:true`.
3. `PATCH :key {enabled:false}` on an optional leaf feature succeeds (200 + audit + notify); on a core
   feature → 409; on an unknown key → 404; on a feature with active dependents → 409 listing them.
4. `PUT` bulk applies in dependency order (enabling a dep before its dependent in the same request
   succeeds), returns per-key results, and never leaves a half-valid graph (each key validated against
   the _resulting_ state).
5. Every mutation writes an audit row and fires exactly one `admin.feature_toggled`.

**DoD:** capability + three endpoints + bulk ordering covered by integration; OpenAPI tag; no AI trace.

**Test notes:** integration (capability gating, single + bulk, integrity errors, notify/audit).

**Risks:** bulk ordering — validate against the _target_ state, not the current, so a valid batch that
flips several interdependent flags at once isn't wrongly rejected.

---

### T23.4 — Feature gating: `requireFeature` guard + thread through the surface `effort:L` · deps: T23.3

**Goal / why:** The payoff — a disabled feature actually **disappears**: its routes 404 and it's absent
from nav, search, saved-views, bulk, and widgets. The single biggest integration task.

**Personas:** 🔒 Security (primary) · 🏗️ Architect · 🧭 Product · ⚡ Performance.

**Current state:** all route groups register unconditionally (`routes/index.ts`,
`routes/admin/index.ts`). The M21 registries filter **only by capability**: `nav.service.ts`
(`filterNavForCapabilities`), `admin-search/registry.ts` (`providersForCapabilities`),
`admin-bulk/registry.ts` (`bulkActionsForAdmin`), `dashboard/widgets/registry.ts` (`widgetsForAdmin`),
and `admin-resources.ts`.

**Target state:** a `requireFeature(key)` Fastify preHandler (throws `NotFoundError` via
`assertFeatureEnabled`) applied to each **optional** route group (public + admin), so a disabled
feature's endpoints 404. Then thread a **feature key** onto the registry items so the surface hides
them when off:

- **Nav:** each `NavItemDefinition` gains an optional `feature?: string`; `nav.service.ts` drops items
  whose feature is disabled (after the capability filter, before badges) — one `getFeatureStates()`
  call per request.
- **Admin-search:** `AdminSearchProviderDefinition` gains `feature?`; `providersForCapabilities`
  (or the service) skips disabled-feature providers.
- **Admin-bulk:** `BulkActionDefinition` gains `feature?`; disabled-feature actions are unlisted +
  refused at run.
- **Widgets:** `DashboardWidgetDefinition` gains `feature?`; catalog + compose skip disabled ones
  (fourth enforcement point alongside the existing capability triple).
- **`admin-resources.ts`:** an optional per-resource feature so saved-views/bulk resources vanish too.

**Affected files (likely):** `src/plugins/require-feature.ts` (or a decorator in `auth.plugin.ts`),
`routes/index.ts` + `routes/admin/index.ts` (wrap optional groups), the four registries' `types.ts` +
`registry.ts` + `nav.service.ts`, `admin-search.service.ts`, `bulk.service.ts`,
`dashboard` compose service, `admin-resources.ts`.

**Sub-tasks:**

- [ ] `requireFeature` preHandler + apply to every optional public + admin route group.
- [ ] Add `feature?` to nav/search/bulk/widget definitions + tag the real items.
- [ ] Filter each registry by `getFeatureStates()` (one batched read, cached).
- [ ] `admin-resources.ts` feature tagging so saved-views + bulk resources gate too.

**Acceptance Criteria:**

1. With `albums` disabled: `GET /content/:t/:s/albums/...` → 404; with it enabled → normal behavior.
2. With `cases` disabled: `/me/cases/*`, `/admin/cases/*`, `/cases/track` all 404; `cases` +
   `case_documents` vanish from nav, admin-search, saved-views, bulk, and dashboard widgets; a
   `cases.set_status` bulk call → 404/400 (unavailable), never executes.
3. Re-enabling a feature restores every surface with no restart.
4. A **core** feature can't be gated off (its `requireFeature` is a no-op / not applied), so core routes
   always answer.
5. Gating is **capability-independent**: even a SUPER_ADMIN sees no nav/search/widget entry for a
   disabled feature (it's "not installed", not "not permitted").
6. Non-functional: the surface endpoints add **≤ one** batched feature-states read per request (cached);
   no N+1.

**DoD:** route-404 + registry-omission covered by integration for at least `cases` and `albums`
end-to-end; core-always-on verified; single batched read verified; no AI trace.

**Test notes:** integration toggling a feature off then asserting 404 + absence across all five
surfaces, then on again. Reuse the nav-badge-cache mock gotcha (mock the feature-flags cache to read
live in tests).

**Risks:** missing a route group (leaves a disabled feature reachable) → the T23.1 coverage checklist
test guards this; forgetting the `config.case` content-type toggle interplay (a type can be case-enabled
while the `cases` **feature** is globally off → the feature gate wins: 404).

---

### T23.5 — Public `GET /config` bootstrap + branding theme expansion `effort:M` · deps: T23.4

**Goal / why:** One call the storefront makes on boot to **theme itself** and know **which features to
render** — the client half of white-labeling.

**Personas:** 🎨 Frontend-contract · 🧭 Product · ⚡ Performance · 🔒 Security.

**Current state:** `GET /settings` returns curated `isPublic` settings grouped (`getPublicSettings`,
resolves IMAGE → `/media` URL). Branding today = `general.site_title` + `branding.logo`.

**Target state:** a public **`GET /config`** returning, in one cached (ETag + short TTL) call:

```
{
  features: string[],            // enabled + `public:true` feature keys (the render allow-list)
  branding: { siteTitle, logo, favicon, primaryColor, secondaryColor, fontFamily,
              defaultLocale, textDirection },   // the theme
  settings: { …curated public settings… }       // reuse getPublicSettings
}
```

Expand the **branding** settings group with the theme tokens (colors as `TEXT` hex-validated,
`favicon` IMAGE, `font_family` SELECT, `default_locale` + `text_direction` SELECT [ltr/rtl]). Never
expose a disabled feature or any non-public setting.

**Affected files (likely):** `src/controllers/config.controller.ts`, `src/routes/config.routes.ts`
(register `/config` in `routes/index.ts`), `src/services/features/feature-flags.service.ts`
(public-feature list), `prisma/seed/settings.ts` (branding tokens), `setting-value.ts` (optional hex
validation), swagger tag `config`.

**Sub-tasks:**

- [ ] `GET /config` composing enabled-public features + branding theme + curated settings, ETag + cache.
- [ ] Branding settings expansion (colors/favicon/font/locale/direction), seeded + validated.
- [ ] Ensure disabled features + private settings never leak into `/config`.

**Acceptance Criteria:**

1. `GET /config` (tokenless) returns `features` = exactly the enabled `public` feature keys; toggling a
   public feature off removes it from the array on the next request.
2. `branding` carries the theme tokens; a logo/favicon resolves to a `/media` URL (never a raw asset
   id); an unset token is `null`.
3. A **private** setting or a **non-public** feature never appears in the payload.
4. The response is cacheable (ETag → 304 on re-request) with a short public TTL; an invalid hex color
   at write time → 400 (validation), never a broken theme.
5. `/config` is unauthenticated and rate-limited like other public reads.

**DoD:** `/config` + branding expansion covered by integration (feature toggle reflected, no leakage,
ETag/304); no AI trace.

**Test notes:** integration (enabled-public list, branding tokens, 304, no private leak).

**Risks:** color validation (accept `#rrggbb`/`#rgb`); caching a stale feature list → key the ETag off a
flag-state hash or bust on toggle.

---

### T23.6 — Per-instance secret auto-provisioning `effort:M` · deps: none (uses M10/M16)

**Goal / why:** A fresh white-label instance must **self-provision every secret** on first run so two
instances never share a key and there's zero manual secret step — the deferred
`[[white-label-secret-provisioning]]` item.

**Personas:** 🔒 Security (primary) · 🏗️ Architect · 📚 Docs (runbook) · 🔔 Notifications.

**Current state:** `prisma/seed/settings.ts` (~L342–355) auto-generates the two DB-stored M16 secrets
(`content_preview_secret`, `revalidate_webhook_secret`) with `randomBytes` + `encryptSecret`, never
overwriting. The 3 env secrets (`JWT_SECRET`, `COOKIE_SECRET`, `ENCRYPTION_KEY`) are hand-set in `.env`
(`src/config/env.schema.ts` requires them).

**Target state:**

- A generalized `ensureDbSecret(key, {label, group})` helper (extract the M16 pattern) so **any**
  DB-stored secret auto-generates idempotently; migrate the M16 block + the M22 `case_tracking_prefix`
  brandable defaults to use it.
- A `scripts/bootstrap-secrets.ts` (runnable + a container-entrypoint hook) that, for the 3 **env**
  secrets, **generates a strong value if absent** and writes it to the target (`.env` / secret store),
  **idempotent** — never regenerating an existing value. **`ENCRYPTION_KEY` rotation is explicitly
  refused** (rotating it orphans all encrypted data) with a loud error.
- Ops signal: on first-run generation, fire `admin.secrets_provisioned` (audience admin) once so an
  operator sees the instance self-provisioned.
- Runbook docs (`DEPLOY-STAGE.md` / README) for the bring-up flow.

**Affected files (likely):** `scripts/bootstrap-secrets.ts`, `src/services/settings/ensure-secret.ts`,
`prisma/seed/settings.ts` (use the helper), `notifications/events/ops.events.ts`
(`admin.secrets_provisioned`), `DEPLOY-STAGE.md` / README, maybe `Dockerfile`/entrypoint doc.

**Sub-tasks:**

- [ ] `ensureDbSecret` helper (idempotent generate-if-absent, secret-box-encrypted) + adopt in seed.
- [ ] `bootstrap-secrets` script for the 3 env secrets (generate-if-absent, refuse ENCRYPTION_KEY
      rotation, strong lengths matching `env.schema.ts`).
- [ ] `admin.secrets_provisioned` ops event on first generation.
- [ ] Runbook / README white-label bring-up section.

**Acceptance Criteria:**

1. `ensureDbSecret` generates + stores an encrypted secret when absent, returns the existing plaintext
   when present, and **never overwrites** an existing value (idempotent across repeated runs).
2. `bootstrap-secrets` on a blank env writes `JWT_SECRET`/`COOKIE_SECRET`/`ENCRYPTION_KEY` meeting the
   `env.schema.ts` strength (≥32 / base64 ≥43); a second run is a no-op (values unchanged).
3. Attempting to rotate/overwrite `ENCRYPTION_KEY` via the script → a loud non-zero error, value
   untouched.
4. First-run generation fires `admin.secrets_provisioned` exactly once; subsequent runs don't.
5. No secret value is ever logged (log-redaction holds); generated values pass strength validation.

**DoD:** helper + script + refusal + notify covered (unit for `ensureDbSecret` + generation strength;
a scripted idempotency test); runbook updated; no AI trace. 🔒 mandatory.

**Test notes:** unit — `ensureDbSecret` idempotency + encryption; strength of generated env secrets;
the ENCRYPTION_KEY-rotation refusal. (Script E2E may be a lightweight harness, not a real `.env` write.)

**Risks:** accidental key rotation is catastrophic → the refusal + "never overwrite" invariants are the
crux; don't print secrets anywhere.

---

### T23.7 — Seed + OpenAPI + docs-test + full e2e + green gate + close-out `effort:M` · deps: T23.1–T23.6

**Goal / why:** Ship it and prove the whole white-label loop end to end.

**Personas:** 🧭 Product · 🔒 Security · 📚 Docs · ✅ QA.

**Target state:** idempotent seed of the `features` flags (from registry defaults) + the branding theme
tokens; swagger tags (`admin-features`, `config`); `docs.test` (feature routes cookie-secured +
`features:manage` posture, `/config` public, 409 integrity posture); one **full e2e**: disable a
feature (`albums` or `cases`) → its routes 404 + gone from nav/search/widgets + absent from `/config`
→ re-enable → everything restored; plus a dependency-integrity e2e (enable checkout without cart → 409);
README "White-label & feature toggles" section; MCP + memory; new notify-event count bump; full gate.

**Acceptance Criteria:**

1. `/docs` shows `admin-features` + `config`; `docs.test` passes with the right posture.
2. The e2e drives the disable→404/hidden→re-enable→restored loop green, plus a 409 integrity case.
3. The seed is idempotent (flags + branding stable across two runs) and proves an instance boots with a
   sensible default feature set.
4. Full gate green; endpoint-count + notify-event count updated; no drift; no AI attribution.

**DoD:** gate green; OpenAPI + docs-test + e2e; seed idempotent; MCP + memory; branch ready to push
(ASK first).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-23.1 — Instance profile export/import** — one JSON blob of all feature flags + branding +
  curated settings, to **clone a configured instance** (or seed a new client) in one call. · M · high
  value for white-label onboarding; natural next step after `/config`.
- **IDEA-23.2 — Feature bundles / plans** — named presets ("Immigration CMS", "Boutique commerce")
  that flip a whole feature set at once from the panel. · S.
- **IDEA-23.3 — Theme presets + live preview token** — a few branding presets + a signed preview so an
  operator previews a theme before publishing. · M.
- **IDEA-23.4 — Feature-flag audit timeline** — a per-feature history ("who turned cases off, when")
  reusing `AuditLog`. · S.
- **IDEA-23.5 — Gradual rollout / % or per-role feature visibility** — expose a feature to a subset
  (role/percentage) before全-on. · M · overlaps A/B testing.
- **IDEA-23.6 — Per-feature settings sub-panel** — a feature declares its own settings group so the
  panel nests "Cases settings" under the Cases feature card. · S.
- **IDEA-23.7 — Instance health/provisioning dashboard widget** — shows which features are on, secret
  provisioning status, and branding completeness. · S · reuses M19 widgets.
- **IDEA-23.8 — CLI `instance:provision`** — a single dev/ops command wrapping bootstrap-secrets +
  seed + first admin (ops-only, not the panel). · S.
- **IDEA-23.9 — Remote/central config sync** — pull an instance's feature+branding profile from a
  central control plane (for fleets of white-label sites). · L · future platform play.

## Risks & open questions

**Owner-resolved (2026-08-13):**

- **Q1 (flag storage) → ✅ a dedicated `FeatureFlag` model** (owner overrode the Settings default). See D1.
- **Q5 (secret bootstrap) → ✅ full scope in T23.6** — generalized DB-secret `ensureDbSecret` **and** the
  env-secret bootstrap script (JWT/COOKIE/ENCRYPTION_KEY generate-if-absent, refuse KEY rotation).
- **Q7 (2FA safety) → ✅ block (409)** — `setFeature` refuses to disable `two_factor` while any admin
  role's M20 policy = `required`. Folded into T23.2.

**Recommended defaults (confirm or override before build):**

- **Q2 (disable semantics) — hard-block 409** with dependents listed (D2), not silent cascade-disable.
- **Q3 (disabled route status) — 404** to hide existence (D3), not 403.
- **Q4 (capability) — a new `features:manage` = SUPER_ADMIN only** (D4), not reusing `settings:manage`.
- **Q6 (feature split) — confirm the CORE (non-disable) set:** proposed core = auth, content, media,
  users, settings, notifications. Optional = cases, albums, specs, catalog, cart, checkout, shipping,
  coupons, newsletter, forms, two_factor, admin-search, saved-views, bulk-actions, dashboard-widgets.
  Open sub-question: is `search` core or optional?
- **Q8 (granularity) — feature = module** (cases, albums, …). Finer flags stay in their own config (as
  `config.case`/guest-tracking already does); M23 does module-level only.

_(D1–D6 are locked; Q2–Q4/Q6/Q8 use the recommended defaults unless you say otherwise.)_
