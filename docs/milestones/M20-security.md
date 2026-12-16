# Milestone M20 — Account Security: login-attempt log + 2FA (TOTP + WebAuthn) + login history (task breakdown)

> **STATUS: ✅ DONE** — all 15 tasks (T20.1–T20.15) built, tested, and committed
> per-task on `feat/account-security`. Full green gate (lint + typecheck + build +
> ~1100 tests + format). Awaiting owner OK to push + MR.

> The second Phase-B (platform/admin) milestone. Hardens **account sign-in** with
> a **generic, policy-driven security engine** — used by the back-office admin
> now, but built user-agnostic so it can be switched on for **all users or
> specific roles later, entirely from panel Settings** (owner requirement).
> Delivers: a durable **login-attempt log** (success + failure + reason + IP +
> device), a **soft per-account lockout** (OWASP-aligned), **two-factor auth**
> (TOTP + **WebAuthn/passkeys**, recovery codes), a **role-based 2FA policy**
> surfaced to the frontend (never a server lock), **trusted-device** skip,
> **step-up auth** for sensitive actions, anti-automation escalation, new-device
> alerts, a **GDPR retention** sweep, and dashboard security widgets. Builds on
> M9 auth, M10 secret-box + `notify()`, M4 Settings, and the M19 widget registry.

## Design north-star (owner decisions, 2026-08-13)

- **Generic engine, admin-wired now.** All security is modelled on `User`
  (role-agnostic), never "admin-only" in the schema. A **panel Settings policy**
  (`two_factor_policy`, per role) decides who may/must use 2FA. Enabling it for
  `CUSTOMER` or a specific `adminRole` later is a **config flip, no code change**.
- **Self-service lives at `/me/security/*`** guarded by `fastify.authenticate`
  (any active user — admins included, since an admin is a `User`). The
  **org-wide** login-attempt log lives at `/admin/security/*` behind `audit:read`.
- **No server-side hard lock for 2FA (owner: "قفل نکن").** The policy is
  **surfaced** to the frontend (`/me` + the login responses carry
  `twoFactor: { enabled, policy: "off"|"optional"|"required" }`); the frontend
  decides to force-redirect to enrollment, offer it, or defer.
- **TOTP via `otpauth`; WebAuthn via `@simplewebauthn/server`** (see Locked
  decisions for the rationale) — **no `qrcode` dependency** (frontend renders the
  QR from the `otpauth://` URI).
- **All 10 candidate ideas are IN scope** as tasks (owner: "همه رو بیار").

> ⚖️ **Staff-engineer note (size):** this is a large milestone (~22–30 dev-days /
> 15 tasks) because it folds every idea in. The tasks are ordered so a **core
> slice (T20.1–T20.8 + T20.15)** is independently shippable if you ever want to
> phase the **advanced slice (T20.9–T20.14)** into an M20.5 — but as requested the
> plan closes it all as M20.

## Recap — goal (from → to)

**From:** admin login is a single POST (`/admin/auth/login` → `loginAdmin` in
`src/services/admin-auth.service.ts`) — argon2 password → an immediate token pair
(`issueTokenPair`). Only protection: a generic error, a `10/10min` route limit, a
fire-and-forget `admin.login.succeeded/failed` ops email, and `RefreshToken` rows
with `ipAddress`/`userAgent`. Customer login is OTP/Google (`auth.service.ts`).
**No** persisted attempt log, **no** second factor, **no** lockout, **no**
self-service login history / session list, **no** policy.

**To:** a generic `LoginAttempt` table; a soft lockout; TOTP + WebAuthn 2FA
(secrets encrypted via the M10 secret-box; recovery codes hashed + single-use); a
role-based policy in Settings surfaced to the frontend; a two-step login
(`…/login` → `{ twoFactorRequired, challengeToken }` → `POST /auth/2fa`) wired for
**both** admin-password and customer-OTP first factors; trusted-device skip;
step-up re-auth; anti-automation; new-device alerts; a retention sweep; and
`security.*` dashboard widgets.

**Effort:** ~22–30 dev-days across 15 tasks. **Deps:** M9 auth + RBAC, M10
secret-box + `notify()` + events registry, M4 Settings, M16 sweep-worker pattern,
M19 widget registry. **New runtime deps (justified):** `otpauth`,
`@simplewebauthn/server`. **No new env var** (issuer/policy/thresholds in
Settings; secrets in the DB, encrypted).

## Entry criteria

- M19 merged to `main` (done — MR !33, `f431580`). Baseline green (181 files / 1021 tests).
- Reusable: `loginAdmin`/`issueTokenPair`/`authenticateAdmin` + `fastify.authenticate`
  (`src/plugins/auth.plugin.ts`); customer `auth.service.ts` OTP verify; secret-box
  (`encryptSecret`/`decryptSecret`); `notify()` + events registry (count 20,
  `registry.test.ts`); Settings registry (`settings.service.ts`); `recordAudit`;
  the M16 repeatable-sweep worker pattern; the M19 `defineDashboardWidget` registry;
  the hand-authored-migration flow.

## Exit criteria = Milestone DoD (expanded)

- [ ] **Generic** `LoginAttempt` records every sign-in attempt (any factor/context)
      with email + `userId?` + success + reason + method + IP + UA; never stores a
      password/secret/recovery plaintext.
- [ ] `GET /admin/security/login-attempts` (`audit:read`) = the org-wide, filterable
      log; `GET /me/security/login-history` = the acting user's own attempts.
- [ ] Soft, temporary, OWASP-aligned **lockout** per `(email, IP)` from the log
      (thresholds in Settings, self-healing, generic 401, deduped ops alert).
- [ ] **TOTP + WebAuthn 2FA**, self-service at `/me/security/*` for **any** user;
      secret encrypted at rest; recovery codes hashed + single-use; **role policy**
      (`off|optional|required`) resolved from Settings and **surfaced** (never a
      server lock).
- [ ] **Two-step login** wired for admin-password **and** customer-OTP first
      factors, exchanging a purpose-scoped `challengeToken` at `POST /auth/2fa` for
      the token pair (TOTP, recovery code, or WebAuthn assertion); the challenge is
      unusable as an access token.
- [ ] **Trusted-device** skip (signed, revocable), **step-up** re-auth for
      sensitive ops, **anti-automation** escalation, **new-device** alert,
      **retention** sweep, and `security.*` **dashboard widgets**.
