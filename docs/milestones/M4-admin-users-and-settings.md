# Milestone M4 — Admin User Management & Site Settings (task breakdown)

> **Planning artifact** (per `milestone-breakdown`). No code until the owner
> approves. Two admin-panel foundations we skipped and now need **before the
> cart/checkout milestones**: (A) a real **user-management** back-office, and
> (B) a **site-settings** store the storefront reads (title, logos, contact,
> social, legal …).

## Recap

- **Goal (from → to):** Today the only user-facing surface is self-service
  (`/auth`, `/me/profile`, `/me/addresses`) and admins can only manage
  content/forms/media — there is **no way for an admin to see or manage
  customers**, and **no settings store** for the global site data the frontend
  needs. Target: a complete **admin user-management** API (list/detail/edit/
  activate-deactivate/delete + a user's addresses) and a typed, extensible
  **settings** store with admin write + public read (incl. logos as M3 assets).
- **Effort:** ~2–2.5 weeks (11 tasks: 6 users · 4 settings · 1 close-out).
- **Depends on:** M1 (patterns), M3 (media assets for logos; reference/EU data).
  Independent of the cart — **runs before M5 (Cart + Coupons)**.
- **Sequencing:** inserted as **M4**; the previously-planned Cart+Coupons becomes
  **M5**, Checkout **M6**, and everything downstream shifts by one.

## Why now (not later)

- Ops can't operate the store without seeing/curating customers (support,
  GDPR erasure, abuse deactivation). Waiting until after commerce means running
  a live store blind.
- The storefront already needs global settings (site title, logos, contact,
  social, legal footer) — hardcoding them now creates rework. Checkout/orders
  (M6) also read settings (VAT-inclusive default, legal invoice fields).

## Entry criteria

- [ ] M1 + M2 + M3 merged and green (they are — M3 merged to `main` @ `539af1d`).
- [ ] `authenticateAdmin` guard, `User` model (status/role/soft-delete), the
      profile/address services, the media asset layer, and the refresh-token
      revoke helpers all exist (verified in code — see each task's Current state).

## Exit criteria (Milestone DoD)

- [ ] An admin can **list** users (paginated, searchable, filterable by
      role/status), **view** a user's full detail (profile + address book +
      activity counts), **edit** a user's editable profile fields,
      **activate/deactivate** an account, and **soft-delete** a user with GDPR
      PII scrubbing — every action admin-guarded and self-lockout-safe.
- [ ] User DTOs **never** leak `passwordHash` or token material.
- [ ] A typed **settings** store exists: admin reads/writes settings groups
      (validated), the storefront reads a curated **public** subset, and logo
      settings resolve to proxied `/media` URLs. Adding a new setting group needs
      **no migration** (JSON value + code registry).
- [ ] Seed populates sensible default settings (title, placeholder logos,
      contact, social, legal).
- [ ] Full green gate; `/docs` documents every new route (tags `admin-users`,
      `admin-settings`, `settings`); docs + MCP updated; no AI trace.

## Task dependency order

```
A · Users:
  T4.1 user admin repo + DTO ─┬─ T4.2 list + detail ─┬─ T4.3 edit profile
                              │                      ├─ T4.4 activate/deactivate
                              │                      ├─ T4.5 user addresses (view/remove)
                              │                      └─ T4.6 delete (GDPR scrub)
B · Settings (independent of A):
  T4.7 Setting model + registry + repo ─┬─ T4.8 admin read/write ─┬─ T4.9 public read
                                        └─ T4.10 seed defaults ────┘
Close-out:
  T4.11 OpenAPI + e2e + gate + docs  ◀── all
```

## Effort roll-up

| Task  | Title                                           | Effort |
| ----- | ----------------------------------------------- | ------ |
| T4.1  | User admin repository + query layer + admin DTO | M      |
| T4.2  | Admin: list users + user detail                 | M      |
| T4.3  | Admin: edit a user's profile                    | S      |
| T4.4  | Admin: activate / deactivate a user             | M      |
| T4.5  | Admin: view + manage a user's addresses         | S      |
| T4.6  | Admin: delete a user (GDPR soft-delete + scrub) | M      |
| T4.7  | `Setting` model + typed registry + repository   | M      |
| T4.8  | Admin: read + update settings groups            | M      |
| T4.9  | Public: read curated settings (logos → /media)  | S      |
| T4.10 | Seed default settings                           | S      |
| T4.11 | OpenAPI + e2e + green gate + docs               | M      |

