# Milestone M9 — Ops & Hardening (task breakdown)

> **Planning artifact** (per `milestone-breakdown`). No feature code until the
> owner approves. This is the **final** milestone: make the backend
> production-safe, recoverable, governable, and ready to hand off.

## Recap

- **Goal (from → to):** The product is feature-complete (M1–M8) but not yet
  hardened for a real launch: there's **no backup/restore**, **no CI or coverage
  gate**, RBAC is only **ADMIN/CUSTOMER**, ops gets **no notification** when an
  order/lead arrives, `/health` is **liveness-only** (doesn't check DB/Redis),
  and the repo still lives in the theme namespace, not the company org. M9
  closes those gaps.
- **Effort:** ~2–3 weeks (7 tasks — a mix of app code and ops/runbook work).
- **Depends on:** M4 (settings, audit log, admin auth), M6 (orders), M7 (leads),
  the existing Docker/compose + Contabo S3 + the stage deployment.

## Grounding (verified in code, 2026-08-10)

- **Audit trail already exists (M4 T4.15).** `AuditLog` + `recordAudit()` +
  `GET /admin/audit-logs`, wired into every admin mutation (users, settings,
  coupons, shipping, orders, submissions). **So "audit" is largely DONE** — M9
  only sweeps for any un-audited mutation, not a rebuild.
- **RBAC is binary.** `enum UserRole { CUSTOMER, ADMIN }`; `authenticateAdmin`
  (`src/plugins/auth.plugin.ts`) gates on `user.role === "ADMIN"`. No sub-roles
  or capabilities — every admin can do everything.
- **Health is liveness-only.** `GET /health` returns a timestamp; it does **not**
  check the DB or Redis. No readiness probe for orchestration.
- **No ops notifications.** T7.1 emails per-form lead recipients, but there's **no
  new-order or new-submission notification to a central ops inbox**. The
  transactional-email queue + `render.tsx` template map are the reuse surface.
- **No backups, no CI.** No `pg_dump`/restore script anywhere; `test:coverage`
  exists (`@vitest/coverage-v8`) but there is **no threshold and no CI config**
  (`.gitlab-ci.yml` absent) — the repo is on the company's GitLab.
- **Deploy context exists.** `Dockerfile`, `docker-compose.yml`,
  `docker-compose.stage.yml`, `DEPLOY-STAGE.md`; media lives in Contabo S3
  (`S3_*` env). Stage is live (per memory) at stage-api.example.com.

## ⭐ Owner decisions needed before coding (open questions)

1. **RBAC model & role set.** Proposed: keep `UserRole` for the auth boundary
   (CUSTOMER vs ADMIN) and add an **admin capability layer** — named sub-roles
   mapped to capabilities, stored on the user (e.g. `adminRole` enum or a
   `permissions String[]`), with a `requireCapability(cap)` guard layered on
   `authenticateAdmin`. Which roles? Proposed: **SUPER_ADMIN** (everything),
   **EDITOR** (content/catalog/media/SEO), **FULFILLMENT** (orders/shipping),
   **SUPPORT** (submissions/newsletter/users read). Confirm the set + who can
   manage roles.
2. **Backups.** Target for the off-site copy — a **separate Contabo bucket**
   (same provider, different bucket) or another provider? Scope: **DB dump only**
   (media already lives in S3) + a config/secrets note, or full server? Retention
   (proposed: 14 daily + 8 weekly)? Encryption at rest for the dump?
3. **CI.** Is a **GitLab CI runner** available on the company's GitLab? Gate on
   lint + typecheck + build + tests + a **coverage threshold** (proposed: start
   at the measured ~85% as a ratchet, not a cliff), and **block merges** on red?
4. **Ops notifications.** Recipients — reuse `lead_notification_emails` or add a
   dedicated `ops_notification_emails` setting? Events — proposed: **new paid
   order** + **new form submission** (email only; no in-app since there's no
   admin UI in this repo). Confirm.
5. **Repo handoff timing.** Do it now (checklist + secrets-rotation runbook +
   protected-branch/access setup), or defer the actual org move to launch?

## Entry criteria

- [ ] M8 merged + green (done — MR !21 @ `15381fd`).
- [ ] Owner has answered the 5 decisions above.

## Exit criteria (Milestone DoD)

- [ ] `GET /health/ready` verifies DB + Redis; `/health` stays a cheap liveness
      probe.
- [ ] Admin access is **capability-scoped**: a non-super admin is blocked from
      areas outside their role (403), enforced by a single guard, and audited.
- [ ] Ops is **notified** (email) on a new paid order and a new submission.
- [ ] A **backup runs off-site on a schedule** and a **restore has been executed
      and documented** (a real drill, not just a script).
- [ ] **CI runs** lint + typecheck + build + tests + coverage on every push/MR and
      **blocks merges** on failure.
- [ ] A **handoff runbook** exists (org move, secrets rotation, access, branch
      protection). Full green gate; docs + MCP + memory updated; **no AI trace**.

## Task dependency order

```
T9.1 readiness probe ─┐
T9.2 granular RBAC ────┼─ (independent app-code tasks)
T9.3 ops notifications ┘
T9.4 backups + tested restore   (ops/runbook)
T9.5 CI + coverage gate         (ops/config)
T9.6 repo handoff runbook       (docs)
T9.7 OpenAPI + e2e + green gate + docs  ◀── all code tasks
```

## Effort roll-up

| Task | Title                                            | Effort | Kind                       |
| ---- | ------------------------------------------------ | ------ | -------------------------- |
| T9.1 | Deep readiness probe (DB + Redis)                | S      | app code                   |
| T9.2 | Granular admin RBAC (capabilities + guard)       | L      | app code                   |
| T9.3 | Ops notifications (new order / new submission)   | M      | app code                   |
| T9.4 | Off-site backups + tested restore                | M      | ops/runbook · **DEFERRED** |
| T9.5 | CI pipeline + coverage gate                      | M      | ops/config                 |
| T9.6 | Repo handoff runbook (org move, secrets, access) | S      | docs · **DEFERRED**        |
| T9.7 | OpenAPI + e2e + green gate + docs                | M      | app code                   |

> **Owner (2026-08-10): T9.4 and T9.6 are DEFERRED** — the owner has comments to
> give and will address backups + handoff later.
>
> **Owner (2026-08-10, update): T9.3 is DEFERRED to the NEXT milestone** — ops
> notifications need a larger design ("مفصل‌تر از این حرفاست"); the owner will
> detail it after M9 closes. So M9 = **T9.1 ✅ · T9.2 ✅ · T9.5 ✅ · T9.7 (last)**.
>
> **Status (2026-08-10): M9 COMPLETE (in-scope tasks).** T9.1 (readiness
> `5955439`), T9.2 (RBAC `6a24027`), T9.5 (CI `6e05a87`), and **T9.7** (OpenAPI
> docs-test + green gate + close-out) all DONE on `feat/ops-hardening`; **630
> tests green**. The full-build program (M1–M9) is feature-complete. Carried to
> the next milestone: **T9.3** (ops notifications — larger design) and the
> deferred **T9.4** (backups) / **T9.6** (handoff), plus the owner's two
> off-roadmap tasks.

---

### T9.1 — Deep readiness probe `effort:S` · deps: none

**Goal / why:** Orchestration and uptime checks need to know the API can actually
serve — not just that the process is up.
**Personas:** ⚙️ DevOps · 🌐 API · 🔒 Security
**Current state:** `GET /health` returns a timestamp only.
**Target state:** `GET /health/ready` runs a cheap `SELECT 1` (Prisma) + a Redis
`PING`, returning `200 {db, redis, status:"ok"}` when both pass and `503` (with
which dependency failed) when not. `/health` stays liveness. Tokenless; no
sensitive detail leaked (booleans/status only).
**Affected files:** `src/routes/health.routes.ts`, `src/controllers/health.controller.ts`, a tiny `src/services/health/readiness.ts`.
**Acceptance Criteria (AC):**

1. `GET /health/ready` → 200 with `db:true, redis:true` when both are reachable.
2. A down dependency → 503 naming the failed check (no stack/credentials).
3. `/health` remains 200 and does **not** touch DB/Redis (stays cheap).
4. Tokenless; no auth required.
   **DoD:** integration tests (happy path; a mocked-down dependency → 503); green
   gate.
   **Risks:** a readiness probe that itself hammers the DB — keep it a single `SELECT 1`.

---

### T9.2 — Granular admin RBAC `effort:L` · deps: decision 1

**Goal / why:** Least privilege: an editor shouldn't be able to delete users or
refund orders. Today every admin can do everything.
**Personas:** 🔒 Security · 🌐 API · 🗄️ Data · 📊 Product
**Current state:** `UserRole { CUSTOMER, ADMIN }`; `authenticateAdmin` gates on
role only.
**Target state:** an **admin capability layer** (per decision 1): an `adminRole`
(or `permissions[]`) on the user + a capability map + a `fastify.requireCapability(cap)`
preHandler layered on `authenticateAdmin`. Apply capabilities to the admin route
groups (content/catalog/media/SEO → EDITOR; orders/shipping → FULFILLMENT;
submissions/newsletter → SUPPORT; users/settings/roles → SUPER_ADMIN). Role
assignment is SUPER_ADMIN-only and **audited**; migration + seed the first
super-admin. A `GET /admin/me` exposes the caller's capabilities for the panel.
**Affected files:** `prisma/schema.prisma` (+ migration), `auth.plugin.ts`,
`src/services/authz/capabilities.ts` (new), every `src/routes/admin/*.routes.ts`
(add the guard), `admin-user` role management, seed.
**Acceptance Criteria (AC):**

1. An EDITOR calling an orders/refund or users route → 403; calling a content
   route → allowed.
2. A FULFILLMENT admin can advance order status but cannot change settings or
   roles (403).
3. Only SUPER_ADMIN can assign/change admin roles; the change is audited; a
   self-demotion of the last super-admin is blocked.
4. `authenticateAdmin` still rejects non-admins (401/403) exactly as before
   (backward compatible); existing admins default to SUPER_ADMIN on migration.
5. `GET /admin/me` returns the caller's role + capability list.
   **DoD:** e2e per role matrix (allowed vs 403 across route groups), role-assign
   guard + audit, migration backfill; green gate; 🔒 security reviewed.
   **Risks:** locking everyone out — migrate existing admins to SUPER_ADMIN; guard
   order (authenticate → capability) tested on every admin group.

---

### T9.3 — Ops notifications (new order / new submission) `effort:M` · deps: decision 4

**Goal / why:** Ops must hear about a sale or a lead without watching the panel.
**Personas:** 📊 Product · ⚙️ DevOps · 🌐 API
**Current state:** only the submitter ack + per-form lead recipients (T7.1); no
central new-order/new-submission notice.
**Target state:** on a **paid order** (in the Stripe webhook's paid path) and on a
**new submission**, enqueue an **ops-notification** email to the configured
recipients (per decision 4). New templates (`order-paid-ops`, reuse the lead
template or a generic `ops-notification`). Deduped per event; skipped when no
recipients; never blocks the primary flow.
**Affected files:** `src/services/checkout/stripe-webhook.service.ts`,
`src/services/form-submission.service.ts` (already notifies leads — extend/settle
the ops recipient), `src/lib/email/templates/*` + `render.tsx`, settings seed
(`ops_notification_emails`).
**Acceptance Criteria (AC):**

1. A paid-order webhook enqueues exactly one ops notification to the configured
   recipients (asserted via the queue mock), in addition to the customer email.
2. A new submission notifies ops (the T7.1 path, now settle-able via a global
   `ops_notification_emails` fallback).
3. No recipients configured → no notification, no error; a failed webhook path
   still marks the order paid (notification is best-effort).
4. Idempotent: a replayed paid webhook doesn't double-notify.
   **DoD:** integration tests (order paid → ops email; replay no-double; unset →
   none) + render tests; green gate.
   **Risks:** coupling notification failure to payment settlement — keep it after the
   state change, best-effort.

---

### T9.4 — Off-site backups + tested restore `effort:M` · deps: decision 2 · **ops/runbook**

**Goal / why:** A luxury store cannot lose orders. Backups only count if a restore
has actually been performed.
**Personas:** ⚙️ DevOps · 🔒 Security · 🗄️ Data
**Current state:** none. Media is in S3; the DB is not backed up.
**Target state:** a `scripts/backup-db.sh` (`pg_dump` → gzip → optional
encryption → upload to the off-site bucket per decision 2) + a retention prune; a
scheduled runner (cron on the box / a compose service); a `scripts/restore-db.sh`

- a `docs/RUNBOOK-BACKUP-RESTORE.md`; and a **documented restore drill** (restore
  the latest dump into a scratch DB, run migrations check + a smoke query, record
  the result).
  **Affected files:** `scripts/backup-db.sh`, `scripts/restore-db.sh`,
  `docs/RUNBOOK-BACKUP-RESTORE.md`, `docker-compose.stage.yml` (schedule) / crontab,
  `.env.example` (backup bucket/creds).
  **Acceptance Criteria (AC):**

1. Running the backup script produces a timestamped, gzipped dump in the off-site
   bucket; retention prunes beyond the window.
2. Secrets/creds are read from env, never committed; the dump is not world-readable.
3. The restore script rebuilds a DB from a chosen dump; a **restore drill is
   executed and its output recorded** in the runbook.
4. The schedule is documented and verifiably active on the box.
   **DoD:** scripts committed + runbook with the **executed** drill output; owner
   confirms a dump exists off-site. (No unit tests — verified by the drill.)
   **Risks:** an untested backup — the drill is the acceptance, not the script.

---

### T9.5 — CI pipeline + coverage gate `effort:M` · deps: decision 3 · **ops/config**

**Goal / why:** Stop regressions at the MR, and make the coverage we already have
enforceable.
**Personas:** ⚙️ DevOps · 🧪 QA
**Current state:** no CI; `test:coverage` exists but is ungated.
**Target state:** a `.gitlab-ci.yml` with stages **install → lint → typecheck →
build → test (+coverage)**, a Postgres + Redis service for the integration suite,
caching, and a **coverage threshold** (per decision 3, as a ratchet). Configure
the project so the pipeline is **required to merge**. Coverage config
(thresholds) added to `vitest.config.ts`.
**Affected files:** `.gitlab-ci.yml` (new), `vitest.config.ts` (coverage
thresholds), `package.json` (a `ci` script if useful), `docs` note.
**Acceptance Criteria (AC):**

1. The pipeline runs on every push/MR and fails on lint/type/build/test error.
2. The integration suite runs against CI-provisioned Postgres + Redis and passes.
3. Coverage below the threshold fails the pipeline; the threshold is documented.
4. The default branch requires a green pipeline to merge (project setting).
   **DoD:** a green pipeline on a real MR + the merge-gate enabled; docs updated.
   (Verified by the pipeline, not local tests.)
   **Risks:** flaky integration tests in CI (shared-DB isolation seen locally) —
   run the suite single-threaded or with per-worker DBs in CI.

---

### T9.6 — Repo handoff runbook `effort:S` · deps: decision 5 · **docs**

**Goal / why:** A clean transfer to the company GitHub/GitLab org with no secret
left behind and correct access.
**Personas:** ⚙️ DevOps · 🔒 Security
**Target state:** `docs/RUNBOOK-HANDOFF.md` — the org-move steps (backend +
frontend + admin), a **secrets inventory + rotation plan** (JWT/cookie secrets,
Stripe keys, S3 creds, SMTP, DB), protected-branch + review rules, CODEOWNERS,
member access, and a "scrub history for secrets" check. Execute the parts that
are safe now (branch protection, CODEOWNERS); defer the actual move per decision 5.
**Affected files:** `docs/RUNBOOK-HANDOFF.md`, `CODEOWNERS`, branch-protection
settings (documented).
**Acceptance Criteria (AC):**

1. The runbook lists every secret, where it lives, and how to rotate it.
2. Branch protection + CODEOWNERS are in place (or documented as a switch to
   flip at move time).
3. A history secret-scan is run and its result recorded.
   **DoD:** runbook committed; owner reviews the secrets inventory.
   **Risks:** a secret in git history — the scan is part of the DoD.

---

### T9.7 — OpenAPI + e2e + green gate + docs `effort:M` · deps: T9.1–T9.3

**Goal / why:** Document and prove the new **code** surface (readiness, RBAC,
notifications) and close the milestone + the program.
**Personas:** 🌐 API · 🧪 QA · 📊 Product
**Target state:** Swagger for `/health/ready`, `/admin/me`, and the RBAC 403s;
extend `docs.test.ts` for the new paths; an e2e over the RBAC matrix + a
paid-order-notifies-ops flow. Docs (`README`, this doc) + MCP + memory marked
done; roadmap → **program complete**. Then push + merge (glab MR like !21).
**Acceptance Criteria (AC):**

1. `/docs` documents the new routes with summaries + the error component; the
   docs test asserts them.
2. The RBAC e2e (allowed vs 403 across roles) + the ops-notification e2e pass
   deterministically.
3. Full green gate; docs + MCP updated; no AI trace.
   **DoD:** green gate; docs/MCP updated; then push + merge.

> **Delivered (2026-08-10):** OpenAPI schemas for `/health/ready`, `/admin/me`,
> and `PATCH /admin/users/{id}/admin-role` shipped with their tasks; `docs.test.ts`
> now asserts all three paths, `/health/ready`'s public+503 posture, and the two
> admin routes' `cookieAuth` security. The RBAC matrix e2e is covered by
> `test/integration/admin-rbac.test.ts` (T9.2). **AC #2's ops-notification e2e is
> out of scope** — T9.3 moved to the next milestone, so no notification code
> shipped in M9. Gate green (630 tests).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-9.1: In-app admin notification feed** (once an admin UI exists) — a
  `Notification` model + `GET /admin/notifications`. · later · medium.
- **IDEA-9.2: Structured request logging → log aggregation** (Loki/ELK) + basic
  dashboards/alerts. · later · medium.
- **IDEA-9.3: Uptime/synthetic monitoring** hitting `/health/ready` + a Stripe
  webhook canary. · later · small.
- **IDEA-9.4: Point-in-time recovery** (WAL archiving) beyond nightly dumps. ·
  later · medium.
- **IDEA-9.5: Rate-limit + WAF at the edge** (Nginx/Cloudflare) in front of the
  API. · later · small–medium.
- **IDEA-9.6: Secret management** (Vault / doppler) instead of `.env` on the box.
  · later · medium.

## Risks & open questions

1. **RBAC shape** — capability layer vs full Role/Permission tables: see decision 1.
2. **Backup target/scope/retention** — see decision 2.
3. **CI runner + coverage gate** — see decision 3.
4. **Notification recipients/events** — see decision 4.
5. **Handoff timing** — see decision 5.
6. **Audit is already done (M4)** — M9 only sweeps for gaps, not a rebuild.