- [ ] `notify()` events added: `auth.2fa_enabled`, `auth.2fa_disabled`,
      `auth.recovery_code_used`, `auth.login.locked`, `auth.new_device`;
      `registry.test.ts` count 20 → 25.
- [ ] Seed the `security` Settings group; OpenAPI `security` + `admin-security`
      tags + docs-test; full HTTP e2e; full green gate; docs (README, this doc) +
      MCP + memory; **no AI trace**; push + MR.

## Task dependency order

```
T20.1 (schema: LoginAttempt + User 2FA cols + RecoveryCode + repos + migration)     ← foundation
   ├─ T20.2 (attempt recording + admin-wide log read API [audit:read])              ← 20.1
   │     └─ T20.3 (soft lockout + auth.login.locked + security-settings reader)      ← 20.1,20.2
   ├─ T20.4 (TOTP core [otpauth] + recovery codes [pure] + RFC vectors)             ← none
   │     ├─ T20.5 (role 2FA policy resolver + surface to frontend, NO hard lock)     ← 20.4
   │     └─ T20.6 (self-service 2FA API /me/security/2fa + enabled/disabled events)  ← 20.1,20.4
   │            └─ T20.7 (two-step login: admin+customer → /auth/2fa + guard)        ← 20.5,20.6
   │                   ├─ T20.9  (WebAuthn/passkeys factor)                          ← 20.7
   │                   ├─ T20.10 (trusted-device "remember this browser")            ← 20.7
   │                   └─ T20.11 (step-up re-auth for sensitive actions)             ← 20.7
   ├─ T20.8 (login history self + session list/revoke)                              ← 20.1
   ├─ T20.12 (anti-automation: PoW escalation + optional CAPTCHA hook)              ← 20.2,20.3
   ├─ T20.13 (new-device alert + retention prune worker)                           ← 20.1,20.2
   └─ T20.14 (dashboard security widgets, M19 registry)                            ← 20.1,20.2
          └─ T20.15 (seed + OpenAPI + docs-test + full e2e + green gate + close)    ← all
```

## Effort roll-up

| Task   | Title                                                               | Effort |
| ------ | ------------------------------------------------------------------- | ------ |
| T20.1  | Schema: `LoginAttempt` + User 2FA cols + `RecoveryCode` + repos     | M      |
| T20.2  | Attempt recording + admin-wide log read API (`audit:read`)          | M      |
| T20.3  | Soft per-account lockout + `auth.login.locked` + security Settings  | M      |
| T20.4  | TOTP core (`otpauth`) + recovery codes (pure) + RFC vectors         | M      |
| T20.5  | Role-based 2FA policy resolver + surface to frontend (no lock)      | S–M    |
| T20.6  | Self-service 2FA API `/me/security/2fa` (setup/enable/…/disable)    | L      |
| T20.7  | Two-step login (admin + customer → `/auth/2fa`) + challenge guard   | L      |
| T20.8  | Login history (self) + session list/revoke                          | M      |
| T20.9  | WebAuthn / passkeys factor (`@simplewebauthn/server`)               | L      |
| T20.10 | Trusted-device "remember this browser" (signed, revocable)          | M      |
| T20.11 | Step-up re-auth for sensitive actions                               | M      |
| T20.12 | Anti-automation: proof-of-work escalation + optional CAPTCHA hook   | M      |
| T20.13 | New-device alert + attempt-log retention prune worker               | M      |
| T20.14 | Dashboard security widgets (failed_logins, lockouts, recent_logins) | S–M    |
| T20.15 | Seed + OpenAPI + docs-test + full e2e + green gate + docs close-out | M      |

## 🔔 Notifications sweep (milestone-wide)

- **Existing (reuse):** `admin.login.succeeded` / `admin.login.failed` (ops).
- **New — to the account owner (user audience, their own email):**
  `auth.2fa_enabled`, `auth.2fa_disabled` (a strong "someone turned off your 2FA"
  signal), `auth.recovery_code_used`, `auth.new_device` ("a new device signed in").
- **New — to ops (admin audience):** `auth.login.locked`.
- **No-notify (by decision):** per-failure emails beyond the existing ones; session
  revoke; step-up prompts; trusted-device enrolment (all self-serve / high-volume).

## ✅ Locked decisions (owner, 2026-08-13)

1. **Scope now = admin; engine generic + panel-configurable** for all users /
   specific roles later. Self-service `/me/security/*` for any user; org log at
   `/admin/security/*` (`audit:read`).
2. **Policy is panel-driven + frontend-surfaced, never a server lock.** Settings
   `two_factor_policy` = per-role `off|optional|required`; the login + `/me`
   responses carry `{ enabled, policy }` so the frontend forces / offers / defers.
3. **TOTP via `otpauth`** (small, zero-dependency, TS-native, audited — constant-
   time compare + base32 + URI for free; safer than hand-rolling an account-gating
   primitive). **WebAuthn via `@simplewebauthn/server`** (WebAuthn cannot be safely
   hand-rolled — CBOR/COSE/attestation). **No `qrcode` dep** — frontend renders the
   QR. RFC 6238 vectors kept as a regression guard.
4. **Recovery codes:** 10 × `xxxxx-xxxxx` (crypto-random), sha256-hashed, single-use,
   shown once at enable / regenerate.
5. **Lockout (OWASP-aligned):** soft + temporary + self-healing, per `(email, IP)`,
   default **5 failures / 15-minute window** (never a permanent lock — DoS-safe),
   thresholds in Settings.
6. **GDPR retention IN scope:** a prune worker + `security_log_retention_days`
   (default 180) so IP data doesn't accumulate forever.
7. **All 10 candidate ideas are tasks** (WebAuthn, trusted-device, step-up,
   anti-automation, new-device alert, retention, customer-2FA-readiness, widgets,
   role-policy, digest → the digest folds into T20.13/close as an optional event).

**Confirmed (owner, 2026-08-13, round 2):**

8. **Everything in one M20, in order** (no split to M20.5).
9. **Deps approved:** `otpauth` + `@simplewebauthn/server` (confirmed best-in-class;
   no better alternative).
10. **WebAuthn RP-ID / origin come from a per-instance Setting**
    (`security_webauthn_rp_id`, `security_webauthn_origin`) — never env — because the
    white-label backend serves multiple domains.
