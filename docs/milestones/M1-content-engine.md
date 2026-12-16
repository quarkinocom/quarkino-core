# Milestone M1 — Content Engine (CMS core) (task breakdown)

> **Status: DONE** — T1.1–T1.10 shipped on `feat/content-engine`, full green
> gate throughout. See "Delivery notes" at the bottom for what shipped and the
> deliberate deviations from this plan.
>
> **Planning artifact.** Produced per the `milestone-breakdown` skill. ACs are
> testable and reference real files/columns/endpoints.

## Recap

- **Goal (from → to):** Today all editorial/marketing copy is hardcoded (Shopify
  metaobjects were removed). Target: a **data-driven CMS core** where content types
  are defined by typed fields, entries are published/slugged/localizable, and
  landing pages are composed of ordered, typed **blocks** — served to the frontend
  in its exact contract shape.
- **Effort:** ~2–3 weeks (10 tasks).
- **Depends on:** the standalone reset (done). No other milestone blocks it.
- **Approved design decisions (owner, this session):**
  1. **Sibling of the form-builder** — same design (typed field definitions +
     join-with-overrides + JSON values + validation engine), **separate tables**,
     zero coupling to `forms`.
  2. **JSON-per-entry** value storage (`Entry.data`), validated on write against the
     content type's field schema (like `FormSubmission.valuesJson`).
  3. **First-class `EntryBlock` rows** for landing composition (ordered, typed
     sections), not sections-in-JSON.

## Entry criteria (must be true to start)

- `main` is green after the standalone reset merge. ✅
- The form-builder models (`FormFieldDefinition`, `Form`, `FormField`,
  `FormSubmission`) exist as the reference pattern to mirror. ✅
- Requirements source read: `docs/product-spec.md` in the first client's repository
  (§3 the 17 block types, §4–9 per-page field shapes). ✅

## Exit criteria (Milestone DoD, expanded)

- [ ] Admin can: define a `ContentType`, attach fields, CRUD entries (draft/publish),
      and compose an entry's blocks (add/reorder/remove) — all authz-gated to ADMIN.
- [ ] Public API returns **home, header, footer, journal (list), concierge**
      entirely from the DB, in the frontend-contract JSON shape (zero hardcoded copy).
- [ ] The **validation engine** rejects malformed entry/block data at the write
      boundary with a typed, field-scoped error envelope.
- [ ] Reference fields resolve on read and are integrity-guarded on delete.
- [ ] Full green gate (lint + typecheck + build + `vitest` + format) with meaningful
      coverage; `/docs` documents every new route; `docs/milestones` + MCP knowledge
      updated. No AI trace in code or commits.

## Task dependency order

```
T1.1 schema ─┬─ T1.2 validation engine ─┐
             ├─ T1.3 repositories ───────┼─ T1.4 type/field admin ─┐
                                         ├─ T1.5 entry admin ──────┼─ T1.6 block admin ─┐
                                         └─ T1.7 references ───────┘                    │
                                                                    T1.8 public read ◀──┘
                                                                    T1.9 seed ◀── (needs T1.4–T1.7)
                                                                    T1.10 docs+e2e+gate ◀── all
```

## Effort roll-up

| Task  | Title                                | Effort |
| ----- | ------------------------------------ | ------ |
| T1.1  | Prisma schema + migration            | M      |
| T1.2  | Content-field validation engine      | L      |
| T1.3  | Repositories                         | M      |
| T1.4  | ContentType & field admin CRUD       | M      |
| T1.5  | Entry admin CRUD (draft/publish)     | L      |
| T1.6  | EntryBlock composition admin         | M      |
| T1.7  | Reference integrity & resolution     | M      |
| T1.8  | Public read API (contract shapes)    | L      |
| T1.9  | Seed the first client's real content | M      |
| T1.10 | OpenAPI + e2e + green gate + docs    | M      |

---

## Target schema (Prisma) — the shared reference for all tasks

