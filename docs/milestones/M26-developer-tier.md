# Milestone M26 — Developer/Owner tier + language-activation gate (task breakdown)

> **Status: DONE (2026-08-16)** — all 6 tasks landed on `feat/developer-tier`; green gate passed.
> T26.1 role+capability split · T26.2 top-tier guard · T26.3 dev-gated settings · T26.4 withholdable
> seed + 2FA-required · T26.5 tier on `/admin/auth/me` + dev-only nav · T26.6 e2e + docs + inventory.

> Second milestone of the M25–M32 program (see memory `i18n-qa-admin-program`). Establishes a
> role **above** super-admin — the install-time **Developer/Owner** account — and the capability
> boundary that gates install-level actions (chiefly **enabling languages**, consumed by M27, and
> **root/instance settings**). Backend-only; the admin panel consumes it from M31.

## Recap — goal (from → to)

- **From:** `AdminRole` = {SUPER_ADMIN, EDITOR, FULFILLMENT, SUPPORT}. `adminHasCapability` returns
  `true` for **everything** when `adminRole` is `SUPER_ADMIN` or `null` — i.e. there is **no ceiling
  above super-admin** and no capability a super-admin lacks. The install seed provisions the primary
  account as `SUPER_ADMIN` (from `ADMIN_EMAIL`/`ADMIN_PASSWORD`). M27's language activation has
  nowhere to be gated.