11. **Customer 2FA default = `off`** (engine built + switch-on-ready, not enabled).
12. **Step-up is policy-driven, not a curated list:** when the acting admin's 2FA
    policy is **`required`**, step-up gates **every** admin mutating action (the whole
    write surface sits behind the recent-auth wall); when `optional`/`off`, step-up is
    a no-op (or applies only to the highest-risk ops). (Owner: "اگه برای ادمین الزامی
    بود همه چی باید پشت دیوار این باشه".)

---

### T20.1 — Schema: `LoginAttempt` + User 2FA cols + `RecoveryCode` + repos `effort:M` · deps: M19

**Goal / why:** the persistence spine — a **generic** attempt log + the 2FA state
columns, so every later task has real storage. Named user-agnostically so it
serves customers later, not just admins.
**Personas:** 🗄️ Data · 🔒 Security · 🏛️ Architect
**Current state:** no attempt log; `User` has no 2FA fields; `RefreshToken` carries IP/UA.
**Target state:**

- `LoginAttempt` model (migration `add_account_security`): `id`, `email`
  (lowercased snapshot), `userId String?` (FK User `SetNull`), `success Boolean`,
  `failureReason String?` (`bad_password|unknown_account|inactive|twofa_failed|locked|rate_limited`),
  `method String` (`password|otp|google|totp|recovery|webauthn`), `context String`
  (`admin|customer` — future-proofs multi-surface), `ipAddress String?`,
  `userAgent String?`, `createdAt`; `@@index([email, createdAt])`,
  `@@index([userId, createdAt])`, `@@index([createdAt])`, `@@index([success, createdAt])`.
- `User` columns: `twoFactorSecret String?` (secret-box blob), `twoFactorPendingSecret String?`,
  `twoFactorEnabledAt DateTime?`, `twoFactorLastStep Int?` (TOTP replay guard).
- `RecoveryCode` model: `id`, `userId` (FK `Cascade`), `codeHash` (sha256),
  `usedAt DateTime?`, `createdAt`; `@@index([userId])`.
- `User` relations: `loginAttempts LoginAttempt[]`, `recoveryCodes RecoveryCode[]`.
- Repos: `src/repositories/login-attempt.repository.ts` (create; list filtered/paginated;
  `countRecentFailures(email, ip, since)`; `deleteOlderThan(date)` for T20.13),
  `src/repositories/two-factor.repository.ts` (set/clear pending+secret, set
  enabledAt, bump lastStep, replace recovery codes, find+consume a code).

**Affected files (likely):** `prisma/schema.prisma` (+ migration `add_account_security`),
`src/repositories/login-attempt.repository.ts` (new), `src/repositories/two-factor.repository.ts`
(new), `test/helpers/db.ts` (add `login_attempts` + `recovery_codes` to truncate).

**Acceptance Criteria (AC):**

1. Migration applies; `migrate status` no-drift; a follow-up `migrate diff` is empty.
2. `createLoginAttempt` persists all fields; `listLoginAttempts` filters
   `email`/`success`/`userId`/`context`, paginates (default 20, cap 100), newest-first.
3. `countRecentFailures(email, ip, since)` counts only `success=false` in the window
   for that email **and** IP.
4. `RecoveryCode` stores a hash (never plaintext); `consumeRecoveryCode` flips
   `usedAt` atomically, true exactly once per code.
5. `deleteOlderThan(date)` removes only attempts strictly older than `date`.
6. 🔒 No column stores a password / raw recovery code / plaintext TOTP secret;
   `twoFactor*Secret` hold only secret-box blobs; `LoginAttempt.userId` nulls on
   user delete (trail survives).

**DoD:** all ACs test-verified (integration); migration applies + no drift; typed;
no `any`; green gate; no AI trace.
**Test notes:** seed attempts across emails/IPs/times → filter + window counts;
recovery consume single-use. **Risks:** IP = personal data (→ T20.13 retention);
long UA (`Text`); window-boundary clock.

---

### T20.2 — Attempt recording + admin-wide log read API `effort:M` · deps: T20.1

**Goal / why:** every sign-in leaves a durable, queryable trail — the owner's
core ask — without weakening anti-enumeration.
**Personas:** 🔒 Security · 🌐 API · 📊 Product
**Current state:** failures are only a fire-and-forget email; no read endpoint.
**Target state:**

- A generic `src/services/security/login-attempt.service.ts` (`recordAttempt(...)`,
  best-effort like `recordAudit` — a write failure never blocks login).
- Wire `loginAdmin` to record **every** outcome (unknown/inactive/bad-password/success,
  `context="admin"`). (Customer paths are wired in T20.7.)
- `GET /admin/security/login-attempts?email=&success=&context=&page=&pageSize=` —
  capability **`audit:read`**; `{ items:[{email,success,failureReason,method,context,ipAddress,userAgent,at}], page,pageSize,total }`; `private,no-store`.
- New `src/controllers/admin-security.controller.ts`, `src/routes/admin/security.routes.ts`
  registered `/admin/security` in `routes/admin/index.ts`; `src/models/security.schemas.ts`.

**Affected files:** `admin-auth.service.ts`, `security/login-attempt.service.ts` (new),
`admin-security.controller.ts` (new), `admin/security.routes.ts` (new) + `admin/index.ts`,
`security.schemas.ts` (new).

**Acceptance Criteria (AC):**

1. Each login outcome writes exactly one row with correct `success`/`failureReason`/`method`;
   a success sets `userId`.
2. A failure against an unknown email still records (`userId=null`, `unknown_account`),
   while the response stays the identical generic 401 (no status/body/timing leak).
3. `GET …/login-attempts` for SUPER_ADMIN (`audit:read`) paginates + filters;
   EDITOR/SUPPORT → 403; guest → 401.
4. A DB failure while recording does not change the login result (swallowed + logged).
5. 🔒 No password/secret in the response; admin cookie-secured; `private`.

**DoD:** ACs test-verified (integration each outcome → row; e2e capability + filters);
best-effort recording; typed; green gate; no AI trace.
**Test notes:** assert one row per outcome; e2e roles/filters. **Risks:** double-record
— record only in the service, one call site per outcome.

---

### T20.3 — Soft per-account lockout + `auth.login.locked` + security Settings `effort:M` · deps: T20.1, T20.2

**Goal / why:** blunt targeted brute force per account/IP (the route limit is
coarse + shared), using the log as the counter — OWASP-aligned, DoS-safe.
**Personas:** 🔒 Security · ⚙️ DevOps · 🌐 API
**Current state:** only the global `10/10min` route limit.
**Target state:**

- Before verifying the password in `loginAdmin`, `countRecentFailures(email, ip, since)`
  over `security_lockout_minutes`; if `>= security_max_failures`, short-circuit with
  the **generic 401**, record a `locked` attempt, fire `auth.login.locked` (ops,
  deduped per email+window). A success clears the streak (window ages out).
- `src/services/settings/security-settings.ts` typed reader — `security_max_failures`
  (default **5**), `security_lockout_minutes` (default **15**), clamped to sane
  minimums (never 0). Same gate reused at `/auth/2fa` (T20.7) for `twofa_failed`.

**Affected files:** `admin-auth.service.ts`, `settings/security-settings.ts` (new),
`notifications/events/ops.events.ts` (`auth.login.locked`), `security/login-attempt.service.ts`.

**Acceptance Criteria (AC):**

1. After `security_max_failures` failures for `(email, IP)` in the window, the next
   attempt — **even with the correct password** — returns the generic 401 + records `locked`.
2. The lock lifts once failures age out (a success then works); another IP is not
   locked by this IP's failures.
3. `auth.login.locked` fires to ops **once** per email+window (deduped), not per blocked attempt.
4. Threshold Settings change behavior with no redeploy; unset → the defaults;
   a misconfigured 0 clamps to the minimum.
5. 🔒 The lockout response is byte-identical to a normal bad-password 401 (no
   "locked" enumeration); counter is per `(email, IP)`.

**DoD:** ACs test-verified (integration: N fails → lock → correct-pw-still-401 →
window passes → success); Settings-driven defaults; dedupe; typed; green; no AI trace.
**Test notes:** manipulate seeded `createdAt` to simulate the window. **Risks:**
CGNAT (mitigate: short window + email+IP, not IP-alone); Settings→0 (clamp).

---

### T20.4 — TOTP core (`otpauth`) + recovery codes (pure) + RFC vectors `effort:M` · deps: none

**Goal / why:** the cryptographic heart — a vetted TOTP + recovery-code engine so
the 2FA API is thin wiring.
**Personas:** 🔒 Security · 🏛️ Architect · 🧪 QA
**Current state:** no `otpauth`/`qrcode` dep.
**Target state:** add `otpauth` (runtime dep). `src/lib/security/totp.ts` wraps it:
`generateTotpSecret()` (base32), `otpauthUri({secret,accountName,issuer})`,
`verifyTotp(secret, code, { window:1, lastStep? })` → `{ ok, step }` with a
**replay guard** (reject `step <= lastStep`). `src/lib/security/recovery-codes.ts`
(pure): `generateRecoveryCodes(n=10)` → `{ plain[], hashes[] }` (`xxxxx-xxxxx`,
crypto-random, sha256), `hashRecoveryCode(code)` (normalize case/dashes → sha256).

**Affected files:** `package.json` (`otpauth`), `src/lib/security/totp.ts` (new),
`src/lib/security/recovery-codes.ts` (new), `*.test.ts` for both.

**Acceptance Criteria (AC):**

1. `verifyTotp` accepts a code generated for the current step and ±1 step (skew);
   rejects a code two steps away. Cross-checked against the **RFC 6238 Appendix-B**
   vectors via `otpauth`.
2. **Replay guard:** with `lastStep=s`, any `step <= s` is rejected; a fresh step
   returns `step` for the caller to persist.
3. `otpauthUri` includes `secret`, percent-encoded `issuer`, `algorithm=SHA1`,
   `digits=6`, `period=30`.
4. `generateRecoveryCodes(n)` → `n` unique codes; `hashRecoveryCode` is
   case/dash-insensitive + stable; plaintext not derivable from the hash.
5. 🔒 All randomness from `crypto`/`otpauth` (no `Math.random`); code compare is
   constant-time (via `otpauth`).

**DoD:** ACs test-verified (unit: vectors, skew, replay, URI, recovery); `otpauth`
pinned; pure wrappers; typed; green; no AI trace.
**Test notes:** RFC-vector test is the anchor. **Risks:** `otpauth` API/version pin;
recovery format collisions (assert uniqueness).

---

### T20.5 — Role-based 2FA policy resolver + surface to frontend `effort:S–M` · deps: T20.4

**Goal / why:** make 2FA **panel-configurable per role** and tell the frontend the
posture — **without** the server ever blocking (owner: "قفل نکن").
**Personas:** 🔒 Security · 📊 Product · 🎨 UX · ⚙️ DevOps
**Current state:** none.
**Target state:**

- Settings `two_factor_policy` (TEXT holding JSON) keyed by role/adminRole →
  `off|optional|required`, e.g. `{ "SUPER_ADMIN":"required", "ADMIN":"optional", "CUSTOMER":"off" }`.
  `src/services/security/two-factor-policy.ts` — `resolvePolicyFor(user)` returns the
  effective mode (most-specific: `adminRole` > `role` > default `off`).
- Surface `twoFactor: { enabled, policy }` in: the admin `/admin/auth/me` +
  `/admin/me` responses, the customer `/me/profile` (or `/me`), and the login
  responses (so the frontend can force-redirect on `required`, prompt on
  `optional`, or ignore on `off`). **No endpoint is gated** by the policy.

**Affected files:** `settings/security-settings.ts`, `security/two-factor-policy.ts`
(new), `admin-auth.controller.ts` / `me.routes.ts` / profile controller, `security.schemas.ts`.

**Acceptance Criteria (AC):**

1. `resolvePolicyFor` returns the role's mode; `adminRole` overrides `role`; unknown → `off`.
2. `/me`-style responses include `{ enabled, policy }`; changing `two_factor_policy`
   in Settings changes the surfaced value with no redeploy; malformed JSON → safe default (`off`).
3. A `required` policy **does not** block any request server-side (a non-enrolled
   admin still gets a full session) — only the flag changes.
4. 🔒 The policy read is admin/self-scoped; no way to read another user's 2FA secret via it.

**DoD:** ACs test-verified (unit resolver + integration surfacing); no server gating;
typed; green; no AI trace.
**Test notes:** unit the precedence matrix; integration assert the flag flips with Settings.
**Risks:** JSON-in-TEXT parsing (guard); precedence ambiguity (document adminRole>role).

---

### T20.6 — Self-service 2FA API `/me/security/2fa` `effort:L` · deps: T20.1, T20.4

**Goal / why:** let **any** authenticated user enroll + manage TOTP 2FA — generic,
so admins use it now and customers can later.
**Personas:** 🔒 Security · 🌐 API · 🎨 UX
**Current state:** none.
**Target state:** `src/services/security/two-factor.service.ts` + endpoints under
`/me/security/2fa` (`preHandler: fastify.authenticate`, self-scoped to `request.authUserId`):

- `POST /2fa/setup` → new secret, stored **encrypted** in `twoFactorPendingSecret`
  (not enabled), returns `{ otpauthUri, secret }`.
- `POST /2fa/enable` `{ code }` → verifies vs the pending secret → pending→`twoFactorSecret`,
  sets `twoFactorEnabledAt` + `twoFactorLastStep`, generates + returns recovery codes
  **once**, fires `auth.2fa_enabled`. Wrong/absent-pending → 400.
- `GET /2fa` → `{ enabled, enabledAt, recoveryCodesRemaining }` (never the secret).
- `POST /2fa/recovery-codes/regenerate` `{ password?, code }` → verifies a valid
  code (and password if the user has one) → replaces the set, returns new codes once.
- `POST /2fa/disable` `{ password?, code }` → verifies code (+ password if set) →
  clears secret/enabledAt/lastStep + recovery codes, fires `auth.2fa_disabled`. Audit
  `account.2fa.enable/disable`.

**Affected files:** `security/two-factor.service.ts` (new), a self-service
`src/controllers/account-security.controller.ts` (new) + `src/routes/me-security.routes.ts`
(new, registered under `/me/security`), `security.schemas.ts`, `notifications/events/*`.

**Acceptance Criteria (AC):**

1. `setup` returns a valid URI + base32 and persists an **encrypted** pending secret;
   status still `enabled:false`.
2. `enable` with a code from the pending secret flips `enabled:true`, returns `N`
   recovery codes once, fires `auth.2fa_enabled`; wrong code → 400, stays off; no
   pending → 400.
3. `disable`/`regenerate` require a valid code (+ password when the account has one);
   wrong → 400; disable fully clears 2FA + fires `auth.2fa_disabled`.
4. Replay: reusing the same code/step immediately after `enable` is rejected.
5. 🔒 No endpoint returns the secret or a code hash; recovery plaintext only in
   `enable`/`regenerate` bodies; strictly self-scoped (cannot touch another user's 2FA);
   `private,no-store`; works for an admin **or** a customer identically.

**DoD:** ACs test-verified (integration setup→enable→status→regenerate→disable +
negatives); DB column asserted encrypted; typed; green; no AI trace.
**Test notes:** drive TOTP from T20.4 at a fixed clock; assert the column decrypts to
the base32. **Risks:** stale pending secret (clear on enable/disable); customers
without a password (make password optional when `passwordHash` is null).

---

### T20.7 — Two-step login (admin + customer → `/auth/2fa`) + challenge guard `effort:L` · deps: T20.5, T20.6

**Goal / why:** enforce the second factor at sign-in for **both** first factors,
proving the engine is generic (delivers customer-2FA-readiness, IDEA-20.7).
**Personas:** 🔒 Security · 🌐 API · 🎨 UX
**Current state:** admin/customer logins issue tokens immediately.
**Target state:**

- After the first factor verifies (admin password in `loginAdmin`; customer OTP in
  `auth.service.ts`), if `twoFactorEnabledAt` is set → **don't** issue tokens; mint a
  short-lived signed **challenge** (`fastify.jwt.sign({ userId, purpose:"2fa" }, { expiresIn:"5m" })`)
  and return `{ twoFactorRequired:true, challengeToken }` (200, no auth cookie). No
  2FA → tokens as today (back-compat).
- `POST /auth/2fa` `{ challengeToken, code? }` (generic, both surfaces) → verifies the
  challenge (valid, unexpired, `purpose==="2fa"`, user ACTIVE + 2FA-on), verifies a
  **TOTP** (replay-guarded) **or** single-use **recovery code** → issues the token
  pair, records a `success` attempt (`method=totp|recovery`), bumps `lastStep`/consumes
  the code, fires `auth.recovery_code_used` on a recovery login. Failure → `twofa_failed`
  attempt + generic 401. Rate-limited (`10/10min`) + covered by the T20.3 lockout.
- `authenticateAdmin` **and** `authenticate`/`authenticateOptional` reject a
  `purpose:"2fa"` token — a challenge can never act as an access token.

**Affected files:** `admin-auth.service.ts`, `auth.service.ts` (customer),
`controllers/{admin-auth,auth}.controller.ts`, `routes/{admin/auth,auth}.routes.ts`
(POST `/auth/2fa`), `plugins/auth.plugin.ts` (purpose guard), `admin.schemas.ts`/`auth.schemas.ts`.

**Acceptance Criteria (AC):**

1. A non-2FA admin **and** a non-2FA customer log in exactly as today (one step).
2. A 2FA user's first-factor call returns `{ twoFactorRequired:true, challengeToken }`
   with **no** auth cookie set.
3. `/auth/2fa` + valid TOTP issues the pair + a `success` attempt (`method=totp`);
   wrong/expired code → generic 401 + `twofa_failed`.
4. A valid recovery code logs in, is consumed (single-use, `method=recovery`),
   decrements remaining, fires `auth.recovery_code_used`; reuse → 401.
5. The `challengeToken` is rejected by every admin/customer auth guard; an expired
   challenge (>5 min) → 401.
6. Replay: reusing the same TOTP step after a first success is rejected.
7. 🔒 Generic errors; challenge holds no secret; rate-limited + lockout-covered;
   every outcome recorded.

**DoD:** ACs test-verified (e2e: non-2FA admin+customer, 2FA happy, recovery, bad/expired,
challenge-as-access rejected); purpose-scoped JWT enforced everywhere; typed; green; no AI trace.
**Test notes:** the auth anchor — seed a 2FA admin **and** a 2FA customer. **Risks:**
the purpose claim must be checked in **all** JWT-verify sites; no cookie on the challenge response.

---

### T20.8 — Login history (self) + session list/revoke `effort:M` · deps: T20.1

**Goal / why:** give each user visibility + control over their own account — recent
sign-ins and active devices.
**Personas:** 📊 Product · 🔒 Security · 🌐 API · 🎨 UX
**Current state:** no self login-history; sessions listed nowhere; only logout/logout-all.
**Target state (all `/me/security`, self-scoped, `fastify.authenticate`):**

- `GET /login-history` → the acting user's own `LoginAttempt` rows (success + failed,
  capped, newest-first).
- `GET /sessions` → the user's active (non-revoked, unexpired) `RefreshToken` rows
  `{ id, ipAddress, userAgent, createdAt, current }` (`current` flagged when resolvable
  from the refresh cookie, else omitted).
- `DELETE /sessions/:id` → revoke one of the user's own sessions (404 if not theirs);
  `POST /sessions/revoke-others` → revoke all but current.
- Repo: `listActiveRefreshTokensForUser(userId)`, `revokeRefreshTokenForUser(id, userId)`.

**Affected files:** `security/session.service.ts` (new), `refresh-token.repository.ts`,
`account-security.controller.ts`, `me-security.routes.ts`.

**Acceptance Criteria (AC):**

1. `login-history` returns only the acting user's own attempts (never another's), newest-first.
2. `sessions` lists active sessions with IP/device/created; current flagged; revoked/expired excluded.
3. `DELETE /sessions/:id` revokes the user's own session (a later refresh with it fails);
   another user's id → 404 (no cross-user bleed).