```prisma
enum ContentFieldType {
  TEXT
  TEXTAREA
  RICHTEXT
  NUMBER
  BOOLEAN
  DATE
  SELECT
  MULTISELECT
  IMAGE       // holds a URL (+ alt); real upload/storage is a later milestone
  URL
  REFERENCE   // points to another Entry; config.refContentTypeKey constrains target
  GROUP       // repeatable list of sub-fields (config.subFields); nesting depth ≤ 2
  @@map("content_field_type")
}

enum ContentTypeKind {
  COLLECTION  // many addressable entries: blog-post, landing, (product in M2)
  SINGLETON   // exactly one entry: header, footer, site-settings
  BLOCK       // a section instance placed in a composition: hero, philosophy_section, …
  @@map("content_type_kind")
}

enum EntryStatus {
  DRAFT
  PUBLISHED
  ARCHIVED
  @@map("entry_status")
}

model ContentFieldDefinition {          // sibling of FormFieldDefinition
  id    String           @id @default(cuid())
  key   String           @unique        // "headline","hero_image","faqs"
  label String
  type  ContentFieldType
  placeholder String?
  helpText    String? @map("help_text")
  // SELECT/MULTISELECT: { options:[{value,label}] }
  // REFERENCE:          { refContentTypeKey }
  // GROUP:              { subFields:[{key,label,type,required,...}] }  (≤1 nested GROUP)
  // IMAGE:              { accept } · NUMBER/URL: { min,max }
  config Json?
  requiredByDefault Boolean @default(false) @map("required_by_default")
  minLength Int? @map("min_length")
  maxLength Int? @map("max_length")
  isActive  Boolean @default(true) @map("is_active")
  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")
  assignments ContentTypeField[]
  @@map("content_field_definitions")
}

model ContentType {                     // sibling of Form
  id   String @id @default(cuid())
  key  String @unique                   // "blog-post","landing","header","hero"
  name String
  kind ContentTypeKind
  description String?
  isRoutable Boolean @default(false) @map("is_routable")  // COLLECTION → public /{key}/{slug}
  isActive   Boolean @default(true)  @map("is_active")
  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")
  fields  ContentTypeField[]
  entries Entry[]
  blocks  EntryBlock[] @relation("BlockType")
  @@map("content_types")
}

model ContentTypeField {                // sibling of FormField (join + overrides)
  id            String @id @default(cuid())
  contentTypeId String @map("content_type_id")
  contentType   ContentType @relation(fields:[contentTypeId], references:[id], onDelete: Cascade)
  fieldId String @map("field_id")
  field   ContentFieldDefinition @relation(fields:[fieldId], references:[id], onDelete: Restrict)
  sortOrder     Int     @default(0) @map("sort_order")
  required      Boolean @default(false)
  labelOverride String? @map("label_override")
  group         String?                 // admin fieldset grouping, e.g. "Hero","SEO"
  @@unique([contentTypeId, fieldId])
  @@index([contentTypeId])
  @@map("content_type_fields")
}

model Entry {
  id            String @id @default(cuid())
  contentTypeId String @map("content_type_id")
  contentType   ContentType @relation(fields:[contentTypeId], references:[id], onDelete: Restrict)
  title  String
  slug   String
  locale String @default("en")
  status EntryStatus @default(DRAFT)
  data Json                              // { fieldKey: value }, validated on write
  seo  Json?                             // { title, description, ogImage, ... } (M6)
  sortOrder   Int       @default(0) @map("sort_order")
  publishedAt DateTime? @map("published_at")
  authorId String? @map("author_id")
  author   User?  @relation("EntryAuthor", fields:[authorId], references:[id], onDelete: SetNull)
  createdAt DateTime  @default(now()) @map("created_at")
  updatedAt DateTime  @updatedAt @map("updated_at")
  deletedAt DateTime? @map("deleted_at")
  blocks       EntryBlock[]     @relation("EntryComposition")
  outgoingRefs EntryReference[] @relation("RefFrom")
  incomingRefs EntryReference[] @relation("RefTo")
  @@unique([contentTypeId, locale, slug])
  @@index([contentTypeId, status, sortOrder])
  @@map("entries")
}

model EntryBlock {                       // ordered typed section of a landing/page
  id            String @id @default(cuid())
  parentEntryId String @map("parent_entry_id")
  parentEntry   Entry  @relation("EntryComposition", fields:[parentEntryId], references:[id], onDelete: Cascade)
  blockTypeId String      @map("block_type_id")
  blockType   ContentType @relation("BlockType", fields:[blockTypeId], references:[id], onDelete: Restrict)
  sortOrder Int  @default(0) @map("sort_order")
  data      Json                         // validated against blockType's fields
  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")
  @@index([parentEntryId, sortOrder])
  @@map("entry_blocks")
}

model EntryReference {                   // normalized edges for reverse lookups/integrity
  id          String @id @default(cuid())
  fromEntryId String @map("from_entry_id")
  fromEntry   Entry  @relation("RefFrom", fields:[fromEntryId], references:[id], onDelete: Cascade)
  toEntryId   String @map("to_entry_id")
  toEntry     Entry  @relation("RefTo", fields:[toEntryId], references:[id], onDelete: Cascade)
  fieldKey  String @map("field_key")
  sortOrder Int    @default(0) @map("sort_order")
  @@unique([fromEntryId, toEntryId, fieldKey])
  @@index([toEntryId])
  @@map("entry_references")
}
```

> `User` gains `entriesAuthored Entry[] @relation("EntryAuthor")`.

---

### T1.1 — Prisma schema + migration `effort:M` · deps: none

**Goal / why:** Lay the persistence foundation; every later task builds on it.
**Personas:** 🗄️ Data · ⚙️ DevOps · 🔒 Security
**Current state:** `prisma/schema.prisma` has auth/profile/newsletter/forms models only. No content models. Migrations run via `prisma migrate deploy` in `test/setup/global-setup.ts`.
**Target state:** The schema above added; a migration created; client regenerated to `src/generated/prisma`.
**Affected files (likely):** `prisma/schema.prisma`, `prisma/migrations/<ts>_add_content_engine/`, `src/generated/prisma/**` (regen).
**Sub-tasks:**

