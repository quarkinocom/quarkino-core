# Milestone M52 — Curated Collections & Editorial Ordering (task breakdown)

**Status:** ✅ **Approved by the owner, 2026-09-05.** Every decision in this document is answered; the breakdown itself was approved with the other seven of its round.
**Milestone:** `M52 — Curated Collections & Editorial Ordering` (GitLab milestone id 453)
**Issues:** #553 (IDEA-QUARK.1), #458 (IDEA-45.8), #482 (IDEA-46.10), #431 (IDEA-44.6)
**Also folds in:** #432 — closed as a duplicate of #553.

---

## Recap — the goal, from → to

**The thesis:** an editor has two verbs this system does not give them — **ARRANGE** and **REUSE** —
and both are currently a developer's job.

**From.** Every curated surface is either a hard-coded query somebody must change in code, or a
filter that approximates the intent ("newest four in this term") and gives the editor no say.
Duplication exists but has no _intent_: an editor copies a real, published product and then has to
remember to change everything about it — **and everything they forget to change ships.** A row that
works well on one page cannot be reused on another.

**To.** A `Collection` is a named, ordered set that can hold entries (products included), terms and
users **at the same time**, assembled and reordered by an editor and rendered by a surface. An entry
can be marked a **template** — never published, never public, duplicated _from_ rather than copied.
A composition row can be copied between pages.