4. `revoke-others` leaves exactly the current session.
5. 🔒 Every endpoint self-scoped to `authUserId`; `private,no-store`; no token hash/secret in responses.

**DoD:** ACs test-verified (integration: history-self-only; session list/revoke/others;
cross-user 404); typed; green; no AI trace.
**Test notes:** two users with attempts + sessions → isolation both ways. **Risks:**
identifying "current" (may need the refresh cookie; omit rather than guess).

---

### T20.9 — WebAuthn / passkeys factor `effort:L` · deps: T20.7

**Goal / why:** a phishing-resistant second factor (hardware keys / platform
passkeys) alongside TOTP (IDEA-20.2).
**Personas:** 🔒 Security · 🌐 API · 🎨 UX · 🏛️ Architect
**Current state:** none.
**Target state:** add `@simplewebauthn/server`. `WebAuthnCredential` model
(migration `add_webauthn`): `id`, `userId` (FK `Cascade`), `credentialId` (unique),
`publicKey` (bytes/base64), `counter Int`, `transports String?`, `label String?`,
`createdAt`, `lastUsedAt DateTime?`. Endpoints under `/me/security/webauthn`
(self-scoped): `POST /register/options` + `POST /register/verify` (enroll a
credential, challenge held server-side short-lived), `GET /` (list), `DELETE /:id`.
Login: `/auth/2fa` also accepts a **WebAuthn assertion** (`POST /auth/2fa/webauthn/options`

- the assertion in the `/auth/2fa` body) as an alternative to a TOTP/recovery code,
  verified + counter-checked (clone detection). WebAuthn counts as "2FA enabled" for
  the policy/challenge if the user has ≥1 credential.

