# Milestone M15 — Specs (technical spec tables) (task breakdown)

> White-label content-core milestone #3 (after M13 Taxonomy, M14 Relations). Adds
> **structured technical specification tables** — the Amazon/Digikala "Specifications"
> block and the second client's per-program requirement tables. A reusable
> **SpecForm → Group → Key** template is authored once, **auto-selected** for an entry
> from its content-type/category, filled per entry, and rendered/compared on the
> storefront. Performance-first: cached form structure, normalized values, batched
> reads, ETag. Modeled on Quark's `SpecsForm → SpecsGroup → SpecsEntry(key) → SpecsValue`
> but fixing its main pain (manual fill, no per-entry hiding).

## Recap — goal (from → to)

**From:** the content engine has typed fields on a content type (M1) but no way to
model a **shared, categorized specification table** that many entries fill against,
no comparison, and no per-entry control over which spec rows show. Quark's Specs was
a dedicated module (`SpecsForm/Group/Entry/Value`) whose weakness was **entirely manual
fill** and no per-entry visibility control.

**To:** a dedicated **Specs** module: an admin builds a `SpecForm` (named template) of
ordered **Groups**, each holding ordered typed **Keys** (single-line text, multi-line
text, checkbox/boolean, number-with-unit, select, multi-select). A form is **attached
to a content-type and/or a taxonomy term**, so it is **auto-selected** when authoring an
entry. Each entry fills **values** and can **disable a whole group or a single key** for
that entry. The storefront reads an assembled, cache-friendly **spec sheet** and a
**comparison matrix** across entries — all published-only, ETagged, and batched.

**Effort:** ~8–11 dev-days across 7 tasks. **Deps:** M13 (Taxonomy — Term attach point),
M14 (`ContentType.config` — type attach point + page composition + cache/ETag patterns),
content engine (M1), RBAC (M9), audit (M4).

## Entry criteria

- M14 merged to `main` (done — MR !28, `e4ddf42`).
- Green baseline: `lint`/`typecheck`/`build`/`npm test` (147 files / 840 tests)/`format:check` pass.
- Reusable patterns in place: materialized-tree + admin CRUD + capability guard
  (`taxonomy:manage`, M13), typed field-validation engine (`field-validation.ts`, M1),
  type-level `ContentType.config` (M14), Redis cache + SCAN-bust + ETag
  (`content-page-cache.ts`/`taxonomy-cache.ts`), audit (`audit.service.ts`),
  page composition (`content-page.service.ts`, M14 T14.5).

## Exit criteria = Milestone DoD (expanded)

- [ ] An admin can build a **SpecForm** with ordered **Groups** and ordered typed **Keys**
      (TEXT / TEXTAREA / BOOLEAN / NUMBER(+unit) / SELECT / MULTISELECT), toggle each active,
      and reorder — all capability-guarded (`specs:manage`) and audited.
- [ ] A form is **attached** to a content-type (via `ContentType.config.specFormKey`) and/or
      a **taxonomy term** (`Term.specFormId`); an entry's applicable form is **auto-resolved**
      by a documented precedence.
- [ ] An entry can **fill values** (validated per key type) and **disable a whole group or a
      single key** for that entry; unknown keys/ids for the resolved form are rejected.
- [ ] The public **spec sheet** (`GET /content/:type/:slug/specs`) returns the assembled,
      published-only groups/keys **minus disabled ones**, with values — Redis-cached (form
      structure) + **ETag/304**; and is included in the composed page (T14.5).
- [ ] A **comparison** endpoint returns a batched, published-only matrix across several
      entries of the same form, with optional **diff** marking — no N+1, ETagged.
- [ ] **Performance:** form structure cached + busted on write; values normalized + indexed;
      single-sheet read is O(1) queries; compare is O(1) queries regardless of entry count.
- [ ] Idempotent **seed**, OpenAPI tags/paths, docs test, **full HTTP e2e**; full green gate;
      docs (README, this doc) + MCP + memory updated; **no AI trace**; then push + MR.

## Task dependency order

```
T15.1 (schema + repository + attach points + indexes)   ← foundation
   ├─ T15.2 (admin form/group/key CRUD + reorder + capability + attach)  ← deps 15.1
   ├─ T15.3 (spec value validation engine — pure)                        ← deps 15.1
   │      └─ T15.4 (entry spec authoring: resolve form + values + per-entry disable) ← deps 15.2, 15.3
   │             ├─ T15.5 (public spec sheet read + cache + ETag + page integration) ← deps 15.4
   │             └─ T15.6 (comparison API)                                            ← deps 15.4
   └──────────────────── T15.7 (seed + OpenAPI + e2e + close-out)                     ← deps all
```