---

## Workstream A — Admin User Management

### T4.1 — User admin repository + query layer + admin DTO `effort:M` · deps: none

**Goal / why:** The read/query foundation the rest of the user admin builds on: paginated search/filter over users and a safe admin DTO that never leaks secrets.
**Personas:** 🗄️ Data · 🔒 Security · 👨‍💻 DX
**Current state:** `src/repositories/user.repository.ts` has only single-record finders (`findUserById`, `findUserByEmail`) + updates; **no list/count/search**. No admin-facing user DTO — the self-service `ProfileDTO` (`src/models/profile.types.ts`) omits admin fields (status, role, timestamps, counts).
**Target state:** repository functions `listUsers({ q?, role?, status?, skip, take })` → `{ rows, total }` (case-insensitive search over email/first/last name; filter by `role`/`status`; excludes soft-deleted by default, `includeDeleted?` opt-in; stable order `createdAt desc, id`) and `findUserDetail(id)` (user + `_count` of addresses/formSubmissions + addresses). An `AdminUserDTO` (id, email, firstName, lastName, phone, locale, role, status, emailVerifiedAt, phoneVerifiedAt, marketingConsent, lastLoginAt, createdAt, deletedAt, counts) and `AdminUserListItemDTO` — **built by a mapper that structurally cannot include `passwordHash`** or tokens.
**Affected files:** `src/repositories/user.repository.ts`, `src/models/admin-user.types.ts` (new), `src/models/admin-user.mappers.ts` (new).
**Sub-tasks:**

- [ ] `listUsers` with search (`OR` email/firstName/lastName `contains`, insensitive) + role/status filters + pagination + total.
- [ ] `findUserDetail` with `_count` (addresses, formSubmissions) + `addresses`.
- [ ] `toAdminUserDTO` / `toAdminUserListItem` mappers (whitelist fields; no secrets).
      **Acceptance Criteria (AC):**

1. `listUsers({})` returns non-deleted users newest-first with a correct `total`; soft-deleted users are excluded unless `includeDeleted:true`.
2. `q="rossi"` matches users whose email/firstName/lastName contains "rossi" case-insensitively; `role:"ADMIN"` and `status:"DISABLED"` filter exactly.
3. Pagination: `skip/take` returns the right window and `total` counts the full filtered set (not the page).
4. `findUserDetail(id)` returns the user with `addresses` and counts `{ addresses, submissions }`; a missing/soft-deleted id returns null.
5. **Security:** the DTO type has **no** `passwordHash`/token field, and a runtime test asserts the serialized object omits `passwordHash`.
   **DoD:** integration tests over a seeded set (search, each filter, pagination, detail, deleted-exclusion) against real Postgres; mapper unit test asserting no secret leakage; green gate.
   **Test notes:** seed ~5 users across roles/statuses; assert filter/search/pagination counts + DTO shape.
   **Risks:** search performance on large tables — acceptable now (indexed later; note it).

---

### T4.2 — Admin: list users + user detail `effort:M` · deps: T4.1

**Goal / why:** The two read endpoints the admin panel opens with.
**Personas:** 🌐 API · 🔒 Security · 🧪 QA
**Current state:** none — `src/routes/admin/index.ts` has no user routes.
**Target state:** admin-guarded `GET /admin/users` (querystring `q?`, `role?`, `status?`, `page?`, `pageSize?`) → `{ users: AdminUserListItemDTO[], total, page, pageSize }`, and `GET /admin/users/:id` → `{ user: AdminUserDTO }` (with addresses + counts). Registered under `/admin/users`.
**Affected files:** `src/routes/admin/users.routes.ts` (new), `src/controllers/admin-user.controller.ts` (new), `src/services/admin-user.service.ts` (new), `src/models/admin-user.schemas.ts` (new), `src/routes/admin/index.ts`.
**Sub-tasks:**