**Affected files:** `package.json`, `prisma/schema.prisma` (+ migration),
`repositories/webauthn.repository.ts` (new), `security/webauthn.service.ts` (new),
`account-security.controller.ts` / `admin-security` wiring, `auth` 2fa handler, schemas.

**Acceptance Criteria (AC):**

1. Registration issues options with a fresh challenge and verifies the attestation;
   a credential row is stored (public key + counter); the challenge is single-use + expiring.
2. A registered credential lets the user complete `/auth/2fa` via an assertion
   (no TOTP needed); the signature + RP-ID + origin are verified.
3. **Clone/replay detection:** an assertion with a `counter` ≤ the stored counter is
   rejected; a valid one advances the counter + sets `lastUsedAt`.
4. `GET`/`DELETE` are self-scoped; deleting the last factor while policy=`required`
   still doesn't hard-lock (surfaces `enabled:false`).
5. 🔒 Only the public key + counter are stored (never a private key); RP-ID/origin
   validated against config; challenges are per-session, short-lived, single-use.

**DoD:** ACs test-verified (integration with `@simplewebauthn/server` test helpers /
mocked authenticator); migration no-drift; typed; green; no AI trace.
**Test notes:** use the library's verification with a fixture authenticator. **Risks:**
RP-ID/origin config (a Setting, not env); attestation formats (accept "none").