**Effort:** L (9 tasks; two of them — T52.5 and T52.6 — carry the milestone's real difficulty).
**Dependencies:** none blocking. It sits beside M46's page composition; a layout block that renders
a collection is the obvious consumer, and neither needs the other to land first.

---

## What the code already says — read before planning, not assumed

Five findings, each verified against `main` at `3763944c`. Two of them change the shape of this
milestone.

### F1 — 🔴 #431 is already built. The issue's premise is stale.

#431 opens _"M13's taxonomy is flat: a `Term` belongs to a `Taxonomy` and to nothing else."_ It is
not flat and has not been for some time:

| #431 asks for                        | Already in `main`                                                                                                 |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| a parent within the taxonomy         | `Term.parentId` + `parent`/`children` self-relation (`schema.prisma:2161`)                                        |
| an ancestor path in one query, not N | a **materialized `path`** plus `depth`; `ancestorsOf`/`descendantsOf` in `taxonomy-read.service.ts`               |
| a cycle refused at any length        | `isWithinSubtree` in `term-validation.ts:52` — prefix test on the materialized path, so depth is irrelevant to it |
| a parent in another taxonomy refused | `assertSameTaxonomy` (`term-validation.ts:29`)                                                                    |
| a declared, enforced maximum depth   | `MAX_TERM_DEPTH = 5` + `assertDepth`, error names the limit                                                       |
| subtree matching on filtered reads   | `includeSubtree` in `taxonomy-read.service.ts:91`                                                                 |
| ordering per sibling set, not global | `reorderTermsForAdmin` refuses ids that are not siblings (`term-admin.service.ts:204`)                            |

So **T52.1 is a verification task, not a construction task** — and it is worth doing rather than
closing on sight, because one AC is _not_ satisfied and it is the dangerous one (see D52.6).

### F2 — 🔴 There is no `Product` model. A product is an `Entry`.

`prisma/schema.prisma` has `ContentType`, `Entry`, `ProductUnit` — and no `Product`.
`ContentTypeKind` is `COLLECTION | SINGLETON | BLOCK`, and its own comment reads
_"product arrives in M2"_. A product is an `Entry` whose content type has the key `product` —
`catalog-read.service.ts:33` declares `PRODUCT_TYPE_KEY = "product"`, and `price-history.service.ts`
identifies a product by reading `entry.contentType.key`. There is nothing else to point at.

**The owner's answer — "collections must hold products too" — therefore needs no new column.**
`entryId` already covers products. What it _does_ raise is a sharper question the four ACs never
asked, which F3 sets up and D52.1 answers.

### F3 — A product is identified by its **translation group**, not by an entry id — and `ProductUnit` says why

```prisma
/// The product this is a unit OF, identified the way #533 identifies a
/// product: by its translation group. No FK — `entries` has no row for a
/// group, and pointing at any one sister would make that sister special.
translationGroupId String @map("translation_group_id")
```

Every `Entry` carries a `translationGroupId`; per-locale sisters share one. So a collection that
stores `entryId` stores **one locale of one product**. A "featured this month" rail curated in
Persian would be empty in English — and the same is true of articles, so this is not a catalogue
problem, it is a collections problem.

`ProductUnit` accepted the no-FK cost to avoid it. **#553 AC 3 forbids exactly that trade** ("a
collection can never point at something that no longer exists"). The two cannot both be honoured
naively. D52.1 resolves it.

### F4 — The reorder problem is already solved in this repository, but only half of it

`entry-layout.repository.ts:189` `reorderRows` is the best precedent available and it does three
things right: one transaction, an **optimistic version claim** (`claimVersion(tx, …, expectedVersion)`),
and `assertSameSet` — the declared arrangement must be a **total permutation** of what is there, so a
reorder cannot silently drop an item by omitting it. #553 AC 4 and AC 5 are satisfied by copying this
shape.

**What no existing ordered set does is AC 6.** Every one of them — `Term.sortOrder`,
`EntryRow.sortOrder`, `DashboardWidget.sortOrder`, `Entry.sortOrder` — is a plain
`Int @default(0)` with **no unique constraint**. Duplicate positions are avoided by the service and
possible in the database, everywhere, today. AC 6 asks for the stronger thing, and it is genuinely
new here. D52.2 is about how.

### F5 — The primitives the harder tasks need already exist

- `findSisterInLocale(translationGroupId, locale)` — `entry.repository.ts:166`. Used by the
  translation jobs, the i18n alerts and the sitemap. D52.1 needs exactly this and nothing more.
- `EntryReference` (`schema.prisma:2106`) — the precedent for pointing at an entry: a **typed FK
  with `onDelete: Cascade`**, per-locale, no sister resolution. Half of D52.1 is already conventional.
- `entry_rows_depth_matches_parent` (`20260829160000_m46_nested_rows`) and the `report_schedules`
  cadence check are the **exactly-one-of CHECK constraint precedent** — raw SQL in the migration,
  with the reason written above it in the file. T52.2 copies that shape.
- `content/duplicate/model-copy.ts` + `layout/copy-behaviour.ts` — and the rule between them:
  **what a copy does with a model is declared by the milestone that owns the model** (D45.2).
  T52.8 and T52.9 must not invent a second copy semantics.

---

## Technical research — what others do, and what it decides here

| Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | What it decides                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The standard answer to "reorder a list with a unique position column" is a **deferrable** constraint: two items transiently share a position mid-shuffle, so enforcement is deferred to commit. `DEFERRABLE INITIALLY IMMEDIATE` plus an explicit `SET CONSTRAINTS … DEFERRED` is the recommended variant, so the constraint behaves normally everywhere else and deferral is opt-in. ([Hashrocket](https://hashrocket.com/blog/posts/deferring-database-constraints), [begriffs](https://begriffs.com/posts/2017-08-27-deferrable-sql-constraints.html), [Curiosum](https://curiosum.com/blog/using-postgresql-deferred-uniqueness-constraints)) | The obvious route for AC 6 — and the one **D52.2 declines**, for the next two rows.                                                                                                                                              |
| **Prisma cannot declare a deferrable constraint in the schema at all**; it can only be added by raw SQL in a migration, after which the schema and the database disagree about the constraint. ([prisma#8806](https://github.com/prisma/prisma/issues/8806), [prisma#8789](https://github.com/prisma/prisma/discussions/8789))                                                                                                                                                                                                                                                                                                                    | Deferrable here means a constraint Prisma does not know about, in a repo whose whole discipline is that the schema is the source of truth.                                                                                       |
| **`SET CONSTRAINTS ALL DEFERRED` is reported not to work inside Prisma's interactive transactions** — open since May 2022, unresolved, root cause described as the setting not propagating across subsequent operations in the transaction context. ([prisma#13115](https://github.com/prisma/prisma/issues/13115))                                                                                                                                                                                                                                                                                                                               | Decisive. The deferral would be a statement that silently does nothing — **the same failure class as #709**, where a `SET LOCAL` outside a transaction was a no-op. A guard that silently does not apply is worse than no guard. |
| PostgreSQL checks a unique constraint **row by row during an UPDATE**, not at statement end, so even a single `UPDATE … SET position = position + 1` can fail depending on the order rows happen to be visited — and two logically equivalent statements can differ. ([pgsql-general](https://www.postgresql.org/message-id/20091231095220.GA1484%40isis.sigpipe.cz), [BUG #2393](https://www.postgresql.org/message-id/4440FB7D.2030301%40phreaker.net))                                                                                                                                                                                         | Rules out "just do it in one statement" as an alternative to deferral, and is the fact that makes the **two-pass offset** in D52.2 correct rather than merely convenient.                                                        |

---

## Decisions

### D52.1 — A collection member is a **typed FK to one entry**, resolved to the reader's locale at read time

**The problem.** Storing `entryId` gives referential integrity (AC 3) and a collection that only
works in one locale. Storing `translationGroupId` gives a collection that works in every locale and
**no foreign key at all** — the thing AC 2 and AC 3 exist to forbid.

**The decision.** Store `entryId`, an ordinary typed FK with `onDelete: Cascade`, exactly as
`EntryReference` does. At **read** time, resolve the stored entry to its sister in the requested
locale through the existing `findSisterInLocale(translationGroupId, locale)`. The stored row is the
_anchor_; the rendered item is whichever sister the reader should see.

**Why this and not the precedent's polymorphic pair or a bare group id:**

- Both halves already exist in this codebase and are proven: the FK is `EntryReference`'s shape, the
  resolution is the sitemap's and the translation jobs'. Neither half is invented here.
- It keeps AC 3 literally true — a collection row cannot outlive the entry it points at, and the
  database enforces that rather than a sweep.
- It puts the locale question where it belongs. A collection is an **editorial** object; which
  language a reader sees it in is a **rendering** question, and the two are answered in different
  layers.

**The residual risk, stated rather than discovered later:** deleting the anchor sister removes the
item from _every_ locale, even though other sisters live. T52.7 AC 4 requires the delete path to
**re-anchor to a surviving sister** when one exists, and to cascade only when the group is empty.
That is the one piece of new behaviour this decision costs, and it is a service rule with a test,
not a schema feature.

### D52.2 — No deferrable constraint. A plain unique index, and a **two-pass offset** reorder

AC 6 is satisfied by `@@unique([collectionId, position])` — an ordinary, immediate, Prisma-declared
constraint. The reorder writes it in two passes inside one transaction:

1. `UPDATE … SET position = position + <offset>` for every row in the collection, where `<offset>`
   is larger than any live position. The intermediate values collide with nothing, so an immediate
   constraint is satisfied at every row.
2. `UPDATE` each row to its final `0..n-1`. Every current value is above the offset, so again
   nothing collides.

**Why not deferral, which is the textbook answer:** because in _this_ stack it would be a guard that
silently does not apply. Prisma cannot declare the constraint (so the schema would stop describing
the database), and `SET CONSTRAINTS … DEFERRED` inside an interactive transaction has an open,
unresolved report of not taking effect. This project has already paid for that exact failure class
once — #709, a `SET LOCAL` outside a transaction that was a no-op — and the lesson recorded there is
that **a precondition is a claim until you check it took effect.** A two-pass offset needs no
precondition to check.

**Cost, stated:** two writes per reorder instead of one. For a collection of a thousand members that
is two bulk statements, not two thousand.

### D52.3 — Concurrency is answered by an **optimistic version claim**, copied from M46

AC 5 ("two editors reorder concurrently; one wins cleanly") is `reorderRows`'s existing solution:
the caller sends the version it read, `claimVersion` refuses if the row moved, and the loser gets a
conflict rather than a half-applied order. Adopted verbatim rather than reasoned about again.

### D52.4 — The declared arrangement is **total**, and a partial one is refused

`assertSameSet` again: a reorder names every member exactly once, or it is refused. An arrangement
that silently drops whatever it omitted is the failure this prevents, and it is the reason a reorder
endpoint is safe to make a full replacement.

### D52.5 — A template is a **flag on `Entry`**, and its exclusion is fail-closed at the read layer

Not a separate model and not a content-type kind. A flag, plus a single place every public read
already passes through, so that a surface added later inherits the exclusion instead of having to
remember it. #458 AC 1 demands one assertion per public surface; T52.8 provides them, **and** a
structural test that fails when a new public read is added without the filter — because a list of
surfaces cannot report the surface nobody added to it.

### D52.6 — Term deletion: the current cascade is the right behaviour, and it must be **declared**

`Term.parent` carries `onDelete: Cascade`, so deleting a term deletes its whole subtree. #431 AC 5
asks for the behaviour to be _chosen and written down_, and warns that "cascade-deleting a subtree by
accident is the failure to avoid."

The behaviour stays. What is missing is that nothing says so: there is no test asserting the subtree
goes, and no doc comment recording that this was a choice. **An implemented behaviour with no
declaration is indistinguishable from an accident**, and the next milestone to touch it has no way to
know which it was. T52.1 adds both.

---

## Entry criteria

- [ ] Worktree provisioned; databases and Redis allocated; harness green and naming this lane's database.
- [ ] Rebased onto `origin/main`; `prisma generate` + `migrate deploy` re-run.
- [ ] `node scripts/vendor/renderer.mjs` run in the worktree — the vendored renderer and fonts are
      **gitignored, not dependencies**, so `npm ci` does not supply them and fifteen invoice-render
      tests fail in a way that looks like somebody else's broken feature.
- [x] **Owner approval of this breakdown**, and of **D52.1** specifically — it is the one decision
      that changes what gets built rather than how.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs are covered by tests; every new guard verified against **deliberately broken
   code**, with the break recorded in `docs/mr/<branch>.md`.
2. The **ten-command gate** green locally — each command unpiped, with its own exit code read. Do not
   pipe `npm run gate` into `tail`: the exit code you read is then the pager's.
3. 🔴 **No collection row can reference something that does not exist.** Proven by deleting each
   member type and asserting the row is gone — not by reading the schema.
4. 🔴 **A public read of a collection never reveals what the caller may not see**, including through
   the _shape_ of the answer: not the total, not the page count, not a gap in the ordering.
5. 🔴 **Two new models declared in every standing registry**: `scoped-tables.ts`,
   `personal-data.ts` (a collection may contain users — the classification is stated, not defaulted),
   `retention/policy.ts`, `history/registry.ts`, `model-copy.ts` if a collection row points at
   `entries`, **plus row factories in `test/integration/organization-leakage-matrix.test.ts`** — a
   declaration in `scoped-tables.ts` alone is not enough, and the matrix has caught that before.
6. **Nothing added here lives in two places.** The copy semantics for a composition row come from
   `layout/copy-behaviour.ts`; this milestone does not write a second one.
7. Every decision above is restated in the code it governs, as a doc comment, so that it is not
   revisited from scratch by whoever reads the schema next.
8. No AI trace anywhere.

---

## Task dependency order

```
T52.1  #431 verified and declared         ── independent, do it first (it may close an issue)
T52.2  Collection schema + registries     ── the foundation for everything below
   ├── T52.3  Admin CRUD + capability     ── deps T52.2
   │      └── T52.4  Membership           ── deps T52.3
   │             ├── T52.5  Reorder       ── deps T52.4
   │             ├── T52.6  Public read   ── deps T52.4  🔴 the security task
   │             └── T52.7  Locale        ── deps T52.4, and T52.6 for the public path
T52.8  Entry templates (#458)             ── independent of the collection chain
T52.9  Copy a row between pages (#482)    ── independent; deps M46 only
```

**Effort roll-up:** S×1 · M×5 · L×3 → the milestone is **L**. T52.5 and T52.6 are where the risk is;
T52.8 is large only because its ACs are "one assertion per public surface" and there are several.

---

### T52.1 — #431: verify what is already built, and declare what is not `effort:S` · deps: none

**Goal / why:** #431 asks for a term tree that this repository already has. Closing it unread would
be wrong in one direction and re-building it would be wrong in the other. The valuable half is the
one AC that is genuinely unmet — and it is unmet in the dangerous way: the behaviour is implemented,
correct, and **undeclared**.

**Personas:** 🏗️ architect · 🧪 test · 📝 documentation

**Current state:** `Term.parentId` + materialized `path`/`depth`; `term-validation.ts` holds
`assertDepth` (`MAX_TERM_DEPTH = 5`), `assertSameTaxonomy`, `assertHierarchy` and `isWithinSubtree`;
`taxonomy-read.service.ts` serves ancestors, descendants and `includeSubtree`;
`reorderTermsForAdmin` enforces per-sibling ordering. `Term.parent` is `onDelete: Cascade`, and
**nothing states that as a decision or tests it.**

**Target state:** each of #431's nine ACs is either evidenced by a named existing test or covered by
one written here; the delete behaviour carries D52.6 in a doc comment and a test; #431 is closed with
the evidence, or its residue is stated.

**Affected files (likely):** `prisma/schema.prisma` (comment only), `src/services/taxonomy/term-admin.service.ts`,
`test/unit/term-validation.test.ts`, `test/integration/admin-terms.test.ts`

**Sub-tasks:**

- [ ] Walk #431's nine ACs against the code; write the evidence table into `docs/mr/<branch>.md`.
- [ ] Add the missing delete test: a term with a subtree three deep, deleted, subtree gone, and the
      `EntryTerm` rows with it.
- [ ] Record D52.6 as a doc comment on `Term.parent` — _cascade is the choice, and here is why._
- [ ] Sabotage the cycle check and confirm the depth-1, depth-2 and depth-3+ tests all fail.

**Acceptance Criteria:**

1. **Given** each of #431's nine ACs, **then** the merge request names the test that covers it, or
   the test written here — an AC recorded as "already true" without a named test is **not** accepted.
2. **Given** the cycle guard is removed, **when** the suite runs, **then** tests fail at depth 1, 2
   **and** 3+. A guard that only depth 1 exercises is a guard for the case nobody hits.
3. **Given** a term with a two-level subtree, **when** it is deleted, **then** the whole subtree and
   its `EntryTerm` rows are gone, and a test asserts exactly that.
4. **Given** `Term.parent`, **then** a doc comment states that cascade is a decision, names the
   alternatives (refuse; reparent to grandparent) and says why cascade was kept.
5. **Given** AC 6 of #431 (does a filtered read match ancestors?), **then** the existing
   `includeSubtree` behaviour is stated in the merge request as the answer, with the surface that
   defaults it either way named.
6. **Given** anything genuinely missing, **then** it is either done here or filed as its own issue —
   never left inside a closed #431.

**Definition of Done:**

- [ ] All ACs verified by tests; AC 2 by sabotage, and the sabotage restored with `git checkout --`
      **after committing**, never from a copy.
- [ ] #431 closed with the evidence table, or the residue filed and linked.
- [ ] No AI trace.

**Test notes:** unit for `term-validation`, integration for the delete cascade.
**Risks:** the temptation is to close #431 on sight. The delete declaration is the whole value.

---

### T52.2 — `Collection` and `CollectionItem`, and every registry that must know `effort:M` · deps: none

**Goal / why:** the schema is where this milestone's hardest guarantees live. AC 2, 3, 6 and 9 of
#553 are all database constraints, not service rules, and a service rule is the version that holds
until somebody writes a second code path.

**Personas:** 🏗️ architect · 🔒 security · 🗄️ data

**Current state:** no `Collection` model. `Label` classifies but carries no order and no cross-model
membership; `EntryReference` relates one entry to another and nothing else.

**Target state:** two models, one migration, a `CHECK` constraint that permits exactly one member
reference, a unique `(collectionId, position)`, and both models present in all five registries plus
the leakage matrix.

**Affected files (likely):** `prisma/schema.prisma`, `prisma/migrations/<ts>_m52_collections/migration.sql`,
`src/services/authz/scoped-tables.ts`, `src/services/privacy/personal-data.ts`,
`src/services/retention/policy.ts`, `src/services/history/registry.ts`,
`src/services/content/duplicate/model-copy.ts`, `test/integration/organization-leakage-matrix.test.ts`

**Sub-tasks:**

- [ ] `Collection`: `key` (stable, unique per organisation), `title`, optional `purpose`, `organizationId`.
- [ ] `CollectionItem`: `collectionId`, `position`, and the nullable typed references `entryId`,
      `termId`, `userId` — each an FK with `onDelete: Cascade`.
- [ ] Raw-SQL `CHECK` in the migration, with the reason written above it in the file, in the shape
      `entry_rows_depth_matches_parent` established.
- [ ] `@@unique([collectionId, position])` — ordinary and immediate, per D52.2.
- [ ] All five registries + the leakage-matrix row factories.

**Acceptance Criteria:**

1. **Given** a `CollectionItem` with two reference columns set, **then** the **database** refuses it.
   The test writes through raw SQL, not the service — a service-level test would pass against no
   constraint at all.
2. **Given** a `CollectionItem` with no reference column set, **then** the database refuses it.
3. **Given** two rows in one collection with the same `position`, **then** the database refuses the
   second. Again asserted through raw SQL.
4. **Given** the same `position` in two **different** collections, **then** both are accepted.
5. **Given** a member's underlying `Entry`, `Term` or `User` is deleted, **then** the
   `CollectionItem` is gone. Once per member type — three deletes, three assertions.
6. **Given** `Collection.key`, **then** it is unique **per organisation** and not globally: two
   organisations may both have `homepage-rail`.
7. 🔒 **Given** `scoped-tables.ts`, **then** both models are declared `organization`-scoped, and the
   test that fails on an undeclared model passes.
8. 🔒 **Given** `personal-data.ts`, **then** `CollectionItem` carries an explicit classification with
   its reason, because it may hold a `userId`. "Not listed" is never a silent "no" in that file.
9. **Given** `retention/policy.ts` and `history/registry.ts`, **then** both models answer, and a
   deliberate "no retention" / "no history" is written as such with its reason.
10. 🔒 **Given** the scoping guards, **then** each model is covered by the one that fits it, and a
    `scoped-tables.ts` entry alone is never enough:
    - `Collection` carries its own `organization_id`, so it gets a **row factory** in
      `organization-leakage-matrix.test.ts`.
    - `CollectionItem` is `scoped("Collection")` and gets **no factory** — it is covered by
      `organization-scope-parent-reads.test.ts`, #688's guard, which picks a parent-scoped model up
      the moment it is declared and needs no registration.

    🔴 **Corrected 2026-09-05, measured by the lane.** The original criterion asked for a factory for
    _both_, which the matrix refuses: it asserts in **both directions**
    (`organization-leakage-matrix.test.ts:375`), so a factory for a model with no scoping column of
    its own fails with `no longer scoped: CollectionItem` — as it should, or the matrix would assert
    a narrowing the model does not have. Giving `CollectionItem` its own `organization_id` to satisfy
    the letter is the **second source of truth** `scoped-tables.ts` forbids in its opening paragraph
    by name, and which `CartLine`, `CartCoupon`, `CaseDocument` and `Attachment` all decline. An item
    belongs to the organisation its collection does, by construction — which is a stronger form of
    belonging than a column somebody has to keep correct.

11. **Given** the migration, **then** it is additive and reversible, and applies to a database with
    existing data without touching a row of it.
12. **Given** the doc comment on `CollectionItem`, **then** it states why typed nullable columns with
    a check constraint were chosen over the precedent's `(model_name, model_id)` pair — so the
    decision is not relitigated by whoever meets the three nullable columns and thinks them clumsy.
    12a. **Given** the same comment, **then** it also records that a `ProductUnit` reference was **left
    out deliberately** and that adding one is additive (Q52.2) — three columns must not read as an
    omission to whoever arrives next.

**Definition of Done:**

- [ ] All ACs verified; ACs 1–5 by tests that go **around** the service.
- [ ] Constraint names follow the existing convention (`collection_items_exactly_one_member`).
- [ ] Every registry entry carries its reason, not just its row.
- [ ] Sabotage: drop the `CHECK`, watch ACs 1 and 2 fail; drop the unique, watch AC 3 fail.
- [ ] No AI trace.

**Test notes:** integration with raw SQL for the constraints; the registry tests already exist and
must simply pass.
**Risks:** the leakage matrix is the one that gets forgotten, because `scoped-tables.ts` _looks_ like
it covered the ground.

---

### T52.3 — Collection administration, and the capability that gates it `effort:M` · deps: T52.2

**Goal / why:** a collection has to be creatable, listable, renamable and deletable before anything
can be put in one — and the authorisation question has to be answered once, here, rather than per
endpoint.

**Personas:** 🔒 security · 🔌 API · 🎛️ admin

**Current state:** `content:manage` expands to `content.*`, `content_types`, `layout_templates` and
`links` (`legacy-aliases.ts:84`). There is no `collections` resource in the catalogue.

**Target state:** a `collections` resource declared in the catalogue, reached by `content:manage`,
with admin CRUD behind it.

**Affected files (likely):** `src/services/authz/catalog.ts`, `src/services/authz/legacy-aliases.ts`,
`src/routes/admin/collections.routes.ts`, `src/services/content/collection-admin.service.ts`,
`src/repositories/content/collection.repository.ts`

**Sub-tasks:**

- [ ] The `collections` resource in `catalog.ts`, with the comment saying why it is its own resource.
- [ ] `content:manage`'s expansion widened to reach it, and the alias test updated.
- [ ] Admin CRUD: create, list, read, rename, delete.
- [ ] The duplicate-`key` refusal, ahead of the constraint rather than behind it.
- [ ] Router and Swagger registration; `npm run gen:inventory && npm run gen:bundles`.

**Acceptance Criteria:**

1. **Given** a new `collections` resource, **then** it is declared in the catalogue **and** reached
   by at least one capability. A resource declared and expanded to by nothing answers 403 to
   everyone including a super-admin — the #691 defect, which passed every "an unauthorised actor is
   refused" test more easily than it should have.
2. **Given** an actor without `content:manage`, **then** every admin collection endpoint refuses.
3. **Given** a super-admin, **then** every admin collection endpoint is reachable — asserted, because
   AC 2 passing proves nothing on its own.
4. **Given** a create with a duplicate `key` in the same organisation, **then** it is refused with a
   specific error, not a 500 from the constraint.
5. **Given** a list, **then** it is paginated through the baseline contract with a stable tiebreaker.
6. **Given** a delete, **then** the items go with it, and the behaviour is declared in the doc comment.
7. 🔒 **Given** a caller in organisation A, **then** a collection of organisation B is **not found**
   rather than forbidden — the existing convention, so existence is not disclosed.

**Definition of Done:**

- [ ] All ACs verified; AC 3 present, not implied.
- [ ] OpenAPI regenerated; the endpoint bundle counts updated by the generator, not by hand.
- [ ] No AI trace.

**Test notes:** Endpoint tests per the `endpoint-testing` skill, and the unauthorised/authorised **pair**
on every verb — AC 2 alone is the shape #691 shipped behind. AC 7's not-found-rather-than-forbidden
needs a two-organisation fixture, which is the only way to tell the two responses apart.

**Risks / edge cases:** the resource is easy to declare and easy to leave unreached, and the failure is invisible:
every negative authorisation test passes, because everybody is refused. AC 1 exists to make the
positive half mandatory.

---

### T52.4 — Membership: add, remove, and refuse the ambiguous cases `effort:M` · deps: T52.3

**Goal / why:** the mixed-type set is the feature. Everything about it that can be got wrong quietly
— a duplicate silently swallowed, a position invented, a member from another organisation — is
refused here rather than reported later.

**Personas:** 🔒 security · 🔌 API · 🧪 test

**Current state:** `CollectionItem` does not exist yet; T52.2 creates it with three nullable typed FKs and
an exactly-one check. No ordered set in this repository refuses a duplicate member today.

**Target state:** add, remove and read membership across the three member types, with duplicates refused,
positions contiguous from zero, and cross-organisation members impossible.

**Affected files (likely):** `src/services/content/collection-admin.service.ts`,
`src/repositories/content/collection.repository.ts`,
`src/routes/admin/collections.routes.ts`, `src/i18n/messages/{en,fa}/collections.ts`

**Sub-tasks:**

- [ ] Add and remove endpoints, one member at a time, each naming its member type explicitly.
- [ ] The duplicate refusal per member type (AC 2) — a specific error, never a silent dedupe.
- [ ] Append semantics and the re-contiguity pass after a removal (AC 3, AC 4).
- [ ] The organisation check on the **member**, not only on the collection.

**Acceptance Criteria:**

1. **Given** an entry, a term and a user added to one collection, **then** all three coexist in one
   ordered set, each through its own typed FK.
2. **Given** the same item added twice, **then** it is **refused with a specific error** — never
   silently deduplicated, and never accepted as a second row.
3. **Given** an add with no explicit position, **then** it appends, and the resulting positions are
   contiguous from zero.
4. **Given** a remove from the middle, **then** the remaining positions are re-contiguous — a gap is
   not merely untidy, it leaks that something was removed to a public reader (see T52.6).
5. 🔒 **Given** a member belonging to another organisation, **then** the add is refused, and the
   refusal does not disclose whether it exists.
6. **Given** an add referencing a non-existent id, **then** a specific 404-shaped refusal, not a
   foreign-key error surfaced raw.
7. **Given** a collection of a thousand members, **then** an add is a single insert and does not
   rewrite the set.

**Definition of Done:**

- [ ] All ACs verified; AC 2 and AC 5 by integration tests.
- [ ] AC 4 asserted by reading positions back, not by reading the count.
- [ ] No AI trace.

**Test notes:** Integration throughout — every one of these rules is a database invariant. The fixture
worth building once holds an entry, a term and a user in one collection, since AC 1 is what the model
exists for and every later AC is a way it goes wrong. AC 4's re-contiguity is asserted by reading
positions back, not by counting rows.

**Risks / edge cases:** silently deduplicating a repeat add is the friendly-looking behaviour and it hides an
editor's mistake instead of reporting it. The organisation check is the other one: checking the
collection and not the member lets organisation A pin organisation B's entry into its own rail.

---

### T52.5 — Reorder: one request, atomic, and no duplicate position is even representable `effort:L` · deps: T52.4

**Goal / why:** the operation the editor performs most, and the one whose obvious implementation —
N position updates — is a failing design. This is also where D52.2's two-pass offset is proven or
disproven.

**Personas:** 🏗️ architect · 🗄️ data · 🧪 test · ⚡ performance

**Current state:** `entry-layout.repository.ts:189` `reorderRows` — transaction, `claimVersion`,
`assertSameSet`. No ordered set in this repository has a unique position constraint.

**Target state:** one endpoint taking the whole arrangement, applied in one transaction by the
two-pass offset, under an optimistic version claim.

**Affected files (likely):** `src/repositories/content/collection.repository.ts`,
`src/repositories/content/entry-layout.repository.ts` (the `reorderRows` precedent at line 189),
`src/services/content/collection-admin.service.ts`, `src/routes/admin/collections.routes.ts`

**Sub-tasks:**

- [ ] The whole-arrangement endpoint — one request carrying the full order, never N updates.
- [ ] `assertSameSet` against the stored membership, on `entry-layout.repository.ts:267`'s precedent.
- [ ] The optimistic version claim, following `claimVersion` at line 170.
- [ ] The two-pass offset, its offset derived from `MAX(position)+1` **inside** the transaction.
- [ ] The doc comment carrying D52.2 and the Prisma issue number.

**Acceptance Criteria:**

1. **Given** a collection of twenty items, **when** an arbitrary permutation is submitted, **then**
   **one** request achieves it. A test asserts the request count, not merely the outcome — the
   failing design produces the right order too.
2. **Given** the reorder, **then** it is one transaction: an error partway leaves the original order
   entirely intact.
3. **Given** an arrangement that omits a member, **then** it is **refused** — a reorder is total
   (D52.4), and silently dropping the omitted item is the failure this prevents.
4. **Given** an arrangement naming a member twice, or a member of another collection, **then** refused.
5. **Given** two editors reordering concurrently with the same read version, **then** one succeeds
   and the other gets a conflict; the stored order is one of the two submitted, never a blend.
   **Genuinely concurrent** — two overlapping transactions, not two sequential calls.
6. **Given** the unique `(collectionId, position)` constraint, **then** the two-pass offset completes
   without violating it, **and** a test proves the constraint is real by attempting a naive
   single-pass swap through raw SQL and watching it fail. **Both halves are required:** the first
   proves the implementation works, the second proves it had to.
7. **Given** a collection of a thousand members, **then** a full reorder is two bulk statements, and
   a test asserts the statement count does not scale with the member count.
8. **Given** the final state after any accepted reorder, **then** positions are contiguous from zero
   with no gaps and no duplicates.

**Definition of Done:**

- [ ] All ACs verified; AC 5 by a genuinely concurrent integration test; AC 6 by both halves.
- [ ] Sabotage: replace the two-pass with a single pass and watch AC 6 fail; remove `assertSameSet`
      and watch AC 3 fail.
- [ ] The doc comment records D52.2 — **why deferral was declined**, naming the Prisma issue, so the
      next reader does not "improve" it into a deferrable constraint that silently does nothing.
- [ ] No AI trace.

**Test notes:** Integration, and one of them genuinely concurrent: two reorders of the same collection
racing, with exactly one expected to win on the version claim. The two-pass is proven by a test that
reverses an entire collection — the arrangement where every position collides with a live one, which
a single pass cannot survive.

**Risks / edge cases:** the offset must exceed any live position. Deriving it from `MAX(position)+1` inside the
same transaction is correct; a hard-coded constant is a bug waiting for a large collection.

---

### T52.6 — 🔒 The public read: omit what the caller may not see, and do not describe it either `effort:L` · deps: T52.4

**Goal / why:** #553 AC 7 is the milestone's hardest requirement and it is easy to half-satisfy. The
obvious implementation filters the members and leaves the _shape_ of the answer describing them —
the total, the page count, a gap in the positions. Each of those answers "how many things are here
that you cannot see", which is the question the filter existed to refuse.

**Personas:** 🔒 security · 🔌 API · 🧪 test

**Current state:** nothing; the collection read is new. The published/unpublished distinction on
entries, the organisation narrowing and the term/user visibility rules all already exist and are
what this read must compose.

**Target state:** a public read that returns only visible members, in their relative order, whose
metadata is computed **over the visible set only**.

**Affected files (likely):** `src/services/content/collection-read.service.ts`,
`src/routes/public/collections.routes.ts`, `src/services/content/content-gate.ts`,
`src/repositories/content/collection.repository.ts`

**Sub-tasks:**

- [ ] The visibility filter, composed from the existing entry/term/user rules rather than restated.
- [ ] **Filter before the page cut**, and a test that proves the order (AC 8).
- [ ] Metadata — total, page count — computed over the visible set only.
- [ ] Relative order preserved with no gaps, so a removed-from-view item leaves no trace.
- [ ] The doc comment listing what the projection deliberately omits.

**Acceptance Criteria:**

1. **Given** a collection containing a published entry, an unpublished entry and a published entry
   in that order, **when** an anonymous caller reads it, **then** exactly the two published entries
   are returned, **in that relative order**.
2. 🔒 **Given** the same read, **then** the reported total is **2, not 3**. The count is over the
   visible set — a total that includes hidden members is a leak with a number on it.
3. 🔒 **Given** the same read, **then** the returned items carry **no gap** where the hidden member
   was: positions as rendered are contiguous. Whether `position` is exposed at all is an explicit
   decision stated in the doc comment; if it is, it is the visible ordinal and not the stored one.
4. 🔒 **Given** a collection whose members are **all** invisible to the caller, **then** it reads as
   an **empty collection**, indistinguishable from one that is genuinely empty — not a 403, and not
   an empty page with a non-zero total.
5. **Given** an empty collection, **then** it reads as an empty ordered set, **not a 404** (#553 AC 10).
6. 🔒 **Given** a member that is a `User`, **then** the public projection carries only what a public
   profile already exposes, and `personal-data.ts`'s classification for `CollectionItem` is what
   decides that — not a hand-picked field list at the mapper.
7. 🔒 **Given** an organisation-scoped caller, **then** members never cross organisations, and the
   leakage matrix covers both models.
8. **Given** a collection of a thousand members with half of them hidden, **then** pagination is
   through the baseline contract with a tiebreaker, and **page 2 does not repeat or skip** a visible
   member because the filter ran after the page was cut. This is the defect that filtering-after-
   paginating always produces, and it has its own test.
9. **Given** an admin read of the same collection, **then** hidden members **are** returned and
   marked as such — the editor has to see what they curated.

**Definition of Done:**

- [ ] All ACs verified by integration tests; ACs 2, 3, 4 and 8 each with their own test, because each
      is a different way to answer the same forbidden question.
- [ ] Sabotage: filter after pagination and watch AC 8 fail; report the stored total and watch AC 2
      fail. A green suite that survives both sabotages is not testing this.
- [ ] The doc comment states what the public projection deliberately does not include, and why.
- [ ] No AI trace.

**Test notes:** Integration only — the whole task is about what a specific caller sees, which a unit test
cannot pose. The fixture needs a collection whose hidden members are **interleaved**, not trailing: a
hidden tail passes a filter-after-pagination implementation and is the fixture that lets AC 8 ship
broken.

**Risks / edge cases:** AC 8 is the one that will be got wrong first, because filtering after the page cut is what
an ORM makes easy.

---

### T52.7 — Locale: the stored anchor, the rendered sister, and the delete that must not orphan `effort:M` · deps: T52.4 (and T52.6 for the public path)

**Goal / why:** D52.1 made a collection editorial and its rendering locale-aware. This task makes
that true and pays the decision's one cost — re-anchoring on delete — deliberately rather than
discovering it as a bug in a locale nobody tested.

**Personas:** 🌐 i18n · 🗄️ data · 🧪 test

**Current state:** `findSisterInLocale(translationGroupId, locale)` at `entry.repository.ts:166`,
used by the translation jobs, the i18n alerts and the sitemap. `EntryReference` sets the FK precedent.

**Target state:** the item stores one locale's entry as its anchor, the public read renders the sister for
the requested locale through `findSisterInLocale`, and deleting the anchor re-anchors the item onto a
surviving sister instead of removing it.

**Affected files (likely):** `src/repositories/content/entry.repository.ts` (`findSisterInLocale`, line 166),
`src/repositories/content/collection.repository.ts`,
`src/services/content/collection-read.service.ts`

**Sub-tasks:**

- [ ] Render-time sister resolution for the requested locale.
- [ ] The re-anchor on delete — the one cost D52.1 accepted, paid deliberately.
- [ ] Batched resolution so a collection of N items is not N queries (AC 6).
- [ ] The fallback when no sister exists in the requested locale, declared rather than defaulted.

**Acceptance Criteria:**

1. **Given** a collection holding a Persian entry, **when** it is read with `locale=en`, **then** the
   English sister is returned if one exists.
2. **Given** no sister in the requested locale, **then** the declared fallback applies, and what that
   fallback is (default locale · the anchor · omit the item) is an **explicit decision** written in
   the doc comment. Silently omitting is acceptable; silently omitting **undeclared** is not.
3. **Given** a product — an `Entry` of a `COLLECTION`-kind content type — **then** it behaves exactly
   as any other entry. **A test asserts a product and an article coexist in one collection**, because
   F2 is the kind of finding a future reader will doubt.
4. 🔴 **Given** the anchor entry is deleted **while sisters survive**, **then** the collection row is
   **re-anchored to a surviving sister**, not cascaded away. This is D52.1's stated cost and the test
   is the proof it was paid.
5. **Given** the anchor is deleted and **no** sister survives, **then** the row cascades away, per
   T52.2 AC 5.
6. **Given** sister resolution across a collection of a hundred entries, **then** it is **one query**,
   not one per member. Asserted by query count.
7. **Given** the same collection read in two locales, **then** the **order is identical** — resolution
   changes which row renders, never where it sits.

**Definition of Done:**

- [ ] All ACs verified; AC 4 by an integration test that deletes the anchor and reads the collection.
- [ ] AC 6 asserted by counting queries, not by reading the code.
- [ ] The doc comment restates D52.1 including the alternative rejected (`translationGroupId` with no FK)
      and why — the `ProductUnit` comment argues the opposite for its own case, and a reader meeting
      both needs to know they were decided separately and deliberately.
- [ ] No AI trace.

**Test notes:** Integration with a three-locale fixture, because two locales let a wrong implementation
look right by symmetry. The delete test is the one that matters: delete the anchor, read the
collection in each locale, and assert the item is still there — the failure it guards against is
invisible until an editor removes a draft.

**Risks / edge cases:** AC 4 is easy to skip because nothing fails without it — until an editor deletes one
locale's draft and the item vanishes from every storefront.

---

### T52.8 — Entry templates: never published, never public, and never by remembering `effort:L` · deps: none

**Goal / why:** duplication already exists (M45). What it lacks is intent. A template is the same
mechanism with the trap removed: because it can never be published, nothing it carries is real, so
nothing an editor forgets to change can ship.

**Personas:** 🔒 security · 🎛️ admin · 🔌 API · 📝 documentation

**Current state:** `content/duplicate/model-copy.ts` + `layout/copy-behaviour.ts` handle copying, with
D45.2's rule that each milestone declares for the models it owns. `Entry` has `status DRAFT |
PUBLISHED | ARCHIVED` and no template concept.

**Target state:** an `isTemplate` flag, excluded from every public read by a single choke point,
unpublishable by construction.

**Affected files (likely):** `prisma/schema.prisma` (`Entry.isTemplate`),
`prisma/migrations/<ts>_m52_entry_templates/`, `src/services/content/content-gate.ts`,
`src/services/content/duplicate/model-copy.ts`, `src/repositories/content/entry.repository.ts`

**Sub-tasks:**

- [ ] The additive `isTemplate` flag and its migration.
- [ ] **One** choke point that excludes templates from every public read (AC 2).
- [ ] The publish path refusing a template by construction, not by a check somebody can forget.
- [ ] Instantiate-from-template, reusing `model-copy.ts` rather than a second copier.

**Acceptance Criteria:**

1. 🔴 **Given** an entry marked as a template, **then** it is absent from **every** public surface:
   the public listing, search, the sitemap, feeds, and the by-url-key read. **One assertion per
   surface** — a single test asserting the flag is set proves nothing about the surfaces.
2. 🔴 **Given** a public read added later, **then** a **structural test fails** if it does not pass
   through the exclusion. A hand-maintained list of surfaces cannot report the surface nobody added
   to it — the argument is the same one that produced the single gate definition.
3. **Given** a template, **when** publishing is attempted, **then** it is refused with a specific
   error. Refused **by construction** at the service that changes status — not by a panel that
   declines to show the button.
4. **Given** an editor duplicates from a template, **then** a normal **draft** entry is produced
   carrying the template's structure, blocks, spec values and field defaults.
5. **Given** that duplicate, **then** `isTemplate` is **false**: the flag does not propagate.
6. **Given** an existing entry, **when** it is converted to a template, **then** the conversion is
   **refused if it is currently published**, with a specific error — never a silent unpublish.
7. **Given** the admin entry list, **then** it can filter to templates and exclude them, and the
   **default** behaviour is an explicit choice stated in the doc comment.
8. **Given** M46's `LayoutTemplate`, **then** the doc comment disambiguates: a layout template
   captures a page's **composition**, an entry template captures an entry's **content**. They are
   different things with confusingly similar names and will be confused otherwise.
9. **Given** a template referencing media or terms, **then** duplication follows the existing
   `model-copy.ts` / `copy-behaviour.ts` rules and does not invent a second copy semantics.
10. **Given** a template, **then** whether it may be referenced by a `Collection` (T52.4) is an
    explicit decision. The default should be **no** — a template in a public rail is AC 1 defeated
    through a side door.

**Definition of Done:**

- [ ] All ACs verified; AC 1 by one test per public surface, enumerated in the merge request.
- [ ] AC 2 by a structural test, and sabotage-verified by adding a public read that skips the filter.
- [ ] Migration additive; `model-copy.ts` consulted rather than duplicated.
- [ ] No AI trace.

**Test notes:** One test per public surface for AC 1, enumerated in the merge request so the list is
reviewable rather than asserted to be complete. AC 2's structural test is the durable one: add a
public read that bypasses the choke point and watch it fail, which is the sabotage the DoD names.

**Risks / edge cases:** AC 2 is the one that makes this durable and the one most likely to be dropped as
over-engineering. It is the difference between a feature that works today and one that still works
after the next milestone adds a feed.

---

### T52.9 — Copy a row between pages `effort:M` · deps: none (M46 only)

**Goal / why:** narrower than a template and what editors actually ask for once templates exist.

**Personas:** 🎛️ admin · 🔒 security · 🔌 API

**Current state:** `EntryRow` / `EntryBlock` with M46's nesting cap and `layout/copy-behaviour.ts`
declaring one-time-copy semantics (T46.2a).

**Target state:** a row copied from one page to another through the existing copy machinery, with the
target page's constraints applied at the destination rather than assumed to match.

**Affected files (likely):** `src/services/content/duplicate/model-copy.ts`,
`src/services/layout/copy-behaviour.ts`,
`src/repositories/content/entry-layout.repository.ts`,
`src/routes/admin/entry-layout.routes.ts`

**Sub-tasks:**

- [ ] The copy endpoint, naming source row and destination page.
- [ ] Per-model copy behaviour consulted from `copy-behaviour.ts`, per D45.2's rule.
- [ ] Destination validation: the target page's allowed block types and its own version claim.
- [ ] Position at the destination derived, never carried over from the source.

**Acceptance Criteria:**

1. **Given** a source and a target page, **when** a row is copied, **then** the target gains an
   independent copy of the row and its blocks at the requested position, and the source is unchanged.
2. 🔴 **Given** the copy, **then** it is a **deep copy with no live link**. Verified by editing the
   copy and asserting the source is byte-identical — not by inspecting ids. This is M46's deliberate
   one-time-copy semantics, and this task must not quietly introduce the shared-instance behaviour
   **#474 exists to consider separately**.
3. **Given** a row containing a block type the target's context does not permit, **then** the copy is
   refused **naming the offending block**, rather than copying a block that cannot render.
4. **Given** a row referencing media or an entry, **then** the reference is copied per
   `copy-behaviour.ts` and the copy neither orphans nor duplicates the referenced asset.
5. 🔒 **Given** an editor who may read the source but not write the target — **and the reverse** —
   **then** the copy is refused, and the refusal does not reveal whether the source exists.
6. **Given** a target position, **then** the surrounding rows' order is correct afterwards, and
   copying into an **empty** page works.
7. **Given** M37's change history, **then** the target's history records the copy **with the source
   it came from** — which is what makes "where did this row come from" answerable six months later.
8. **Given** two concurrent copies into the same target, **then** both land and the resulting order
   is valid.
9. **Given** a row nested inside a container block, **then** the copy respects M46's depth cap and is
   refused if it would exceed it.

**Definition of Done:**

- [ ] All ACs verified; AC 5 by integration tests **from both directions**, because one direction
      passing is the classic half-authorised endpoint.
- [ ] AC 2 by a test that edits the copy and asserts the source is unchanged.
- [ ] No AI trace.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-52.1: A layout block that renders a collection.** The obvious consumer, and deliberately not
  in this milestone — collections should prove themselves as data before a composition depends on
  them. · M46 follow-up · effort:M
- **IDEA-52.2: Collection membership by rule as well as by hand.** "This rail is these six things,
  then whatever is newest in this term." The hybrid is what editors ask for second. · effort:L
- **IDEA-52.3: A collection as a member of a collection.** Rejected for now on M46's reasoning: a cap
  of one level makes the depth guard arithmetic, and unbounded nesting makes it the hardest part of
  the milestone. Worth revisiting only with a real requirement. · effort:L
- **IDEA-52.4: Scheduled collections** — a rail that becomes live on a date. Beside M55's sale
  periods, and the same shape. · effort:M
- **IDEA-52.5: A separate key for the Contabo bucket.** Not this milestone's, but noted in passing:
  M60's brief records that the key pair is shared with the client's bucket and that a guard is the
  weaker half of the fix.

---

## Risks & open questions

**Q52.1 — ✅ ANSWERED by the owner, 2026-09-05: D52.1 as recommended.** Store the anchor entry with a
real FK and resolve the sister at read time, so **one collection serves every locale**. The
alternative — one collection per locale — was rejected because it drifts the moment an editor updates
one and not the other. **T52.7 AC 4 is therefore in scope**: deleting the anchor while sisters
survive must re-anchor rather than cascade. That task exists only under this answer, and it is the
one cost the decision carries.

**Q52.2 — ✅ ANSWERED by the owner, 2026-09-05: no fourth column. Variants are deliberately out.**

No acceptance criterion asks for one, and **a column with nothing behind it is #691 in its data
shape.** Curated rails show products — a card, an image, a price — and the case that genuinely wants
units, "back in stock", is an inventory QUERY rather than a hand-curated list; M52 is about what an
operator arranges by hand.

**The cost of waiting is close to zero because the change is additive**: a fourth nullable column
invalidates no existing row and needs no data migration, only one more branch in the exactly-one
check. The cost of adding it early is not zero — each of the three references is carried through five
registries, the exactly-one tests and three cascade-delete scenarios, and a fourth enlarges all of
them for a capability nobody asked for.

**And a second question would have to be answered first anyway**: how a rail holding both products and
variants renders. Deciding the column before that question exists is deciding about a shape not yet
visible.

**The exclusion goes in the doc comment** (T52.2 AC 12a), beside the reason for the typed columns, so
three references do not read as an omission to whoever arrives next.

**R52.1 — The two-pass offset is right for this stack and wrong-looking to a reader who knows
PostgreSQL.** Anybody who has met this problem before will reach for `DEFERRABLE INITIALLY DEFERRED`,
and in a different stack they would be right. The doc comment must carry the Prisma issue number, or
the "improvement" will be made and the constraint will silently stop being enforced.

**R52.2 — T52.6 AC 4 and T52.3 AC 7 pull in opposite directions.** One says an all-hidden collection
must look empty rather than forbidden; the other says a foreign organisation's collection must look
absent rather than forbidden. Both are right, and the implementation must not collapse them into one
rule — the first is about _members_, the second about the _collection_.

**R52.3 — #458 AC 1 and T52.4 meet at T52.8 AC 10.** A template excluded from every public surface,
placed in a public collection, is excluded again only if the collection read applies the same filter.
Two features that are individually correct compose into a leak unless one of them says so.

**Test notes:** Integration, copying between two pages with **different** allowed block types — the case
that decides whether the destination's rules are applied or the source's are trusted. A second test
copies into a page being concurrently reordered, to prove the destination's version claim holds.

**Risks / edge cases:** carrying the source row's position to the destination is the natural implementation and
collides with whatever already sits there. The other is copying a row whose block type the target page
does not accept, which passes silently and surfaces as an unrenderable page.