- [ ] Service `listUsersForAdmin(query)` + `getUserForAdmin(id)` (404 if missing).
- [ ] Routes + JSON schemas (querystring validation; enums for role/status).
      **Acceptance Criteria (AC):**

1. `GET /admin/users` without a token → 401; as a CUSTOMER → 403; as an ADMIN → 200 with the paged list + `total`.
2. Query params filter/search/paginate exactly as T4.1 (verified through the API).
3. `GET /admin/users/:id` returns the full detail; an unknown id → 404.
4. No response body includes `passwordHash` (asserted).
5. Response validates against the declared schema (Fastify serialization) — extra fields are stripped.
   **DoD:** e2e via `app.inject()` for auth guard (401/403/200), each query param, detail + 404, and the no-secret assertion; Swagger with the `admin-users` tag + examples; green gate.
   **Risks:** none material.

---

### T4.3 — Admin: edit a user's profile `effort:S` · deps: T4.2

**Goal / why:** Support/ops fix a customer's name/phone/locale/consent.
**Personas:** 🌐 API · 🔒 Security · 📊 Product
**Current state:** self-service `updateProfile` (`src/services/profile.service.ts`) edits the caller's own profile; `updateUserProfile` (user repo) exists. **Email is immutable** in self-service.
**Target state:** admin-guarded `PATCH /admin/users/:id` updating **firstName, lastName, phone, locale, marketingConsent** (and `metadata` merge). **Email stays immutable** here (changing it needs re-verification — see IDEA-4.1). Phone uniqueness respected; validation mirrors self-service. Returns the updated `AdminUserDTO`.
**Affected files:** `admin-user.service.ts`, `admin-user.controller.ts`, `users.routes.ts`, `admin-user.schemas.ts`.
**Acceptance Criteria (AC):**

1. ADMIN-only (401/403 as above); editing an unknown id → 404.
2. Updating name/phone/locale/marketingConsent persists and returns the new values.
3. `email` in the body is rejected/ignored (documented) — the stored email is unchanged.
4. A phone already used by another user → 409 (unique constraint surfaced cleanly).
5. Invalid locale / malformed phone → 400/422 with a field-scoped message.
   **DoD:** e2e (happy path, 404, email-immutability, phone-conflict, validation); green gate; Swagger.
   **Risks:** phone uniqueness collisions — surface P2002 as 409, don't 500.

---

### T4.4 — Admin: activate / deactivate a user `effort:M` · deps: T4.2

**Goal / why:** Suspend abusive/compromised accounts; a `DISABLED` user must be unable to authenticate and have live sessions killed.
**Personas:** 🔒 Security · 🌐 API · 🧪 QA
**Current state:** `UserStatus { ACTIVE, DISABLED }` exists; `authenticateAdmin`/`authenticate` already reject non-`ACTIVE`. Refresh revoke helper `revokeAllRefreshTokensForUser` exists. **Nothing flips `status`.**
**Target state:** admin-guarded `POST /admin/users/:id/deactivate` (status→DISABLED **and** `revokeAllRefreshTokensForUser`) and `POST /admin/users/:id/activate` (status→ACTIVE). Guards: an admin **cannot deactivate themselves**; **cannot deactivate the last ACTIVE admin** (avoid locking the whole back-office out).
**Affected files:** `user.repository.ts` (`setUserStatus`, `countActiveAdmins`), `admin-user.service.ts`, controller, routes, schemas.
**Acceptance Criteria (AC):**

1. Deactivating a user sets `status=DISABLED` and revokes all their refresh tokens; a subsequent refresh with their old cookie fails.
2. A DISABLED customer can't complete login/refresh (existing guards) — verified end-to-end.
3. Reactivating sets `status=ACTIVE`; the user can authenticate again.
4. An admin deactivating **their own** id → 400/409 ("cannot deactivate yourself").
5. Deactivating the **last ACTIVE admin** → 409 ("at least one active admin required").
6. ADMIN-only; unknown id → 404. Both endpoints are idempotent (activating an active user is a no-op 200).
   **DoD:** e2e for each AC incl. the self- and last-admin guards + token-revocation check; green gate; Swagger.
   **Risks:** race on "last admin" — do the count + update in one transaction (guarded conditional).

