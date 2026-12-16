# Milestone M16 — Content Workflow (task breakdown)

> White-label content-core milestone #4 (after M13 Taxonomy, M14 Relations, M15
> Specs). Turns the content engine from "save & publish now" into an editorial
> **workflow**: publish/unpublish on a **schedule**, a full **version history** with
> one-click **rollback**, a secure **preview / draft mode** so the frontend can
> render unpublished content, and an on-demand **revalidation webhook** that tells
> the Next.js frontend to re-render exactly the pages a change touched (ISR), reusing
> the M14 page fan-out. Nothing here is second-client-specific — it's generic CMS
> plumbing every content-type inherits for free.

## Recap — goal (from → to)

**From:** an `Entry` is `DRAFT`/`PUBLISHED`/`ARCHIVED` and flips **immediately** via
`publishEntryForAdmin`/`unpublishEntryForAdmin` (`entry-admin.service.ts`). There is
**no** history (an edit overwrites `data` in place — the previous content is lost), **no**
way to schedule a change for later, **no** way for the frontend to preview a draft, and
**no** signal to the frontend to revalidate — it must guess or full-rebuild. Page reads
are Redis-cached + busted on write (M14 `bustContentPagesForEntry`) but that only clears
**our** cache, not the frontend's ISR.

**To:** editors can **schedule** a publish/unpublish for a future time (a repeatable
worker sweep fires it, mirroring the reservation-release worker); every content change is
**snapshotted** into an `EntryVersion` so the full history is browsable and any version can
be **rolled back** in one click; a signed **preview** endpoint returns the composed page of
a **draft** entry to the frontend's draft mode without leaking it publicly; and every
publish/unpublish/rollback/schedule-fire/delete enqueues a **signed revalidation webhook**
to the frontend carrying exactly the affected public paths (self + incoming + outgoing
edges, the same fan-out as the cache bust).

**Effort:** ~9–12 dev-days across 6 tasks. **Deps:** content engine (M1), M14 page
composition + fan-out bust (`content-page.service.ts`), notifications engine (M10 `notify()`),
settings registry (M4), BullMQ worker infra (M5 `reservation-release.worker`), audit (M4),
Stripe outbound-HMAC pattern (M6 `src/lib/stripe/stripe.ts` `constructWebhookEvent`) as the
signing reference.

## Entry criteria

- M15 merged to `main` (done — MR !29, `c8aa42b`).
- Green baseline: `lint`/`typecheck`/`build`/`npm test` (154 files / 875 tests)/`format:check` pass.
- Reusable patterns in place: repeatable BullMQ sweep (`scheduleReservationRelease` +
  `startReservationReleaseWorker`, `QueueName`, worker registered in `src/worker.ts`),
  page composition + fan-out bust (`content-page.service.ts` `bustContentPagesForEntry`,
  repo `findEntryPageKeys`), `notify(eventKey, ctx, {user|admin})` (M10), typed settings
  (`Setting` + `getSeoDefaults`/`getOpsRecipients` style readers), audit (`recordAudit`,
  `AuditAction`/`AuditTargetType`), outbound HMAC (`src/lib/stripe/stripe.ts`).

## Exit criteria = Milestone DoD (expanded)

- [ ] An admin can set `scheduledPublishAt` / `scheduledUnpublishAt` on an entry; a
      repeatable worker **sweep** publishes/unpublishes due entries, idempotently, and an
      unpublishable due entry is **skipped + ops-alerted**, never crashing the sweep.
- [ ] Every content **create/update/publish/rollback/schedule-fire** writes an
      `EntryVersion` snapshot with a per-entry `versionNumber`, an `event` label, and the
      acting author; the history is listable and a single version is fetchable.
- [ ] An admin can **roll back** an entry to any version: the snapshot is re-validated,
      restored, references/terms re-synced, the page busted + revalidated, and a new
      `ROLLBACK` version recorded — all capability-guarded (`content:manage`) and audited.
- [ ] A **preview** endpoint returns the composed page of a **draft** (any non-deleted
      status) entry, gated by a signed, expiring **preview token** (not the admin cookie),
      **never cached**, and 401s without a valid token — no draft ever leaks publicly.
- [ ] Publish/unpublish/rollback/schedule-fire/delete enqueue a **signed** revalidation
      webhook to `REVALIDATE_WEBHOOK_URL` carrying the affected public paths/tags (self +
      incoming + outgoing fan-out); unset config → clean no-op; the sender **retries** and
      **dead-letters** without ever failing the originating admin action.
- [ ] Idempotent seed/settings defaults, OpenAPI tags/paths, docs test, **full HTTP e2e**;
      full green gate; docs (README, this doc) + MCP + memory updated; **no AI trace**; then
      push + MR.

## Task dependency order

```
T16.1 (schema: scheduling fields + EntryVersion + revalidation/preview config + repo)  ← foundation
   ├─ T16.2 (versioning on write + history read + rollback)              ← deps 16.1
   ├─ T16.3 (scheduled publish/unpublish: API + worker sweep + ops alert) ← deps 16.1 (+16.2 for the fire-time snapshot)
   ├─ T16.4 (secure preview / draft-mode read + signed preview token)     ← deps 16.1
   ├─ T16.5 (revalidation webhook: signed outbound + retry worker + fan-out) ← deps 16.1 (wired by 16.2/16.3)
   └──────── T16.6 (seed/settings + OpenAPI + e2e + close-out)             ← deps all
```