---

### T20.10 — Trusted-device "remember this browser" `effort:M` · deps: T20.7

**Goal / why:** let a user skip the 2FA step on a known device for N days,
revocably (IDEA-20.9) — usability without dropping security.
**Personas:** 🔒 Security · 🎨 UX · 🌐 API
**Current state:** none.
**Target state:** `TrustedDevice` model (migration `add_trusted_device`): `id`,
`userId` (FK `Cascade`), `tokenHash` (sha256 of a random device token), `label`,
`ipAddress?`, `userAgent?`, `expiresAt`, `revokedAt DateTime?`, `createdAt`,
`lastUsedAt`. On `/auth/2fa` success with `rememberDevice:true`, mint a random device
token → store the hash → set an httpOnly, signed, `SameSite=Strict` cookie
(`trusted_device`), TTL = `security_trusted_device_days` (default 30). On a
subsequent login, if the first factor passes **and** a valid, non-revoked,
non-expired trusted-device cookie matches → skip the challenge (issue tokens
directly), recording `method=password`+`trusted_device` context. Self-service
`GET /me/security/trusted-devices` + `DELETE /:id` + `revoke-all`.

**Affected files:** `prisma/schema.prisma` (+ migration), `repositories/trusted-device.repository.ts`
(new), `security/trusted-device.service.ts` (new), `admin-auth.service.ts`/`auth.service.ts`
(skip logic), `me-security.routes.ts`, `settings/security-settings.ts`.

**Acceptance Criteria (AC):**

1. Opting in at `/auth/2fa` sets a signed httpOnly `trusted_device` cookie + a hashed
   row; the next login on that device skips the challenge.
2. A trusted-device login is still recorded (attempt row) + still subject to lockout.
3. Revoking a device (or it expiring) forces the 2FA step again on that device.
4. The cookie value is opaque (only a hash is stored); a forged/expired/revoked cookie
   is ignored (falls back to the challenge), never errors.
5. 🔒 `SameSite=Strict`, httpOnly, `Secure` in prod, signed; the cookie alone can't
   authenticate (it only skips the _second_ factor, never the first); TTL from Settings.

**DoD:** ACs test-verified (integration: opt-in→skip→revoke→re-challenge; forged cookie
ignored); migration no-drift; typed; green; no AI trace.
**Test notes:** simulate the cookie across two logins. **Risks:** never let the device
cookie substitute for the first factor; bound the row count per user.

---

### T20.11 — Step-up re-auth for sensitive actions `effort:M` · deps: T20.7