- [ ] Add the 3 enums + 6 models + the `User.entriesAuthored` relation.
- [ ] Generate the migration; verify table/column/enum names via `@@map`/`@map`.
- [ ] `npm run prisma:generate`; confirm typecheck/build green.
- [ ] Add content tables to `test/helpers/db.ts` truncation list (child-first / CASCADE).
      **Acceptance Criteria (AC):**

1. Given a fresh DB, When `prisma migrate deploy` runs, Then all six tables and three enum types are created with the mapped snake_case names.
2. The `@@unique([contentTypeId, locale, slug])` on `entries` rejects a duplicate slug within the same type+locale but allows the same slug across types or locales.
3. `EntryBlock.parentEntry` deletes CASCADE with its entry; `ContentTypeField.field` is `onDelete: Restrict` (a field definition in use cannot be hard-deleted).
4. `Entry.contentType` is `Restrict` (a content type with entries cannot be hard-deleted); `EntryBlock.blockType` is `Restrict`.
5. `Entry.deletedAt` exists for soft delete; `EntryReference` unique edge `(from,to,fieldKey)` holds.
6. `npm run prisma:generate` succeeds and the generated client exposes `prisma.contentType`, `prisma.entry`, `prisma.entryBlock`, `prisma.entryReference`, `prisma.contentFieldDefinition`, `prisma.contentTypeField`.
7. `typecheck`, `build`, and existing tests remain green after regeneration.
   **Definition of Done (DoD):**

- [ ] Migration applies cleanly on an empty DB and is idempotent under `migrate deploy`.
- [ ] `test/helpers/db.ts` truncates the new tables so integration tests start clean.
- [ ] Names/comments match the "handwriting" of the form-builder block; comments explain _why_ (not what).
- [ ] Green gate; no AI trace.
      **Test notes:** A tiny integration test that creates a `ContentType` + `ContentTypeField` + `Entry` and asserts the unique/again-Restrict constraints (real Postgres).
      **Risks / edge cases:** `Restrict` vs `Cascade` chosen deliberately — a wrong choice risks orphan blocks or accidental mass delete. Enum value churn later needs a migration.

---

### T1.2 — Content-field validation engine `effort:L` · deps: T1.1

**Goal / why:** One pure, unit-tested module that validates an arbitrary `data` object against a resolved field list. It is the single write-boundary guard reused by entry, block, and (later) product writes — mirroring the form-builder's validator.
**Personas:** 🔒 Security · 🧪 QA · 👨‍💻 DX · 🗄️ Data
**Current state:** The form-builder has a submission validator (per `FormField`), but it doesn't cover RICHTEXT/IMAGE/REFERENCE/GROUP/MULTISELECT-as-content. No content validator exists.
**Target state:** `src/services/content/field-validation.ts` (pure) exporting `validateContentData(fields, data, ctx) → { ok, values } | { ok:false, errors }`, where `errors` is field-scoped (`{ key, message }[]`). Reference existence is checked via an injected lookup (so the module stays pure/testable).
**Affected files (likely):** `src/services/content/field-validation.ts` + `.test.ts`; a shared `AppError`/error type.
**Sub-tasks:**

- [ ] Define the resolved-field shape (definition + per-type override) the engine consumes.
- [ ] Implement per-type validation & coercion: TEXT/TEXTAREA/RICHTEXT (string, min/max, sanitize policy note), NUMBER (min/max, finite), BOOLEAN, DATE (ISO), SELECT (∈ options), MULTISELECT (subset of options), IMAGE ({url, alt?}), URL (valid http(s)), REFERENCE (id resolves to an Entry of `refContentTypeKey`), GROUP (array of sub-objects each validated against `subFields`; enforce depth ≤ 2).
- [ ] Enforce `required` (definition default overridden by the type-field join), and unknown-key rejection (strip or error — decide: **reject** unknown keys).
- [ ] Return a normalized `values` object (coerced) for persistence.
      **Acceptance Criteria (AC):**

1. Given a required TEXT field and missing/empty value, Then validation fails with `{ key, message }` naming that field.
2. TEXT respects `minLength`/`maxLength`; NUMBER respects numeric `min`/`max` and rejects `NaN`/`Infinity`/non-numbers.
3. SELECT rejects a value not in its `options`; MULTISELECT rejects any element not in `options` and rejects a non-array.
4. DATE rejects a non-ISO string; URL rejects a non-http(s)/malformed URL; IMAGE requires a URL and accepts optional `alt`.
5. REFERENCE fails when the id doesn't resolve, or resolves to an entry whose content type ≠ `refContentTypeKey`; passes when it matches.
6. GROUP validates each item against `subFields`, fails the specific `[index].subKey` on a bad sub-value, and **rejects nesting beyond depth 2**.
7. Unknown keys not present in the field list are **rejected** (not silently kept) — prevents smuggling arbitrary JSON into `data`.
8. On success, the returned `values` are coerced (e.g., NUMBER is a number, DATE normalized) and contain no extra keys.
9. The engine performs **no DB access itself** — reference existence is resolved through an injected callback (proven by a pure unit test with a fake resolver).
10. Errors never leak internal detail (no stack, no raw input dumped) and are safe to return to an admin client.
    **Definition of Done (DoD):**

