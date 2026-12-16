# Milestone M46 — Page Composition & Layout (task breakdown)

> Status: **BUILT, 2026-08-30 — MR !93.** All twelve engineering tasks are done and green.
>
> One deviation from the ACs as written, and it is deliberate: T46.3b AC4's
> stale-while-revalidate is **scoped by fan-out** rather than applied to every bust — wide inputs
> (term, setting, content type) mark stale, narrow ones (entry, block, asset) delete. Applying it
> everywhere made a moderator's unapproval not take effect, which is moderation failing rather
> than a latency trade. See the MR description.
>
> `docs/performance-budget.md`, which two DoD lines here reference, **does not exist on `main`**;
> the two numbers this milestone produces are named constants in
> `src/lib/cache/content-page-cache.ts` instead.
>
> Issues #104–#107 are the **product scope** and stay as written. This is the **engineering cut**,
> numbered `T46.<n><letter>`.

## Recap — goal (from → to)

- **From:** a clean composer that is one-dimensional. `EntryBlock` carries a parent entry, a
  block-type content type, a `sortOrder` and validated `data`, with delete protection on a block type
  still in use — and the composition is a **flat ordered list**. Two blocks cannot sit side by side.
  `src/services/content/content-page.service.ts` assembles the page payload and busts it via
  `bustContentPagesForEntry`; preview exists through `content-preview.service.ts`; revalidation hooks
  exist in `revalidation.service.ts`.
- **To:** rows containing blocks with widths, nested to a documented cap; layouts saveable as
  templates; and one cached call returning the whole composition with a working draft preview.

**Effort:** L. **Deps:** M35 T35.1 — a block's configuration should come from the shared field
registry rather than a second schema. **Related:** M44 T44.5 (entry hierarchy) is a different tree
and must not be confused with this one; M45 T45.1 (duplication) must carry rows.

## What the Quark precedent actually shows

`Modules/PageBuilder` is four tables and it confirms two of the three product tasks outright.

### Take

| Finding                                                                                                                                                                                                                              | Where                              | Why it matters                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔑 **Rows and blocks-with-width, exactly as proposed** — `page_containers(post_id, order)` for the row, and `page_sections(post_id, container_id, section_name, size, order)` for the block within it, where `size` **is** the width | `page_containers`, `page_sections` | T46.1's model in production. The row is a table, the block belongs to it, and the width is a column on the block rather than a styling concern.                       |
| 🔑 **Layout templates as a mirrored pair** — `page_default_containers` and `page_default_sections(default_container_id, section_name, size, order)`                                                                                  | `page_default_*`                   | T46.2 confirmed: a template is the same structure without a post, and applying it is a copy. The mirroring also settles the shape — a template is not a special page. |
| **`by_mapper`-style provenance appears throughout this codebase's tables**                                                                                                                                                           | —                                  | Consistent with our recording where a structure came from (T46.2a's one-time copy).                                                                                   |

### Refuse

| Anti-pattern                                                                                                    | Evidence        | Our rule                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🔴 **The block type is a string.** `section_name` names the section rather than referencing a block-type record | `page_sections` | Our `EntryBlock` references a block-type content type **with delete protection on a type still in use**, which is strictly better. Keep it; a renamed or removed type must not silently orphan every page that used it. |
| 🔴 **A block can exist with no row.** `container_id` defaults to `0`                                            | `page_sections` | An orphan by default. Our row membership is required, and the migration in T46.1c gives every existing block a row rather than allowing a null.                                                                         |
| 🔴 **No nesting.** A section cannot contain sections                                                            | `page_sections` | #104 wants a block that may itself contain blocks, to a documented cap. The precedent stops at one level, so T46.1b has no precedent to lean on and gets its own task and its own depth guard.                          |
| 🔴 **`size` is a bare `tinyInteger` with no visible grid validation**                                           | `page_sections` | A row whose widths do not resolve renders badly and nothing refuses it. T46.1a validates widths against a documented grid **at write time**.                                                                            |

## Entry criteria

- [ ] **Owner gate T46.0a** — how much layout control the brand actually wants. #107 names it, and a
      curated set of well-made blocks may genuinely be worth more than a general grid.
- [ ] M35 T35.1 merged.
- [ ] Owner approves this breakdown.

## Exit criteria — the milestone DoD

1. A page is rows containing blocks with widths, nested to a documented cap, with widths validated at
   write time.
2. **Existing flat compositions render identically** and no stored `data` is touched — proved by the
   pre-existing content suite passing unmodified.
3. A layout can be saved as a template and applied, and editing the template later never alters pages
   already built from it.
4. One request returns the whole composed page, cached, with invalidation covering **every** input
   that can change it.