---

### T4.5 — Admin: view + manage a user's addresses `effort:S` · deps: T4.2

**Goal / why:** Ops/support see and clean up a customer's address book (e.g. a bad/duplicate address, GDPR request).
**Personas:** 🌐 API · 🗄️ Data · 🔒 Security
**Current state:** `address.repository.ts` has `findAddressesForUser`, `deleteAddress`, `promoteLatestAddressToDefault`; the address **service** is scoped to the caller's own id.
**Target state:** admin-guarded `GET /admin/users/:id/addresses` → `{ addresses: AddressDTO[] }` and `DELETE /admin/users/:id/addresses/:addressId` (verifies the address belongs to that user; if it was the default, promote another). No admin-create for now (candidate idea).
**Affected files:** `admin-user.service.ts`, controller, `users.routes.ts`, reuse `address.repository.ts` + `AddressDTO`.
**Acceptance Criteria (AC):**

1. ADMIN-only; listing a user's addresses returns their book (empty array if none); unknown user → 404.
2. Deleting an address that belongs to the user removes it (204); deleting the default promotes the latest remaining one.
3. Deleting an address that **doesn't belong** to `:id` → 404 (no cross-user deletion).
4. AddressDTO shape matches the self-service one (no user-id leakage beyond the path).
   **DoD:** e2e (list, delete + default-promotion, cross-user 404, auth guard); green gate; Swagger.
   **Risks:** cross-user deletion — always scope the delete by `(addressId, userId)`.

---

### T4.6 — Admin: delete a user (GDPR soft-delete + PII scrub) `effort:M` · deps: T4.2

**Goal / why:** Honour erasure requests / remove abusive accounts. The `User.deletedAt` comment already mandates: **scrub PII at the moment `deletedAt` is set**, not just flag it.
**Personas:** 🔒 Security · 🗄️ Data · ⚙️ DevOps
**Current state:** soft-delete column exists; **no delete handler**. Relations: `addresses` (cascade), `otpTokens`/`refreshTokens` (cascade/…), `formSubmissions` (SetNull), `entriesAuthored` (SetNull), `assetsCreated` (SetNull), `googleIdentity`, `newsletterEntry`.
**Target state:** admin-guarded `DELETE /admin/users/:id` performing, in one transaction: set `deletedAt`; **scrub PII** (email→a non-reversible tombstone e.g. `deleted+<id>@…`, null firstName/lastName/phone, clear `metadata`, `marketingConsent=false`); revoke all refresh tokens; delete OTP tokens + Google identity + newsletter link; keep `formSubmissions`/`entries` rows but detached (authorId already SetNull). Guards: **cannot delete yourself**; **cannot delete the last ACTIVE admin**. Idempotent (deleting an already-deleted user → 404).
**Affected files:** `user.repository.ts` (`softDeleteAndScrubUser`), `admin-user.service.ts`, controller, routes.
**Acceptance Criteria (AC):**

1. Deleting a user sets `deletedAt`, blanks PII (email tombstoned + unique-safe, name/phone/metadata cleared), and revokes their sessions — verified by reading the row back.
2. The user disappears from `GET /admin/users` (excluded by default) and their `GET /admin/users/:id` → 404.
3. Their `formSubmissions`/authored entries still exist but `userId`/`authorId` is null (no orphan-cascade data loss).
4. An admin deleting **their own** id → 400/409; deleting the **last ACTIVE admin** → 409.
5. Deleting an already-deleted id → 404; the operation is idempotent and transactional (a failure midway rolls back).
6. **Security:** no PII remains in the row after scrub (asserted field-by-field); the tombstoned email can't collide with a real user (unique).
   **DoD:** integration tests for the scrub (field-by-field), relation detachment, session revocation, self/last-admin guards, idempotency; green gate.
   **Risks:** unique email after scrub — derive from the immutable id; transaction wrapping is mandatory.