## Effort roll-up

| Task  | Title                                                              | Effort |
| ----- | ------------------------------------------------------------------ | ------ |
| T15.1 | Specs schema (Form/Group/Key + EntrySpec/Value) + repo + attach    | M      |
| T15.2 | Admin: SpecForm/Group/Key CRUD + reorder + `specs:manage` + attach | L      |
| T15.3 | Spec value validation engine (typed, pure)                         | M      |
| T15.4 | Entry spec authoring: form resolution + values + per-entry disable | L      |
| T15.5 | Public spec sheet read + cache + ETag + page composition           | M      |
| T15.6 | Comparison API (batched matrix + diff)                             | M      |
| T15.7 | Seed + OpenAPI + full e2e + green gate + docs close-out            | M      |

## 🔔 Notifications sweep (milestone-wide)

Specs is **admin-authoring + public read** — no user-facing state transitions and no
approval flow. Admin structural edits (form/group/key create/update/delete, attach,
per-entry disable) are **audited** (`audit.service.ts`) but do not `notify()`. **Explicit
decision: no `notify()` in M15.** (Recorded so it isn't an oversight; if a future
"spec change alert to subscribers" is wanted, it belongs to the notifications engine as
its own task.)

---

### T15.1 — Specs schema (Form/Group/Key + EntrySpec/Value) + repo + attach points `effort:M` · deps: M14

**Goal / why:** the normalized data model everything else builds on. Get the shape and
indexes right so single-sheet reads and comparisons are cheap.
**Personas:** 🏛️ Architect · 🗄️ Data · ⚙️ DevOps (perf) · 🔒 Security
**Current state:** no specs model. Taxonomy `Term` (`prisma/schema.prisma`) exists with
`metadata Json`; `ContentType.config Json?` exists (M14). Entry↔term via `EntryTerm`.
**Target state:**

- New Prisma models + enum:
  - `SpecKeyType` enum: `TEXT` (single-line), `TEXTAREA` (multi-line), `BOOLEAN` (checkbox),
    `NUMBER` (numeric, optional `unit`), `SELECT` (one of `options`), `MULTISELECT` (subset).
  - `SpecForm` (id, `key` @unique, name, description?, isActive, timestamps) `@@map("spec_forms")`.
  - `SpecGroup` (id, `formId` → SpecForm onDelete Cascade, name, description?, sortOrder,
    isActive, timestamps) `@@index([formId, sortOrder])` `@@map("spec_groups")`.
  - `SpecKey` (id, `groupId` → SpecGroup onDelete Cascade, `key`, label, `type SpecKeyType`,
    unit?, options Json `@default("[]")`, config Json `@default("{}")` (min/max/maxLength/
    required/placeholder/help), sortOrder, isActive, timestamps) `@@unique([groupId, key])`
    `@@index([groupId, sortOrder])` `@@map("spec_keys")`.
  - `EntrySpec` (id, `entryId` @unique → Entry onDelete Cascade, `specFormId` → SpecForm
    onDelete SetNull, `disabledGroupIds String[]`, `disabledKeyIds String[]`, timestamps)
    `@@map("entry_specs")` — one per entry: the resolved-form snapshot + the per-entry
    hide-lists.
  - `SpecValue` (id, `entryId` → Entry onDelete Cascade, `specKeyId` → SpecKey onDelete
    Cascade, value Json, timestamps) `@@unique([entryId, specKeyId])` `@@index([specKeyId])`
    `@@map("spec_values")` — **entryId denormalized** so both single-sheet (`WHERE entry_id=?`)
    and compare (`WHERE entry_id IN (…)`) are single indexed queries.