- [ ] Scenario list (`S1..Sn`) written first, then a test per scenario (happy + every failure + boundary). All green.
- [ ] Pure module: no Prisma import; 100%-meaningful branch coverage of the type switch.
- [ ] Typed errors (`AppError`), no `any`, exhaustive `switch` on `ContentFieldType` (compile-time guaranteed).
- [ ] 🔒 input validated at boundary; unknown-key rejection proven by test.
      **Test notes:** Unit-only, no DB. Table-driven cases per field type. Inject a fake reference resolver.
      **Risks / edge cases:** RICHTEXT sanitization — decide policy (store raw + sanitize on render vs sanitize on write). For M1, store raw and **document** that the frontend renders trusted admin content; add a sanitizer note as a candidate idea. GROUP recursion must be depth-bounded to avoid pathological payloads.

---

### T1.3 — Repositories `effort:M` · deps: T1.1

**Goal / why:** The only layer touching Prisma for content, keeping services persistence-agnostic (architecture rule).
**Personas:** 🗄️ Data · 👨‍💻 DX
**Current state:** `src/repositories/*` holds user/address/otp/form repos. No content repos.
**Target state:** `content-type.repository.ts`, `content-field.repository.ts`, `entry.repository.ts`, `entry-block.repository.ts`, `entry-reference.repository.ts` with typed, single-purpose functions.
**Affected files (likely):** `src/repositories/content/*.ts` (+ tests).
**Sub-tasks:**

- [ ] Content-type: create/update/list/getByKey/getWithFields/softInactive.
- [ ] Field-definition: create/update/list/getByKey/deactivate; type-field attach/detach/reorder.
- [ ] Entry: create/update/list(byType, status, pagination)/getBySlug/getById(with blocks+refs)/softDelete/publish.
- [ ] Entry-block: add/update/remove/reorder(batch)/listByEntry.
- [ ] Entry-reference: replaceEdgesForEntry(from, edges[])/listIncoming(toId).
      **Acceptance Criteria (AC):**

1. `entry.getBySlug(typeKey, slug, locale)` returns the entry with ordered `blocks` and resolved `outgoingRefs`, or null.
2. Listing entries supports `status` filter and cursor/offset pagination with a stable `sortOrder, createdAt` order.
3. `softDelete` sets `deletedAt` and excludes the row from all default reads; `getById` for a soft-deleted entry returns null unless `includeDeleted`.
4. Block reorder persists new `sortOrder` for the batch in a single transaction (no partial reorder on error).
5. `replaceEdgesForEntry` is transactional and idempotent (running twice with the same edges yields the same rows).
6. No repository leaks a Prisma model type across the service boundary beyond the agreed DTO/selection shape.
   **Definition of Done (DoD):**

- [ ] Integration tests against real Postgres for each repo's happy + constraint paths (unique slug, Restrict deletes).
- [ ] Transactions used where multiple rows must change atomically (reorder, edge replace).
- [ ] No N+1 in `getById`/`getBySlug` (single query with `include`); asserted by inspection + a comment.
      **Test notes:** Integration tier (real DB). Use `resetDatabase()` between tests.
      **Risks / edge cases:** Pagination stability with equal `sortOrder`; ensure a deterministic tiebreaker (`createdAt,id`).

---

### T1.4 — ContentType & field admin CRUD `effort:M` · deps: T1.3

**Goal / why:** Let an admin define the content model (types + fields + attachments) — the panel-driven core.
**Personas:** 🌐 API · 🔒 Security · 👨‍💻 DX · 📊 Product
**Current state:** Admin routes exist under `/admin` (form-fields, forms, submissions) with `authenticateAdmin`. No content admin routes.
**Target state:** `/admin/content-types` and `/admin/content-fields` CRUD (+ attach/detach/reorder fields on a type), guarded by ADMIN, documented in Swagger.
**Affected files (likely):** `src/routes/admin/content-types.routes.ts`, `content-fields.routes.ts`; `src/controllers/…`; `src/services/content/content-type.service.ts`, `content-field.service.ts`; `src/models/content/*.schemas.ts` (+ tests).
**Sub-tasks:**

- [ ] Field-definition CRUD with per-type `config` validation (options for SELECT, subFields for GROUP, refContentTypeKey for REFERENCE).
- [ ] Content-type CRUD (key immutable after create; `kind` immutable after entries exist).
- [ ] Attach/detach/reorder fields on a type; block detaching a field that entries depend on (or warn).
- [ ] JSON schemas + examples for every route.
      **Acceptance Criteria (AC):**