---

## Workstream B — Site Settings

> **Design decision (owner, 2026-08-08): settings are DYNAMIC & typed, built
> like the form-builder — not a fixed code registry.** The admin can **create
> typed setting fields with values** (TEXT / TEXTAREA / NUMBER / BOOLEAN / URL /
> EMAIL / PHONE / SELECT / IMAGE-asset …), grouped, each flagged **public or
> admin-only**. A few defaults are **seeded**; anything else is **added
> dynamically** at use-time or later — **no migration** per new setting. The
> storefront reads a **public** endpoint (name, logos, contact …); logos are M3
> assets resolved to `/media` URLs. This reuses the form-builder/content-field
> philosophy (typed definitions + validated value + admin CRUD). Model shape
> (see T4.7): a flat `Setting { key, group, label, type, value(Json), isPublic,
sortOrder, config? }` registry, admin-CRUD-able. (Legacy Quark `setting_entries`
> and the `15-legal-compliance.md` SiteSettings fields inform the default set.)

### T4.7 — `Setting` model + typed registry + repository `effort:M` · deps: none

**Goal / why:** A migration-free, extensible store of global settings grouped by namespace, each group a validated JSON payload.
**Personas:** 🗄️ Data · 👨‍💻 DX · 🔒 Security
**Current state:** none. No `Setting` model; settings implied only in docs.
**Target state:** Prisma `Setting { group String @id, data Json, updatedAt DateTime @updatedAt }` (one row per group) + migration. A **code registry** `src/services/settings/registry.ts` mapping each group key → `{ defaults, validate(data)→{value,errors}, publicView(data,baseUrl)→object }`. Initial groups: `general` (siteTitle, tagline, defaultLocale), `branding` (logoAssetId, logoDarkAssetId, faviconAssetId, ogImageAssetId), `contact` (email, phone, whatsapp, addressText), `social` (instagram, tiktok, pinterest, youtube), `legal` (legalName, vatNumber, rea, copyrightText, governingLaw). Repository `getSetting(group)`, `upsertSetting(group,data)`, `getAllSettings()`.
**Affected files:** `prisma/schema.prisma` (+migration), `src/services/settings/registry.ts` (new), `src/repositories/setting.repository.ts` (new), `src/models/setting.types.ts` (new).
**Sub-tasks:**

- [ ] `Setting` model + migration.
- [ ] Registry with per-group defaults + validators + public-view projections.
- [ ] Repository upsert/get/getAll; a `resolveGroup(group)` that merges stored data over defaults.
      **Acceptance Criteria (AC):**

1. `resolveGroup("general")` returns defaults when nothing is stored, and stored-over-defaults once set.
2. An unknown group key is rejected by `validate` (400 upstream), never persisted.
3. Each group's `validate` rejects wrong-typed fields (e.g. non-string siteTitle, non-cuid logoAssetId) with field-scoped errors.
4. Adding a new group to the registry needs **no migration** (proven by a test that registers a throwaway group).
5. `branding.publicView` turns a `logoAssetId` into a proxied `/media/:id/webp` URL (reuses `mediaPath`); a null/missing asset → null.
   **DoD:** unit tests for the registry (defaults, validation, public-view/logo resolution, extensibility) + a repo integration test (upsert/get idempotent); green gate.
   **Risks:** registry/validator drift — keep defaults + validators + public-view co-located per group.

---

### T4.8 — Admin: read + update settings groups `effort:M` · deps: T4.7

**Goal / why:** The back-office settings screen.
**Personas:** 🌐 API · 🔒 Security · 📊 Product
**Target state:** admin-guarded `GET /admin/settings` (all groups, resolved), `GET /admin/settings/:group`, and `PATCH /admin/settings/:group` (validate via the registry → upsert; partial merge over current). Logo fields accept an `assetId` (validated to exist + be an IMAGE asset, reusing the M3 asset repo).
**Affected files:** `src/services/settings/settings.service.ts` (new), controller, `src/routes/admin/settings.routes.ts` (new), `admin/index.ts`, schemas.
**Acceptance Criteria (AC):**