**Goal / why:** re-verify the user right before high-risk ops even within an open
session (IDEA-20.5) — limits damage from a hijacked live session. **Policy-driven
(owner decision):** when the acting admin's 2FA policy is `required`, the **entire
admin write surface** sits behind the recent-auth wall — not just a curated few.
**Personas:** 🔒 Security · 🌐 API · 🏛️ Architect
**Current state:** a valid session can perform any permitted action indefinitely.
**Target state:** a `requireRecentAuth()` preHandler + a **policy-aware** enforcement:

- The preHandler requires proof of a recent factor — a fresh `login`/`/auth/2fa`
  within `security_step_up_max_age_minutes` (default 10), or a just-supplied step-up
  token from `POST /me/security/step-up` (`{ code | password }` → a short-lived signed
  `purpose:"step-up"` token / cookie).
- **Enforcement is tied to policy:** if `resolvePolicyFor(admin) === "required"`, the
  guard is enforced on **every admin mutating route** (POST/PATCH/PUT/DELETE under
  `/admin/*`) — the whole write surface is walled. If `optional`/`off`, the guard is a
  no-op except on the always-sensitive core (admin-role change, user delete,
  secret/settings rotation, `2fa/disable`), which are walled regardless.
- Wired via a shared preHandler applied at the admin route-group level (respecting the
  policy at request time), so a future policy flip needs no route edits.

**Affected files:** `plugins/auth.plugin.ts` (`requireRecentAuth` decorator),
`security/step-up.service.ts` (new), `me-security.routes.ts` (`/step-up`), the guarded
admin routes, `settings/security-settings.ts`.

**Acceptance Criteria (AC):**

1. A guarded op without recent auth → 401/403 `STEP_UP_REQUIRED`; after `POST /step-up`
   with a valid code/password, the same op succeeds within the window.
2. The step-up proof expires after `security_step_up_max_age_minutes`; a later guarded
   op requires stepping up again.
3. Step-up for a 2FA user requires a TOTP/WebAuthn factor (not just the password);
   for a non-2FA admin, the password suffices.
4. **Policy-aware:** for an admin whose policy is `required`, **every** admin mutation
   (POST/PATCH/PUT/DELETE under `/admin/*`) demands recent auth; a read (GET) never
   does; for `optional`/`off` only the always-sensitive core is walled.
5. 🔒 The step-up token is purpose-scoped (`"step-up"`, unusable as an access token),
   short-lived, and bound to the user; a failed step-up records a `twofa_failed`/`bad_password` attempt.

**DoD:** ACs test-verified (e2e: guarded op → step-up → succeed; expiry; 2FA vs non-2FA);
typed; green; no AI trace.
**Test notes:** apply to one real sensitive route (admin-role change) as the anchor.
**Risks:** don't over-apply (UX); ensure the guard composes after `authenticateAdmin`.

---

### T20.12 — Anti-automation: proof-of-work escalation + optional CAPTCHA hook `effort:M` · deps: T20.2, T20.3

**Goal / why:** slow bots before the hard lockout without blocking humans (IDEA-20.8),
self-contained (no forced external infra).
**Personas:** 🔒 Security · ⚙️ DevOps · 🌐 API
**Current state:** only the rate-limit + (T20.3) lockout.
**Target state:** after `security_pow_after_failures` (default 3) recent failures for
`(email|IP)` but below the lockout, `/…/login` responds `{ challengeRequired:true,
powChallenge:{ prefix, difficulty } }` (a hashcash-style SHA-256 leading-zero-bits
puzzle); the client must include a valid `powSolution` on the next attempt (verified
server-side, single-use) before the password is even checked. An **optional** external
CAPTCHA (`security_captcha_provider` + secret in Settings, e.g. Turnstile/hCaptcha)
can replace the PoW when configured — off by default, no dependency when unset.

**Affected files:** `security/anti-automation.service.ts` (new) (PoW verify),
`admin-auth.service.ts`/`auth.service.ts` (gate), `settings/security-settings.ts`,
`security.schemas.ts`.

**Acceptance Criteria (AC):**

1. Below the threshold, login is unaffected; at/above it, the response demands a PoW
   (or CAPTCHA) and the next attempt without a valid solution → generic 401 + recorded.
2. A valid PoW solution (correct difficulty, matching prefix, unused) lets the attempt
   proceed to password check; a stale/duplicate solution is rejected.
3. When `security_captcha_provider` is set, a valid provider token substitutes for the
   PoW; when unset, PoW is used and no network call is made.
4. 🔒 The PoW/CAPTCHA gate never leaks whether the email exists; solutions are
   single-use + bounded; thresholds from Settings.

**DoD:** ACs test-verified (integration: threshold→demand→solve→proceed; bad solution);
CAPTCHA path unit-tested with a mocked verifier; typed; green; no AI trace.
**Test notes:** compute a small-difficulty PoW in the test. **Risks:** difficulty
tuning (keep low, e.g. 16–18 bits); don't block the very first attempt.

---

### T20.13 — New-device alert + attempt-log retention prune worker `effort:M` · deps: T20.1, T20.2

**Goal / why:** tell users about unfamiliar sign-ins (IDEA-20.3) and keep IP data
bounded for GDPR (IDEA-20.6).
**Personas:** 🔒 Security · ⚙️ DevOps · 📊 Product
**Current state:** no new-device detection; the log grows unbounded.
**Target state:**

- On a successful login, compare the `(userId, userAgent/IP)` to the user's prior
  successful attempts; if first-seen, fire `auth.new_device` to the account owner
  (deduped per user+device).
- A **repeatable sweep worker** (mirroring the M16 `content-schedule` worker) prunes
  `LoginAttempt` older than `security_log_retention_days` (default **180**) via
  `deleteOlderThan`. Registered in `src/worker.ts`; interval configurable.
- (Optional, folds IDEA-20.10) a `security_digest` weekly event can be added here if
  desired — deferred to a follow-up unless requested.

**Affected files:** `security/login-attempt.service.ts` (new-device check),
`notifications/events/*` (`auth.new_device`), `src/workers/security-retention.worker.ts`
(new) + `src/worker.ts`, `settings/security-settings.ts`.

**Acceptance Criteria (AC):**

1. A first-seen device on a successful login fires `auth.new_device` once (deduped);
   a repeat device does not.
2. The prune worker deletes only attempts older than `security_log_retention_days`;
   newer rows survive; the job is idempotent + safe to run repeatedly.