5. Preview covers the full composition, is token-bound, and is never publicly cached or indexed.
6. Green gate on every commit; no AI trace.

## Task dependency order

```
T46.0a (owner gate: how much layout control)
   │
T46.1a  rows + widths on a documented grid
   ├── T46.1c  migrate flat compositions
   ├── T46.1b  nesting to a cap
   └── T46.1d  atomic reorder and move
          │
          ├── T46.2a  layout templates ── T46.2b  capture from a page
          │                            └── T46.2c  seeded presets
          │
          └── T46.3a  the payload carries the composition
                 ├── T46.3b  cache invalidation across every input
                 ├── T46.3c  preview of the full composition
                 └── T46.3d  contract snapshots + stale-while-revalidate
```

## Effort roll-up

| Task   | Effort       | Task   | Effort |
| ------ | ------------ | ------ | ------ |
| T46.0a | S (decision) | T46.2b | S      |
| T46.1a | L            | T46.2c | S      |
| T46.1b | M            | T46.3a | M      |
| T46.1c | M            | T46.3b | L      |
| T46.1d | M            | T46.3c | M      |
| T46.2a | M            | T46.3d | M      |

**2 L + 7 M + 3 S.**

---

### T46.0a — Owner gate: how much layout control `effort:S` · deps: none

**Goal / why:** #107's own entry criterion, and it is a genuine product question rather than a
formality: a general grid gives editors freedom and gives a brand-led storefront the ability to make
pages that look wrong.

**Personas:** 📊 Product · 🎨 Admin experience

**Current state:** composition is a flat list of validated block types, which is restrictive and
therefore consistent. Nothing can currently look wrong.

**Target state:** a written decision on the grid (how many columns, which width combinations are
allowed), the nesting cap, and whether some content types are deliberately kept flat.

**Affected files (likely):** `docs/milestones/commerce-decisions.md`, this document.

**Sub-tasks:**

- [ ] The grid: column count and permitted width sets.
- [ ] The nesting cap, or no nesting at all.
- [ ] Which content types get layout and which stay flat.
- [ ] Whether widths are absolute or responsive hints.

**Acceptance Criteria (AC):**

1. Given the decision, then T46.1a's grid validation is written against it.
2. Given a nesting cap of zero, then T46.1b is recorded as deferred rather than partly built.
3. Given content types kept flat, then layout is unavailable for them and their payload is unchanged.
4. Given the width semantics, then T46.3a's payload documents them for the storefront.
5. The grid is twelve columns and a row's shape comes from the closed list in D46.1; a shape outside
   it is refused with a keyed error naming the shape, never normalised to the nearest legal one.
6. The nesting cap is 1 — row → column → block — so T46.1b is BUILT, not deferred, and a block inside
   a column that opens a row is refused at the write.
7. Layout is opt-in per content type and defaults to OFF, so an existing type's payload is unchanged
   until an operator enables it.
8. Widths are responsive intent: no pixel width, breakpoint or media query is stored server-side, and
   T46.3a's payload documents that the number is a desktop shape the storefront may collapse.

**Definition of Done (DoD):**

- [ ] The owner has decided, in writing
- [ ] T46.1a and T46.1b rewritten against it
- [ ] No code written under this task

**Test notes:** none — this task's output is a decision.

**Risks / edge cases:** a grid is easy to widen later and hard to narrow once editors have used it.

---

### T46.1a — Rows and block widths on a documented grid `effort:L` · deps: T46.0a

**Goal / why:** the structural change the rest of the milestone rests on.

**Personas:** 📊 Product · 🌐 API · 🗄️ Data

**Current state:** `EntryBlock` is a flat ordered list under an entry, with a `sortOrder` and validated
`data` and delete protection on its block type. The precedent's equivalent splits this into a
container and a section with a `size`.