## Effort roll-up

| Task  | Title                                                            | Effort |
| ----- | ---------------------------------------------------------------- | ------ |
| T16.1 | Schema: scheduling + `EntryVersion` + config + repo              | M      |
| T16.2 | Versioning on write + history read + rollback                    | L      |
| T16.3 | Scheduled publish/unpublish (API + worker sweep + ops alert)     | L      |
| T16.4 | Secure preview / draft-mode read (signed preview token)          | M      |
| T16.5 | Revalidation webhook (signed outbound + retry worker + fan-out)  | L      |
| T16.6 | Seed/settings + OpenAPI + full e2e + green gate + docs close-out | M      |

## 🔔 Notifications sweep (milestone-wide)

- **Scheduled publish/unpublish fired successfully** → the entry's author cares. **Decision
  (proposed): a `content.scheduled_published` USER notice to the author is a candidate
  (IDEA-16.6, off by default to avoid noise);** NOT wired in the base scope.
- **A scheduled publish is skipped because the entry is now unpublishable** (a referenced
  parent is a draft / was deleted) → this is a silent failure an editor must know about.
  **Decision: WIRE it — `content.schedule_failed` to the ADMIN/ops audience** (T16.3 AC).
  A schedule that silently never fires is the worst outcome.
- **Manual publish/unpublish/rollback** → editorial, already covered by **audit**; **no
  `notify()`** (explicit decision; matches M13–M15 posture).
- **Revalidation webhook** is a machine-to-machine signal, **not** a user notification.

## ✅ Locked decisions (owner, 2026-08-12)