- **To:** a new `DEVELOPER` role above super-admin with **developer-only capabilities**
  (`instance:manage`, `locales:manage`). Super-admin keeps every _admin_ capability but **no longer
  holds the developer-only ones**. The install seed provisions a **withholdable** DEVELOPER account
  (owner keeps the creds on projects where the client shouldn't have install-level access). Root/
  instance settings groups and the DEVELOPER role assignment are gated to the developer tier; the
  tier is surfaced to the frontend so developer-only UI hides for super-admins; changes are audited,
  ops-notified, step-up-guarded, and 2FA-required. This is the seam M27 hooks language activation into.
- **Effort:** ~5–7 days. **Deps:** M25 merged (main green at `a5fa484`).

## Entry criteria

- M25 merged; `main` green (246 files / 1370 tests). Node 22.
- Owner has resolved the open decisions below (esp. legacy-`null` mapping, dev creds provisioning, last-developer safety).

## Exit criteria (Milestone DoD, expanded)

- [ ] `DEVELOPER` role exists; `adminHasCapability(SUPER_ADMIN, <dev cap>)` is **false**, `(DEVELOPER, *)` is **true**; non-super roles unchanged; all prior RBAC tests green.
- [ ] Only a DEVELOPER can grant/revoke DEVELOPER; a super-admin cannot assign it, demote a developer, or self-elevate — enforced + audited + ops-notified + step-up-guarded.
- [ ] Settings groups carry a `requiredCapability`; developer-gated groups are invisible + un-editable to super-admins and available to developers.
- [ ] The seed provisions exactly one withholdable DEVELOPER account (idempotent, never downgrades); the DEVELOPER 2FA policy default is `required`.
- [ ] `GET /admin/auth/me` exposes tier + resolved capabilities + `isDeveloper`; M21 nav/search/bulk hide developer-only surfaces from super-admins.
- [ ] Endpoint tests (`test/endpoint/**`) for the changed admin endpoints; full developer↔super-admin e2e; OpenAPI + docs-test; green gate; no AI trace; no migration drift.

## Task dependency order

```
T26.1 (role + capability split) ──▶ T26.2 (guard the top)
                                └──▶ T26.3 (dev-gated settings) ──▶ T26.5 (surface tier + M21 wiring) ──▶ T26.6 (close-out)
                                └──▶ T26.4 (seed developer account + 2FA policy) ──────────────────────┘
```

## Effort roll-up

| Task  | Title                                                           | Effort |
| ----- | --------------------------------------------------------------- | ------ |
| T26.1 | `DEVELOPER` role + developer-only capability split              | M      |
| T26.2 | Guard the top tier (only DEVELOPER grants DEVELOPER)            | M      |
| T26.3 | Developer-gated settings groups + capability-aware settings API | M      |
| T26.4 | Seed a withholdable DEVELOPER account + 2FA-required policy     | S–M    |
| T26.5 | Surface the tier + wire into M21 nav/search/bulk + `me`         | M      |
| T26.6 | M26 close-out (endpoint tests + e2e + OpenAPI + gate)           | M      |

---

### T26.1 — `DEVELOPER` role + developer-only capability split `effort:M` · deps: none

**Goal / why:** Create the tier ceiling. Today `SUPER_ADMIN`/`null` short-circuit to "has everything", so no capability can be exclusive to a higher tier. We add `DEVELOPER` and split capabilities so some are reachable only above super-admin.
**Personas:** 🔒 Security · 🏗 Architect · 🧪 Testing.
**Current state:** `prisma/schema.prisma` `enum AdminRole { SUPER_ADMIN, EDITOR, FULFILLMENT, SUPPORT }`. `src/services/authz/capabilities.ts`: `CAPABILITIES` (18 caps incl. `features:manage`), `ROLE_CAPABILITIES` (non-super roles), and `capabilitiesFor`/`adminHasCapability` where `adminRole == null || "SUPER_ADMIN"` ⇒ all/true.
**Target state:** `AdminRole` gains `DEVELOPER`. New developer-only caps `instance:manage` (root/install settings + provisioning) and `locales:manage` (enable/disable languages — M27 consumes). A `DEVELOPER_CAPABILITIES` set marks the exclusive ones. `capabilitiesFor(DEVELOPER)` = all; `capabilitiesFor(SUPER_ADMIN | null)` = all **admin** caps (i.e. `CAPABILITIES` minus developer-only). `adminHasCapability(DEVELOPER, *)` = true; `(SUPER_ADMIN | null, devCap)` = false.
**Affected files (likely):** `prisma/schema.prisma` + migration; `src/services/authz/capabilities.ts`; `src/services/security/two-factor-policy.ts` (role union); any exhaustive `AdminRole` switch (nav/policy).
**Sub-tasks:**

- [ ] Migration: add `DEVELOPER` to the `admin_role` enum (hand-authored SQL, deploy, `generate`, `migrate status` no-drift).
- [ ] Add `instance:manage` + `locales:manage` to `CAPABILITIES`; define `DEVELOPER_CAPABILITIES = ['instance:manage','locales:manage']` (single source).
- [ ] Rework `capabilitiesFor`/`adminHasCapability`: DEVELOPER ⇒ everything; SUPER_ADMIN/`null` ⇒ `CAPABILITIES \ DEVELOPER_CAPABILITIES`; other roles unchanged.
- [ ] Keep `features:manage` an admin (super-admin) cap — **not** developer-only.

**Acceptance Criteria (AC):**

1. `adminHasCapability("DEVELOPER", "locales:manage")` === true; `adminHasCapability("SUPER_ADMIN", "locales:manage")` === false; same for `instance:manage`.
2. `adminHasCapability("SUPER_ADMIN", "features:manage" | "settings:manage" | …every admin cap)` === true (unchanged).
3. `capabilitiesFor("DEVELOPER")` === all `CAPABILITIES`; `capabilitiesFor("SUPER_ADMIN")` and `capabilitiesFor(null)` === `CAPABILITIES` minus the developer-only set.
4. `capabilitiesFor("EDITOR"|"FULFILLMENT"|"SUPPORT")` unchanged.
5. A legacy admin with `adminRole = null` is treated as SUPER_ADMIN (admin caps, **not** developer) — no silent elevation.
6. Prisma client regenerates with `DEVELOPER`; `migrate status` shows no drift.
7. 🔒 No route becomes reachable to super-admin that was intended developer-only (proven once caps land on those routes in T26.3/T26.5).

**Definition of Done (DoD):**

- [ ] Unit tests cover the full role×capability matrix incl. the two new caps and the `null` case.
- [ ] `capabilities.ts` remains the single source; `DEVELOPER_CAPABILITIES` derived once.
- [ ] Ties to `code-standards` + `personas` (🔒); no AI trace.

**Test notes:** pure unit test of `capabilitiesFor`/`adminHasCapability` across every role × every cap; assert the developer-only subset is exactly `{instance:manage, locales:manage}`.
**Risks / edge cases:** the `null` short-circuit is load-bearing — changing it wrong either elevates legacy admins to developer or strips super-admins of admin caps. Enum migration must be additive (never reorder/rename).

---

### T26.2 — Guard the top tier (only DEVELOPER grants DEVELOPER) `effort:M` · deps: T26.1

**Goal / why:** The tier is only meaningful if a super-admin can't mint it. Lock role assignment so the top tier is self-governing.
**Personas:** 🔒 Security · 🧪 Testing · 🔔 Notifications.
**Current state:** admin role assignment lives in `src/services/user/admin-user.service.ts` (M4 T4.14), guarded by `users:manage`; any `users:manage` holder (incl. super-admin) can set `adminRole`.
**Target state:** assigning **or** revoking `adminRole = DEVELOPER`, and editing a user who **is** a DEVELOPER, require the actor to be a DEVELOPER. A super-admin (or lower) attempting any of these gets 403. Self-elevation is blocked. Role changes touching the developer tier require **step-up re-auth** (M20 T20.11) and emit an audit entry + ops notification. A safety rule prevents removing/demoting the **last** active developer.
**Affected files (likely):** `src/services/user/admin-user.service.ts`, its controller/route, `src/services/audit/*`, a new/`existing` notification event, step-up guard wiring.
**Sub-tasks:**

- [ ] In role-change: if target role or current target user is DEVELOPER, require actor `adminHasCapability("instance:manage")` (developer) → else `ForbiddenError`.
- [ ] Block self-elevation to DEVELOPER regardless of actor tier.
- [ ] Last-developer safety: refuse to demote/deactivate/delete the final active DEVELOPER (409/`CONFLICT`).
- [ ] Require step-up for developer-tier role changes; record `AuditLog`; `notify("admin.developer_role_changed", …)` to ops.

**Acceptance Criteria (AC):**

1. A SUPER_ADMIN `PATCH`ing a user to `adminRole: DEVELOPER` → 403; a DEVELOPER doing so → 200.
2. A SUPER_ADMIN editing/demoting an existing DEVELOPER → 403; a DEVELOPER → 200.
3. Any actor setting **their own** role to DEVELOPER → 403 (self-elevation blocked).
4. Demoting/deactivating/deleting the last active DEVELOPER → 409 (`CONFLICT`), with ≥1 developer it succeeds.
5. A developer-tier role change without recent auth → `STEP_UP_REQUIRED` (403) until re-authenticated.
6. Every developer-tier role change writes an `AuditLog` (actor, target, from→to) and fires the ops notification exactly once.
7. Non-developer role changes (e.g. EDITOR↔SUPPORT) are unaffected.

**Definition of Done (DoD):**

- [ ] Integration tests for each AC (super-admin blocked, developer allowed, self-elevation, last-developer, step-up, audit, notify).
- [ ] 🔒 no path lets a sub-developer create/alter a developer; generic errors (no info leak).
- [ ] No AI trace.

**Test notes:** integration against real DB; assert `AuditLog` rows + a mocked `notify`. Reuse the step-up test pattern from M20.
**Risks / edge cases:** ordering — check tier authority **before** other validation to avoid leaking whether a target is a developer; ensure bulk role actions (M21) inherit the same guard.

---

### T26.3 — Developer-gated settings groups + capability-aware settings API `effort:M` · deps: T26.1

**Goal / why:** Root/instance settings must be developer-only and invisible to super-admins — and this is exactly where M27 will drop the `locales` group. Build the capability seam on settings groups now.
**Personas:** 🔒 Security · 🏗 Architect · 📦 API-consumer.
**Current state:** `src/routes/admin/settings.routes.ts` hooks `requireCapability("settings:manage")` for the **whole** router; `src/services/settings/settings.service.ts` reads/updates by group with no per-group capability.
**Target state:** each settings group declares a `requiredCapability` (default `settings:manage`); install-level groups (`instance`, and the M27 `locales` group) declare `instance:manage` / `locales:manage`. The settings **list/read** omits groups the caller can't access; **update** returns 403 for a group the caller lacks. Router keeps a baseline `settings:manage` hook (so non-admins are still out), but per-group capability is enforced in the service.
**Affected files (likely):** the settings registry/typed groups, `settings.service.ts`, `src/routes/admin/settings.routes.ts`, settings schemas; an `instance` group definition (real install-level keys, e.g. instance identity/provisioning surface — not secrets).
**Sub-tasks:**

- [ ] Add `requiredCapability` to the group registry; default `settings:manage`; mark `instance` group `instance:manage`.
- [ ] `listGroups`/`getGroup` filter by `adminHasCapability(actor.adminRole, group.requiredCapability)`.
- [ ] `updateGroup` asserts the capability → `ForbiddenError` otherwise; audit the change.
- [ ] Provide the `locales`-group seam (documented) for M27 to populate.

**Acceptance Criteria (AC):**

1. A SUPER_ADMIN `GET`ing the settings catalog does **not** see any `instance:manage`/`locales:manage` group; a DEVELOPER sees all.
2. A SUPER_ADMIN `PUT`ing a key in a developer-gated group → 403; a DEVELOPER → 200 (persisted, re-read reflects it — round-trip).
3. Ordinary `settings:manage` groups remain fully readable/editable by SUPER_ADMIN (no regression).
4. Update to a developer-gated group writes an `AuditLog`.
5. 🔒 The gated group's keys/values never appear in a super-admin's read response (not merely hidden in UI).
6. The seam is documented so M27 registers `locales` with `requiredCapability: "locales:manage"` and it's automatically dev-gated.

**Definition of Done (DoD):**

- [ ] Integration tests: super-admin filtered out of dev groups (list + read + update 403); developer full access + round-trip.
- [ ] `settings.service` is the single enforcement point; router hook unchanged for the baseline.
- [ ] No AI trace.

**Test notes:** integration; seed an `instance` group with a benign key; assert filtering + 403 + audit.
**Risks / edge cases:** serialization must not leak a filtered group via a shared schema; ensure the public curated settings endpoint (M23 `/config`) is unaffected (it reads a separate curated set).

---

### T26.4 — Seed a withholdable DEVELOPER account + 2FA-required policy `effort:S–M` · deps: T26.1

**Goal / why:** The developer account is created at install and must be **withholdable** — the owner keeps its creds on projects where the client shouldn't have install-level access; the client still gets their own SUPER_ADMIN.
**Personas:** 🔒 Security · 🏗 Architect.
**Current state:** `prisma/seed.ts` upserts one admin from `ADMIN_EMAIL`/`ADMIN_PASSWORD` as `role:ADMIN, adminRole:SUPER_ADMIN`. `prisma/seed/security.ts` seeds the 2FA policy `{ SUPER_ADMIN:"optional", ADMIN:"optional", CUSTOMER:"off" }`.
**Target state:** the seed also provisions a DEVELOPER account: creds from `DEVELOPER_EMAIL`/`DEVELOPER_PASSWORD` if set; else auto-generate a strong password and **print it once** to logs (white-label auto-provision style — see `white-label-secret-provisioning`), idempotent (upsert; **never downgrade** an existing developer, never overwrite a set password). The client's `ADMIN_EMAIL` account stays SUPER_ADMIN. The 2FA policy default gains `DEVELOPER: "required"`.
**Affected files (likely):** `prisma/seed.ts`, `prisma/seed/security.ts`, `.env.example`, `DEPLOY-STAGE.md`, `src/config/env.schema` (optional `DEVELOPER_*`).
**Sub-tasks:**

- [ ] Seed `ensureDeveloperAccount`: upsert by email; env creds or generate+print-once; role `ADMIN`, adminRole `DEVELOPER`, `emailVerifiedAt` set; idempotent + non-downgrading.
- [ ] Add `DEVELOPER: "required"` to the seeded 2FA policy (don't clobber an operator-edited policy).
- [ ] Document withholding in `DEPLOY-STAGE.md` (owner keeps `DEVELOPER_*`; client gets `ADMIN_*`).

**Acceptance Criteria (AC):**

1. A fresh seed with `DEVELOPER_EMAIL`/`_PASSWORD` set creates exactly one DEVELOPER with that email; re-seed is idempotent (no duplicate, password unchanged, tier not downgraded).
2. A fresh seed **without** `DEVELOPER_*` generates a strong password, prints it **once** to logs, and never stores it in plaintext; re-seed doesn't reset it.
3. The `ADMIN_EMAIL` account remains `SUPER_ADMIN` (not silently elevated).
4. The seeded 2FA policy includes `DEVELOPER: "required"`; an existing operator-edited policy is preserved (merge, not overwrite).
5. 🔒 No endpoint/panel path lets a super-admin read, reset, or discover the developer's credentials.

**Definition of Done (DoD):**

- [ ] Seed idempotency test (run twice → one developer, stable password/tier).
- [ ] `.env.example` + deploy doc updated; no secret committed.
- [ ] No AI trace.

**Test notes:** unit/integration on the seed helper (env-provided vs generated; re-run stability). Assert password is hashed (argon2), never logged after first provision.
**Risks / edge cases:** printing the generated password once is the only disclosure — must be unmissable in logs yet never re-printed; guard against an existing `ADMIN_EMAIL == DEVELOPER_EMAIL` collision (refuse or coerce, decided).

---

### T26.5 — Surface the tier + wire into M21 nav/search/bulk + `me` `effort:M` · deps: T26.1, T26.3

**Goal / why:** The frontend (M31) must know the tier to show/hide developer-only UI, and the capability-driven M21 surfaces must hide developer-only items from super-admins automatically.
**Personas:** 📦 API-consumer · 🔒 Security · 🏗 Architect.
**Current state:** `GET /admin/auth/me` returns the admin identity (no explicit tier/capabilities today). M21 nav/search/bulk are capability-filtered (`admin-resources.ts`, nav registry, search providers, bulk registry).
**Target state:** the admin `me` response includes `adminRole` (incl. `DEVELOPER`), the resolved `capabilities[]`, and an `isDeveloper` boolean. Developer-only nav items (root/instance settings; the future language-activation entry) declare `instance:manage`/`locales:manage` so they're filtered out for super-admins. Any dev-gated resource in search/bulk respects the new caps.
**Affected files (likely):** admin-auth controller/service + schema, `src/services/admin-nav/*`, `admin-resources.ts`, search/bulk registries, OpenAPI schemas.
**Sub-tasks:**

- [ ] Extend the `me` response DTO + schema with `adminRole`, `capabilities`, `isDeveloper` (derived from `capabilitiesFor`).
- [ ] Tag developer-only nav items with the dev caps; confirm the existing capability filter hides them.
- [ ] Ensure dev-gated settings/resources don't appear in a super-admin's global search or bulk resource list.

**Acceptance Criteria (AC):**

1. `GET /admin/auth/me` as DEVELOPER → `isDeveloper:true`, `capabilities` includes `instance:manage`+`locales:manage`; as SUPER_ADMIN → `isDeveloper:false`, those two absent, all admin caps present.
2. A SUPER_ADMIN's `GET /admin/navigation` omits developer-only items; a DEVELOPER's includes them.
3. Dev-gated resources are excluded from a super-admin's `/admin/search` + bulk resource catalog; included for developer.
4. The `me` response never leaks credential material.
5. OpenAPI reflects the new `me` fields.

**Definition of Done (DoD):**

- [ ] Integration tests for me (both tiers), nav filtering, search/bulk exclusion.
- [ ] Endpoint tests added under `test/endpoint/admin/**` for the `me` + navigation changes (per `endpoint-testing`).
- [ ] No AI trace.

**Test notes:** integration asserting tier-conditional payloads; reuse the nav-badge-cache no-op mock gotcha from M21.
**Risks / edge cases:** don't double-expose capabilities in a way the panel could misread as authorization — the backend remains the enforcer; the `me` payload is advisory for rendering only.

---

### T26.6 — M26 close-out (endpoint tests + e2e + OpenAPI + gate) `effort:M` · deps: T26.1–T26.5

**Goal / why:** Prove the boundary end-to-end and land the milestone clean.
**Personas:** 🧪 Testing · 🔒 Security · 📦 Product.
**Sub-tasks:**

- [ ] Full **developer ↔ super-admin e2e**: super-admin blocked from a dev-gated settings group + from assigning DEVELOPER; developer allowed both; last-developer safety; step-up on developer role change.
- [ ] Endpoint tests (`test/endpoint/admin/**`) for role assignment, settings groups, and `me`.
- [ ] OpenAPI + `docs.test` posture (new fields/roles); README + MCP + memory; migration no-drift; regenerate the endpoint inventory (`npm run gen:inventory`) so new/changed admin endpoints appear.
- [ ] Green gate: lint · typecheck · build · `npm test` · `format:check`.

**Acceptance Criteria (AC):**

1. The e2e proves every boundary AC from T26.2/T26.3 in one flow (two seeded tiers).
2. `docs.test` asserts the `me` tier fields + any new admin surface; the endpoint inventory regenerated and committed.
3. Full gate green; memory + MCP reflect M26 done; no drift; no AI trace.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests; suite green; docs/knowledge current.

**Test notes:** one comprehensive e2e file + the per-endpoint suites; assert audit + notify counts.
**Risks / edge cases:** keep the endpoint-inventory hand-annotations (merge-preserve) intact when regenerating.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-26.1 — Break-glass recovery:** an offline, single-use developer recovery code minted at install (hash stored), so an owner who withheld creds can regain developer access without DB surgery. Fully audited, one-time. · M26.x/M20-adjacent · M.
- **IDEA-26.2 — Just-in-time elevation:** a super-admin requests **time-boxed** developer capability for one action; a developer approves; auto-expires. 2026 trend (JIT privilege), minimizes standing top-tier access. · later · M.
- **IDEA-26.3 — Read-only "act-as" / impersonation:** a developer previews the panel exactly as a SUPER_ADMIN/EDITOR sees it (verifies the boundary + powers support), time-boxed + fully audited. · M31-adjacent · M.
- **IDEA-26.4 — Tamper-evident developer audit stream:** hash-chained audit for developer-tier actions so even a rogue super-admin can't rewrite history; visible only to developers. · later · M.
- **IDEA-26.5 — Hardware-key requirement for developer:** the top tier must enrol a WebAuthn passkey (not just TOTP) — strongest factor for the highest privilege. Builds on M20 WebAuthn. · M27-adjacent · S–M.
- **IDEA-26.6 — Instance profile export/import:** developer-tier export of the whole instance config (features + settings + branding + locales) to bootstrap a new white-label instance (pairs with the M23 `IDEA-23.1`). · M29/M31 · M.
- **IDEA-26.7 — Maintenance mode kill-switch:** developer-only global toggle (storefront banner + admin read-only) for migrations/incidents. · later · S.
- **IDEA-26.8 — Policy-as-config tier ceiling:** make the developer-only capability set a config value, so a future install can move a capability up/down the tier without a migration. · M26.x · S.
- **IDEA-26.9 — Developer first-run checklist:** a guided onboarding (enable 2FA → set locales → brand the instance → create the client's super-admin), pairing with the M31 coach-marks. · M31 · S.
- **IDEA-26.10 — Signed instance identity/license token:** a developer-managed signed instance fingerprint (domain + issued-at) — groundwork for a future central white-label console. · later · M.

## Risks & open questions (need owner answers before T26.1 / T26.4)

1. **Legacy `null` adminRole:** treat as SUPER_ADMIN (admin caps, **no** developer caps)? **Recommendation: yes** (no silent elevation).
2. **Dev creds provisioning:** env `DEVELOPER_*` if set, else **auto-generate + print once** (idempotent, non-downgrading)? **Recommendation: yes** — matches the white-label auto-provision philosophy.
3. **`features:manage` tier:** stays a super-admin (admin) capability, **not** developer-only? **Recommendation: yes** — only `locales` + root/`instance` settings are developer-only.
4. **Last-developer safety:** forbid demoting/deleting the final active developer (409)? **Recommendation: yes.**
5. **Can SUPER_ADMIN still assign SUPER_ADMIN?** Keep current (yes); only the DEVELOPER tier is gated. **Recommendation: keep.**
6. **`instance` settings group now:** M26 introduces a real (benign) install-level group to prove gating, and M27 adds `locales` to the same seam — OK? Or gate only the mechanism and wait for M27's `locales`? **Recommendation: introduce a minimal `instance` group now so the gate is testable today.**