- Attach points: add **`Term.specFormId?`** (FK → SpecForm onDelete SetNull, `@@index`) so a
  category auto-selects a form (the owner's idea); the content-type attach reuses the existing
  **`ContentType.config.specFormKey`** (validated in T15.2 — no schema change).
- Repository `spec.repository.ts`: form/group/key CRUD + `findFormByKey`/`findAssembledForm`
  (form with active groups→keys ordered), reorder helpers, `findEntrySpec(entryId)`,
  `replaceEntrySpecValues(entryId, formId, values, disabled)` (transactional), batch
  `valuesForEntries(entryIds)` and `entrySpecsForEntries(entryIds)`.

**Affected files (likely):** `prisma/schema.prisma` (+ migration `add_specs`),
`src/repositories/spec.repository.ts` (new), `src/generated/prisma/*` (regen),
`test/helpers/db.ts` (truncate list + the new tables).

**Sub-tasks:**

- [ ] Prisma models + `SpecKeyType` enum + `Term.specFormId`; migration via the non-interactive diff flow.
- [ ] Repository: CRUD + assembled-form load + entry-spec load + batch loaders.
- [ ] Extend `resetDatabase()` truncate list with `spec_forms, spec_groups, spec_keys, entry_specs, spec_values`.

**Acceptance Criteria (AC):**

1. Migration applies cleanly; `prisma migrate diff` shows no drift afterward; regen client compiles.
2. Deleting a `SpecForm` cascades its groups→keys and set-nulls `Term.specFormId` and `EntrySpec.specFormId` (never dangles).
3. Deleting an `Entry` cascades its `EntrySpec` + `SpecValue` rows.
4. `SpecKey.key` is unique per group (not across groups); `SpecValue` is unique per `(entryId, specKeyId)`.
5. `findAssembledForm(key)` returns groups (sortOrder asc) each with keys (sortOrder asc), active-only, in one round of queries.
6. Non-functional: `valuesForEntries([...N ids])` issues **one** query (asserted), using the `(entryId, specKeyId)` / `specKeyId` indexes.
7. 🔒 The repo never trusts client ids for ordering/keys — `sortOrder`/`path`-like fields are server-set.

**Definition of Done (DoD):**

- [ ] all ACs verified by tests (repository integration tests)
- [ ] migration applies + no drift; truncate list updated so other suites stay isolated
- [ ] indexes present (`@@index`/`@@unique` as specified); no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace; style matches the taxonomy/menu repos

**Test notes:** repository integration tests for cascade/set-null, uniqueness, assembled-form
ordering, and the batched value loader (single-query assertion).
**Risks / edge cases:** `String[]` disabled-lists need Postgres array defaults (mind the
Prisma-7 rust-free `isEmpty` quirk found in M13 — filter in JS, don't rely on `{ isEmpty }`);
choose `entryId`-denormalized `SpecValue` to keep compare cheap.

---

### T15.2 — Admin: SpecForm/Group/Key CRUD + reorder + `specs:manage` + attach `effort:L` · deps: T15.1

**Goal / why:** let an editor build and maintain spec templates, and attach a form to a
type/category so it auto-applies. The authoring backbone.
**Personas:** 🎨 UX (admin) · 🌐 API · 🔒 Security · 📊 Product
**Current state:** taxonomy admin (`admin-taxonomy.controller.ts` + `routes/admin/taxonomies.routes.ts`)
is the template: capability-guarded CRUD, reorder, audit. Capabilities in
`src/services/authz/capabilities.ts`; audit actions in `audit.service.ts`.
**Target state:**

- New capability **`specs:manage`** (granted to SUPER_ADMIN + EDITOR); RBAC matrix + tests updated.
- Admin routes under `/admin/spec-forms` (guarded by `specs:manage`):
  - Form: `GET /` (list), `POST /` (create), `GET /:id` (with assembled tree), `PATCH /:id`, `DELETE /:id`.
  - Group: `POST /:id/groups`, `PATCH /:id/groups/:groupId`, `DELETE /:id/groups/:groupId`,
    `PATCH /:id/groups/reorder`.
  - Key: `POST /:id/groups/:groupId/keys`, `PATCH /.../keys/:keyId`, `DELETE /.../keys/:keyId`,
    `PATCH /.../keys/reorder`.
- Key config validation on write: SELECT/MULTISELECT require non-empty `options`; NUMBER may set
  `min`/`max`/`unit`; TEXT/TEXTAREA may set `maxLength`; a `required` flag is allowed.
- **Attach**: reuse M14 `ContentType.config` — add `specFormKey?` to `ContentTypeConfig`
  (`content-relations.config.ts`) validated to reference a real active form; and add
  `PATCH /admin/taxonomies/:id/terms/:termId` acceptance of `specFormId` (validated to a real
  active form) so a **category** carries a form (the owner's auto-select idea).
- Audit every mutation (`spec_form.*`, `spec_group.*`, `spec_key.*`); `AuditTargetType` additions.

**Affected files (likely):** `src/services/spec/spec-admin.service.ts` (new),
`src/controllers/admin-spec.controller.ts` (new), `src/routes/admin/spec-forms.routes.ts` (new)

- registration in `routes/admin/index.ts`, `src/models/spec.schemas.ts` + `spec.mappers.ts` (new),
  `src/services/authz/capabilities.ts`, `src/services/audit.service.ts`,
  `src/models/content/content-relations.config.ts` (+ `specFormKey`),
  `src/services/content/term-admin.service.ts` + taxonomy schemas (accept `specFormId`),
  `test/helpers/rbac` matrix.

**Sub-tasks:**

- [ ] `specs:manage` capability + role map + matrix test.
- [ ] Form/Group/Key CRUD services + controllers + schemas + routes (guarded).
- [ ] Reorder groups (scoped to form) + keys (scoped to group), transactional.
- [ ] Key-config validation (options/min/max/unit/maxLength/required) per type.
- [ ] Attach: `ContentType.config.specFormKey` (validate) + `Term.specFormId` (validate).
- [ ] Audit + `AuditTargetType` entries.

**Acceptance Criteria (AC):**

1. `POST /admin/spec-forms` creates a form (unique `key`; duplicate → 409); `GET /:id` returns the assembled group→key tree.
2. Groups and keys create/update/delete under their parent; a group/key of another form/group → 404; deletes cascade (key removal removes its `SpecValue`s).
3. `PATCH .../groups/reorder` and `.../keys/reorder` renumber only the given parent's children, atomically; a foreign id in the list → 400 (no partial write).
4. A SELECT/MULTISELECT key with empty `options` → 400; a NUMBER key accepts `unit`/`min`/`max`; a TEXT key accepts `maxLength`.
5. `PATCH /admin/content-types/:id` with `config.specFormKey` naming a **missing/inactive** form → 400; a real active form persists.
6. `PATCH /admin/taxonomies/:id/terms/:termId` with `specFormId` naming a missing/inactive form → 400; a real one persists and is returned.
7. 🔒 Every route is guarded by `specs:manage`: 401 without a token, 403 for an admin lacking it (e.g. SUPPORT); SUPER_ADMIN + EDITOR pass.
8. Every mutation writes exactly one audit row with actor + action + target.

**Definition of Done (DoD):**

- [ ] all ACs verified by tests (integration: CRUD, reorder, attach-validation, RBAC, audit)
- [ ] capability wired into the RBAC matrix + `/admin/me` capabilities
- [ ] typed errors (`BadRequestError`/`ConflictError`/`NotFoundError`); no `any`
- [ ] lint/typecheck/build/test/format green; no AI trace; matches the taxonomy admin handwriting

**Test notes:** mirror `admin-taxonomies.test.ts`/`admin-terms.test.ts`/`admin-term-reorder.test.ts`;
add RBAC guard + audit assertions.
**Risks / edge cases:** deleting a key that has values across many entries (cascade cost — bounded,
but note it); reorder must be scoped and atomic; attach validation must check **active** forms.

---

### T15.3 — Spec value validation engine (typed, pure) `effort:M` · deps: T15.1

**Goal / why:** validate an entry's spec values against the form's key types **without DB
access** — pure, fast, unit-testable, mirroring the content field-validation engine.
**Personas:** 🏛️ Architect · 🔒 Security · 🧪 QA
**Current state:** `src/services/content/field-validation.ts` validates content field data by
type and returns `{ values, errors }`. No spec equivalent.
**Target state:**

- `spec-validation.ts`: `validateSpecValues(keys: ResolvedSpecKey[], input: Record<keyId,val>)`
  → `{ values, errors }`.
  - `TEXT`: string, trimmed, `maxLength`; `TEXTAREA`: string, `maxLength` (multi-line allowed).
  - `BOOLEAN`: real boolean (checkbox) — coerce `"true"/"false"`? No: require boolean; reject otherwise.
  - `NUMBER`: finite number within `min`/`max`; `unit` is presentational (echoed, not validated as input).
  - `SELECT`: value ∈ `options`; `MULTISELECT`: array ⊆ `options`, deduped.
  - `required` keys: missing/empty → error keyed by keyId; non-required missing → omitted.
- Injection-safe by construction (values are typed/whitelisted; never interpolated into SQL).

**Affected files (likely):** `src/services/spec/spec-validation.ts` (new),
`src/models/spec.types.ts` (`ResolvedSpecKey`, `SpecKeyConfig`).

**Sub-tasks:**

- [ ] Per-type validators + `required` handling + error map keyed by keyId.
- [ ] Options membership (SELECT/MULTISELECT), numeric range (NUMBER), length (TEXT/TEXTAREA).

**Acceptance Criteria (AC):**

1. Valid input for each type passes and normalizes (trim text, dedupe multiselect, coerce nothing silently).
2. A NUMBER outside `min`/`max`, a SELECT value not in `options`, a MULTISELECT with a non-member, a BOOLEAN that isn't a boolean, and an over-`maxLength` TEXT each produce a **field-scoped** error; nothing is silently accepted.
3. A `required` key that is missing/empty → error; a non-required missing key → omitted from `values` (not `null`-filled).
4. Unknown key ids in the input are ignored by the pure engine (membership is enforced by the caller in T15.4 with the resolved form).
5. The engine performs **no** I/O (pure) — unit-testable without a DB.

**Definition of Done (DoD):**

- [ ] all ACs verified by **unit** tests (fast, no DB)
- [ ] no `any`; typed error map; mirrors `field-validation.ts` conventions
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** exhaustive unit table per type (happy + each failure) — like `content-filter.test.ts`.
**Risks / edge cases:** BOOLEAN coercion policy (decide: strict boolean); empty string vs missing for
required; number parsing (reject `NaN`/`Infinity`/numeric-looking strings unless explicitly coerced).

---

### T15.4 — Entry spec authoring: form resolution + values + per-entry disable `effort:L` · deps: T15.2, T15.3

**Goal / why:** the heart of the feature — auto-select the right form for an entry, fill values,
and (the owner's must-have) **disable a whole group or a single key per entry**.
**Personas:** 🎨 UX · 🌐 API · 🔒 Security · 🗄️ Data
**Current state:** entry admin (`entry-admin.service.ts`) validates + persists content data + terms

- busts pages (M14). No spec authoring.
  **Target state:**

* **Form resolution** `resolveEntrySpecForm(entry)`: pick the applicable `SpecForm` by a documented
  precedence — **(1)** the entry's content-type `config.specFormKey`; **(2)** else the first active
  form among the entry's assigned terms' `specFormId` (deterministic order); else none. _(Precedence
  is an open question — see Risks.)_
* Admin endpoints:
  - `GET /admin/entries/:id/specs` → the resolved form (assembled) + the entry's current values +
    `disabledGroupIds`/`disabledKeyIds` (the editor's fill view).
  - `PUT /admin/entries/:id/specs` body `{ values: {keyId: val}, disabledGroupIds?, disabledKeyIds? }`
    → validate values (T15.3) against the **resolved form's keys**, reject values/disabled-ids not in
    the form (422/400), then `replaceEntrySpecValues` (transactional) + upsert `EntrySpec`
    (formId snapshot + disabled lists) + **bust the entry's composed page** (reuse
    `bustContentPagesForEntry`, M14).
* Publish guard consideration: a spec value referencing nothing external → no publish guard needed
  (values are self-contained); **explicit "no publish guard" decision** recorded.

**Affected files (likely):** `src/services/spec/entry-spec.service.ts` (new),
`src/controllers/content-entry-admin.controller.ts` (add spec handlers),
`src/routes/admin/content-entries.routes.ts` (add `/:id/specs` GET+PUT),
`src/services/content/content-page.service.ts` (bust reuse), `src/models/spec.schemas.ts`.

**Sub-tasks:**

- [ ] `resolveEntrySpecForm` (type-config primary, term secondary; documented precedence).
- [ ] `GET /admin/entries/:id/specs` (form + values + disabled).
- [ ] `PUT /admin/entries/:id/specs`: validate values + membership + disabled-id membership; persist txn; bust page.
- [ ] Disabled-id validation: `disabledGroupIds` ⊆ form groups; `disabledKeyIds` ⊆ form keys.

**Acceptance Criteria (AC):**

1. Given a content type with `config.specFormKey`, When `GET /admin/entries/:id/specs`, Then the assembled form + empty values are returned; after `PUT`, the values round-trip.
2. Given a term with `specFormId`, Then the term's form is resolved (precedence: **term first, then the type's `config.specFormKey` default**).
3. `PUT` with a value failing its key type → 422 field-scoped (from T15.3); nothing persists.
4. `PUT` with a `keyId` **not in** the resolved form → 400 (membership enforced); likewise a `disabledGroupIds`/`disabledKeyIds` id not in the form → 400.
5. Disabling a group and a key persists in `EntrySpec`; re-`PUT` with empty disabled-lists clears them.
6. `PUT` is transactional: a mid-write failure leaves the previous values intact (no partial value set).
7. `PUT` busts the entry's composed page (`page:v1:<type>:<slug>` gone), so the next page/specs read is fresh.
8. 🔒 Both endpoints require the content capability (admin only); a customer/token-less request → 401/403.

**Definition of Done (DoD):**

- [ ] all ACs verified by integration tests
- [ ] transactional value replacement; membership + disabled-id validation; page bust wired
- [ ] typed errors; no `any`; matches the entry-admin/taxonomy authoring handwriting
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** integration seeding a form + type/term attach + entry; assert resolution precedence,
value validation, membership rejection, disable persistence, transactional rollback, page bust.
**Risks / edge cases:** the entry's category/type changes → resolved form changes and old values may
orphan (keep `EntrySpec.specFormId` as the snapshot; surface a "form changed" state to the editor,
candidate IDEA); which capability guards specs authoring (reuse `content:manage`, since specs are part
of authoring an entry — vs `specs:manage` for template edits) — **decision: `content:manage`** for
entry-level fill, `specs:manage` for template CRUD.

---

### T15.5 — Public spec sheet read + cache + ETag + page composition `effort:M` · deps: T15.4

**Goal / why:** deliver the storefront "Specifications" block fast: assembled groups/keys minus the
entry's disabled ones, with values — cached and ETagged, and folded into the one-request page.
**Personas:** 🌐 API · ⚙️ DevOps (perf) · 🔒 Security
**Current state:** M14 page composition (`content-page.service.ts`) returns entry+breadcrumbs+reverse;
Redis-cache + ETag patterns exist (`content-page-cache.ts`, `taxonomy-cache.ts`). No spec read.
**Target state:**

- `GET /content/:typeKey/:slug/specs` → `{ formKey, groups: [{ name, keys: [{ key, label, type, unit, value }] }] }`
  for a **published** entry: the assembled form (active groups/keys) **minus** `disabledGroupIds`/
  `disabledKeyIds`, with each key's value filled (or omitted if unset). Published-only → 404 for a draft.
- **Cache**: `spec-cache.ts` caches the assembled **form structure** keyed `spec:v1:<formKey>`
  (busted on any form/group/key admin write via SCAN+DEL, mirroring `taxonomy-cache.ts`). The per-entry
  values + disabled lists are fetched with the entry (small); the sheet read emits a strong **ETag/304**.
- **Page integration**: extend `content-page.service.ts` (T14.5) so the composed page includes a
  `specs` section for entries whose type/term resolves a form; the page cache already busts on entry
  writes (M14 fan-out) — spec value writes also bust the page (T15.4).

**Affected files (likely):** `src/lib/cache/spec-cache.ts` (new),
`src/services/spec/spec-read.service.ts` (new), `src/controllers/content-public.controller.ts`
(add `getSpecs`), `src/routes/content.routes.ts` (add `/:typeKey/:slug/specs`),
`src/services/content/content-page.service.ts` (include specs), `src/services/spec/spec-admin.service.ts`
(call `bustSpecForm` on writes).

**Sub-tasks:**

- [ ] Assemble sheet (form structure ∖ disabled + values); published-only.
- [ ] `spec-cache.ts` (get/set/bust form structure) + `bustSpecForm(formKey)` on every admin write.
- [ ] ETag/304 on the sheet controller (reuse the `etagOf` pattern).
- [ ] Include `specs` in page composition.

**Acceptance Criteria (AC):**

1. `GET /content/:type/:slug/specs` returns groups/keys in order with values; a **disabled group** and a **disabled key** are **absent** from the output.
2. A second identical read is served from the form-structure cache; the sheet carries a strong **ETag** and a matching `If-None-Match` → **304**.
3. Editing the form (add/rename/reorder a group/key, toggle active) busts `spec:v1:<formKey>` → the next read reflects it; editing an **entry's** spec values busts that entry's page (T15.4) so `…/page` is fresh.
4. 🔒 A draft/soft-deleted entry's specs → 404; values never leak for non-published entries; a key/group toggled inactive at the form level never appears.
5. The composed `…/page` includes a `specs` section for an entry with a resolved form, and omits it otherwise.
6. Non-functional: the sheet read is a bounded, batched set of queries (form structure cached; one values query); Redis down → correct live-built sheet (graceful degrade) with a working ETag.

**Definition of Done (DoD):**

- [ ] all ACs verified by integration tests (incl. a cache-hit + bust test with a fake-redis, mirroring `taxonomy-cache.test.ts`)
- [ ] ETag/304 identical to the menu/taxonomy/page controllers
- [ ] page composition includes specs; graceful Redis-down
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** integration for sheet assembly + disabled filtering, cache-hit staleness + bust, ETag/304,
draft 404, page inclusion, Redis-down degrade.
**Risks / edge cases:** disabled a whole group vs its keys individually (group disable wins); form-structure
cache key vs multi-locale (single-locale now — note); value type rendering (NUMBER+unit shape).

---

### T15.6 — Comparison API (batched matrix + diff) `effort:M` · deps: T15.4

**Goal / why:** the Amazon/Digikala "compare products" table — the headline reason specs are
structured. Must be fast for several entries at once.
**Personas:** 🌐 API · 📊 Product · ⚙️ DevOps (perf)
**Current state:** none.
**Target state:**

- `GET /content/:typeKey/specs/compare?slugs=a,b,c[&diff=true]` → a matrix: the **union of active
  groups/keys** of the (shared) form, each row aligned across the requested **published** entries with
  their values (or null). Bounded to a small max number of entries (e.g. ≤ 5). With `diff=true`, each
  row is flagged `differs: true` when the entries' values aren't all equal (for "highlight differences").
- **Performance:** the form structure is cached (T15.5); all entries' values load in **one** batched
  query (`valuesForEntries`); disabled lists apply per-column (a key/group disabled for one entry shows
  null for that column, still present in the matrix). ETag/304 on the response.
- Entries that resolve **different** forms → the endpoint compares only within the primary entry's form
  (documented) or 400s on mismatch (decision below).

**Affected files (likely):** `src/services/spec/spec-compare.service.ts` (new),
`src/controllers/content-public.controller.ts` (add `getSpecsCompare`), `src/routes/content.routes.ts`,
`src/models/spec.schemas.ts`.

**Sub-tasks:**

- [ ] Resolve the shared form + assemble the matrix (groups→keys × entries).
- [ ] Batched value load (one query) + per-column disabled application.
- [ ] `diff=true` row flagging; entry cap; ETag.

**Acceptance Criteria (AC):**

1. `GET .../specs/compare?slugs=a,b` returns a matrix of the form's groups/keys with a value per entry; a key unset for one entry is `null` in that column.
2. `diff=true` flags rows where values differ across the compared entries; identical rows are not flagged.
3. A **disabled** key/group for one entry shows `null` for that entry's column (not removed from the matrix — other entries may show it).
4. 🔒 Only **published** entries are compared; a draft/unknown slug is omitted (or 404 per the documented rule); no draft values leak.
5. Requesting more than the max entries (e.g. 6 when cap is 5) → 400.
6. Non-functional: values for **N** entries load in **one** query (asserted); the form structure comes from cache; the response is ETagged (304 on revalidate).
7. Entries of a different form than the primary → the documented behavior (compare-within-primary or 400) is enforced.

**Definition of Done (DoD):**

- [ ] all ACs verified by integration tests
- [ ] single batched value query proven (no N+1); ETag/304
- [ ] entry cap + published-only + documented cross-form rule
- [ ] lint/typecheck/build/test/format green; no AI trace

**Test notes:** integration seeding a form + 2–3 entries with overlapping/differing values + a disabled
key on one; assert matrix, diff flags, null columns, cap, published-only, single-query batch.
**Risks / edge cases:** value equality for diff (compare normalized values; MULTISELECT order-insensitive);
unit-aware comparison (candidate IDEA — out of scope); large `slugs` list (cap + validation).

---

### T15.7 — Seed + OpenAPI + full e2e + green gate + docs close-out `effort:M` · deps: all

**Goal / why:** ship a believable spec demo, document + prove the surface, and close the milestone.
**Personas:** 🌐 API · 🧪 QA · 📊 Product
**Current state:** M13/M14 close-out pattern (`prisma/seed/*`, swagger tags, `docs.test.ts`, e2e).
**Target state:** idempotent seed `prisma/seed/specs.ts` — a demo `SpecForm` (e.g. a
"program-requirements" table: groups "Eligibility"/"Costs"/"Timeline" with typed keys, incl. a
BOOLEAN and a SELECT), attached to a `demo_`-prefixed type/term, and demo entry values (with one
disabled key) — upserted by key/slug, wired into `prisma/seed.ts`. OpenAPI tags `admin-specs` +
`specs`; `docs.test.ts` asserts the new tags/paths + secured/public posture. A **full HTTP e2e**
(`specs-e2e.test.ts`): build form→groups→keys → attach to a type → author an entry's values →
disable a group + a key → read the public sheet (disabled absent) → compare two entries (diff).
Docs (README, this doc), MCP, memory updated.

**Affected files (likely):** `prisma/seed/specs.ts` (new), `prisma/seed.ts`,
`src/plugins/swagger.plugin.ts`, `test/integration/docs.test.ts`,
`test/integration/specs-e2e.test.ts` (new), `README.md`, this doc.

**Sub-tasks:**

- [ ] Idempotent seed (upsert by key/slug); verify stable counts across re-runs.
- [ ] OpenAPI tags/paths + `docs.test.ts` assertions (paths + secured/public posture).
- [ ] Full e2e: build→attach→author→disable→sheet→compare.
- [ ] README specs surface; MCP doc + memory; full green gate.

**Acceptance Criteria (AC):**

1. `/docs` documents the new admin (`admin-specs`) + public (`specs`) routes; the docs test asserts them + posture (admin secured, public tokenless).
2. The e2e deterministically covers build → attach → author values → disable group+key → public sheet (disabled absent) → compare (diff flags).
3. Seed is idempotent (re-run → no duplicates; verified by count).
4. Full green gate; docs + MCP + memory updated; no AI trace.

**Definition of Done (DoD):**

- [ ] green gate (lint + typecheck + build + `npm test` + format); the request-heavy e2e stays under the global rate limit (build the form once, like the M14 page test)
- [ ] docs/MCP/memory updated; README surface added
- [ ] no AI trace; then push + MR (owner authorizes)

**Test notes:** the e2e is the milestone anchor — admin authoring → public sheet + compare, like
`taxonomy-e2e.test.ts` / `content-relations-e2e.test.ts`.
**Risks / edge cases:** seed ordering (form/groups/keys before attach before entry values); the e2e's
admin request count vs the global rate limit (100/min) — build the form once in `beforeAll`.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-15.1: Spec-faceted filtering** — filter a content list by spec values ("RAM ≥ 8GB",
  "supports 5G = true"), backed by the indexed `SpecValue` table (+ typed/GIN indexes). The biggest
  commerce/discovery win. · with M17 (search) or a dedicated task · L.
- **IDEA-15.2: CSV import/export of spec values** — bulk-fill an entry's (or many entries') values from
  a spreadsheet; export the sheet. Directly fixes Quark's "manual fill" pain the owner called out. · M15+ · M.
- **IDEA-15.3: AI-assisted spec extraction** — prefill values from a pasted datasheet / the entry's
  rich-text using an LLM (admin reviews before save). Turns manual fill into review. · later · M.
- **IDEA-15.4: Unit-aware comparison + normalization** — convert units (GB/MB, cm/in) so compare/diff is
  apples-to-apples and numeric filters work across units. · with IDEA-15.1 · M.
- **IDEA-15.5: Key "highlight" flag + summary card** — mark a few keys as `highlight` for a compact
  "key specs" card (top 4–6) separate from the full sheet. · M15+ polish · S.
- **IDEA-15.6: Localized spec labels (i18n)** — per-locale group/key labels + select option labels once
  the content i18n layer lands. · with an i18n milestone · M.
- **IDEA-15.7: Shared groups / clone-a-form** — a library of reusable groups, or "duplicate this form"
  to bootstrap a new template fast. · later · S/M.
- **IDEA-15.8: Spec inheritance via M14** — a Program inherits its Method's spec **form + values**
  through the existing inheritance layer (override only the country-specific specs). Natural synergy with
  M14; removes redundant re-entry. · M15+ · M.
- **IDEA-15.9: Denormalized rendered-sheet snapshot** — store a pre-assembled `EntrySpec.renderedJson`
  updated on write for an O(1) single-read with zero assembly (trade write cost for read speed). Only if
  profiling shows the assembled read is hot. · M27 (perf) · S.
- **IDEA-15.10: Value validation ranges + enums surfaced to the frontend** — expose each key's
  `min/max/options` in the sheet so the storefront can render inputs/validators for interactive tools. · later · S.

## Risks & open questions

1. **Form-resolution precedence** — proposed: **content-type `config.specFormKey` first, then a term's
   `specFormId`.** The owner's phrasing ("attach to a category so it's auto-selected") leans on the term
   path; confirm whether **term should win** over type, or type is the base and term augments. _Owner decision welcome._
2. **Which capability guards entry-level fill** — proposed: **`content:manage`** for filling an entry's
   values (it's part of authoring), **`specs:manage`** for template (form/group/key) CRUD. Confirm.
3. **Values storage** — normalized `SpecValue(entryId, specKeyId, value)` (chosen for cheap compare/filter
   - future faceting) vs a JSON bag on `EntrySpec`. Normalized confirmed; the denormalized snapshot is
     IDEA-15.9 if reads get hot.
4. **BOOLEAN input policy** — strict boolean (reject `"true"` strings) vs lenient coercion. Proposed: **strict**.
5. **Cross-form comparison** — entries resolving different forms: **compare within the primary entry's form**
   vs **400**. Proposed: **compare-within-primary** (more forgiving); confirm.
6. **Disabled-group vs disabled-key precedence** — a disabled group hides all its keys regardless of
   per-key flags. Proposed and documented.
7. **Locale** — single-locale in M15 (labels/values); i18n is IDEA-15.6.
8. **No `notify()`** in M15 (recorded above).
9. **Performance guardrails** — form structure cached + busted; values normalized + indexed; single-sheet
   and compare both O(1) queries; entry cap on compare. The denormalized snapshot (IDEA-15.9) is the next
   lever if profiling warrants it (revisit in M27).

```

```