1. ADMIN-only (401/403); `GET /admin/settings` returns every group resolved over defaults.
2. `PATCH /admin/settings/general` with `{ siteTitle }` persists and echoes it; a later GET reflects it.
3. An unknown `:group` → 404; an invalid payload → 422 with field-scoped errors (from the registry validator).
4. `PATCH /admin/settings/branding` with a `logoAssetId` that isn't an existing IMAGE asset → 422; a valid one persists.
5. Partial update merges (setting only `phone` under `contact` leaves `email` intact).
   **DoD:** e2e (auth, get-all, patch+read-back per group, unknown group 404, validation 422, logo-asset validation, partial-merge); green gate; Swagger (`admin-settings`).
   **Risks:** accidental full-overwrite — merge over the resolved current value.

---

### T4.9 — Public: read curated settings `effort:S` · deps: T4.8

**Goal / why:** The storefront reads global data (title, logos, contact, social, legal footer) tokenlessly.
**Personas:** 🌐 API · 🔒 Security · 👨‍💻 DX
**Target state:** public `GET /settings` returning a **curated public projection** (registry `publicView` per whitelisted group — general/branding/contact/social/legal; **never** admin-only/secret fields). Logos resolved to `/media` URLs. Long `Cache-Control` (settings change rarely). Base URL from `config.PUBLIC_APP_URL`.
**Affected files:** `settings.service.ts` (`getPublicSettings`), `src/controllers/settings.controller.ts` (new), `src/routes/settings.routes.ts` (new), `routes/index.ts`.
**Acceptance Criteria (AC):**

1. `GET /settings` (no auth) → 200 with `{ general, branding, contact, social, legal }` public views only.
2. Logo fields are proxied `/media/:id/webp` absolute URLs (or null); no raw `assetId` leaks in the public shape.
3. No admin-only/internal field appears in the public payload (asserted).
4. Response carries a long `Cache-Control` (e.g. `public, max-age=300`).
   **DoD:** e2e (shape, logo resolution, no-leak assertion, cache header); green gate; Swagger (`settings`).
   **Risks:** over-exposing a field — the public view is an explicit whitelist per group, never the raw row.

---

### T4.10 — Seed default settings `effort:S` · deps: T4.7, T3.7

**Goal / why:** A freshly-seeded environment has a usable, branded settings baseline.
**Personas:** ⚙️ DevOps · 📊 Product
**Target state:** `prisma/seed/settings.ts` upserts the initial groups: `general` (siteTitle "<brand name>", tagline, defaultLocale "en"), `branding` (logo/favicon → the T3.7 placeholder assets), `contact` (email/phone), `social` (the handles already in the M1 footer seed), `legal` (legalName/copyrightText placeholders from `15-legal-compliance.md`). Idempotent (upsert by group). Wired into `prisma/seed.ts`.
**Acceptance Criteria (AC):**

1. After seeding, `GET /settings` returns the branded defaults (title, logo `/media` URL, contact, socials).
2. Re-running the seed is idempotent (no duplicate rows; admin edits preserved via upsert-update-empty or documented overwrite policy).
3. Logo settings reference the seeded placeholder assets (resolve to `/media` URLs).
   **DoD:** integration test asserting the seeded public settings; idempotency asserted; green gate.
   **Risks:** clobbering admin edits on re-seed — upsert `update: {}` (leave existing) like the form/content seeds; document.

---

## Close-out

### T4.11 — OpenAPI + e2e + green gate + docs `effort:M` · deps: all

**Goal / why:** Close the milestone.
**Target state:** Swagger tags `admin-users` / `admin-settings` / `settings` on every new route with examples + the shared error component; a full e2e (admin lists→opens a user→deactivates→sessions die→reactivates→deletes→scrubbed; admin sets a setting→public read reflects it with a proxied logo); docs (`docs/milestones/README.md`, this doc) + MCP (`17-build-roadmap-and-commerce.md`) marked done; roadmap re-sequenced (Cart→M5…).
**Acceptance Criteria (AC):**