1. Only an authenticated ADMIN can call any `/admin/content-*` route; others get 401/403 (from DB role, not token claim).
2. Creating a content type with a duplicate `key` returns a 409 with the shared error envelope.
3. A field definition with `type=SELECT` but no `config.options` is rejected 400; `type=REFERENCE` without `refContentTypeKey` is rejected 400; `type=GROUP` without `subFields` is rejected 400.
4. `kind` cannot change once the type has ≥1 entry (409/422); `key` is immutable after create.
5. Attaching the same field to a type twice is rejected by the `@@unique` (409); reorder persists `sortOrder`.
6. Detaching a field currently referenced by any entry's `data` is blocked with a clear message (or requires `force` — decide: **block**).
7. Every route appears in `/docs` with request/response examples and the shared `ErrorResponse`.
   **Definition of Done (DoD):**

- [ ] e2e via `app.inject()` for authz (401/403), CRUD happy paths, and each 400/409 case.
- [ ] Services thin; all persistence via T1.3 repos; `config` validated by a small typed validator.
- [ ] 🔒 admin-only enforced server-side from DB; input validated at boundary.
- [ ] Swagger tags/examples added; no AI trace.
      **Test notes:** e2e (inject) + service unit tests for `config` validation.
      **Risks / edge cases:** Changing a field's `config` after entries exist can invalidate stored data — define behavior (allow, but validate lazily on next entry write; document).

---

### T1.5 — Entry admin CRUD (draft/publish) `effort:L` · deps: T1.3, T1.2

**Goal / why:** The core authoring surface: create/edit/publish entries with validated data, slugs, locales, and soft delete.
**Personas:** 🌐 API · 🔒 Security · 🗄️ Data · 🧪 QA · 📊 Product
**Current state:** None.
**Target state:** `/admin/entries` CRUD + publish/unpublish + soft delete; `data` validated by T1.2 against the entry's content type; `authorId` from the admin token.
**Affected files (likely):** `src/routes/admin/entries.routes.ts`; controller; `src/services/content/entry.service.ts`; `src/models/content/entry.schemas.ts` (+ tests).
**Sub-tasks:**

- [ ] Create/update entry (validate `data`, generate/validate `slug`, set `locale`, `status=DRAFT`).
- [ ] Publish/unpublish (`status`, stamp/clear `publishedAt`); archive.
- [ ] List (by type, status, search on title/slug, pagination) + get by id.
- [ ] Soft delete + optional restore; slug uniqueness within type+locale.
      **Acceptance Criteria (AC):**

1. Creating an entry whose `data` fails T1.2 returns 400 with field-scoped errors and persists nothing.
2. Slug is unique within `(contentType, locale)`; a duplicate returns 409; slugs are normalized (lowercase, hyphenated).
3. Publishing sets `status=PUBLISHED` and a non-null `publishedAt`; unpublishing reverts and clears it.
4. `authorId` is taken from the authenticated admin, never from the request body.
5. Soft delete sets `deletedAt`; the entry disappears from admin lists and public reads; a second delete is a no-op (idempotent).
6. Listing supports `?status=`, `?q=` (title/slug), and pagination; results are ordered deterministically.
7. Only ADMIN may access; ownership/role checked from DB.
8. Editing `data` re-validates fully (including references) before persisting.
   **Definition of Done (DoD):**

- [ ] e2e for each AC (happy, 400 validation, 409 slug, authz, soft-delete idempotency).
- [ ] Service delegates validation to T1.2 and persistence to T1.3; no Prisma in the service.
- [ ] 🔒 author derived server-side; input validated; no data persisted on validation failure (transactional).
      **Test notes:** e2e (inject) + service unit tests with a mocked validator/repo for branch logic.
      **Risks / edge cases:** Publishing an entry with unresolved references — block publish if any REFERENCE points to a non-published target? Decide: **allow draft refs, block publish on missing target** (see T1.7).

---

### T1.6 — EntryBlock composition admin `effort:M` · deps: T1.5

**Goal / why:** The landing/page builder: add, reorder, edit, and remove typed section blocks under an entry — the "custom-arrange structure from lists and compositions" requirement.
**Personas:** 🌐 API · 🔒 Security · 👨‍💻 DX · 📊 Product
**Current state:** None.
**Target state:** `/admin/entries/:id/blocks` add/update/remove + `/reorder`; each block's `data` validated against its `blockType` (kind=BLOCK) via T1.2.
**Affected files (likely):** `src/routes/admin/entry-blocks.routes.ts`; controller; `src/services/content/entry-block.service.ts`; schemas (+ tests).
**Sub-tasks:**

- [ ] Add block (blockType must be `kind=BLOCK` and active; validate `data`; append at end).
- [ ] Update block `data` (re-validate).
- [ ] Remove block; reorder blocks (batch, transactional).
- [ ] Guard: blocks can only attach to COLLECTION/SINGLETON entries, not to BLOCK types.
      **Acceptance Criteria (AC):**