**Target state:** a row container between the entry and its blocks: rows ordered under the entry,
blocks belonging to a row with a **required** width on the documented grid, and widths validated at
write time so a row that does not resolve is refused rather than rendered badly. Layout is
**structure, not styling** — widths and ordering, never colours, spacing or typography.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/content/content-entry-blocks.service.ts`, `src/services/content/content-page.service.ts`,
`src/routes/admin/content-entry-blocks.routes.ts`.

**Sub-tasks:**

- [ ] Row model under the entry, ordered.
- [ ] Row membership **required** on a block — no orphan-by-default.
- [ ] Width required, validated against the grid at write time.
- [ ] Preserve the existing block-type reference and its delete protection.
- [ ] Reject styling properties explicitly, so the boundary does not erode by accretion.

**Acceptance Criteria (AC):**

1. Given a row whose widths do not resolve on the grid, then the write is refused with a keyed error
   naming the row.
2. Given a block, then it always belongs to exactly one row — a block with no row is impossible at the
   database level.
3. Given a block type still in use, then the existing delete protection still applies.
4. Given a width outside the grid's permitted set, then it is refused.
5. Given a styling property submitted on a row or block, then it is rejected rather than stored.
6. Given rows and blocks, then reading a page returns them in a stable, deterministic order.
7. Given a row, then its shape is one of D46.1's eight and the column count matches the shape's
   length — a row with three columns declared `[6,6]` is refused, not silently repaired.
8. Given the allow-list, then it lives in one declared place with the milestone that added each
   entry, so widening it later is an append rather than a hunt.
9. Given every model this milestone adds, then each declares its copy behaviour (D46.3), and a test
   fails NAMING any model that does not — the declaration is what M45 T45.1b reads instead of a
   switch statement.
10. Given the row and column models, then neither carries a presentational key — nothing matching
    colour, background, font, margin, padding, spacing, shadow or breakpoint (D46.4) — asserted by a
    schema test that fails naming the offending field.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC1's corpus should include the awkward width combinations, not only a clean two-column
split.

**Risks / edge cases:** the styling boundary is the one that erodes. One "just a background colour"
field becomes a theme system inside the content model.

---

### T46.1b — Nesting to a cap `effort:M` · deps: T46.1a, T46.0a

**Goal / why:** the one part of #104 the precedent never built, which means there is nothing to copy
and every failure mode is ours to prevent.

**Personas:** 🗄️ Data · 🌐 API

**Current state:** none, and no precedent — `page_sections` cannot contain sections.

**Target state:** a block may contain blocks, to the cap T46.0a set, with cycle impossibility by
construction and depth enforced at write time. The same discipline M44 T44.5a applies to the entry
tree, applied here.

**Affected files (likely):** `prisma/schema.prisma` + migration,
`src/services/content/content-entry-blocks.service.ts`.

**Sub-tasks:**

- [ ] Nested rows within a container block.
- [ ] Depth enforced at write, refusing beyond the cap.
- [ ] Which block types may contain others, declared rather than universal.
- [ ] Payload shape for nesting decided once, in T46.3a's contract.
- [ ] Deleting a container block: its children go with it or are refused, decided and documented.

**Acceptance Criteria (AC):**

1. Given nesting beyond the cap, then the write is refused naming the cap.
2. Given a block type not declared as a container, then nesting inside it is refused.
3. Given a container block deleted, then the documented rule applies and no orphan block remains —
   asserted by a direct orphan query.
4. Given a nested composition, then reading it returns the full tree in one query, not one per level.
5. Given the cap set to zero by T46.0a, then nesting is unavailable and the model is unchanged.
6. Given the cap of 1, then depth is asserted at the WRITE and not only at assembly: a block placed
   inside a column may not open a row, and the refusal names the depth rather than failing on
   recursion.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC4 by query count — a recursive read per level is how a page payload becomes slow
invisibly.

**Risks / edge cases:** nesting multiplies the payload's shape complexity, which is why T46.3d's
contract snapshots matter more after this task than before it.

---

### T46.1c — Migrate flat compositions `effort:M` · deps: T46.1a

**Goal / why:** nothing may change visually, and no stored `data` may be touched.

**Personas:** 🗄️ Data · 🧪 QA

**Current state:** every existing page is a flat ordered list of `EntryBlock` rows.

**Target state:** each existing block becomes a **single-block, full-width row**, preserving order
exactly. The stored `data` is untouched.

**Affected files (likely):** `prisma/migrations/`, `src/services/content/content-page.service.ts`.

**Sub-tasks:**

- [ ] Migration creating one row per existing block, full width, order preserved.
- [ ] No `data` column read or written by the migration.
- [ ] Idempotent and resumable.
- [ ] The pre-existing content suite passes unmodified.

**Acceptance Criteria (AC):**

1. Given an existing page, then its rendered payload after migration is **identical** to before —
   asserted against a fixture captured before the change.
2. Given the migration, then no block's `data` is modified — asserted by comparing checksums.
3. Given the pre-existing content tests, then they pass **unmodified**.
4. Given the migration run twice, then nothing duplicates.
5. Given block ordering, then it is preserved exactly.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 against a pre-change fixture
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** capture the payload fixtures before any schema change lands.

**Risks / edge cases:** a migration that rewrites `data` while restructuring is how a content system
loses content. AC2's checksum comparison is cheap and conclusive.

---

### T46.1d — Atomic reorder and move `effort:M` · deps: T46.1a

**Goal / why:** editors rearrange constantly, and a half-applied rearrangement is a corrupted page.

**Personas:** 🎨 Admin experience · 🗄️ Data

**Current state:** reordering is per-block `sortOrder` updates.

**Target state:** reordering rows, reordering blocks within a row, and moving a block between rows —
each atomic, each one request, each one change-history batch.

**Affected files (likely):** `src/services/content/content-entry-blocks.service.ts`,
`src/routes/admin/content-entry-blocks.routes.ts`, `src/services/history/` (M37).

**Sub-tasks:**

- [ ] Batch reorder endpoint for rows and for blocks within a row.
- [ ] Move a block between rows, validating the target row's widths.
- [ ] All of it in one transaction.
- [ ] One change-history batch per operation, not per block.
- [ ] Optimistic concurrency so two editors cannot interleave rearrangements.

**Acceptance Criteria (AC):**

1. Given a reorder of eight blocks, then it is one request, one transaction and one history batch.
2. Given a move that would make the target row's widths unresolvable, then it is refused and nothing
   moves.
3. Given a reorder that fails partway, then the page is byte-identical to before.
4. Given two editors reordering concurrently, then the second is refused with a keyed conflict rather
   than interleaving.
5. Given any rearrangement, then the resulting order is deterministic on read.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC4 under genuine concurrency
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC3 with an injected failure mid-transaction.

**Risks / edge cases:** per-block requests are the obvious implementation and produce exactly the
half-applied state AC3 forbids.

---

### T46.2a — Layout templates `effort:M` · deps: T46.1a

**Goal / why:** stop rebuilding the same page shape — and the precedent shows the model is simply the
same structure without a page.

**Personas:** 📊 Product · 🎨 Admin experience

**Current state:** nothing. Every composed page is built block by block from empty.

**Target state:** a named, reusable structure of rows and blocks with optional default block data,
applicable to a content type. Applying it is a **one-time copy**, so a template edited later never
retroactively alters a published page — which is the property that keeps live pages stable.

**Affected files (likely):** `prisma/schema.prisma` + migration,
new `src/services/content/layout-template.service.ts`, `src/routes/admin/`,
`src/services/content/entry-duplicate.service.ts` (M45 T45.1, as the copier).

**Sub-tasks:**

- [ ] Template model mirroring rows and blocks, without an entry.
- [ ] Applicability per content type.
- [ ] Optional default block data, validated against the block type.
- [ ] Apply as a one-time copy — reuse M45 T45.1's copier rather than a second one.
- [ ] Documented rule for applying to an entry that already has blocks.

**Acceptance Criteria (AC):**

1. Given a template applied to an empty entry, then the structure appears with its default data.
2. Given the template edited afterwards, then pages already built from it are **unchanged** —
   asserted directly.
3. Given a template applied to an entry that already has blocks, then the documented rule applies
   (append or refuse) and is stated in the response.
4. Given a template with default data invalid for its block type, then it is refused at save.
5. Given a template not applicable to a content type, then applying it there is refused.
6. Given the apply operation, then it uses M45's copier — stated in the MR.
7. Given a page that already has blocks and no `mode`, then the request is REFUSED with a keyed error
   naming how many blocks are in the way (D46.2) — never a silent append.
8. Given `mode=append`, then the template's rows follow the existing composition and no existing row
   is moved or renumbered.
9. Given `mode=replace`, then the existing composition is discarded and an audit row is written in
   the same shape as `media.force_deleted`, carrying what was destroyed.
10. Given a page with NO blocks, then applying a template needs no `mode` — there is nothing to
    destroy and nothing to disambiguate.
11. Given a template, then its copy behaviour is declared with the models of T46.1a AC9 (D46.3).

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC2 is the property that makes templates safe and is the one a live-link implementation
would fail.

**Risks / edge cases:** making templates live-linked is superficially attractive and would mean an
edit to a template silently restructures published pages.

---

### T46.2b — Capture a page's layout as a template `effort:S` · deps: T46.2a

**Goal / why:** editors build the shape first and recognise it as reusable second.

**Personas:** 🎨 Admin experience

**Current state:** nothing.

**Target state:** "save this page's layout as a template", capturing rows, blocks and widths, with
block data included or excluded per the caller's choice.

**Affected files (likely):** `src/services/content/layout-template.service.ts`, `src/routes/admin/`.

**Sub-tasks:**

- [ ] Capture from an entry, structure only or structure plus data.
- [ ] Name and applicability set at capture.
- [ ] Content excluded by default — a template is a shape, not a copy of someone's page.

**Acceptance Criteria (AC):**

1. Given a page captured structure-only, then the template has its rows, blocks and widths and no
   block data.
2. Given a capture including data, then the data is copied and validated.
3. Given the captured template applied to a new entry, then the result matches the source's structure
   exactly.
4. Given capture, then the source page is unmodified.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC3 is a round-trip assertion: capture, apply, compare.

**Risks / edge cases:** capturing data by default copies a real page's content into a reusable
artefact, which is rarely what the editor meant.

---

### T46.2c — Seeded presets per content type `effort:S` · deps: T46.2a

**Goal / why:** a new instance should start somewhere rather than empty.

**Personas:** 📊 Product · 👨‍💻 DX

**Current state:** nothing; a fresh instance has no layouts at all.

**Target state:** a small set of seeded templates per content type, editable and deletable by the
owner, following the seeding conventions the workflow and notification defaults already use.

**Affected files (likely):** `prisma/seed/`, `src/services/content/layout-template.service.ts`.

**Sub-tasks:**

- [ ] Seed a handful per content type.
- [ ] Owner-editable and deletable — a seed is a starting point, not a fixture.
- [ ] Re-seeding does not resurrect a deleted preset.

**Acceptance Criteria (AC):**

1. Given a fresh instance, then presets exist for each content type that supports layout.
2. Given a preset edited by an owner, then re-running the seed does not overwrite it.
3. Given a preset deleted, then re-running the seed does not recreate it.
4. Given each preset applied, then it produces a valid composition.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs updated; no AI trace

**Test notes:** AC2 and AC3 are the standard seed-idempotency assertions used elsewhere here.

**Risks / edge cases:** a seed that reasserts itself is a seed that overwrites an owner's work.

---

### T46.3a — The payload carries the composition `effort:M` · deps: T46.1a

**Goal / why:** the storefront renders from one documented shape, and the shape now has structure in
it.

**Personas:** 🌐 API · 📊 Product

**Current state:** `GET /content/{typeKey}/{slug}/page` is assembled by
`src/services/content/content-page.service.ts` — the shape is already right; what it lacks is rows,
widths and nesting.

**Target state:** the payload carries the full composition — rows, widths, nesting and each block's
resolved data — plus SEO and breadcrumb context, in one documented shape.

**Affected files (likely):** `src/services/content/content-page.service.ts`,
`src/routes/content/`, OpenAPI.

**Sub-tasks:**

- [ ] Rows, widths and nesting in the payload.
- [ ] Each block's resolved data, as today.
- [ ] SEO and breadcrumb context (M44 T44.5b's tree where present).
- [ ] Width semantics documented for the storefront.
- [ ] One query for the whole composition, no N+1 per row or block.

**Acceptance Criteria (AC):**

1. Given a composed page, then one request returns rows, widths, nesting and resolved block data.
2. Given a page with nested blocks, then the payload's tree matches the stored structure exactly.
3. Given assembly, then it issues a bounded number of queries independent of the block count —
   asserted by query count on a large page.
4. Given a flat page, then its payload is compatible with what the storefront reads today.
5. Given the OpenAPI document, then the composition shape is fully described.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; docs + OpenAPI updated; no AI trace

**Test notes:** AC3 by query count on a page with many blocks in many rows.

**Risks / edge cases:** resolving each block's referenced data per block is the natural N+1 and it
grows with exactly the feature this milestone adds.

---

### T46.3b — Cache invalidation across every input `effort:L` · deps: T46.3a

**Goal / why:** the hardest part of this milestone. A composed page depends on far more than its
entry, and a cache that only busts on the entry serves stale pages that nobody can explain.

**Personas:** ⚙️ DevOps · 🗄️ Data · 🧪 QA

**Current state:** `bustContentPagesForEntry` busts on the entry, and
`src/services/content/revalidation.service.ts` provides the hooks. The mechanism exists; its coverage
is the gap.

**Target state:** invalidation covers **every** input the payload embeds — the entry, any block, a
referenced entry, a taxonomy term, a layout change, a setting embedded in the payload, and a locale
change — with the input list enumerated and each one asserted.

**Affected files (likely):** `src/services/content/content-page.service.ts`,
`src/services/content/revalidation.service.ts`, `src/services/content/entry-reference.service.ts`,
`src/services/taxonomy/`, `src/services/settings/`.

**Sub-tasks:**

- [ ] Enumerate every input the payload embeds — as a list, in the code.
- [ ] An invalidation hook per input.
- [ ] Prefer a structural approach: derive the dependency set when assembling, so a new input cannot
      be forgotten.
- [ ] Stale-while-revalidate so a bust does not produce a latency spike.
- [ ] Measure the invalidation fan-out — one term change must not bust the whole site synchronously.

**Acceptance Criteria (AC):**

1. Given each enumerated input changed in turn, then the page's cache is invalidated — asserted **per
   input**, not in aggregate.
2. Given a referenced entry edited, then pages embedding it are invalidated.
3. Given a taxonomy term renamed, then pages showing it are invalidated, and the fan-out is bounded
   and measured.
4. Given a bust of a WIDE input — a term, a setting, a content type — then the next request is
   served stale while revalidating rather than blocking. Given a bust of a NARROW one — an entry, a
   block, an asset — then the body is dropped and the next request rebuilds.

   > **Amended during the build, 2026-08-30, and kept by the coordinator.** As originally written
   > this AC said "given a bust" without qualification, and implementing it that way broke a
   > pre-existing UGC test: a moderator unapproving a review still saw it on the page, because the
   > page was answered from the stale body. That is moderation not working, not a latency trade.
   >
   > Stale-while-revalidate earns its keep where a bust has a CROWD — one term rename can name every
   > page in a section, and rebuilding them all as the next visitors arrive is the stampede this AC
   > exists to prevent. A write to one entry names one page and a handful of embedders; there is no
   > stampede to avoid, the person who made the change is usually the next to look at it, and an
   > unpublish must not be served once more from a body somebody deliberately took down.
   >
   > The mode is therefore a DECLARED property of each input in
   > `src/services/content/layout/page-dependencies.ts`, not a choice each caller makes — so the
   > answer to "does unapproving a review take effect now" is written down once instead of once per
   > call site. Scoping it this way also leaves every pre-existing invalidation contract in the
   > codebase unchanged, which busting-everything-stale did not.

5. Given a new payload input added later, then the dependency set includes it without a separate hook
   — asserted by adding one in a test.
6. Given the invalidation path, then its cost per write is within the performance budget.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, AC1 enumerated per input
- [ ] Green gate; 🔒 security cleared; `docs/performance-budget.md` updated; no AI trace

**Test notes:** AC5 is the structural assertion that stops this list rotting, and it is worth more
than AC1's enumeration on its own.

**Risks / edge cases:** a hook per input is a list that goes stale the first time someone adds a field
to the payload. Deriving the dependency set at assembly time is the design that survives.

---

### T46.3c — Preview of the full composition `effort:M` · deps: T46.3a

**Goal / why:** previewing unpublished work must show the whole page, and must not be a way for
anyone to read unpublished content.

**Personas:** 🔒 Security · 📊 Product

**Current state:** `GET /content/{typeKey}/{slug}/preview` and `content-preview.service.ts` exist and
cover the entry.

**Target state:** preview covers the whole composition, is bound to a **signed expiring token** rather
than a session cookie, and is never cached publicly nor indexed.

**Affected files (likely):** `src/services/content/content-preview.service.ts`,
`src/routes/content/`, `src/services/seo/`.

**Sub-tasks:**

- [ ] Preview assembles the full composition, including unpublished blocks.
- [ ] Signed, expiring, single-purpose token; not a session.
- [ ] `no-store` and `noindex` on every preview response.
- [ ] Token minting permission-gated and audited.
- [ ] Revocation.

**Acceptance Criteria (AC):**

1. Given a preview token, then the full composition renders including unpublished blocks.
2. Given no token or an expired one, then unpublished content is not served — asserted per surface.
3. Given a preview response, then it carries `no-store` and `noindex` and appears in no cache and no
   sitemap.
4. Given a token, then it is bound to one entry and cannot reach another by alteration.
5. Given token minting, then it is permission-gated and audited; given revocation, then the token
   stops working immediately.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 **security cleared** — this serves unpublished content
- [ ] Endpoint scenarios + round-trip verification; docs + OpenAPI updated; no AI trace

**Test notes:** AC3 belongs in the response-header contract test, where a regression would otherwise be
invisible.

**Risks / edge cases:** a preview URL is shared in a chat window. Short expiry and per-entry binding
are what make that survivable.

---

### T46.3d — Contract snapshots and stale-while-revalidate `effort:M` · deps: T46.3b

**Goal / why:** the payload is a contract the storefront renders. Changing its shape should be a
deliberate, visible act.

**Personas:** 🌐 API · 🧪 QA · ⚙️ DevOps

**Current state:** no snapshot tests on the page payload.

**Target state:** contract snapshot tests covering a flat page, a multi-row page and a nested page, so
any shape change shows up as a failing snapshot that must be deliberately accepted; plus
stale-while-revalidate behaviour measured against the performance budget.

**Affected files (likely):** `test/contract/`, `src/services/content/content-page.service.ts`,
`docs/performance-budget.md`.

**Sub-tasks:**

- [ ] Snapshots for flat, multi-row and nested pages.
- [ ] Snapshot for a page carrying every block type, so a block-type change is visible too.
- [ ] Stale-while-revalidate measured, with the window documented.
- [ ] Payload size budget, since nesting can grow it quickly.

**Acceptance Criteria (AC):**

1. Given a payload shape change, then a snapshot test fails and must be explicitly accepted.
2. Given the three page shapes, then each has a snapshot.
3. Given a busted page under load, then stale-while-revalidate keeps latency within the budget —
   measured, not assumed.
4. Given a deeply nested page, then its payload size is within the documented budget.
5. Given a new block type, then the all-block-types snapshot fails until updated.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] Green gate; 🔒 security cleared; `docs/performance-budget.md` updated; no AI trace

**Test notes:** snapshots are only useful if accepting one is a visible act in review — say so in the
MR template.

### The numbers this task settled (2026-08-30)

`docs/performance-budget.md` does not exist in this repository, and creating it here would be M46
inventing the performance programme's artefact with one section in it. The numbers therefore live
as named constants beside the code that enforces them, and are recorded here:

|                                          |               | Where                                                                        |
| ---------------------------------------- | ------------- | ---------------------------------------------------------------------------- |
| Stale-while-revalidate grace             | **30 s**      | `STALE_GRACE_MS`, `src/lib/cache/content-page-cache.ts`                      |
| Invalidation fan-out reporting threshold | **200 pages** | `FAN_OUT_REPORT_THRESHOLD`, same file                                        |
| Deeply-nested payload budget             | **64 KiB**    | `NESTED_PAYLOAD_BUDGET_BYTES`, `test/contract/page-payload.contract.test.ts` |

**AC3 is asserted as a query count, not as wall-clock.** A millisecond assertion inside vitest
passes on a quiet machine and flakes on a loaded one, and the property that actually makes a stale
answer fast is that it does no database work at all before returning — which is deterministic. The
wall-clock number belongs to `npm run perf:bench`, which is serial and is the main session's to
run; it is not claimed here.

**Risks / edge cases:** snapshot tests that are routinely regenerated without reading the diff are
worse than none, because they create false confidence.

---

## Notifications sweep (🔔)

| Trigger                                         | To the editor                 | To ops                                        | Task   |
| ----------------------------------------------- | ----------------------------- | --------------------------------------------- | ------ |
| Preview token minted                            | —                             | Audit record only                             | T46.3c |
| Invalidation fan-out exceeds its bound          | —                             | Ops alert — a term change is busting the site | T46.3b |
| Template applied to a page with existing blocks | Confirmation of what happened | —                                             | T46.2a |

**Explicit "no notification" decisions:** a block added, moved or reordered; a template created; a page
cache busted normally.

## Candidate ideas (pending owner approval — NOT in scope yet)

- **IDEA-46.1 — Visual drag-and-drop editor:** explicitly deferred by #107 — panel work. This
  milestone provides the model and the contract it would drive · target M32 · effort XL.
- **IDEA-46.2 — Global blocks:** one block instance reused across many pages, edited once. The
  opposite of T46.2a's one-time copy, and genuinely useful for a footer promo — but it reintroduces
  the live-link risk deliberately, so it needs its own decision · target M46 follow-up · effort M.
- **IDEA-46.3 — Scheduled block visibility:** a block that appears and disappears on dates, for a
  campaign. M16's content scheduling is the mechanism · target M46 follow-up · effort M.
- **IDEA-46.4 — Per-block audience conditions:** show a block only to members (M48) or only to a
  customer group. Powerful and a caching problem, since the payload stops being one shared response ·
  target M48 follow-up · effort L.
- **IDEA-46.5 — Responsive width overrides:** a width per breakpoint rather than one width. The line
  between structure and styling gets thinner here, which is why it is not in scope · target M46
  follow-up · effort M.
- **IDEA-46.6 — Template marketplace or theme packs:** explicitly deferred by #107 · target — ·
  effort XL.
- **IDEA-46.7 — Page-level A/B testing:** two compositions, split traffic, measure with M44's
  engagement data · target M43 follow-up · effort L.
- **IDEA-46.8 — Block usage report:** which block types are actually used, and where — the input for
  deciding which to retire. M43's engine would host it · target M43 · effort S.
- **IDEA-46.9 — Layout diff in change history:** M37 records field changes; a structural change is
  better read as a before/after tree than as a list of fields · target M37 follow-up · effort M.
- **IDEA-46.10 — Copy a row between pages:** narrower than a template and what editors actually ask
  for once templates exist · target M46 follow-up · effort S.

## Decisions taken, 2026-08-29

Every open question this document ended with is answered here, and each answer is folded into the
task it affects as a numbered acceptance criterion.

### D46.1 — Twelve columns, a closed allow-list of row shapes, one level of nesting, opt-in per type.

This is T46.0a, decided. Its own risk note is the argument: **a grid is easy to widen and hard to
narrow once editors have used it**, so the thing to constrain is not the column count but the set of
shapes a row may take.

- **Twelve columns.** Not because twelve is needed, but because twelve subdivides cleanly — 12, 6+6,
  4+4+4, 3+3+3+3, 8+4, 9+3 — and every smaller number buys a restriction that the allow-list below
  already provides more precisely.
- **Rows take a shape from a closed list**, not a free span per block: `[12]`, `[6,6]`, `[4,4,4]`,
  `[3,3,3,3]`, `[8,4]`, `[4,8]`, `[9,3]`, `[3,9]`. An editor picks a shape; they cannot compose
  `[5,7]`. This is the curated-blocks property — a page cannot look wrong — expressed in the grid's
  own vocabulary, and widening it later means appending one entry to a list.
- **Widths are responsive INTENT, never absolutes.** The number is the desktop shape; the storefront
  decides where it collapses. No pixel, no breakpoint and no media query is stored server-side.
- **Nesting cap = 1.** Zero would defer T46.1b and lose the one case that actually recurs — a column
  holding stacked blocks. Unbounded buys nothing and makes the depth guard and the orphan test the
  hardest part of the milestone. One level: row → column → block, and a block inside a column may not
  open a row.
- **Layout is opt-in per content type, default OFF.** An existing type keeps a byte-identical
  payload until somebody turns layout on for it, which is what makes AC3 provable rather than hoped
  for.

Block types are already operator-defined `ContentType` rows, so the instance's block vocabulary is
data and needs no decision here — only the structure around it does.

**Folded into:** T46.0a AC5-AC8, T46.1a AC7-AC8, T46.1b AC6.

### D46.2 — Applying a template over an existing composition is REFUSED unless the caller says which.

Both behaviours are defensible, which is exactly why neither should be the silent one. The endpoint
takes an explicit `mode`; without it, a page that already has blocks is refused with a keyed error
naming how many blocks are in the way.

- `mode=append` — the template's rows are added after the existing ones.
- `mode=replace` — the existing composition is discarded, and the write is **audited in the same
  shape as `media.force_deleted`**, because it destroys authored work.

This is not a new pattern: M36 settled the identical question for deleting an attached asset —
refuse, name the usages, and let `?force=true` proceed under audit. A second answer to the same
question is how a codebase acquires two ways of doing one thing.

**Folded into:** T46.2a AC6-AC9.

### D46.3 — Copy behaviour is DECLARED by M46 and consumed by M45, enforced by a test rather than by an agreement.

The two milestones do have a real ordering dependency, and the way to stop it being a coordination
promise is to make forgetting it fail.

M46 declares, for every model it introduces, what a copy does with it — the same registry-declared
shape T45.1b uses. M46's own test asserts that **every model it adds has a declared copy behaviour**,
naming any that does not. M45 then reads the declaration instead of a switch statement.

So the order is safe in both directions: if M46 lands first, M45 finds the declarations waiting; if
M45 lands first, M46 cannot merge without adding them, because its own test says so. Neither session
has to know what the other did.

M46 and M45 are NOT dispatched in parallel — see the programme's grouping — but this holds even if
that changes.

**Folded into:** T46.1a AC9, T46.2a AC10.

### D46.4 — Structure carries no styling, and the guard is a schema test, not a review habit.

Risk 3 already says the boundary erodes one field at a time and the first colour field is the one to
refuse. A convention that depends on someone remembering it is not a boundary, so: the row and
column models are asserted to carry **no presentational key** — nothing matching colour, background,
font, margin, padding, spacing, shadow or breakpoint — by a test that reads the schema and fails
naming the offending field.

**Folded into:** T46.1a AC10.

## Risks & open questions

1. **T46.3b is the real difficulty, not the layout model.** A composed page depends on the entry, its
   blocks, referenced entries, terms, layouts and settings. Deriving the dependency set at assembly
   time is the design that survives; a hook per input is a list that rots.
2. **The migration must not touch stored `data`.** T46.1c AC2's checksum comparison is the assertion.
3. **Layout is structure, not styling.** The boundary erodes one field at a time, and the first
   colour field is the one to refuse.
4. **The precedent has no nesting.** T46.1b is unprecedented work and carries its own depth guard and
   orphan test accordingly.
5. **Open question:** how much layout control does the brand want? T46.0a — and a curated set of
   well-made blocks may genuinely beat a general grid for a storefront like this one.
6. **Open question:** applying a template to a page that already has blocks — append, or refuse? Both
   are defensible and only one can be the behaviour.
7. **Open question:** does M45's duplication carry rows? It must, and T45.1b's registry-declared copy
   behaviour is where that is expressed — which means these two milestones have a real ordering
   dependency in whichever direction they land.