3. Retention days configurable via Settings; unset → 180; clamped to a sane minimum.
4. 🔒 The new-device email contains no secret (IP/UA/time only); pruning removes IP
   data on schedule.

**DoD:** ACs test-verified (integration: first-seen fires once; prune boundary; idempotent);
worker registered; typed; green; no AI trace.
**Test notes:** seed old attempts → assert prune boundary. **Risks:** dedupe key for
new-device (per user+UA hash); worker interval vs test (call the sweep fn directly).

---

### T20.14 — Dashboard security widgets `effort:S–M` · deps: T20.1, T20.2

**Goal / why:** surface the new signal on the M19 dashboard (IDEA-20.4) — near-free
via the widget registry.
**Personas:** 📊 Product · 🔒 Security · 🌐 API
**Current state:** M19 `security.recent_logins` reads `RefreshToken` (successes only).
**Target state:** new widgets in `src/services/dashboard/widgets/security.widgets.ts`
(or extend `users.widgets.ts`): `security.failed_logins` (stat + per-day trend of
failures over `range`, `audit:read`), `security.lockouts` (stat: locks in `range`,
`audit:read`); **upgrade** `security.recent_logins` to read `LoginAttempt` (successes
**and** failures, with reason). A read repo `dashboard-security.repository.ts` (bounded
aggregates). Register in the registry (registry.test count updated).

**Affected files:** `src/services/dashboard/widgets/security.widgets.ts` (new or
extend), `src/repositories/dashboard/dashboard-security.repository.ts` (new),
`widgets/registry.ts`, `registry.test.ts`, `users.widgets.ts` (recent_logins source swap).

**Acceptance Criteria (AC):**

1. `security.failed_logins` returns the correct failure count + zero-filled per-day
   series over `range`; `audit:read`-gated (hidden for lower roles via the M19 catalog filter).
2. `security.lockouts` counts `locked` attempts in `range`.
3. `security.recent_logins` now includes failed attempts with `failureReason`, newest-first, capped.
4. 🔒 Each widget capability-gated (enforced in the M19 three places); no secret exposed.

**DoD:** ACs test-verified (integration: seed attempts → assert counts/series/list);
registered + registry.test count bumped; typed; green; no AI trace.
**Test notes:** reuse the M19 widget test harness. **Risks:** the `recent_logins`
source swap must keep the widget's shape stable for the frontend.

---

### T20.15 — Seed + OpenAPI + docs-test + full e2e + green gate + close-out `effort:M` · deps: all

**Goal / why:** ship the security surface documented, seeded, and proven end-to-end.
**Personas:** 🌐 API · 🧪 QA · ⚙️ DevOps · 🔒 Security
**Target state:** seed the `security` Settings group (`two_factor_policy`,
`security_max_failures`, `security_lockout_minutes`, `security_log_retention_days`,
`two_factor_issuer`, `security_trusted_device_days`, `security_step_up_max_age_minutes`,
`security_pow_after_failures`, optional `security_captcha_*`); OpenAPI `security` +
`admin-security` tags + all paths + `/auth/2fa`; `docs.test.ts` asserts paths +
posture (self vs `audit:read` vs tokenless-challenge); a **full HTTP e2e**
(`account-security-e2e.test.ts`): enroll+enable TOTP → two-step login (admin +
customer) → recovery login → wrong/expired code → soft lockout + recovery → PoW
escalation → trusted-device skip → step-up on a sensitive op → WebAuthn happy path
(fixture) → disable → capability-filtered log → session revoke → policy surfacing.
README security section; MCP + memory; full green gate; **no AI trace**; push + MR.

**Affected files:** `prisma/seed/security.ts` (new) + `prisma/seed.ts`,
`plugins/swagger.plugin.ts`, `test/integration/docs.test.ts`,
`test/integration/account-security-e2e.test.ts` (new), `README.md`, this doc.

**Acceptance Criteria (AC):**

1. `/docs` documents both tags + every new path; the docs test asserts self-scoped vs
   `audit:read` vs the tokenless-challenge `/auth/2fa` posture.
2. The e2e deterministically covers the full flow above (TOTP driven at a fixed clock;
   WebAuthn via a fixture authenticator).
3. Seed is idempotent (security settings not duplicated).
4. Full green gate; docs + MCP + memory updated; no AI trace; then push + MR.

**DoD:** green gate (lint + typecheck + build + `npm test` + format); e2e seeds once
(rate-limit-safe, distinct emails/IPs); docs/MCP/memory updated; README added; no AI
trace; push + MR (owner authorizes).
**Test notes:** the milestone anchor. **Risks:** e2e size vs the limiter — seed in
`beforeAll`, isolate the lockout test's email/IP.

---

## Candidate ideas (now folded into scope — see the tasks above)

All ten prior ideas are **in this milestone**: role policy (T20.5), WebAuthn (T20.9),
new-device alert (T20.13), dashboard widgets (T20.14), step-up (T20.11), retention
worker (T20.13), customer-2FA readiness (T20.6/T20.7), anti-automation (T20.12),
trusted-device (T20.10). The only deferred slice:

- **IDEA-20.a: Security digest email** — a weekly ops summary (failed logins,
  lockouts, 2FA changes) via `notify()` + a worker. Hook is prepared in T20.13; ship
  it there only if you want it now, else it's a small follow-up. · S.

## Risks & open questions

> **All prior questions RESOLVED — see "Locked decisions" (rounds 1 + 2).** For the
> record: (Q1) all-in-one M20, in order; (Q2) both deps approved; (Q3)
> `security_webauthn_rp_id`/`_origin` Settings; (Q4) customer default `off`; (Q5)
> step-up is policy-driven — the whole admin write surface is walled when policy is
> `required`.

**Residual risks to manage during the build (not blockers):**

1. **Size/duration** — 15 tasks, ~22–30 dev-days; the plan keeps a coherent order so
   progress is checkpointed at each task (per-task red→green→commit, like M19).
2. **Dep pinning** — pin `otpauth` + `@simplewebauthn/server` to exact versions; keep
   the RFC-vector test as a guard against a TOTP behavior change on upgrade.
3. **CGNAT / shared-IP lockout** — mitigated by the per-`(email, IP)` + short-window
   design; monitor and expose the threshold in Settings.
4. **WebAuthn multi-domain** — RP-ID/origin from Settings; a misconfigured instance
   degrades gracefully (WebAuthn unavailable, TOTP still works).