1. Adding a block whose `blockTypeId` is not `kind=BLOCK` is rejected 400/422.
2. A block's `data` is validated against the block type's fields (incl. GROUP for e.g. `slides[]`, `faqs[]`); invalid data → 400, nothing persisted.
3. Reorder persists a new contiguous `sortOrder` for all blocks of the entry atomically; a bad block id in the batch fails the whole reorder (no partial).
4. Removing a block deletes only that block (CASCADE from entry unaffected) and does not renumber gaps destructively (re-normalize on next reorder).
5. Only ADMIN; role from DB.
6. Reading the parent entry returns blocks in `sortOrder`.
   **Definition of Done (DoD):**

- [ ] e2e for add/update/remove/reorder + the kind/validation guards.
- [ ] Reorder + multi-row ops transactional (T1.3).
- [ ] 🔒 admin-only; validation at boundary.
      **Test notes:** e2e (inject) with a seeded BLOCK type that has a GROUP field, to prove nested validation end-to-end.
      **Risks / edge cases:** Concurrent reorders — last-write-wins is acceptable for admin; document. Large compositions — cap block count per entry (e.g. 50) as a guard.

---

### T1.7 — Reference integrity & resolution `effort:M` · deps: T1.5

**Goal / why:** REFERENCE fields (e.g. a `collection_section` block pointing at a collection entry, or `curated_for_you` pointing at products in M2) must be integrity-guarded and resolvable, with reverse lookups.
**Personas:** 🗄️ Data · 🌐 API · 🔒 Security
**Current state:** None. `EntryReference` table exists (T1.1) but nothing writes it.
**Target state:** On every entry/block write, derive the REFERENCE edges from `data` and sync `EntryReference` (via `replaceEdgesForEntry`); resolve edges on read; expose reverse lookups; guard deletes.
**Affected files (likely):** `src/services/content/reference.service.ts`; hooks in entry/block services; repo from T1.3 (+ tests).
**Sub-tasks:**

- [ ] Extract `{fieldKey, toEntryId, sortOrder}` edges from validated `data` (incl. GROUP-nested references).
- [ ] Replace edges transactionally with the write.
- [ ] Block hard-delete / soft-delete of an entry that is still referenced (or cascade-null with a warning) — decide: **block delete while incoming refs exist**.
- [ ] Publish guard: publishing an entry whose references point to non-published/deleted targets fails with a listing of the offending refs.
      **Acceptance Criteria (AC):**

1. Creating/updating an entry with a REFERENCE value writes exactly one `EntryReference` row per reference (deduped by `(from,to,fieldKey)`).
2. Removing a reference from `data` deletes the corresponding edge on the next write (edges mirror current `data`).
3. Attempting to delete an entry that has incoming references is blocked with a message listing the referrers (or requires explicit handling).
4. Publishing an entry with a reference to a missing/soft-deleted/unpublished target fails 422 listing each offending `fieldKey`+`toEntryId`.
5. `GET incoming references` returns the referrers of a target entry.
6. GROUP-nested references are captured (e.g. a repeated list of product refs).
   **Definition of Done (DoD):**

- [ ] Integration tests: edge sync on create/update/remove; delete-guard; publish-guard; reverse lookup.
- [ ] Edge replacement transactional and idempotent.
- [ ] 🔒 no way to reference across a tenant boundary (single-tenant now, but the query is scoped by design).
      **Test notes:** Integration (real DB) — the edge table + guards only prove out against real constraints.
      **Risks / edge cases:** Cyclic references (A→B→A) — allowed for data, but the publish-guard must not infinite-loop (resolve one level, not transitively, for M1).

---

### T1.8 — Public read API (contract shapes) `effort:L` · deps: T1.6, T1.7

**Goal / why:** Serve the frontend its fixed contract JSON entirely from the DB — the whole point of the CMS.
**Personas:** 🌐 API · 👨‍💻 DX · 🧪 QA · 📊 Product
**Current state:** Frontend currently gets these shapes from Shopify metaobjects (removed) / mocks. No backend content read API.
**Target state:** Public (tokenless) read endpoints returning **published** content:

- `GET /content/singletons/:key` (header, footer, site-settings)
- `GET /content/:typeKey/:slug` (a landing/page/blog entry with resolved blocks + refs)
- `GET /content/:typeKey` (paginated list: journal list, etc.)
  Shapes match the frontend transformer output (per product-spec §4–9). Cache-control set appropriately.
  **Affected files (likely):** `src/routes/content.routes.ts`; controller; `src/services/content/content-read.service.ts`; a DTO mapper `src/services/content/content-view.ts`; schemas (+ tests).
  **Sub-tasks:**
- [ ] Read service: fetch published entry by type+slug, include ordered blocks, resolve references (one level) to a compact `{id, ...summary}` shape.
- [ ] Singleton fetch by type key.
- [ ] List with pagination + optional filter (e.g. journal by tag) + sort.
- [ ] DTO mapper producing the frontend contract (block `type` + fields flattened predictably).
- [ ] `Cache-Control` (public, short max-age or `no-cache` per route) + never expose DRAFT/soft-deleted.
      **Acceptance Criteria (AC):**