1. `/docs` lists every users/settings route with examples + the error component; the docs test asserts the new tags + key paths.
2. The full-flow e2e passes deterministically (S3 mocked for logo assets).
3. Full green gate; docs/MCP reflect M4 done, M5 (Cart) next.
   **DoD:** green gate; docs + MCP updated; no AI trace.

---

## M4 hardening & admin extensions — DONE 2026-08-09 (T4.12–T4.16)

> **Delivered** on `feat/admin-users-and-settings`, per-task green + committed
> (420 tests green). T4.12 session hardening · T4.13 admin email change +
> re-verification (**plus** an admin "mark verified" checkbox, **admin user
> creation** `POST /admin/users` with a welcome email) · T4.14 role
> promote/demote · T4.15 admin audit log · T4.16 users CSV export. "A user's
> orders" stays deferred to M6. Same rules: tests every task, no AI trace.

### T4.12 — Session hardening: `authenticate` re-checks account status `effort:S`

**Why:** `authenticateAdmin` re-loads the user and rejects deleted/DISABLED
accounts every request, but the regular `authenticate` (used by `/me/*`,
`/auth/me`, `/auth/logout`) only `jwtVerify()`s — so a **deactivated or
GDPR-deleted customer keeps `/me/*` access until their access token expires
(~15m)**, and `getProfile` even returns the scrubbed tombstone. This completes
the T4.4/T4.6 guarantee.
**Target:** in `src/plugins/auth.plugin.ts`, make `authenticate` re-load
`findUserById(request.user.userId)` and throw `UnauthorizedError` if
`!user || user.deletedAt || user.status !== "ACTIVE"`. `authenticateOptional`
downgrades a deleted/DISABLED user to guest (`authUserId = undefined`).
**AC:** (1) a deactivated user's still-valid access token → 401 on `/me/profile`
on the very next request; (2) a GDPR-deleted user's token → 401 (no scrubbed
profile leaks); (3) an ACTIVE user is unaffected; (4) `authenticateOptional`
treats a disabled user as a guest (e.g. form submit not linked).
**DoD:** e2e (deactivate → old cookie → 401; delete → 401); the extra DB read
mirrors `authenticateAdmin`; green.

### T4.13 — Admin: change a user's email with re-verification `effort:M`

**Why:** email is immutable today (IDEA-4.1); support needs a safe way to fix it.
**Target:** `PATCH /admin/users/:id/email { email }` (admin-guarded): validate
format + uniqueness (409 on conflict), set the new email, **set
`emailVerifiedAt = null`**, and enqueue a verification email to the NEW address
(reuse the transactional-email queue). A public `GET /auth/verify-email/:token`
(token stored like the newsletter confirm token — a dedicated column or an
`OtpToken` with `purpose EMAIL_CHANGE`) marks `emailVerifiedAt = now`. Old
sessions stay valid (identity unchanged), but the email shows unverified until
confirmed.
**AC:** (1) valid change applies + nulls `emailVerifiedAt` + enqueues the mail;
(2) duplicate email → 409; invalid → 400; unknown id → 404; admin-only;
(3) the verify link sets `emailVerifiedAt`; an expired/invalid token → 400;
(4) no email change is applied without passing uniqueness.
**DoD:** e2e (change→unverified→verify→verified; conflict; bad token) + queue
add asserted; green; Swagger.

### T4.14 — Admin: role management (promote / demote ADMIN) `effort:M`

**Why:** only the seed/DB can mint an admin today (IDEA-4.2).
**Target:** `PATCH /admin/users/:id/role { role, password? }` (admin-guarded).
Promoting CUSTOMER→ADMIN **requires a `password`** (argon2id-hashed via the
existing `hashPassword`) because admin login is password-based; demoting
ADMIN→CUSTOMER is allowed but **guarded**: cannot demote yourself, cannot demote
the **last active admin** (transactional count, like deactivate/delete).
**AC:** (1) promote a customer with a password → role ADMIN + they can log in at
`/admin/auth/login`; (2) promote without a password → 400; (3) demote → CUSTOMER;
(4) demote yourself → 409; (5) demote the last active admin → 409; (6) admin-only,
unknown id → 404. Response never leaks `passwordHash`.
**DoD:** e2e for each AC (incl. the promoted admin logging in) + a repo
last-admin guard test; green; Swagger.