1. **Versioning trigger = snapshot on every SAVE + PUBLISH/UNPUBLISH** (rich timeline), pruned to `content_version_keep`. (Risk #1 resolved.)
2. **Rollback restores content but sets the entry to `DRAFT`** — a human re-publishes; a live page never silently changes. (Risk #3 resolved.)
3. **Preview auth = a short-lived HMAC token bound to entry+slug**, minted by an admin (`content:manage`). (Risk #4 resolved.)
4. **Config lives in Settings (admin-editable), NOT env** (Risk #5 resolved): a settings group (e.g. `frontend`) holds `revalidate_webhook_url` (TEXT) + `revalidate_webhook_secret` (**encrypted via the M10 secret-box** `encryptSecret`/`decryptSecret`) + `content_preview_secret` (encrypted). A typed reader (`getRevalidationConfig()` / `getPreviewSecret()`) decrypts on use; features **no-op / preview-disabled** when the URL/secret is unset. This replaces the `REVALIDATE_*`/`CONTENT_PREVIEW_SECRET` env keys everywhere below — **no new env vars**; `ENCRYPTION_KEY` (already required) protects the stored secrets.
5. _(Defaults kept, owner did not object):_ ~60s repeatable sweep (not per-entry delayed jobs); a dedicated `PATCH /admin/entries/:id/schedule`; `content.schedule_failed` ops alert wired; additive nullable migration (history starts now, no retroactive backfill). Frontend revalidation JSON `{paths,tags}` + `x-revalidate-signature` header to be confirmed with the frontend team.

---

### T16.1 — Schema: scheduling fields + `EntryVersion` + config + repo `effort:M` · deps: M15

**Goal / why:** the data model the whole milestone builds on — where "publish later" and
"what did it look like before" live. Get the version snapshot shape and the sweep indexes
right so scheduling is a single indexed query and history reads are cheap.
**Personas:** 🏛️ Architect · 🗄️ Data · ⚙️ DevOps · 🔒 Security
**Current state:** `Entry` (`prisma/schema.prisma`) has `status EntryStatus`, `publishedAt`,
`data`/`seo`, soft-delete; **no** scheduling columns and **no** version table. Enums live near
the top; BullMQ `QueueName` in `src/lib/queue/queue-names.ts`.
**Target state:**

- `Entry` gains: `scheduledPublishAt DateTime? @map("scheduled_publish_at")`,
  `scheduledUnpublishAt DateTime? @map("scheduled_unpublish_at")` + a partial-friendly
  `@@index([status, scheduledPublishAt])` and `@@index([status, scheduledUnpublishAt])`
  so the sweep's "due" query is indexed.
- New enum `EntryVersionEvent { SAVE, PUBLISH, UNPUBLISH, ROLLBACK, SCHEDULED_PUBLISH, SCHEDULED_UNPUBLISH }` `@@map("entry_version_event")`.
- New `EntryVersion` model: `id`, `entryId` → Entry onDelete Cascade, `versionNumber Int`
  (per-entry sequence), snapshot columns `title`/`slug`/`locale`/`data Json`/`seo Json?`/
  `sortOrder Int`/`status EntryStatus` (the entry's state **as snapshotted**), `event
EntryVersionEvent`, `createdById String?` → User onDelete SetNull (the acting admin),
  `createdAt`. `@@unique([entryId, versionNumber])` `@@index([entryId, createdAt])`
  `@@map("entry_versions")`. **Scope decision: the snapshot is the entry's own content**
  (title/slug/locale/data/seo/sortOrder/status) — **not** blocks/terms/specs (those are
  IDEA-16.1/16.2; a version restores the entry row, and its blocks/terms/specs are the
  live ones).
- Repo `src/repositories/content/entry-version.repository.ts`: `nextVersionNumber(entryId)`
  (max+1, race-tolerant), `createVersion(...)`, `listVersions(entryId, {skip,take})` +
  `countVersions`, `findVersionById(id)`, `pruneVersions(entryId, keep)` (cap history).
  Scheduling helpers on the entry repo: `findDuePublish(now, limit)` /
  `findDueUnpublish(now, limit)`, `setSchedule(id, {publishAt?, unpublishAt?})`.
- New `QueueName.ContentSchedule = "content-schedule"` and `QueueName.Revalidation =
"content-revalidation"` (queues themselves are created in T16.3/T16.5).
- Revalidation + preview **config in Settings** (locked decision #4, NOT env): seed a
  settings group (e.g. `frontend`) — `revalidate_webhook_url` (TEXT), `revalidate_webhook_secret`
  (stored **encrypted** via the M10 secret-box `encryptSecret`), `content_preview_secret`
  (encrypted). A typed reader `src/services/settings/workflow-settings.ts`
  (`getRevalidationConfig()` → `{url, secret}` decrypted, `getPreviewSecret()`) — features
  no-op / preview disabled when unset. `content_version_keep` (NUMBER, default 50) too. No new
  env vars (`ENCRYPTION_KEY` already required protects the stored secrets).

**Affected files (likely):** `prisma/schema.prisma` (+ migration `add_content_workflow`),
`src/repositories/content/entry-version.repository.ts` (new),
`src/repositories/content/entry.repository.ts` (schedule helpers),
`src/lib/queue/queue-names.ts`, `src/services/settings/workflow-settings.ts` (new, reads +
decrypts the settings), `prisma/seed/settings.ts` (defaults),
`test/helpers/db.ts` (truncate `entry_versions`).

**Sub-tasks:**

- [ ] Entry scheduling columns + indexes; `EntryVersion` model + `EntryVersionEvent` enum; migration via the non-interactive diff flow.
- [ ] Version repo (sequence/create/list/get/prune) + entry schedule/due helpers.
- [ ] `QueueName` additions; Settings-backed config reader (`workflow-settings.ts`) + seeded defaults (encrypted secrets).
- [ ] Extend `resetDatabase()` truncate list with `entry_versions`.

**Acceptance Criteria (AC):**

1. Migration applies cleanly; `prisma migrate diff` shows no drift afterward; regen client compiles.
2. Deleting an `Entry` cascades its `EntryVersion` rows; deleting the acting `User` set-nulls `createdById` (history survives).
3. `nextVersionNumber` returns 1 for a fresh entry and strictly increments per entry (unique `(entryId, versionNumber)` enforced).
4. `findDuePublish(now)` returns only entries with `scheduledPublishAt <= now` and `status != PUBLISHED`, using the index (asserted via query plan or a single-query test); symmetric for `findDueUnpublish`.
5. `listVersions` returns newest-first, paginated; `countVersions` matches.
6. 🔒 Snapshot columns store server-derived state only; `versionNumber` is server-assigned (never client-set); optional secrets are read from env, never persisted in `EntryVersion`/`Entry`.
7. Non-functional: history read for one entry is one indexed query; the "due" sweep query is bounded (`limit`) and indexed.

**Definition of Done (DoD):**

- [ ] all ACs verified by repository integration tests (cascade/set-null, sequence, due-query, pagination)
- [ ] migration applies + no drift; truncate list updated; indexes present; no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace; style matches the taxonomy/spec repos

**Test notes:** repo integration for cascade/set-null, version sequence uniqueness, due-query
boundaries (just-due vs not-yet-due vs already-published), pagination.
**Risks / edge cases:** version-number race under concurrent saves (use a transaction /
`@@unique` retry, like the order-number allocator); large `data` blobs × many versions →
storage growth (T16.2 pruning cap); keep the snapshot to the entry row (blocks/terms/specs
excluded — document it).

---

### T16.2 — Versioning on write + history read + rollback `effort:L` · deps: T16.1

**Goal / why:** never lose content again, and make "undo" a one-click, safe operation.
**Personas:** 🎨 UX (editor) · 🌐 API · 🔒 Security · 🗄️ Data · 🧪 QA
**Current state:** `createEntryForAdmin`/`updateEntryForAdmin`/`publishEntryForAdmin`
(`entry-admin.service.ts`) mutate the row in place; nothing is snapshotted.
**Target state:**

- **Snapshot on write:** `create`, `update`, `publish`, `unpublish` each write an
  `EntryVersion` capturing the **resulting** state with the right `event`
  (`SAVE`/`PUBLISH`/`UNPUBLISH`) + `createdById` = the acting admin (already available as
  `request.adminUser.id` on create; thread the actor id into the service for the rest).
- **History read:** `GET /admin/entries/:id/versions` (paginated list: number, event,
  author, createdAt, title/slug at that point) + `GET /admin/entries/:id/versions/:versionId`
  (full snapshot).
- **Rollback:** `POST /admin/entries/:id/versions/:versionId/rollback` → load the snapshot,
  **re-validate** its `data` against the (current) content type (a version can go stale — a
  referenced entry was deleted, a field removed), restore `title/slug/locale/data/seo/
sortOrder` onto the entry, **re-sync references + terms**, bust + (T16.5) revalidate, and
  write a new `ROLLBACK` version. **Status decision (proposed): rollback restores content
  but leaves the entry `DRAFT`** (a human re-publishes) — see open question. A version of a
  foreign entry → 404; invalid-now snapshot → 422 with the field errors; audited
  (`entry.rollback`).
- **Pruning:** keep the last **N** versions per entry (config `content_version_keep`,
  default e.g. 50) via `pruneVersions` after each snapshot.

**Affected files (likely):** `src/services/content/entry-version.service.ts` (new),
`src/services/content/entry-admin.service.ts` (snapshot hooks + actor threading),
`src/controllers/content-entry-admin.controller.ts` (versions handlers),
`src/routes/admin/content-entries.routes.ts`, `src/models/content/entry-version.schemas.ts`,
`src/services/audit.service.ts` (`AuditAction.EntryRollback`, `AuditTargetType.Entry`).

**Sub-tasks:**

- [ ] Snapshot writer wired into create/update/publish/unpublish (correct `event`, actor id).
- [ ] `GET …/versions` (+pagination) and `GET …/versions/:versionId`.
- [ ] `POST …/versions/:versionId/rollback`: re-validate → restore → re-sync → version(ROLLBACK) → audit.
- [ ] Prune-to-N after each snapshot.

**Acceptance Criteria (AC):**

1. Given an entry edited three times, When I list versions, Then I see 3+ snapshots newest-first with the acting author and correct `event`s.
2. Rollback to an earlier version restores its exact `title/slug/data/seo`, and creates a **new** `ROLLBACK` version (history is append-only — rollback never deletes forward history).
3. Rollback re-syncs `EntryReference`/`EntryTerm` from the restored `data` (a REFERENCE/TAXONOMY value present in the old snapshot is re-linked; one absent is unlinked).
4. Rolling back to a snapshot whose `data` is **no longer valid** (referenced entry deleted, field removed) → **422** field-scoped; nothing is mutated.
5. A `versionId` that belongs to a **different** entry → **404**; a missing entry → 404.
6. 🔒 All three routes require `content:manage`; 401 without a token, 403 for an admin lacking it; the snapshot records the **verified** actor, never a payload-supplied id.
7. Every rollback writes exactly one audit row (`entry.rollback`, target the entry, metadata `{fromVersion}`); snapshots themselves are not audited (they're history, not admin actions).
8. Non-functional: after `content_version_keep` snapshots, older versions are pruned (count caps); listing stays one query.

**Definition of Done (DoD):**

- [ ] all ACs verified by integration tests (history, rollback happy/stale/foreign, re-sync, RBAC, prune)
- [ ] snapshot on every content write with the correct event + actor; rollback transactional
- [ ] typed errors (`ValidationError`/`NotFoundError`); no `any`; matches entry-admin handwriting
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** integration seeding an entry with a REFERENCE + TAXONOMY field; assert version
timeline, rollback restore + re-sync, stale-snapshot 422 (delete the referenced entry then
roll back), foreign-version 404, prune cap, audit row.
**Risks / edge cases:** slug collision on rollback (another entry took the old slug — surface
409); re-validation must run the **same** `validateData` + term validation as a normal update;
rollback of a currently-PUBLISHED entry (proposed: content restored, status→DRAFT so it isn't
silently live-changed — confirm); actor id must thread through publish/unpublish (today they
take only `id`).

---

### T16.3 — Scheduled publish / unpublish (API + worker sweep + ops alert) `effort:L` · deps: T16.1 (+T16.2)

**Goal / why:** "publish this at 9am Monday" and "take it down Friday" without a human awake.
**Personas:** 🎨 UX · ⚙️ DevOps · 🌐 API · 🔒 Security · 📊 Product
**Current state:** publish/unpublish are immediate, admin-triggered. BullMQ has one repeatable
sweep (`scheduleReservationRelease` + `reservation-release.worker`) registered in
`src/worker.ts`; delayed/repeatable jobs are a solved pattern.
**Target state:**

- **Set/clear a schedule:** `PATCH /admin/entries/:id/schedule` `{ publishAt?: ISO|null,
unpublishAt?: ISO|null }` (or fold into the entry PATCH — see open question). Validation:
  times must be in the **future**; `unpublishAt` (if both) must be **after** `publishAt`;
  clearing = `null`. Setting a publish schedule does **not** immediately publish. Audited
  (`entry.schedule`).
- **Sweep worker:** new `contentScheduleQueue` (`QueueName.ContentSchedule`) +
  `scheduleContentSweep(everyMs)` (repeatable, idempotent) + `content-schedule.worker.ts`
  calling `runDueContentSchedules(now)` in a new `src/services/content/content-schedule.service.ts`:
  - publish each `findDuePublish(now)` entry **iff still publishable** (`assertReferencesPublishable`
    passes) → set `PUBLISHED` + `publishedAt` + clear `scheduledPublishAt`, snapshot a
    `SCHEDULED_PUBLISH` version, **bust + revalidate** (T16.5); if **not** publishable →
    leave it, clear nothing, and **`notify('content.schedule_failed', …, {admin})`** (ops).
  - unpublish each `findDueUnpublish(now)` → `DRAFT` + clear `scheduledUnpublishAt` +
    `SCHEDULED_UNPUBLISH` version + bust + revalidate.
  - Idempotent + bounded (`limit`), so overlapping runs and a backlog are safe.
- Register the worker + schedule in `src/worker.ts` (constant `CONTENT_SCHEDULE_INTERVAL_MS`
  in `src/config/constants.ts`, e.g. 60_000). Sweep granularity = the interval (document it).

**Affected files (likely):** `src/services/content/content-schedule.service.ts` (new),
`src/lib/queue/workers/content-schedule.worker.ts` (new), `src/lib/queue/queues.ts`
(`contentScheduleQueue` + `scheduleContentSweep`), `src/worker.ts`, `src/config/constants.ts`,
`src/controllers/content-entry-admin.controller.ts` (+schedule handler),
`src/routes/admin/content-entries.routes.ts`, `src/models/content/entry-schedule.schemas.ts`,
notifications `content.events.ts` (new `content.schedule_failed`), audit action `entry.schedule`.

**Sub-tasks:**

- [ ] `PATCH …/schedule` with future/order validation + audit.
- [ ] `runDueContentSchedules(now)` (publish-if-publishable / unpublish; snapshot + bust + revalidate; ops alert on skip).
- [ ] Queue + repeatable sweep + worker; register in `src/worker.ts`.
- [ ] New notification event `content.schedule_failed` (ADMIN) in the registry + default copy.

**Acceptance Criteria (AC):**

1. Given `scheduledPublishAt` in the past and a publishable DRAFT, When the sweep runs, Then the entry becomes `PUBLISHED`, `publishedAt` is set, `scheduledPublishAt` is cleared, and a `SCHEDULED_PUBLISH` version exists.
2. A `scheduledPublishAt` in the **future** is **not** published by the sweep.
3. The sweep is **idempotent**: running it twice publishes a due entry exactly once (the cleared field prevents a re-fire); a batch larger than `limit` drains over successive runs.
4. A due entry that is **not publishable** (a REFERENCE parent is a draft) is left unchanged and triggers `notify('content.schedule_failed', …, {admin})`; the sweep does **not** throw and continues to the next entry.
5. `PATCH …/schedule` rejects a past time (400) and `unpublishAt <= publishAt` (400); `null` clears; a set schedule is audited.
6. `scheduledUnpublishAt` due on a PUBLISHED entry → `DRAFT` + cleared field + `SCHEDULED_UNPUBLISH` version + bust/revalidate.
7. Each schedule-fire enqueues a revalidation webhook (T16.5) with the entry's fan-out paths.
8. 🔒 `PATCH …/schedule` requires `content:manage` (401/403 otherwise); the worker acts as the system (no user), snapshots `createdById = null`.

**Definition of Done (DoD):**

- [ ] all ACs verified (integration for the service `runDueContentSchedules`; unit for the schedule-input validator)
- [ ] worker registered + idempotent + bounded; ops alert wired; no crash on an unpublishable entry
- [ ] typed errors; no `any`; mirrors `reservation-release.worker`/`scheduleReservationRelease`
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** drive `runDueContentSchedules(now)` directly (no need to spin BullMQ) with
seeded due/not-due/unpublishable entries; assert state transitions, version rows, the
`notify` mock call on skip, and idempotency (run twice). Validator unit table for the times.
**Risks / edge cases:** timezone — store/compare UTC, accept ISO-8601; a schedule set on an
already-published entry (publish is a no-op, unpublish still valid); clock skew between API
and worker (both use DB `now()` where possible); the worker mocks Redis/queue in tests (call
the service, not the queue).

---

### T16.4 — Secure preview / draft-mode read (signed preview token) `effort:M` · deps: T16.1

**Goal / why:** let the frontend's **draft mode** render an unpublished entry exactly as it
will look live, without exposing drafts to the public.
**Personas:** 🔒 Security · 🌐 API · 🎨 UX · ⚙️ DevOps
**Current state:** public reads are `publishedOnly` (`findEntryBySlug(..,{publishedOnly:true})`);
`getContentPage` throws 404 for a draft and caches only published pages. Admin can read a draft
only with the admin cookie (`/admin/entries/:id`) — not usable from the frontend's server-side
draft-mode fetch.
**Target state:**

- **Mint a token (admin):** `POST /admin/entries/:id/preview-token` → a short-lived **HMAC**
  token over `{entryId, exp}` signed with `CONTENT_PREVIEW_SECRET` (constant-time verify;
  ~15-min default TTL), returned as `{ token, url }` where `url` points the frontend into
  draft mode. Requires `content:manage`.
- **Consume it (frontend, tokenless):** `GET /content/:typeKey/:slug/preview?token=…` (or
  `x-preview-token` header) → returns the **composed page** (`getContentPage` shape) built
  from the entry **regardless of status** (draft/scheduled/published), resolving inherited
  fields/blocks/terms/specs the same way. **`Cache-Control: private, no-store`**, **never**
  written to the Redis page cache, no cookie. An invalid/expired/absent token → **401**; a
  token for a different entry/slug → 401; a soft-deleted entry → 404.
- **Reuse composition:** factor the page-composition core so `getContentPage` (published,
  cached) and `getPreviewPage` (any status, uncached) share the assembly and differ only in
  the `publishedOnly` gate + caching.

**Affected files (likely):** `src/services/content/content-preview.service.ts` (new) or an
option on `content-page.service.ts`, `src/lib/preview/preview-token.ts` (new — HMAC
mint/verify, mirrors `stripe.ts` signing), `src/controllers/content-public.controller.ts`
(`getPreview`) + `content-entry-admin.controller.ts` (`postPreviewToken`),
`src/routes/content.routes.ts` + `src/routes/admin/content-entries.routes.ts`.

**Sub-tasks:**

- [ ] `preview-token.ts` (HMAC sign/verify, exp, constant-time compare).
- [ ] `POST /admin/entries/:id/preview-token` (guarded, returns token+url).
- [ ] `GET /content/:type/:slug/preview` (token-gated, any status, uncached, no cookie).
- [ ] Share the composition core between published-page and preview.

**Acceptance Criteria (AC):**

1. With a valid token, `GET …/preview` returns the composed page of a **DRAFT** entry (fields inherited, blocks/terms/specs resolved) — the same shape as `…/page`.
2. The response carries `Cache-Control: private, no-store`, sets **no** cookie, and is **never** stored in the Redis page cache (a subsequent public `…/page` on a still-draft entry still 404s).
3. No token / malformed / **expired** token → **401**; a token minted for a **different** entry or slug → 401 (bound to entry+slug).
4. A soft-deleted entry → 404 even with a valid token; `CONTENT_PREVIEW_SECRET` unset → preview disabled (503/404, documented) and `POST …/preview-token` → 501/409.
5. 🔒 Token verify is constant-time; the secret never appears in a response/log; the mint endpoint requires `content:manage`; the consume endpoint needs only a valid token (frontend server-side), never the admin cookie.
6. Non-functional: preview does the same bounded query set as the page compose; zero cache writes.

**Definition of Done (DoD):**

- [ ] all ACs verified by integration tests (draft render, no-store + no cache write, 401 matrix, expiry, deleted 404, RBAC on mint)
- [ ] token HMAC + constant-time verify; shared composition core; no draft leakage path
- [ ] typed errors; no `any`; signing mirrors the Stripe HMAC helper
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** integration minting a token then fetching preview of a draft; assert headers +
that the public `…/page` still 404s; forge/expire tokens for the 401 matrix (advance time or
sign with a wrong secret); RBAC on the mint route.
**Risks / edge cases:** token replay within TTL (acceptable for preview; keep TTL short);
binding to entry **and** slug so a token can't be reused across entries; make sure the shared
composition doesn't accidentally start caching drafts; preview of a **scheduled** entry (works —
status-agnostic).

---

### T16.5 — Revalidation webhook (signed outbound + retry worker + fan-out) `effort:L` · deps: T16.1 (wired by T16.2/T16.3)

**Goal / why:** the moment content changes, tell the Next.js frontend to re-render **exactly**
the affected pages (ISR `revalidatePath`/`revalidateTag`) — not a full rebuild.
**Personas:** ⚙️ DevOps · 🔒 Security · 🌐 API · 📊 Product
**Current state:** writes call `bustContentPagesForEntry` (clears **our** Redis page cache via
the self+incoming+outgoing fan-out and `findEntryPageKeys`), but nothing signals the frontend.
No outbound webhook exists (the Stripe webhook is **inbound**, verified in `stripe.ts`).
**Target state:**

- **Enqueue on change:** publish/unpublish/rollback/schedule-fire/delete enqueue **one**
  revalidation job carrying the affected **public paths** — computed from the SAME fan-out as
  the cache bust (self ∪ incoming referrers ∪ outgoing targets → `findEntryPageKeys` →
  `/{typeKey}/{slug}` or canonicalPath), plus optional cache **tags** (e.g. `type:{typeKey}`,
  `entry:{id}`). De-dupe paths.
- **Signed sender (worker):** new `revalidationQueue` (`QueueName.Revalidation`) + worker
  `content-revalidation.worker.ts` that POSTs `{ paths, tags, at }` to `REVALIDATE_WEBHOOK_URL`
  with an **HMAC** header (`x-revalidate-signature: sha256=…` over the raw body, keyed by
  `REVALIDATE_WEBHOOK_SECRET`) — the mirror of our inbound Stripe verify, so the frontend can
  verify us. Default retry/backoff + **dead-letter** (reuse `defaultJobOptions`). A 2xx =
  done; 5xx/network = retry; exhausted = dead-letter (logged), **never** failing the admin action.
- **Graceful off:** `REVALIDATE_WEBHOOK_URL` unset → `enqueueRevalidation` is a **no-op**
  (like the Redis-down cache path). Pure optimization; a content write must never fail because
  the frontend is unreachable.
- **Central helper** `src/services/content/revalidation.service.ts` `revalidateForEntry(entryId)`
  called right after each `bustContentPagesForEntry` (or folded into it behind a flag).

**Affected files (likely):** `src/services/content/revalidation.service.ts` (new),
`src/lib/queue/workers/content-revalidation.worker.ts` (new), `src/lib/queue/queues.ts`
(`revalidationQueue`), `src/worker.ts`, `src/lib/webhooks/sign.ts` (new — HMAC sign, shared
w/ preview-token style), `entry-admin.service.ts` + `content-schedule.service.ts` +
`content-page.service.ts` (call the helper), `env.schema` (already added in T16.1).

**Sub-tasks:**

- [ ] `revalidateForEntry(entryId)` → fan-out paths (reuse `findEntryPageKeys`) + tags, de-duped, enqueue (no-op if unset).
- [ ] `revalidationQueue` + signed-POST worker (HMAC body signature) + retry/dead-letter; register in `src/worker.ts`.
- [ ] Wire the helper into publish/unpublish/rollback/schedule-fire/delete.

**Acceptance Criteria (AC):**

1. Publishing an entry enqueues **one** revalidation job whose `paths` include the entry's own public path **and** the paths of entries that reference it / it references (the M14 fan-out), de-duplicated.
2. With `REVALIDATE_WEBHOOK_URL` set, the worker POSTs `{paths,tags,at}` with a valid `x-revalidate-signature` HMAC over the exact body; a test verifies the signature with the same secret.
3. `REVALIDATE_WEBHOOK_URL` **unset** → no job enqueued, no error; the publish still succeeds.
4. The sender **retries** on a 5xx/network error and **dead-letters** after the configured attempts; a failed webhook **never** fails or rolls back the originating publish/rollback/schedule action.
5. Delete/unpublish enqueue revalidation for the (now-gone/hidden) path **and** its former targets, computed **before** the edges are removed (matches the existing bust ordering in `deleteEntryForAdmin`).
6. 🔒 The secret is read from env, never logged or echoed; the signature is over the raw serialized body; unset secret with a set URL → refuse to send unsigned (log + skip, or send unsigned only if explicitly allowed — documented).
7. Non-functional: one job per change (not one per path); fan-out query reuses `findEntryPageKeys` (no N+1).

**Definition of Done (DoD):**

- [ ] all ACs verified (integration: enqueue-on-publish with a mocked queue; unit: signature helper + payload builder; worker: retry/dead-letter with a mocked fetch)
- [ ] no-op when unset; signed body; retry/dead-letter; never fails the admin action
- [ ] typed errors; no `any`; signing mirrors the Stripe HMAC helper
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** unit the payload/path builder (fan-out → de-duped paths) and the HMAC signer
(verify with the secret); integration assert one job enqueued on publish (queue mocked) and
none when URL unset; worker test with a mocked `fetch` for 2xx (SENT), 5xx (retry→dead-letter).
**Risks / edge cases:** infinite loop (a revalidation must not itself write content — it only
POSTs); very large fan-out (cap the paths list + log); the frontend contract (paths vs tags) —
agree the JSON shape with the frontend (open question); ordering on delete (enqueue before
`replaceEdgesForEntry([])`, like the current bust).

---

### T16.6 — Seed/settings + OpenAPI + full e2e + green gate + docs close-out `effort:M` · deps: all

**Goal / why:** document + prove the workflow surface and close the milestone.
**Personas:** 🌐 API · 🧪 QA · 📊 Product
**Current state:** M13–M15 close-out pattern (`docs.test.ts`, swagger tags, e2e, README, MCP).
**Target state:** seed the workflow **settings defaults** (`content_version_keep`; optionally a
`content_preview_ttl_minutes`) idempotently; OpenAPI tags/paths for the new admin routes
(`/admin/entries/:id/versions*`, `…/rollback`, `…/schedule`, `…/preview-token`) + the public
`…/preview`; `docs.test.ts` asserts the new paths + secured/public posture (admin secured;
preview token-gated & tokenless-of-cookie). A **full HTTP e2e** (`content-workflow-e2e.test.ts`):
edit an entry (versions accrue) → schedule a publish → run the sweep → it's live + a
`SCHEDULED_PUBLISH` version exists → mint a preview token → preview a **second** draft → roll
the first entry back a version → assert the revalidation job payload (queue mocked) carried the
right paths. Docs (README, this doc), MCP, memory updated.

**Affected files (likely):** `prisma/seed/settings.ts` (workflow defaults),
`src/plugins/swagger.plugin.ts`, `test/integration/docs.test.ts`,
`test/integration/content-workflow-e2e.test.ts` (new), `README.md`, this doc.

**Sub-tasks:**

- [ ] Seed workflow settings defaults (idempotent; stable counts across re-runs).
- [ ] OpenAPI tags/paths + `docs.test.ts` assertions (paths + secured/preview posture).
- [ ] Full e2e: edit→version → schedule→sweep→live → preview draft → rollback → revalidation payload.
- [ ] README workflow surface; MCP doc + memory; full green gate.

**Acceptance Criteria (AC):**

1. `/docs` documents the versions/rollback/schedule/preview-token admin routes + the public preview; the docs test asserts them + posture (admin `cookieAuth`, preview not cookie-secured).
2. The e2e deterministically covers version accrual → schedule → sweep-publish (+`SCHEDULED_PUBLISH` version) → preview a draft (200 + `no-store`) → rollback (+`ROLLBACK` version) → revalidation enqueued with the fan-out paths.
3. Seed/settings defaults are idempotent (re-run → no dupes; verified by count).
4. Full green gate; docs + MCP + memory updated; no AI trace.

**Definition of Done (DoD):**

- [ ] green gate (lint + typecheck + build + `npm test` + format); the request-heavy e2e stays under the global rate limit (build once, like the M14/M15 tests)
- [ ] docs/MCP/memory updated; README surface added
- [ ] no AI trace; then push + MR (owner authorizes)

**Test notes:** the e2e is the milestone anchor — drive the sweep via the service (not BullMQ),
mock the revalidation queue to assert the payload, advance time for the schedule.
**Risks / edge cases:** the e2e's admin request count vs the 100/min limiter (build the fixtures
once in `beforeAll`); worker/queue mocking so the suite stays hermetic (no live Redis).

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-16.1: Version the full composition (blocks) + terms + specs** — snapshot & roll back
  an entry's blocks/terms/specs too, not just the entry row, for true "restore the whole page".
  Bigger (deep snapshot + restore diffing). · M16+ or a dedicated task · L.
- **IDEA-16.2: Side-by-side version diff API** — return a field-level diff between two versions
  (added/removed/changed) so the admin panel can render a redline. · M16+ · M.
- **IDEA-16.3: Draft-alongside-published (true two-track)** — keep an editable DRAFT copy while
  a PUBLISHED version stays live (edit without unpublishing), publishing swaps them. A deeper
  model change than status+versions; the "gold standard" CMS workflow. · later · L.
- **IDEA-16.4: Scheduled-content calendar endpoint** — list all entries with a pending
  `scheduledPublishAt`/`scheduledUnpublishAt` for an editorial calendar view. · M16+ · S.
- **IDEA-16.5: Per-entry delayed BullMQ job instead of a sweep** — precise firing (no up-to-1-min
  lag) at the cost of per-entry job bookkeeping + cancellation. Revisit if minute-granularity
  isn't enough. · perf/late · M.
- **IDEA-16.6: Author notification on scheduled publish success** — `content.scheduled_published`
  to the author when their timed content goes live (off by default; opt-in). · M16+ · S.
- **IDEA-16.7: Approval workflow (submit → review → approve/publish)** — an editorial approval
  state + reviewer role before publish; pairs with RBAC (M20/M21). · platform phase · L.
- **IDEA-16.8: Revalidation batching/debounce** — coalesce a burst of writes into one webhook
  per short window to spare the frontend during bulk edits. · perf (M27) · S.
- **IDEA-16.9: Preview of a specific version** — preview any historical version (not just the
  current draft), so an editor can eyeball an old version before rolling back. · M16+ · S.
- **IDEA-16.10: Inbound revalidation ack / health** — record the frontend's 2xx + a `/admin`
  view of recent revalidation deliveries (like `NotificationDelivery`). · platform · M.

## Risks & open questions

> **Items 1, 3, 4, 5 are RESOLVED — see "✅ Locked decisions (owner, 2026-08-12)" above.**
> The list below is kept as the original decision menu for the record.

1. **Versioning trigger** — ✅ LOCKED: snapshot on **every save + publish/unpublish**, pruned
   to `content_version_keep`. _(was: vs publish-only)_
2. **Version scope** — proposed: the **entry row** (title/slug/locale/data/seo/sortOrder/status)
   only; blocks/terms/specs excluded (IDEA-16.1). Confirm that "rollback = restore the entry's
   fields" is enough for now.
3. **Rollback target status** — ✅ LOCKED: rollback restores content but leaves the entry
   **DRAFT** (a human re-publishes). _(was: vs keep current status)_
4. **Preview auth** — ✅ LOCKED: a short-lived **HMAC preview token** bound to entry+slug,
   minted by an admin. _(was: vs a shared header secret)_
5. **Revalidation + preview config location** — ✅ LOCKED: **Settings** (admin-editable URL) +
   secrets via the M10 secret-box; no new env vars. _(was: vs env `REVALIDATE_*`/`CONTENT_PREVIEW_SECRET`)_
6. **Scheduling mechanism** — proposed: a **repeatable ~60s sweep** (idempotent, mirrors
   reservation-release; up to ~1-min lag). Alternative: per-entry **delayed** BullMQ jobs
   (precise, more bookkeeping — IDEA-16.5). _Confirm._
7. **Schedule endpoint shape** — proposed: a dedicated `PATCH /admin/entries/:id/schedule`.
   Alternative: accept `scheduledPublishAt`/`scheduledUnpublishAt` on the existing entry
   `PATCH`. _Confirm._
8. **Frontend revalidation contract** — the exact JSON (`{paths[], tags[]}`) and signature
   header name must be agreed with the Next.js frontend team. Proposed above; confirm shape.
9. **Notifications** — WIRE `content.schedule_failed` (ops) on a skipped scheduled publish;
   author success notice is IDEA-16.6 (off by default). Confirm.
10. **Migration/back-compat** — new columns are nullable + additive; existing entries get no
    versions retroactively (history starts now). Acceptable? (A one-off backfill of a `SAVE`
    version per existing entry is a small optional add.)