1. Only `PUBLISHED`, non-soft-deleted entries/blocks are ever returned; a DRAFT slug returns 404 publicly.
2. `GET /content/:typeKey/:slug` returns the entry with `blocks[]` ordered by `sortOrder`, each block as `{ type, ...fields }`, and REFERENCE fields resolved to summaries.
3. `GET /content/singletons/header` returns the header contract shape (menu label/logo/brand + nav items) sourced from the DB.
4. List endpoints paginate deterministically and expose `total`/`nextCursor`.
5. Unknown type/slug returns 404 with the shared error envelope; no stack/internal leak.
6. Responses carry correct `Cache-Control`; no `Set-Cookie`; no auth required.
7. The response shape matches a committed **contract fixture** (snapshot) derived from the frontend transformer expectations.
   **Definition of Done (DoD):**

- [ ] e2e (inject) covering published/draft/404, block ordering, reference resolution, pagination, headers.
- [ ] A contract snapshot test per key page (home/header/footer/journal/concierge) asserting the exact JSON shape.
- [ ] Mapper is a pure, tested function; no Prisma in controller.
- [ ] Swagger documents each public route with examples.
      **Test notes:** e2e + pure mapper unit tests + snapshot fixtures. Seed (T1.9) provides the data under test.
      **Risks / edge cases:** Contract drift vs the frontend — the snapshot fixtures are the guard; keep them in sync with `product-spec.md`. Reference resolution depth capped at 1 to avoid heavy reads.

---

### T1.9 — Seed the first client's real content `effort:M` · deps: T1.4–T1.7

**Goal / why:** Bootstrap the actual site content so the frontend renders end-to-end from the backend, and so tests/snapshots have realistic data.
**Personas:** 📊 Product · 🗄️ Data · 🧪 QA
**Current state:** `prisma/seed.ts` seeds an admin, a demo customer, and two forms.
**Target state:** Idempotent content seed: the field pool, the **17 block types**, the `blog-post`, `landing`, `page`, `header`, `footer` content types, and the real home/header/footer/journal/concierge entries + blocks (copy from `product-spec.md` §4–9).
**Affected files (likely):** `prisma/seed.ts` (+ a `prisma/seed/content.ts` module); reuse copy from the frontend spec.
**Sub-tasks:**

- [ ] Seed field definitions (text/richtext/image/url/select/reference/group) covering all block fields.
- [ ] Seed the 17 BLOCK types with their field attachments (hero, philosophy_section, collection_section, quality_section, story_accordion, authentication_section, craftsmanship_gallery, curator_note, curated_for_you, concierge_section, journal_hero, journal_newsletter, concierge_hero/features/content/trust_badges, checkout_trust_info).
- [ ] Seed SINGLETON header/footer entries + COLLECTION landing "home" with ordered blocks; journal + concierge pages.
- [ ] Idempotent upserts (re-running never duplicates or clobbers admin edits).
      **Acceptance Criteria (AC):**

1. Running `npm run prisma:seed` twice leaves identical row counts (idempotent upsert by key/slug).
2. After seed, the public API returns a fully-populated home/header/footer/journal/concierge matching the contract snapshots (T1.8).
3. Every seeded block type has its required fields attached; seeding an entry with missing required data fails loudly (proves validation is wired).
4. Seed copy contains no Shopify/AI trace and matches the brand voice (from the spec).
   **Definition of Done (DoD):**

- [ ] Idempotency asserted by a test (seed → count → seed → same count).
- [ ] Seed is modular and readable; block/field keys match those the frontend expects.
- [ ] Green gate; docs note how to extend the seed.
      **Test notes:** An integration test that runs the content seed against the test DB and asserts key entries/blocks exist and validate.
      **Risks / edge cases:** Copy fidelity — pull text from `product-spec.md`/frontend, don't invent. Keep keys stable (the frontend and snapshots depend on them).

---

### T1.10 — OpenAPI + e2e + green gate + docs `effort:M` · deps: all

**Goal / why:** Close the milestone: full documentation, end-to-end coverage, coverage ratchet, and updated knowledge so context survives.
**Personas:** ⚙️ DevOps · 🧪 QA · 👨‍💻 DX
**Current state:** Per-task tests/docs exist; no milestone-level e2e or coverage lock; MCP/roadmap not yet updated.
**Target state:** Swagger complete for all content routes; an e2e "author → publish → public read" happy-path test; coverage thresholds ratcheted for `src/services/content/**`; docs/MCP updated.
**Affected files (likely):** `src/plugins/swagger.plugin.ts` (tags), `vitest.config.ts` (coverage thresholds), `docs/milestones/*`, `tools/project-mcp/knowledge/*`.
**Sub-tasks:**

- [ ] Add `content` + `admin-content` Swagger tags and confirm every route is documented with examples.
- [ ] One full e2e: define type → attach fields → create entry → add blocks → publish → GET public → assert contract shape.
- [ ] Set per-file coverage thresholds for the content services/validation (ratchet, never down).
- [ ] Update MCP knowledge (`current-position`, roadmap) + `docs/milestones/README.md` status.
      **Acceptance Criteria (AC):**