### T4.15 — Admin audit log `effort:M`

**Why:** record who did what for accountability (IDEA-4.3; feeds M9).
**Target:** Prisma `AuditLog { id, actorId?, action, targetType, targetId?,
metadata Json?, createdAt }` (+ migration, indexes on `createdAt`,
`actorId`/`action`). A small `recordAudit(actorId, action, targetType, targetId,
metadata?)` writer called from: user activate/deactivate/delete/role-change/
email-change and setting create/update/delete. Admin `GET /admin/audit-logs`
(paginated; filter by `actorId`/`action`/`targetType`), newest-first.
**AC:** (1) each guarded admin mutation writes exactly one audit row with the
actor + target + action; (2) the list paginates + filters; (3) admin-only;
(4) audit writes never block the primary action failing the request (best-effort
after success, inside the same request); (5) no secret/PII beyond ids in
`metadata`.
**DoD:** integration (each action writes a row; list filters) + e2e for the list;
green; Swagger tag `admin-audit`.

### T4.16 — Admin: users CSV export `effort:S`

**Why:** ops export (IDEA-4.5), like the form-submissions export.
**Target:** `GET /admin/users/export` (admin-guarded) → `text/csv` with columns
id, email, firstName, lastName, role, status, emailVerified, createdAt, and the
address/submission counts. Respects the same `q/role/status` filters as the list
(exports the filtered set, not paginated). Reuse the RFC-4180 `csvCell` helper.
**AC:** (1) returns a CSV with the header + one row per (filtered) user;
(2) filters apply; (3) admin-only; (4) no `passwordHash` in the output.
**DoD:** e2e (content-type, header, filter, no-secret) + green; Swagger.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-4.1: Admin email change with re-verification** — let an admin change a user's email (uniqueness + an OTP/verification round-trip so it isn't silently spoofed). · small–medium.
- **IDEA-4.2: Role management (promote/demote ADMIN)** — a guarded `PATCH role` with last-admin protection + audit; deferred since the owner's list didn't include it. · medium · security-sensitive.
- **IDEA-4.3: Admin audit log** — record who did what (deactivate/delete/settings change) with actor + timestamp; feeds M8 audit. · medium.
- **IDEA-4.4: A user's orders in the detail view** — the owner flagged this belongs to the orders milestone (M6); wire the `orders` panel into `GET /admin/users/:id` then. · deferred to M6.
- **IDEA-4.5: Bulk actions & CSV export of users** — like the form submissions export. · small.
- **IDEA-4.6: Settings as a content SINGLETON instead of a registry** — the alternative design; reuses M1 admin UI but loses typed backend access. · design decision.
- **IDEA-4.7: Multi-site/Space scope on settings + users** (MCP `08` point 11) — a nullable `siteId` from day one for future multi-project. · later.
- **IDEA-4.8: Rate-limit / notify on mass-deactivation** — ops safety. · small.

## Risks & open questions

1. **Settings design — registry vs content-SINGLETON.** Recommended: typed
   registry (this doc). Confirm before T4.7. (IDEA-4.6 is the alternative.)
2. **Email as identity.** Admin profile edit keeps email immutable (IDEA-4.1
   covers a safe change path). Confirm that's acceptable for launch.
3. **Delete semantics.** Soft-delete + PII scrub (not hard delete) to preserve
   order/submission history integrity. Confirm this satisfies the GDPR intent
   (right-to-erasure vs legal retention of order records — ties to M8 legal).
4. **Last-admin protection** is enforced on deactivate + delete; confirm the
   rule (≥1 ACTIVE admin always).
5. **Which settings groups are public** — general/branding/contact/social/legal
   are public; any admin-only groups (e.g. future integration keys) stay behind
   `/admin/settings`. Confirm the initial public whitelist.