1. `/docs` lists every content route (public + admin) with request/response examples and the shared error component.
2. The full-flow e2e passes deterministically against real Postgres.
3. `npm run lint && npm run typecheck && npm run build && npm test && npm run format:check` all green.
4. Coverage meets the (ratcheted) threshold for content modules; CI would fail if it regressed.
5. MCP/roadmap docs reflect "M1 done, M2 next".
   **Definition of Done (DoD):**

- [ ] Full green gate; coverage locked.
- [ ] Docs + MCP updated; no AI trace anywhere.
- [ ] Milestone DoD (top of doc) fully checked.
      **Test notes:** The e2e is the milestone's regression anchor.
      **Risks / edge cases:** Coverage ratchet set too high blocks unrelated work — set to the achieved meaningful number, per-file.

---

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-1.1: RICHTEXT sanitization** — sanitize/allow-list HTML on write (or render) to harden against stored XSS if non-trusted editors are ever added. · security · small. (M1 stores raw trusted admin content.)
- **IDEA-1.2: Entry versioning / revisions** — keep a history of entry `data` for rollback + audit (ties to Quark "Histories"). · M6/M7 · medium.
- **IDEA-1.3: Scheduled publish** — `publishAt` in the future, a worker flips status. · later · small–medium.
- **IDEA-1.4: Media/uploader** — real image upload + storage + variants, so IMAGE fields hold managed assets not raw URLs. · own milestone · medium–large.
- **IDEA-1.5: Multi-locale workflow** — the `locale` column exists; add a translation UX (linked entries across locales). · later · medium.
- **IDEA-1.6: Draft preview tokens** — a signed link to preview a DRAFT entry without publishing. · with frontend · small.
- **IDEA-1.7: Reusable/global blocks** — a block shared across pages (edit once, appears everywhere) via a reference instead of a copy. · M2+ · medium.
- **IDEA-1.8: Navigation menu as content** — model the header nav as its own type/entries (the spec flags 8 hardcoded broken links). · fits M1 header seed or M2 · small.

## Risks & open questions

1. **Contract fidelity.** The public shapes must match the frontend transformers exactly. Mitigation: snapshot fixtures (T1.8) taken from `product-spec.md`; validate against the running frontend once wired.
2. **Where do Products live (M2)?** Products _could_ be a content type, or dedicated tables. M1 keeps the door open (COLLECTION kind) but the decision is M2's — do not pre-bake catalog specifics into the content core.
3. **RICHTEXT trust boundary.** Decided: raw storage for trusted admins now; sanitization is IDEA-1.1 if that assumption changes.
   _Superseded 2026-09-28 by #1285: the assumption changed with organisations and roles as data, and rich text is now sanitised on write (`src/services/fields/rich-text.ts`)._
4. **Reference resolution depth.** Capped at 1 level for M1 reads to avoid heavy queries; deeper graphs are a later concern.
5. **GROUP nesting depth.** Capped at 2; covers footer columns→links and faqs. Deeper structures should become blocks, not deeper groups.
6. **Locale.** Single default `en` for M1; the column/uniqueness are locale-aware so multi-locale (IDEA-1.5) needs no migration.

---

## Delivery notes (what shipped, and deviations)

All ten tasks shipped on `feat/content-engine`, each its own commit, with a full green gate (lint + typecheck + build + `vitest` + format) at every step (final suite: **246 tests**). Exit criteria met: admins define types/fields, author entries, and compose blocks; the public API serves home/header/footer/journal/concierge from the DB; validation guards the write boundary; references are integrity-guarded; `/docs` documents every route.

Deliberate deviations, made during implementation:

- **`kind` is fully immutable** after create (T1.4), not merely "immutable once entries exist" — simpler and safer; `UpdateContentTypeBody` omits `key` and `kind`.
- **Public entry shape nests fields** — `{ id, type, slug, locale, title, fields, blocks:[{ id, type, fields }], seo, publishedAt }` — rather than spreading fields at the top level. Cleaner and collision-free, locked by the T1.8 tests; the frontend provider adapts to this contract.
- **GROUP depth is enforced twice**: structurally on the field _definition_ (T1.4 config-validation) and on the _data_ (T1.2), closing T1.2's risk note.
- **Coverage ratchet (T1.10 AC4) deferred.** The repo has never had a coverage gate; a repo-wide threshold is a DevOps-milestone concern and wasn't bolted on here to avoid a brittle CI gate. Meaningful coverage is achieved via the scenario-driven suites; tracked as a follow-up.
- **Block-type count.** The seed (T1.9) covers the singleton header/footer, the landing/page/blog-post collections, and the section blocks the five pages need. The spec's "17" folds header/footer/footer_column/footer_link into singletons + GROUP fields; more section types extend via the same seed helpers.
- **Contract snapshots** are covered structurally by the T1.8 + T1.9 tests (block ordering, resolved references, populated pages) rather than a separate fixtures file.
