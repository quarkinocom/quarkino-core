# M52 — Curated Collections & Editorial Ordering

**Branch:** `feat/m52-curated-collections` · **Breakdown:** [`docs/milestones/M52-curated-collections.md`](../milestones/M52-curated-collections.md)
**Lane 3 of round 8.** Worktree resources: `qc_wt3` / `qc_wt3_test`, Redis `:6393`, `TEST_WORKERS=3`.

An editor gets two verbs this system did not give them — **ARRANGE** and **REUSE**. A `Collection` is
a named, ordered set holding entries (products included), terms and users at once; an entry can be a
**template** that can never be published; a composition row can be copied between pages.

---

## Progress

| task                                                 | issue | state   |
| ---------------------------------------------------- | ----- | ------- |
| T52.1 — #431 verified and declared                   | #431  | ✅ done |
| T52.2 — `Collection` + `CollectionItem` + registries | #713  | ✅ done |
| T52.3 — admin CRUD + capability                      | #714  | ✅ done |
| T52.4 — membership                                   | #715  | ✅ done |
| T52.5 — reorder                                      | #716  | ✅ done |
| T52.6 — public read                                  | #717  | ✅ done |
| T52.7 — locale                                       | #718  | ✅ done |
| T52.8 — entry templates                              | #458  | ✅ done |
| T52.9 — copy a row between pages                     | #482  | ✅ done |

`#553` is the milestone's **umbrella** and is deliberately **not** a `Closes` reference on any commit
(owner's comment on the issue: an umbrella closed by a tail-dropped list is the one whose absence
nobody notices). It needs closing by hand at merge.

---

## Registries, pinned counts, shared files

| what                                                    | change                                                                                                                                                                                 |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **pinned counts / pinned lists**                        | T52.6 changed **three**, all in the bundle-id bookkeeping — listed under "The bundle-id bookkeeping" below. No registry that fails by NAMING a model changed a count.                  |
| `prisma/schema.prisma`                                  | T52.1: `Term.parent` doc comment (no SQL). T52.2: `Collection` + `CollectionItem` appended in one M52 block, plus four back-relation lines on `Organization`, `Entry`, `Term`, `User`. |
| `prisma/migrations/20260905210000_m52_collections/`     | new; two `CREATE TABLE`s, additive, referencing only tables already on `main`. Renamed from the generated `20260905153913_…` so it sorts AFTER the migrations already on main.         |
| `src/services/authz/scoped-tables.ts`                   | `Collection: scoped()`, `CollectionItem: scoped("Collection")`                                                                                                                         |
| `src/services/privacy/personal-data.ts`                 | `Collection: holds "none"`, `CollectionItem: holds "personal"` (it may hold a `userId`)                                                                                                |
| `src/services/retention/policy.ts`                      | both `retained()`, with reasons                                                                                                                                                        |
| `src/services/content/duplicate/model-copy.ts`          | `CollectionItem: copy "skip"`                                                                                                                                                          |
| `src/services/history/registry.ts`                      | **untouched, deliberately** — see T52.2 below                                                                                                                                          |
| `test/integration/organization-leakage-matrix.test.ts`  | `Collection` factory. `CollectionItem` deliberately none — see T52.2 AC 10                                                                                                             |
| `src/services/membership/content-gate.ts`               | T52.6: `content.collection` appended to `GATED_READ_PATHS` — a third read path built from its own query                                                                                |
| `test/endpoint/_meta/list-filter-contract.test.ts`      | T52.6: two `NO_FILTERS` entries (the admin member list and the public read), each with its reason                                                                                      |
| `prisma/migrations/20260905220000_m52_entry_templates/` | T52.8: `Entry.isTemplate` + the `entries_template_never_published` CHECK + a partial index. Additive; references only `entries`                                                        |
| `src/services/authz/visibility.ts`                      | T52.8: `whereFor` excludes templates for a PUBLIC viewer only                                                                                                                          |
| `test/unit/authz-visibility.test.ts`                    | T52.8: the public-viewer assertion updated, and a new one proving an ADMIN viewer is NOT narrowed                                                                                      |
| `test/unit/list-date-calendar.test.ts`                  | **pinned list** `EXPECTED_UNWIRED` += `Collection` — see below                                                                                                                         |
| `src/plugins/swagger.plugin.ts`                         | T52.6: the public `collections` tag                                                                                                                                                    |
| `src/routes/index.ts`                                   | T52.6: one import + one registration at `/collections`                                                                                                                                 |
| `scripts/endpoint-inventory/bundles.ts`                 | T52.6: `BundleDef.personas` — the override `personaEmoji`'s own doc comment has always described and the file never had. See "The override that was documented and absent" below.      |

## Issues filed from this lane

| issue                                                                         | why                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#730](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/730) | Taxonomy tree reads are unbounded — #431 AC 7, the one criterion T52.1 found unmet. Filed rather than left inside a closed #431.                                                                                                                           |
| [#741](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/741) | `content-gate-coverage.test.ts` accepts `resolveEntitlements(` as proof a read path applies the gate — so a path that RESOLVES entitlements and never applies them stays green. Found by sabotage while adding `content.collection` to `GATED_READ_PATHS`. |

---

## T52.1 — #431: verify what is already built, and declare what is not

**Commit:** _(this commit)_ · **Issue:** #431

#431 was raised against a taxonomy it describes as flat. It has not been flat for some time, so the
task was verification, not construction. Eight of its nine acceptance criteria are satisfied; the
ninth is not, and has been filed as #730 rather than closed inside #431.

### Evidence table — #431's nine ACs

An AC recorded as "already true" without a named test is not accepted (T52.1 AC 1), so every row
names one.

| #   | #431 asks for                                                                     | state                                     | evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | --------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | parent stored; ancestor path derivable in **one** query, not N                    | ✅ already built                          | `test/integration/taxonomy-repo.test.ts` — _"builds a 3-level tree with correct materialized path + depth"_ and _"resolves descendants (path LIKE) and ancestors (from path)"_. `Term.path`/`Term.depth` are materialized and derived from the parent, never client-set.                                                                                                                                                                                                         |
| 2   | a **cycle** refused at any length, with its own test at depth ≥ 3                 | ⚠️ built, **under-tested** → covered here | **New:** `test/integration/term-tree.test.ts` — five tests: depth 1, depth 2, depth 3, depth 3 **from a middle node**, and self-parent; plus one positive test so "refuses everything" cannot pass. **New:** `test/unit/term-validation.test.ts` — _"holds at every depth, and from a middle node as well as the root"_ and _"does not mistake an id PREFIX for an ancestor"_.                                                                                                   |
| 3   | a parent in a **different taxonomy** refused                                      | ✅ already built                          | `test/integration/admin-terms.test.ts` — _"creates a root + nested term with correct depth; rejects a foreign parent & over-depth"_; unit `term-validation.test.ts` — _"requires a same-taxonomy parent"_ (`assertSameTaxonomy`, `term-validation.ts:29`).                                                                                                                                                                                                                       |
| 4   | a declared, enforced **maximum depth**, exceeding it refused with the limit named | ✅ already built                          | `MAX_TERM_DEPTH = 5` (`term-validation.ts:7`); `assertDepth` throws `term.too_deep` with `{max}` interpolated — _"Terms may not nest deeper than 6 levels."_ Tests: unit _"bounds depth"_; integration `admin-terms.test.ts` (above) and `admin-term-reorder.test.ts` — _"rejects a reparent that forms a cycle or exceeds depth"_, which also covers the **subtree height** case (a graft whose deepest descendant would overflow).                                             |
| 5   | delete-with-children behaviour **declared** and tested                            | ⚠️ built, **undeclared** → declared here  | **New:** D52.6 written on `Term.parent` in `prisma/schema.prisma` — cascade is the choice, the two alternatives (refuse; reparent to grandparent) are named with why each was rejected. **New:** `term-tree.test.ts` — _"a delete takes the whole subtree and every EntryTerm row with it"_ (four levels, an `EntryTerm` at **every** level, a sibling branch that must survive, and the `Entry` itself asserted to survive) and _"deleting a leaf leaves its ancestors alone"_. |
| 6   | does a filtered read match **ancestors**? — an explicit decision                  | ✅ decided: **opt-in**, default off       | See below. Tests: `test/integration/content-terms-filter.test.ts` — _"a parent term alone matches nothing; includeSubtree pulls in its descendants"_; `test/integration/taxonomy-public.test.ts` — _"returns a term page: breadcrumb + children + published entries; subtree opt"_.                                                                                                                                                                                              |
| 7   | the tree read is **bounded**                                                      | 🔴 **NOT met**                            | Filed as **#730**. `listTerms()` (`taxonomy.repository.ts:125`) is an unbounded `findMany`; three callers return the whole set, one of them the public tree, which is then cached whole in Redis. A paginated tree is a contract decision with an owner, not a query change — see the issue for the shapes it could take.                                                                                                                                                        |
| 8   | existing flat taxonomies **unchanged**                                            | ✅ already built                          | **New named test** (the AC had none): `term-tree.test.ts` — _"a taxonomy that nests nothing is exactly what it was before the tree existed"_: every term of a non-hierarchical taxonomy is `parentId: null`, `path: "/"`, `depth: 0`, and the public read returns them as a flat list with empty `children`. Also `admin-terms.test.ts` — _"a flat taxonomy forbids a parent (400)"_.                                                                                            |
| 9   | ordering **per sibling set**, not global                                          | ✅ already built                          | `reorderTermsForAdmin` (`term-admin.service.ts:204`) refuses any id that is not a sibling under the named parent. Tests: `admin-term-reorder.test.ts` — _"reorders root siblings"_ and _"rejects a reorder list with a foreign-parent id (400, atomic)"_; `taxonomy-repo.test.ts` — _"reorders siblings transactionally, scoped to the taxonomy"_.                                                                                                                               |

### AC 6 — the subtree decision, and the surface that defaults it (T52.1 AC 5)

**`includeSubtree` is opt-in and defaults to `false` on both surfaces that take it.**

| surface                                                    | where the default is set                                                                                                                           |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /taxonomies/:key/terms/:slug` (the term page)         | `src/models/taxonomy/taxonomy.schemas.ts:205` — `{ type: "boolean", default: false }`; consumed at `taxonomy-read.service.ts:121`.                 |
| `GET /content` (the public content list's taxonomy filter) | `src/models/content/content-public.schemas.ts:138` — `default: false`; consumed at `content-read.service.ts:661` (`opts.includeSubtree ?? false`). |

#431 argues the other way — _"Show me everything in Watches almost certainly means the subtree"_ —
and it is right about intent. It is the **caller's** intent, though, and the caller is a storefront
that knows whether its rail is a category page or a tag chip. Defaulting off keeps the two
distinguishable: a client that wants the subtree says so, and a client that means the exact term
does not have to opt out of a behaviour it never asked for. The default is also load-bearing for the
cache — `includeSubtree` is part of the term-page cache key (`taxonomy-read.service.ts:107`), so a
flipped default would silently change what every existing cached page means.

### Sabotage — verified, not assumed (T52.1 AC 2, DoD)

Removed the cycle guard (`term-admin.service.ts:156`, the `isWithinSubtree` throw) and ran the
suite: **5 of 8 tests failed** — depth 1, depth 2, depth 3, depth 3 from a middle node, and
self-parent. Restored with `git checkout -- src/services/taxonomy/term-admin.service.ts`.

🔴 **The sabotage returned information worth keeping.** At depth 3 the request was still refused —
but by the **depth** guard, with a different message:

```
Expected: "Cannot move a term under its own descendant."
Received: "Terms may not nest deeper than 6 levels."
```

A test asserting only `statusCode === 400` would have **passed the sabotage** at depth 3 and proved
nothing. Building a chain long enough to be a deep cycle also builds one long enough to overflow the
depth cap, so the two guards overlap exactly where the interesting case is. That is why every cycle
test here asserts the message and not the status.

### Side-effect sweep

- 🔒 **Security** — nothing widened. The delete path is unchanged; the tests only assert what it
  already did. The cycle guard is unchanged.
- 🗄️ **Data** — schema change is a **comment only**: no column, no constraint, no migration.
  `prisma migrate diff` sees nothing.
- 🌐 **API** — no endpoint, request or response shape touched. No regeneration needed.
- 🌍 **i18n** — no new message. `term.move_into_descendant` and `term.too_deep` already exist in
  both catalogues.
- 🧪 **QA** — +14 assertions across two files, 9 new integration tests, 2 new unit tests.

---

## T52.2 — `Collection` and `CollectionItem`, and every registry that must know

**Commit:** _(this commit)_ · **Issue:** #713

Two models, one additive migration, and the milestone's hardest guarantees put where a second code
path cannot get around them. Six of the acceptance criteria are database constraints rather than
service rules, and every test for them writes **raw SQL** — a service-level test of "exactly one
member reference" passes against no constraint at all.

### The shape, and the two decisions inside it

**Exactly one member (`collection_items_exactly_one_member`).** Three nullable typed FKs with
`onDelete: Cascade` and a raw-SQL `CHECK`, following `entry_rows_depth_matches_parent`'s shape
including writing the reason in the migration beside the constraint. The polymorphic
`(model_name, model_id)` pair the Quark precedent uses is the flexible answer and carries no foreign
key — which is exactly what #553 AC 3 forbids.

**Duplicate members are refused by the database, not deduplicated by the service** (#553 AC 9). Three
plain unique indexes — `(collection_id, entry_id)`, `…term_id`, `…user_id`. This works because
Postgres treats NULLs as **distinct** in a unique index: many rows may carry a null `entry_id`, and
no two may carry the same non-null one. No partial index, no raw SQL, and Prisma knows about all
three. The test asserts the NULLs-are-distinct half explicitly rather than relying on it.

**Positions are unique per collection** — ordinary and immediate, per D52.2. The doc comment carries
why deferral was declined and the Prisma issue numbers; the two-pass offset that pays for it is
T52.5.

**No `product_unit_id`** (Q52.2, owner). Recorded in the `CollectionItem` doc comment **and** in the
migration, so three references do not read as an omission — with the note that adding a fourth is
one column plus one branch and invalidates no existing row.

### Registries — all five answered

| registry              | `Collection`                                                                      | `CollectionItem`                                                                                                                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scoped-tables.ts`    | `scoped()` — its own `organization_id`                                            | `scoped("Collection")` — **no column of its own**, on the `cart_lines` reasoning written at the top of that file: a second source of truth that can disagree with its parent.                                                  |
| `personal-data.ts`    | `holds: "none"` — a key, a title, an editorial note                               | `holds: "personal"`, `link: userId`, `export: "full"`, `erase: "delete"`, `personalColumns: ["userId"]`. "Not listed" is never a silent no in that file, and two of the three member columns name nobody while the third does. |
| `retention/policy.ts` | `retained()` — an editorial arrangement is deleted by an editor, never by a clock | `retained("goes with its collection.")`                                                                                                                                                                                        |
| `model-copy.ts`       | n/a (does not point at `entries`)                                                 | `copy: "skip"` — a duplicate that inherited its placements would appear on the homepage the moment it was made, in the slot an editor chose for something else.                                                                |
| `history/registry.ts` | **deliberately not tracked**                                                      | **deliberately not tracked**                                                                                                                                                                                                   |

**On `history/registry.ts` (T52.2 AC 9).** That registry is **opt-in by design** — six models, and
its own doc comment says nothing else is tracked "until somebody asks for it by name". It has no
"not tracked" list to write into, and its test only refuses entries naming a model the schema lacks
or a tracked model that has not answered the meta-questions; adding an entry would give collections
a change history nobody asked for, which is the thing that file exists to prevent. The deliberate
"no history, and why" is therefore recorded **here** and in the model doc comment, which are the two
places a reader will actually look. It is worth revisiting if an editor ever needs "who reordered
the homepage rail" — the cost is one entry in that file, and the file's own argument is that adding
a model later is cheap while removing one after it has grown is a migration.

### 🔴 T52.2 AC 10 — a `CollectionItem` row factory is not merely unnecessary, it is REFUSED

AC 10 asks for a row factory in `organization-leakage-matrix.test.ts` for **both** models. That is
satisfiable for `Collection` and **not** for `CollectionItem`, and this is measured rather than
argued:

```
AssertionError: no longer scoped:
  CollectionItem: expected [ 'CollectionItem' ] to deeply equal []
```

The matrix builds its corpus from `scopingColumns()`, which yields only models carrying their own
`organization_id`, and it asserts in **both** directions — a scoped model with no factory fails, and
a **factory for an unscoped model fails too**, because the matrix would otherwise assert a narrowing
the model does not have. So the two halves of the AC pull against each other: `CollectionItem` gets
a factory only if it gets its own `organization_id`, which is the second-source-of-truth
anti-pattern `scoped-tables.ts`'s own doc comment forbids by name.

**What was built instead:** `CollectionItem: scoped("Collection")`, covered by
`test/endpoint/_meta/organization-scope-parent-reads.test.ts` — the guard written for exactly this
case (#688), after both `scopingColumns()`-derived guards were found to be green having measured
nothing about parent-scoped models. It needs no hand-registration: it derives its corpus from
`TABLE_SCOPE` and scans the source, so `CollectionItem` entered it the moment it was declared. It
passes (20 files, 142 tests).

**Reported rather than decided quietly:** AC 10's letter is not met, its intent is. The comment
beside the missing factory says so, with the reason, so the next reader does not add one and spend a
CI cycle discovering the staleness assertion.

### Sabotage — three constraints, three separate breaks

The template database is rebuilt from the migrations on every run, so each constraint was dropped on
it, the suite run, and the constraint restored. Afterwards the **template was dropped entirely** and
rebuilt from the migrations, so what the passing suite proves is what the migration says — not what
I restored by hand.

| break                                                    | what failed                                       | what did NOT fail                                                       |
| -------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------- |
| `DROP CONSTRAINT collection_items_exactly_one_member`    | AC 1 (two references) **and** AC 2 (no reference) | the position and duplicate-member tests — the right two, not everything |
| `DROP INDEX collection_items_collection_id_position_key` | AC 3 (duplicate position)                         | everything else                                                         |
| `DROP INDEX collection_items_collection_id_entry_id_key` | #553 AC 9 (same member twice)                     | everything else                                                         |

Each break failed **only** its own tests, which is the half of a sabotage that is usually skipped: a
break that fails everything proves the fixture, not the guard.

### Side-effect sweep

- 🔒 **Security** — `CollectionItem` inherits its organisation from its collection and is covered by
  the parent-scope guard. The member it POINTS at may still be another tenant's row; the database
  cannot answer that, and T52.4 AC 5 is where it is refused. Stated here so it is not mistaken for
  covered.
- 🗄️ **Data** — additive: two `CREATE TABLE`s, no column added to an existing table, no existing row
  read or rewritten. The generated SQL was read before committing. Migration renamed to sort after
  everything on `main`; it references only `organizations`, `entries`, `terms`, `users`, all of which
  predate this round, so the ordering is safe either way (round-8 brief).
- 🌐 **API** — no endpoint yet; nothing to regenerate. T52.3 adds the routes.
- 🌍 **i18n** — no user-facing string yet.
- 🎨 **Admin** — `key` unique per organisation, so two tenants may both hold `homepage-rail`.
- 🧪 **QA** — +9 integration tests (raw SQL), +1 leakage-matrix case. Model gates 145/145,
  endpoint `_meta` 142/142.

---

## T52.3 — Collection administration, and the capability that gates it

**Commit:** _(this commit)_ · **Issue:** #714 · **Bundle:** T30.180 (lane `L8`)

Five endpoints — list, create, read, rename, delete — behind a new `collections` resource reached by
`content:manage`.

### Two things the fail-closed guards changed, and both were right

Neither was in the plan; both came from running the `_meta` layer before committing rather than
discovering them in a twelve-minute CI run.

**1. 🔴 The collection carries an `itemCount`, not an `items` array.** The pagination guard
(`list-pagination-contract.test.ts`) refused `collectionSchema` for returning an unbounded array. It
is right, and it is the same defect I had just filed as **#730** against the taxonomy tree, one file
away. #553 AC 11 says a collection of a thousand members reads through the baseline contract, so the
members are their own paginated read (`GET /admin/collections/:id/items`, T52.4) and the collection
object carries the count. The repository loads `_count` rather than the rows — counting them by
loading them would have been the same unbounded read wearing a different name.

**2. `collectionKeyTaken` goes through `whereForOrg`.** The organisation-scope guard refused a direct
`{ key, organizationId }` predicate. Routing it through the helper is not ceremony here: it is
`whereForOrg("own_org", …)` **unconditionally**, never the caller's reach, because the unique index is
`(organization_id, key)` — an `all_orgs` operator asking with their own reach would drop the
predicate entirely and read a false collision off another tenant's rail.

### The two rules that pull in opposite directions (R52.2), kept apart

- **The collection**: another organisation's is **not found**. Asserted byte-identical to the answer
  a made-up id gets — same status _and_ same message — on the read, the rename and the delete, so
  existence cannot be probed by verb. Needs a real second organisation holding a real collection,
  which is the only fixture that can tell 404-because-absent from 404-because-hidden.
- **The members**: T52.6's problem, and deliberately not this one.

### Sabotage — three breaks, and one of them changed how I work

| break                                                                        | result                                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Removed `collections` from `content:manage`'s expansion (**the #691 shape**) | 11 of 12 tests failed. Every verb 403s for **everybody, super-admin included**. |
| Removed `whereForOrg` from `findCollectionById` and `listCollections`        | both 🔒 AC 7 tests failed                                                       |
| — restored, re-verified 12/12 green                                          |                                                                                 |

🔴 **The #691 sabotage is worth reading closely.** The test that failed _most usefully_ was the
NEGATIVE one — "refuses list, read, create, rename and delete" — and it failed only because it builds
its fixture through the API with a privileged owner first. **A negative test that seeded its row
straight into the database would have stayed green through this sabotage**, which is precisely the
shape #691 shipped behind. The positive half is what catches it, and building fixtures through the
API is a second, cheaper line of the same defence.

⚠️ **A correction to the standing sabotage recipe, learned the hard way here.** The rule is "restore
with `git checkout -- <file>`, never from a copy", and the DoD adds "after committing". Both halves
matter: I ran `git checkout --` on `legacy-aliases.ts`, which was modified and **not yet committed**,
so it reverted my real change along with the sabotage — and the next run failed for a reason that
looked like a broken restore of a different file. `git checkout --` restores to **HEAD**, so on
uncommitted work it is not an undo of the sabotage, it is an undo of the task. Sabotage a file that
is either untouched or already committed; on a file you are mid-edit on, reverse the edit by hand
and re-run to prove it. (`collection.repository.ts` was untracked, so `git checkout` could not
restore it at all — the same lesson from the other direction.)

### Side-effect sweep

- 🔒 **Security** — new resource declared **and reached**, with the positive half of every verb
  asserted by BUILDING a holder. Cross-organisation reads narrowed through the shared helper; the
  list's `total` is over the same `where` as the page, so it cannot describe rows the page could not
  return (#531).
- 🗄️ **Data** — no schema change; `AuditTargetType`/`AuditAction` are plain string columns.
- 🌐 **API** — five endpoints; inventory, bundles and the collection doc regenerated by their
  generators. Own swagger tag `admin-collections`, because the bundle map matches on the tag and
  reusing `admin-content` would have made every endpoint claimed by two bundles.
- 🌍 **i18n** — two keys, `en` and `fa`, in a **new domain file** so no lane shares one.
- 🎨 **Admin** — `key` is deliberately not editable: a surface addresses the collection by it, so
  changing it breaks the render silently. A PATCH carrying one is **400 by schema**, never ignored,
  and the test asserts the row is unchanged.
- 🧪 **QA** — +12 endpoint tests. `_meta` 154/154, `_conformance` green, authz vocabulary 18/18.

---

## T52.4 — Membership: add, remove, and refuse the ambiguous cases

**Commit:** _(this commit)_ · **Issue:** #715 · **Bundle:** T30.180

Three endpoints: a paginated member list, an append, and a remove that closes the gap it leaves.

### 🔴 The measurement that changed what this task claims

D52.2's two-pass offset exists because a bulk renumber can violate the unique index mid-statement.
I sabotaged the gap-close down to the obvious one-liner —
`UPDATE … SET position = position - 1 WHERE position > p` — expecting a failure, and **got a pass**.
A break that does not fail is information, so I measured the mechanism directly against this table
rather than reasoning about it:

| statement                                         | result                                                          |
| ------------------------------------------------- | --------------------------------------------------------------- |
| `SET position = position + 1` over the collection | 🔴 **fails** — `duplicate key value violates unique constraint` |
| a two-row swap in one `CASE` expression           | 🔴 **fails** — same violation                                   |
| `SET position = position - 1 WHERE position > p`  | ✅ **succeeds**                                                 |

The decrement succeeds and **not by luck**. `EXPLAIN` shows an
`Index Scan using collection_items_collection_id_position_key`: the very index that enforces the
constraint also supplies an ascending-position visit order, so every row moves into a slot its
predecessor has already vacated. Reversing the heap order (inserting rows in descending position)
does not change it, because the planner still uses the index.

**So, stated plainly rather than implied:**

- The one-statement decrement is safe **as long as the planner keeps choosing that index** — a
  property nothing declares and no test can pin. A sequential scan over a large collection, or
  different statistics, picks the visit order instead. The two-pass assumes nothing, which is why it
  stays.
- **No test here distinguishes the two implementations**, and the doc comment on
  `removeCollectionItem` now says so instead of implying a failure that does not happen. What _is_
  proven is the general claim: T52.5 attempts the naive swap through raw SQL and watches the
  constraint refuse it (T52.5 AC 6's second half).

Writing "verified by sabotage" here without the measurement would have been the exact thing the lane
contract warns about — a guard believed to be tested because a break was performed, not because it
failed.

### 🔒 AC 5 bites on ONE of the three member types, and the other two are declared

`scoped-tables.ts` says `Entry: scoped()` but `Term: global_("a term in a shared taxonomy.")` and
`User: global_("a person, not a tenant's record.")`. Terms and users belong to **no** organisation,
so there is nothing for them to cross — refusing one "for belonging to another organisation" would
refuse it for a property it does not have.

So the organisation check is on `entryId` alone, and there is a test asserting a term and a user
**are** addable from any acting organisation, with the reason. Without it, the absence of two checks
looks exactly like two checks somebody forgot.

For the entry, another organisation's is refused **byte-identically** to a made-up id — same status,
same message — because a distinguishable refusal is how a competitor tenant's catalogue gets probed
one id at a time.

### The rest

- **Duplicates** are refused per member type with a message naming the type, at **two** layers: a
  pre-check for the sentence, and the unique index behind it for the two concurrent adds that both
  pass the pre-check. When I sabotaged the pre-check away, the database still returned the right 409
  — worth knowing, and the reason the second sabotage removed both.
- **Append is one insert.** `MAX(position) + 1`, and the test asserts every pre-existing row is
  **byte-identical afterwards** (`toEqual` on the whole rows), not merely that the count went up. A
  losing race on the position index retries, bounded at three — the loser's member is still one the
  editor asked for.
- **Positions are read back, never counted.** A count cannot tell `[0,1,2]` from `[0,1,3]`, and the
  hole is the one that leaks. There is a test that removes the head eight times in a row, which is
  the arrangement where every survivor moves into a slot its neighbour still occupies.
- **A caller cannot name a position** — `additionalProperties: false` refuses it, asserted.
- **An item of another collection** is a 404 on removal, because `findCollectionItem` takes both
  ids: the narrowing is the query, never a check after it.

### Sabotage

| break                                                                              | result                                                                  |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| the two-pass gap-close → the naive one-statement decrement                         | ⚠️ **passed** — see the measurement above                               |
| the duplicate pre-check → return the existing row (the friendly-looking behaviour) | AC 2 failed                                                             |
| the duplicate pre-check alone, leaving the index                                   | passed, correctly — the database refused it and the catch translated it |
| the member organisation check → `orgScope: "all_orgs"`                             | 🔒 AC 5 failed                                                          |

All restored with `git checkout --` **from a committed state**, per the corrected rule; 26/26 green
afterwards.

### Side-effect sweep

- 🔒 **Security** — the organisation check is on the **member**, not only on the collection: checking
  the collection alone would let organisation A pin organisation B's entry into its own rail.
- 🗄️ **Data** — no schema change; T52.2's constraints do the work.
- 🌐 **API** — three endpoints, inventory and bundles regenerated. Bundle T30.180 now covers eight.
- 🌍 **i18n** — three new keys in both catalogues, interpolating `{memberType}`.
- 🧪 **QA** — +14 endpoint tests.

---

## T52.5 — Reorder: one request, atomic, and no duplicate position representable

**Commit:** _(this commit)_ · **Issue:** #716 · **Bundle:** T30.180

`PATCH /admin/collections/:id/order` takes the **whole** arrangement and applies it in one
transaction, under an optimistic version claim, by D52.2's two-pass offset.

### The two-pass offset went exactly as designed, and here is the measurement

**Three write statements, whatever the size of the collection** — the version claim, the lift, and
the placement:

```
UPDATE collections SET updated_at = NOW() WHERE id = $1 AND updated_at = $2   -- the claim
UPDATE collection_items SET position = position + <offset> WHERE collection_id = $1
UPDATE collection_items AS ci SET position = v.pos
  FROM (VALUES ($1,0::int), ($2,1::int), …) AS v(id, pos)
  WHERE ci.id = v.id AND ci.collection_id = $n
```

Pass 2 is a **`VALUES` join, not a loop**. That is what makes "two bulk statements" true rather than
aspirational: N updates would make the cost scale with the collection, which is the failing design
#553 AC 4 names. The test reorders **10 items and 200 items** and asserts both issue **3** write
statements — counted by wrapping the transaction client, because a timing assertion passes on a fast
machine with an N-statement reorder still in it.

`<offset>` is `MAX(position) + 1` derived **inside the transaction**. A hard-coded constant is a bug
waiting for a collection large enough to reach it, and it would surface as a unique violation in the
middle of a reorder nobody could reproduce.

### 🔴 Both halves of AC 6, because either alone proves nothing

- **It works.** A full reversal of 12 items — the arrangement where _every_ final position is
  currently held by another live row, which a single pass cannot survive.
- **It had to.** Raw SQL, going around the service, attempting what a one-pass implementation would
  emit:

  | statement                                         | result                                                     |
  | ------------------------------------------------- | ---------------------------------------------------------- |
  | a two-row swap in one `CASE`                      | ✅ refused — `collection_items_collection_id_position_key` |
  | `SET position = position + 1` over the collection | ✅ refused — same constraint                               |

  and the positions are then read back to confirm nothing moved. Without this half, "the two-pass
  works" is equally true of an implementation that never needed one.

### Why the doc comment carries the Prisma issue numbers (R52.1)

Anybody who has met this problem reaches for `DEFERRABLE INITIALLY IMMEDIATE` plus
`SET CONSTRAINTS … DEFERRED`, and in another stack they would be right. Here it is a guard that
silently stops applying: Prisma cannot declare a deferrable constraint at all
([prisma#8806](https://github.com/prisma/prisma/issues/8806)), and `SET CONSTRAINTS … DEFERRED` is
reported not to take effect inside Prisma's interactive transactions
([prisma#13115](https://github.com/prisma/prisma/issues/13115), open since 2022) — the same failure
class as #709. The comment says so above the function, ending with the sentence that matters: _the
improvement compiles, passes review, and stops the constraint being enforced._

### AC 5 is genuinely concurrent

Two `reorderCollectionItems` calls started from the **same read version** and awaited together with
`Promise.allSettled` — two overlapping transactions, not two sequential calls, which would serialise
on the pool and pass against an implementation with no claim at all. Exactly one is fulfilled, one
rejects with `CollectionVersionConflict`, and the stored order is asserted to be **one of the two
submitted arrangements** (`toContainEqual`) rather than merely valid — a blend of two orders is also
a valid permutation, so "positions are contiguous" would not have caught it.

### Sabotage — three breaks, each failing only its own tests

| break                            | failed                                                                     | did NOT fail                                   |
| -------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------- |
| removed pass 1 (the lift)        | 6 — every reorder that actually permutes, incl. AC 6's first half and AC 7 | the refusal tests, which never reach the write |
| `claimVersion` never refuses     | 3 — AC 2's rollback and both AC 5 cases                                    | everything else                                |
| removed `assertTotalPermutation` | 3 — omitted, duplicated, and foreign-member arrangements                   | the successful reorders                        |

Restored with `git checkout --` from a committed state; 11/11 green after.

### Side-effect sweep

- 🔒 **Security** — an arrangement naming an item of another collection is refused, and the other
  collection is asserted untouched: the `WHERE ci.collection_id = $n` in pass 2 means even a bypassed
  check could not write across collections.
- 🗄️ **Data** — no schema change. The transaction is the unit: a failure partway leaves the original
  order **exactly**, asserted by id sequence and by positions, not by "roughly".
- 🌐 **API** — one endpoint. `version` is `updatedAt` under an opaque name so a client treats it as a
  token to send back rather than a timestamp to reason about.
- 🌍 **i18n** — five new keys in both catalogues. The three arrangement failures get **three**
  sentences, because they are three different editorial mistakes.
- ⚡ **Performance** — 3 statements at 10 members and at 200, asserted.
- 🧪 **QA** — +11 integration tests.

---

## T52.6 — 🔒 the public read: omit what the caller may not see, and do not describe it either

**Commit:** `23b9f29e` · **Issue:** #717 · **Bundle:** T30.181 (lane `L1` public-read)

`GET /collections/:key` — the tokenless call a storefront makes to render a rail.

### The filter is composed, not restated

Four rules already existed and the read ANDs them into one SQL predicate rather than describing
visibility a fifth time:

| member | the rule, and where it already lives                                                                                                                        |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| entry  | `deleted_at IS NULL`, `status = 'PUBLISHED'` (`entry.repository.ts`), `sqlFor(PUBLIC_VIEWER, …)` (`visibility.ts`), `entitlementSql(…)` (`content-gate.ts`) |
| term   | `t.is_active AND tax.is_active` — the PAIR `taxonomy-read.service.ts` and `search.repository.ts` both apply                                                 |
| user   | `is_public AND profile_status = 'APPROVED'` — the pair `findPublicProfileByHandle` and `resolvePublicActors` gate on                                        |

A user whose profile is not both is **omitted**, not rendered as `ANONYMOUS_ACTOR`. That is a
deliberate divergence from `resolvePublicActors`, and the reason is in the doc comment: that
fallback exists to name somebody beside content they already published, whereas on a curated rail
**appearing IS the disclosure** — so a fallback would publish the membership of somebody whose
`isPublic` is false.

### AC 8 — the page cut is downstream of the filter, and one query proves it

`listVisibleCollectionMembers` builds the `FROM … WHERE …` **once** and uses that same text for the
page and for the total, which is #531's rule applied where miscounting is not a cosmetic bug but the
leak itself. The rendered order is `ROW_NUMBER() OVER (ORDER BY position, id)` — a window function,
so Postgres computes it over the whole filtered set **before** `LIMIT`/`OFFSET`, and page 2 begins
at `pageSize + 1` rather than restarting at 1.

The fixture interleaves: 1,000 members, every other one a draft. A hidden tail would have passed
every implementation.

### `GATED_READ_PATHS` gains a third entry built from its own query

`content-gate.ts` names search and the sitemap as the two that leak "because both are built from a
DIFFERENT query than the read path and inherit none of its filtering by accident". A curated rail
names entries directly, so it is a third. Appended as `content.collection`.

### The bundle-id bookkeeping — three pinned lists, and why each moved

Round 8's blocks run from 170: M62b 170–174, M60 175–179, **M52 180–184**, M54 185–189, M59 190–194.
This branch claims **T30.180** (admin, `L5`) and **T30.181** (public read, `L1`).

| list                                      | change      | why                                                                                                                                                                                        |
| ----------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bundle-map.test.ts` under-floor (pinned) | `+ T30.181` | one endpoint. Folding it into T30.180 would put two lanes in one bundle and bury the only scenario class it has                                                                            |
| `RESERVED_BY_ANOTHER_LANE`                | `+ 170–179` | the two blocks BENEATH this one, whole blocks not predicted counts. 185–194 deliberately NOT reserved: above this branch's highest id, so reserving them would break contiguity            |
| `SKIPPED_BY_BLOCK_ALLOCATION`             | `+ 169`     | **M61's tail.** Its block was 165–169 and it landed claiming four. Invisible until now, because a run that simply stops at 168 is contiguous — this is the first branch to number above it |

🔴 **Two of these will collide.** Lane 1 (M62b, T30.170) needs the identical `169` skip entry, and
lanes 1 and 2 will each write a `180–184` reservation. A duplicate key in an object literal is not a
textual conflict: the merge keeps both, the runtime is happy, and only `tsc` complains with
`TS1117`. Whoever merges second prunes rather than appends. The merge plan's low-to-high order makes
this a deletion each time rather than a widening.

### The override that was documented and absent

`personaEmoji`'s doc comment has described an explicit `personas` override on a bundle since the
function was written. `BundleDef` never had the field. The case that needed it is this bundle: the
derivation adds 🔒 for a **guarded** endpoint, and every endpoint here is public while the entire
specification is a security requirement — and the lane letter cannot express it either, which is why
`L8` was withdrawn earlier in this milestone. Three lines: an optional `personas?: string[]`, and one
loop that ADDS to the derived set. Additive only, never a replacement — an override that could
remove a persona would be a way to quietly drop the security lens.

### Sabotage — four breaks

| break                                                                  | result                                                                                                                              |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **A** — cut the page first, filter what came back (the ORM-easy shape) | 🔴 3 failed: both AC 8 tests (`expected 10 to have length 20`; 250 ids instead of 500) **and** AC 3, whose ordinals became `[2, 4]` |
| **B** — count every item in the collection for the total               | 🔴 5 failed, starting at AC 2's own test: `expected 3 to be 2`. Also AC 4 (`total: 2` on an all-hidden rail), AC 6, AC 7 and AC 8   |
| **C** — the read stops composing the gate entirely                     | 🔴 `content-gate-coverage.test.ts` fails naming `content.collection`                                                                |
| **D** — resolve the gate and replace the predicate with `TRUE`         | ⚠️ **the coverage guard stayed GREEN**; only this milestone's own AC 1 test caught it. Filed as **#741** — see below                |

**D is the one worth reading.** The guard exists specifically to catch the read path nobody wrote a
behavioural test for, and it is the guard that missed. `content-gate-coverage.test.ts` searches the
source for any of six tokens, one of which is `resolveEntitlements(` — _what does this person hold_,
not _may this person see this thing_. A path that resolves and never applies satisfies it. The token
is there deliberately (the sitemap composes nothing else), so the fix is a decision about what the
enumeration should say per path, not a deletion. Filed rather than fixed here.

**Restoration.** `collection-read.repository.ts` and `collection-read.service.ts` are new and
untracked, so `git checkout --` could not restore them. Reversed by hand and proved with `diff`
against a copy taken immediately before each break, with no intervening edit — the corrected rule
from earlier in this milestone, not a stale `/tmp` restore.

### Acceptance criteria

| #   | criterion                                               | state  | evidence                                                                                                                                                   |
| --- | ------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | published / unpublished / published → the two, in order | ✅ met | plus a second test covering all four ways an entry is not public, and a third for the term/taxonomy `is_active` **pair**                                   |
| 2   | 🔒 total is 2, not 3                                    | ✅ met | and the stored count is asserted to be 3, so it is a filtered answer rather than a two-member fixture                                                      |
| 3   | 🔒 no gap in the rendered positions                     | ✅ met | ordinals `[1, 2]` over stored positions `[0, 1, 2, 3]`; `position` asserted absent from the payload; continues across pages                                |
| 4   | 🔒 all-hidden reads as empty                            | ✅ met | the whole body compared against a genuinely empty collection, not just the status code                                                                     |
| 5   | empty is not a 404                                      | ✅ met | and an unknown key still is                                                                                                                                |
| 6   | 🔒 user projection bounded by the classification        | ✅ met | delegated to `resolvePublicActors` — the field list is not chosen at the mapper; asserted over the serialised body, so no `@x.com` or `firstName` anywhere |
| 7   | 🔒 no cross-organisation members                        | ✅ met | the forbidden row planted directly in the table, because T52.4 refuses to add it through the API                                                           |
| 8   | 🔒 page 2 repeats nothing and skips nothing             | ✅ met | 1,000 members interleaved; five pages compared to the expected prefix **in order**, plus a full-page assertion at three boundaries                         |
| 9   | admin read returns hidden members, marked               | ✅ met | `visible` is REQUIRED on the item schema and present on the add response too; asserted to agree with the storefront on one fixture                         |

### Side-effect sweep

- 🔒 **Security** — the task. Every AC above is a lens on it. The one thing not narrowed here is the
  early-access window and D48.2's grace boundary: `content-gate.ts` says the list paths apply those
  to the page they fetched, and doing that **after** the page cut is precisely the AC 8 defect.
  `search.repository.ts`, the other raw public list, composes `entitlementSql` and nothing else for
  the same reason, so this surface matches its neighbour rather than inventing a third answer.
- 🗄️ **Data** — no schema change, no migration. Two raw reads and three bounded hydration queries.
- 🌐 **API** — one public endpoint. The response deliberately omits the stored `position`, the item
  id and `createdAt`; the doc comment lists each with its reason.
- ⚡ **Performance** — one page query, one count, and at most three hydration queries **per page**,
  never per row. `visibleMemberIds` on the admin path is one extra query bounded by the page.
- 🧪 **QA** — +15 endpoint tests. Gate blocks re-run: `test/endpoint/_meta/` 142/142,
  the ten model-level gates 145/145.

---

## T52.7 — locale: the stored anchor, the rendered sister, and the delete that must not orphan

**Commit:** `76242dd8` · **Issue:** #718 · **Bundle:** T30.181 (no new endpoint — `?locale=`)

### Resolution happens INSIDE the filter, not after it

A `LATERAL` picks the sister for the requested locale, and **every entry predicate is applied to
`ren`** — the row that will render — rather than to `e`, the row that was stored. The other order is
not a smaller version of this. It would gate an English rail on whether the Persian original is
published, and it would put the resolution after the page cut, which is T52.6 AC 8's defect
arriving by a second door.

`ORDER BY r."id" ASC LIMIT 1` makes the choice total, so two sisters in one locale — which
`entry-translation.service.ts` refuses to create — could not make the rendered row depend on the
query plan.

### The declared fallback is OMIT, and the argument is a precedent rather than a preference

The three candidates were the anchor, the instance default locale, and omitting. The deciding fact
is that **the storefront already answers this question everywhere else**:
`GET /content/page/:url?locale=de` on an entry with no German sister is a **404**, not the English
original. A rail that rendered the anchor would be the single place in this codebase that shows a
reader content in a language they did not ask for. The default locale is the anchor by another name
in almost every case that differs.

A sister that **exists but is unpublished** reaches the same answer by a different route: the
lateral finds it, the publication check fails, and the member is absent from that locale's rail.
Falling back there would silently undo a deliberate editorial state — somebody is working on that
translation.

🔴 **The cost, stated rather than discovered.** An editor's rail is shorter in an untranslated locale
and nothing tells them so. That belongs on the admin `visible` mark (T52.6 AC 9), which currently
answers for the anchor's locale only; a per-locale badge needs a locale picker beside it, which is a
panel decision rather than this one.

### The re-anchor, and the line that makes its test mean something

`reanchorCollectionItems(entryId)` — one statement, whatever the number of collections — runs beside
`softDeleteEntry` in `deleteEntryForAdmin`. It moves each anchor to the lowest `(locale, id)` live
sibling. Deterministic rather than meaningful: the anchor's identity stops mattering once the read
resolves per locale, so what this must guarantee is that the row points at a **live** entry.

It deliberately does nothing in two cases, both tested: no live sister (the row stays and reads as
hidden — a soft delete is reversible, removing the curation would not be, and `onDelete: Cascade`
still answers a real `DELETE`), and a sister that is **already a member** of that collection
(re-anchoring would collide with `@@unique([collectionId, entryId])`).

**The load-bearing line is `AND e."deleted_at" IS NULL` in the read.** Without it the lateral finds a
live sister for a soft-deleted anchor and the member stays on the storefront _by accident_ — which
looks exactly like the re-anchor working, and would have left AC 4's test green with nothing behind
it. Verified by sabotage rather than by reading.

### Sabotage — two breaks, and one incident worth reading

| break                                    | result                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| the re-anchor call removed               | 🔴 AC 4 fails naming it: `expected 'X' not to be 'X'` — the anchor did not move |
| the lateral ignores the requested locale | 🔴 5 fail — AC 1 (both directions), both AC 2 cases, AC 3 and AC 4              |

🔴 **`git checkout --` reverted my own uncommitted work, for the second time this milestone, in a new
disguise.** The corrected rule was "sabotage only a file that is committed or untouched", and
`entry-admin.service.ts` looked committed — it is tracked, and `git status` showed it modified only
because _I_ had just added the re-anchor call to it. Restoring took the file back to `HEAD` and
silently deleted the feature. The suite then failed with one test I could not explain.

Two things made it survive a whole step: the rule as written names the wrong property, and my check
was `diff … && echo "RESTORED"` — when `diff` found a difference the echo simply did not fire, and
**silence read as success**. The property that matters is not "is it tracked" but **"does
`git checkout --` restore what I had, or what was last committed"**, and the check must assert
`diff`'s exit status rather than chain an echo behind it.

### Acceptance criteria

| #   | criterion                                        | state  | evidence                                                                                                                                                                               |
| --- | ------------------------------------------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Persian anchor read as `en` returns the sister   | ✅ met | **two groups anchored in opposite locales** in one rail, read in all three — "return the row that is not the anchor" fails on one of them whichever locale is asked                    |
| 2   | the fallback is declared                         | ✅ met | OMIT, argued from `/content/page`'s 404; the unpublished-sister case tested separately, and the total asserted over what rendered                                                      |
| 3   | a product behaves as any other entry             | ✅ met | a `product`-keyed and an `article`-keyed type in one rail, both localised — F2 asserted rather than asserted-in-a-comment                                                              |
| 4   | 🔴 anchor deleted, sisters survive → re-anchored | ✅ met | read back from the table AND from every locale's storefront; plus the already-a-member case                                                                                            |
| 5   | no sister survives                               | ✅ met | soft delete leaves a hidden row, a real `DELETE` cascades — both in one test, because they are different mechanisms with the same-looking outcome                                      |
| 6   | one query, not one per member                    | ✅ met | queries counted at 3 members and at 100: **3 both times** (page, total, hydration). Counted, not timed — a duration assertion passes on a fixture this size with N queries still in it |
| 7   | identical order in every locale                  | ✅ met | compared by **translation group**, not by entry id — the ids are supposed to differ, and comparing them would assert the opposite of what this means                                   |

### Side-effect sweep

- 🌍 **i18n** — the task. `?locale=` is declared on the querystring because #530 refuses undeclared
  keys, but the value used is `resolveRequestLocale`'s, so `Accept-Language`, the signed-in reader's
  stored preference and the instance default all still apply and a hostile `?locale=` can only ever
  produce the default.
- 🔒 **Security** — the visibility predicates moved onto the rendered row, so an unpublished or
  restricted sister is refused on its own terms rather than on the anchor's. `?locale=` is validated
  against the enabled set before it reaches SQL, and it is a bound parameter besides.
- 🗄️ **Data** — no schema change. One new write, `reanchorCollectionItems`, in the entry delete.
- ⚡ **Performance** — the lateral is per-row but index-served
  (`entries.translation_group_id`); the query count is flat in N, asserted.
- 🧪 **QA** — +9 integration tests. The third locale is injected into `KNOWN_LOCALES` the way
  `i18n-e2e-content.test.ts` injects it, because this instance knows only `en` and `fa` — a fixture
  that merely created `de` rows would be answered in English and the test would prove nothing.

---

## T52.8 — entry templates: never published, never public, and never by remembering

**Commit:** `278de687` · **Issue:** #458 · no new endpoint (two query parameters and a body field)

### AC 2 was built by inversion, and here is the measurement behind that

AC 2 asks for a structural test that fails when a public read is added later that does not exclude
templates. Writing that as a rule over reads needs a corpus of "public reads", and this codebase has
none that can be derived. **Measured rather than assumed: 102 functions in `src/` read `Entry` rows,
and 73 of them do not restrict to `PUBLISHED`. Narrowing to the ones that do gives 24, of which 13
compose no public-visibility helper.** Either corpus ships as an exemption list of 13 or 73 — the
hand-maintained list AC 2 rejects, wearing a test's clothes — and it would put this lane in the
position of adjudicating other milestones' reads.

So the property is made true **by construction**:

```sql
ALTER TABLE "entries" ADD CONSTRAINT "entries_template_never_published"
    CHECK (NOT ("is_template" AND "status" = 'PUBLISHED'));
```

Every public surface already filters on `PUBLISHED` — that is what makes it a public surface — so a
template is absent from the listing, search, the sitemap, feeds, the by-url-key read and a curated
rail at once, **including from public reads nobody has written, from reads that compose no helper,
and from raw SQL.** A constraint has no list to go stale. _(Coordinator's ruling, option (a), with
three conditions; all three are met below.)_

🔴 **Where it does not reach, stated because unwritten it would be assumed away:** it does not fail
when somebody adds a public read that skips the status filter altogether. Such a read leaks every
DRAFT in the instance, which is a louder bug than a leaked template and is not this milestone's to
catch. `whereFor` carries the same exclusion for a public viewer, so a read composing it is covered
twice — a read composing neither is outside both.

### The structural rule polices the WRITES

`test/endpoint/_meta/entry-template-publish.test.ts`. Every occurrence of `status: "PUBLISHED"` in
`src/` is classified as a read or a write, the list is exact in both directions, and **exactly one
write is permitted** — `entry.repository.ts → publishEntry`, which must refuse a template. A new
occurrence fails the file until somebody says which it is, because a second writer is a second place
the refusal has to exist.

The refusal is in the **repository**, not in `publishEntryForAdmin`, and that is the point:
`content-schedule.service.ts` publishes from a worker on a timer, so a guard on the endpoint would
let a template go live at 09:00 on a schedule somebody set before marking it. Two callers already,
and a caller that has to remember is a caller that can forget.

Comments are stripped before matching. The first run pulled in `bumpPreviewTokenVersion`, whose
block carries the doc comment of the function after it — a rule that matches prose is a rule a
comment can satisfy, in both directions.

### The experiment that says which surfaces hold on their own

One test drops the constraint, creates a published template, asks five public surfaces whether they
hold it, and restores. The answer is asserted exactly:

| surface         | without the constraint | why                                             |
| --------------- | ---------------------- | ----------------------------------------------- |
| public listing  | absent                 | composes `whereFor(PUBLIC_VIEWER)`              |
| by-url-key read | absent                 | composes it                                     |
| by-slug read    | absent                 | composes it                                     |
| search          | **present**            | raw SQL; filters on the status and nothing else |
| sitemap         | **present**            | a lean projection; same                         |

The last two are asserted as **present on purpose**. Both are correct in production — the constraint
makes the row impossible — and a test that pretended otherwise would be claiming a defence this
codebase does not have. The table is also the answer to anyone who later proposes dropping the
constraint "because the reads filter anyway".

### Sabotage — four breaks, and one that did NOT fail

| break                                              | result                                                                                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the template refusal removed from `publishEntry`   | 🔴 2 failed — the structural rule naming the function, and the service test with **500 instead of 400**: the constraint still refused the write, which is the floor doing its job |
| `isTemplate: false` removed from `whereFor`        | 🔴 2 failed — the split experiment (listing/by-url/by-slug all flipped to present) and the unit assertion                                                                         |
| the duplicate stops setting `isTemplate: false`    | ⚠️ **nothing failed** — see below                                                                                                                                                 |
| the duplicate sets `isTemplate: source.isTemplate` | 🔴 AC 5 fails: `expected true to be false`                                                                                                                                        |

**The third break is information, not a pass.** `copyOne` builds the new row from a named field list
rather than by spreading the source, and the column's default is `false` — so removing the explicit
assignment changes nothing, because the flag could not propagate anyway. AC 5 is satisfied by
construction; the explicit `isTemplate: false` is a statement of intent at the point of the write,
not the enforcement. The fourth break is the one that matters: it is the failure that could actually
occur — somebody adding `isTemplate: source.isTemplate` — and the test catches it.

### Decisions this task had to make, and the reasons

- **AC 7's default is BOTH.** Hiding templates unless asked for makes them invisible to an operator
  who does not know the feature exists, and the first thing that happens then is somebody rebuilding
  one that is already there. A template in the list is marked by its own field.
- **AC 10 — a template may NOT be a collection member, and the refusal is NOT FOUND.** The default is
  no because the alternative is AC 1 defeated through a side door. It cannot happen today, but "the
  row cannot render" is a different claim from "the row cannot be added", and only the second
  survives a future rail that renders drafts for a preview. The 404 is byte-identical to a made-up
  id's — asserted — because an editor browsing entries has no business learning which of them are
  somebody's templates.
- **AC 6 refuses rather than unpublishes.** The row cannot be both, so the only two implementations
  are "refuse" and "take a live page off the internet without saying so". A checkbox must not do the
  second. Both halves are asserted absent afterwards, not just the status.
- **AC 8 — the naming collision is answered in `schema.prisma`**, on the column somebody meets
  first: a `LayoutTemplate` captures a page's COMPOSITION, an entry template captures an entry's
  CONTENT. One is a skeleton, the other a filled-in example.

### 🔴 A pinned list changed, and a process finding behind it

`test/unit/list-date-calendar.test.ts`'s `EXPECTED_UNWIRED` gains **`Collection`** — T62.3's
date-range debt list, which is exact in both directions. It has been red since **T52.3** added
`collectionListContract`, and I did not see it until now because that sub-task's gate was the
model-level block rather than the whole suite. That is the second instance this milestone (the first
was two missing `NO_FILTERS` entries from T52.4), and both say the same thing: **run the whole gate
at the end of each sub-task, not the subset you were editing.** Old value: 51 names. New value: 52.

### Acceptance criteria

| #   | criterion                                            | state                   | evidence                                                                                                                                                                   |
| --- | ---------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 🔴 absent from every public surface                  | ✅ met                  | five surfaces asserted, each one named, **and the same five asserted to hold a published entry** so the absence is not the fixture being broken                            |
| 2   | 🔴 a structural test fails for a read added later    | ⚠️ **met by inversion** | the constraint plus a rule over the WRITES, plus `pg_constraint` by name and a raw write the database refuses. The deviation, its measurement and its gap are stated above |
| 3   | publishing refused by construction                   | ✅ met                  | in the repository, so the worker meets it too; sabotage-verified, and the 500 under sabotage shows the database floor                                                      |
| 4   | duplicating a template yields a normal draft         | ✅ met                  | through the existing copier, with the data, sortOrder and status asserted                                                                                                  |
| 5   | `isTemplate` does not propagate                      | ✅ met                  | and the guard is verified against the break that could really happen — see the sabotage table                                                                              |
| 6   | conversion refused while published                   | ✅ met                  | both halves asserted unchanged afterwards, plus the allowed case on a draft                                                                                                |
| 7   | the admin list can filter to and from templates      | ✅ met                  | three assertions: only, excluded, and the default                                                                                                                          |
| 8   | disambiguated from `LayoutTemplate`                  | ✅ met                  | in `schema.prisma`, on the column                                                                                                                                          |
| 9   | duplication reuses the existing copy semantics       | ✅ met                  | no second copier; `model-copy.ts` needed no entry because `isTemplate` is a COLUMN, and that registry answers for models                                                   |
| 10  | a template in a `Collection` is an explicit decision | ✅ met                  | decided **no**, enforced in `resolveMember`, refused indistinguishably from a made-up id                                                                                   |

### Side-effect sweep

- 🔒 **Security** — the whole task. The guarantee is a database constraint, so it holds for code that
  does not exist yet. The split experiment above is the honest account of what the code-side half
  adds on top.
- 🗄️ **Data** — one additive boolean, one CHECK, one partial index over the few rows that ARE
  templates rather than a full index over a column that is false almost everywhere. Every existing
  row is unchanged and no surface behaves differently until somebody marks a template.
- 🌐 **API** — no new endpoint. `isTemplate` on the create and update bodies, on the entry DTO, and
  as a list filter; `#530`'s strict querystring means each had to be declared to be usable.
- 🌍 **i18n** — two new keys in both catalogues.
- 🧪 **QA** — +10 integration tests, +4 structural, and two unit assertions rewritten (one of them
  new: an ADMIN viewer is deliberately NOT narrowed, so the two directions are both stated).

---

## T52.9 — copy a row between pages (#482)

**Commit:** _(this one)_ · `POST /admin/entries/:id/rows/copy`

The narrow verb editors ask for once a page is composed: "put that comparison table on this page
too". A **deep** copy — new rows, new columns, new blocks, no link back — written under the
destination's optimistic version claim.

### The one design question, answered by not answering it

A copy and a **shared instance** are different features. `#474` exists to consider the second, and a
milestone must not decide it by accident: the way that happens is a test that asserts `copy.id !==
source.id`, which is true of a shared instance rendered twice. So AC 2 is asserted by **editing the
copy and reading the source back** — `prisma.entryBlock.findMany` before and after, compared whole —
plus the converse assertion that the edit actually landed, so the equality is not passing because
the PATCH silently failed.

### What it revalidates, and why it does not trust the source

`specFor` re-runs `requireBlockType` and `validateBlockData` **against the destination's
organisation** for every block. The stored values were validated against the _source's_ — an asset
or a reference that is legitimate there can be another tenant's here, and a copy that wrote them
anyway would put a value on a page the ordinary block editor would have refused. The refusal names
the block type (AC 3).

### 🔴 Three fail-closed guards caught this task, and all three were right

| guard                                    | what it said                                                                                                                                                                        |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organization-scope-parent-reads` (#688) | three reads in `row-copy.service.ts` reached `EntryRow`/`EntryBlock` without going through `parentEntry`. **Fixed, not exempted:** all three now carry `parentEntryId` in the WHERE |
| `organization-scope-reads`               | `publishEntry`'s new `isTemplate` read (T52.8) was unnarrowed. **Exempted with the reason** — see below                                                                             |
| the AC 8 test itself                     | the version conflict surfaced as a **500**. A real defect, fixed before the test was green                                                                                          |

The destination-block read is the better shape for having been challenged: it was
`findUnique({ id })` followed by `block.parentEntryId !== targetEntryId`, and it is now
`findFirst({ id, parentEntryId })` — the query cannot return a row the check would have to reject.

**The exemption, stated in full** (`DELIBERATELY_UNSCOPED`, beside `writeEntryTracked`, which is the
same shape): `publishEntry` reads `isTemplate` off the row it is about to publish, by primary key,
immediately before handing that same id to a writer that is itself exempt. There is no acting
organisation to narrow by — `content-schedule.service` publishes from a worker on a timer, which is
precisely why the refusal lives in the repository. Narrowing would not add a check; it would mean a
template silently publishing whenever the acting context did not match. `entries_template_never_published`
is the floor under both.

### The conflict translation is NARROWER than the neighbour's

`runRearrangement` in `layout-admin.service.ts` turns every non-conflict error into a 400
`layout.arrangement_mismatch`. That is right for a reorder — the only other way to fail is an id set
that does not match the level — and **wrong here**, where the same transaction also writes rows and
blocks. A genuine database failure reported to an editor as their own bad input is a support ticket
nobody can close. So the copy translates `LayoutVersionConflict` → 409 and rethrows everything else.

### The position is derived, never carried

`sortOrder` on the source means "third row of _that_ page". The row is written at the end of the
destination level and the level is then renumbered with it spliced in at `position`, so an empty page
needs no special case — renumbering a one-element list is the same operation. Asserted both ways: a
paste at index 1 of a two-row page, and a row that was third on its source page landing at
`sortOrder: 0` on an empty one.

### Sabotage — seven breaks, seven failures

| break                                                       | what failed                                                                                   |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| the copy becomes a **move** (the source row is re-parented) | 🔴 6 failed, AC 1 and AC 2 among them — the shape a shared-instance implementation would take |
| `mayViewRecord` dropped from `reachable`                    | 🔴 **both** AC 5 directions                                                                   |
| the destination resolved with `findEntryById`, unauthorised | 🔴 AC 5 write direction only                                                                  |
| `carriedDepth` dropped from the depth sum                   | 🔴 AC 9's refusal                                                                             |
| the level renumbering removed                               | 🔴 AC 6's position                                                                            |
| the destination revalidation removed                        | 🔴 AC 3's retired block type                                                                  |
| `sourceEntryId`/`sourceRowId` dropped from the audit row    | 🔴 AC 7                                                                                       |

Each break was restored with `git checkout -- <file>` **against the commit above**, and the restore
was asserted byte-for-byte with a message on the failing path — not left to a silent `diff && echo`.

**The second and third breaks are the AC 5 argument in evidence.** Both directions run through one
`reachable`, so removing the visibility check fails both — which on its own would let someone
conclude one test is enough. The third break authorises only the destination, and **only the write
direction fails**. That is the half-authorised endpoint the DoD names, and it is invisible unless
both directions are asserted separately.

### Acceptance criteria

| #   | criterion                                          | state  | evidence                                                                                                                                           |
| --- | -------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | independent copy at the requested position         | ✅ met | the target's rows read back, the source's compared whole before and after                                                                          |
| 2   | 🔴 deep copy, no live link                         | ✅ met | **by editing the copy**, not by comparing ids; plus the converse assertion that the edit landed                                                    |
| 3   | a block the destination forbids is refused, named  | ✅ met | two cases: a non-container destination, and a block type retired between composition and copy                                                      |
| 4   | references copied per `copy-behaviour.ts`          | ✅ met | `syncEntryReferences` + `syncEntryAttachments` on the DESTINATION only — re-syncing the source would be a write on a page the caller may only read |
| 5   | 🔒 refused from both directions, revealing nothing | ✅ met | both asserted; the source-side refusal is compared **byte-for-byte with a made-up id's**; nothing written on the way out                           |
| 6   | surrounding order correct, and an empty page works | ✅ met | a paste at index 1 of a two-row page, an empty page, and a third-row source landing at `sortOrder: 0`                                              |
| 7   | the target's history records the source            | ✅ met | `layout.row_copied` carrying `sourceEntryId` **and** `sourceRowId` — see the note on why not `ChangeRecord`                                        |
| 8   | two concurrent copies both land, order valid       | ✅ met | genuinely overlapping, from one read version: `[201, 409]`, positions contiguous, and the loser succeeds on a re-read                              |
| 9   | the depth cap is respected                         | ✅ met | refused nested, **and the same row accepted at the top level** — otherwise "refused" could be the endpoint not handling nested rows at all         |

**AC 7 is in the audit log, not M37's `ChangeRecord`, and that is a decision.** `ChangeRecord` tracks
COLUMN changes on a tracked model; a row copy changes no tracked column on `Entry`, because the
composition lives in its own tables. A `captureChange` here would write nothing and "where did this
row come from" would have no answer at all. The audit row is the instrument
`entry-duplicate.service.ts` already uses for a duplicate's provenance.

### Side-effect sweep

- 🔒 **Security** — the whole of AC 5, plus the three reads the parent-scope guard narrowed. The
  destination is authorised **before** the source is looked for, so a caller who may not write here
  learns nothing about the source — not even that it was sought.
- 🗄️ **Data** — no schema change. One transaction: claim the version, write the row tree, renumber
  the level. A lost race rolls all of it back, which is why the claim is inside the transaction.
- 🌐 **API** — one endpoint, joining an existing bundle (no new bundle, no orphan). 409 was already
  declared on the route.
- 🌍 **i18n** — no new keys; the five refusals reuse existing `layout.*` and `entry.*` messages,
  present in both catalogues.
- 🧪 **QA** — +12 integration tests, +1 `DELIBERATELY_UNSCOPED` entry with its reason.
- 🎨 **Admin experience** — the conflict is a 409 with a re-readable version, so a client retries
  rather than losing the paste.

---

## 🔴 A seventh fail-closed registry, and a fourth generator

Two things the full gate found that no lane checklist names. Both are commits of their own
(`414581b5`, `89291b84`), and both are process findings as much as fixes.

### `holds: "personal"` owes THREE more files, not one

`CollectionItem` is classified `holds: "personal"` / `export: "full"` — it may carry a `userId`. That
classification is a **promise that a person's subject-access bundle renders it**, and the promise is
kept in three places this milestone had reached none of:

| file                                           | what it owes                                                               |
| ---------------------------------------------- | -------------------------------------------------------------------------- |
| `src/services/privacy/export-sections.ts`      | a `SECTION_OF` entry, or a `DEFERRED_SECTIONS` one with its reason         |
| `src/services/privacy/export-records.ts`       | the renderer that actually builds the section                              |
| `test/integration/export-bundle-furnishing.ts` | a row factory whose **witness** is found again in that model's own section |

**Why the early gate block could not have caught it.** The model-level block every lane runs the
moment a model exists — `scoped-tables`, `personal-data`, `retention-policy`, `history-registry`,
the leakage-matrix factory — is five _unit_ files. This guard is an **integration** test, so it lives
at a layer that block does not reach. Not a narrower command this time: a guard in a different
runner. _(M62b hit the identical shape on `OnboardingProgress` minutes earlier; the coordinator
relayed it, and I confirmed it against my own branch rather than taking it on report —
`export-bundle.test.ts:277` failed naming `CollectionItem`.)_

### The sabotage that shows why the third file exists

The map entry and the renderer are **different things**, and only one guard can tell them apart:

| break                                                      | `export-bundle.test.ts` | `export-bundle-models.test.ts`                                                                      |
| ---------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------- |
| the renderer replaced by `sections.curatedPlacements = []` | ✅ still green          | 🔴 fails: `CollectionItem → sections.curatedPlacements (the title of the rail they were placed on)` |

The section still **exists**, so the section-level rule passes — and a person's export contains an
empty list where their placements should be. A `SECTION_OF` entry with nothing behind it is worse
than an omission: it turns the fail-closed test green while the subject gets nothing. Restored with
`git checkout --` against the commit, verified byte-for-byte.

### What the section says, and what it deliberately does not

The rail's `key`, `title`, `position` and `placedAt` — and **nothing about the rail's other
members**. A bundle is one person's export; the neighbours on a rail are other people's placements,
not facts about this one.

It is its own section rather than part of `publicProfile` because a placement is not something the
person wrote about themselves: an editor decided they belong on a "meet the team" rail, and the fact
that this was recorded is precisely what a subject-access request is for. And it is `export: "full"`
rather than withheld for the reason the disclosure is safe — a curated rail is a **published**
surface, so withholding the placement would hide it only from its subject.

⚠️ **Registry contention, and the resolution is KEEP BOTH HUNKS.** M62b's `45e9b911` touched **two**
of these three — `export-sections.ts` and `export-records.ts` — and not the furnishing registry.
Both lanes appended at the end of the same two structures: textually adjacent, semantically
independent, so taking either side **drops the other lane's entry**. The bidirectional assertion in
`export-bundle-models.test.ts` is the _check_, not the chooser — it will send you back to re-add
whatever was dropped, which is convergence by correction rather than by resolution.

_(Coordinator's correction, and it went the useful direction: M62b has **no** factory and no `OWED`
entry for `OnboardingProgress`, so `export-bundle-models.test.ts:74` is red on that branch — the
third file is the one that makes a two-file diff legible as incomplete.)_

### The generator chain is four, and this branch runs three

`gen:collection:check` failed the full gate: ten new endpoints (nine collection routes and the row
copy) and the renumbering they cause in `admin-collections/` and `admin-content/`. Regenerated in
`89291b84`. **`gen:index` is deliberately not run** — it rewrites `docs/ISSUES.md` from the live
tracker, which would drag every other lane's closures into this diff for no gate benefit
(round-8 merge plan, `8ec122cb`).

### Two more gate findings, both mine

- **lint**: an `as RowWithColumns` assertion in `specFor` that Prisma's inferred type already
  satisfied. Removed — it was hiding, not adding, type information.
- **format:check**: `entry-layout.repository.ts`. CI does **not** run `format:check`, so this was
  only ever going to be caught locally.

---

## The second full gate, and the three things it found

`TEST_WORKERS=3 npm run gate` — **all nine static steps green**, suite **2 failed / 7612 passed**
across 749 files. Both failures were mine and both guards were right.

### 1. A short link could have shadowed every curated rail on the site

`short-links.test.ts` AC 3 derives the real routing table from the OpenAPI document and asserts every
top-level segment is reserved. T52.6 added `/collections/:key` and `RESERVED_KEYS` did not have it —
so a short link with the key `collections` would have taken **every rail on the site off the air at
once**, and it would have looked like a content bug rather than an outage. Reserved with the reason,
beside `notifications`, which is in that list for the same class of failure.

This is the second time a guard on this branch has been right about something no acceptance criterion
mentioned. T52.6's ACs are about visibility and ordering; nothing in them says "and the segment you
just claimed is now shadowable".

### 2. Two unbounded request inputs on the new endpoint

The conformance sweep is a **ratchet**: a per-endpoint count that may only fall, and it fails if the
recorded total drifts from the truth in either direction. `POST /admin/entries/{id}/rows/copy` went
`0 → 1`. Two fields were actually unbounded and both are now bounded:

- `version` — `format: "date-time"` with no `maxLength`. **A format is not a bound**; an unbounded
  string is an unbounded string whatever it is meant to hold. Now 40, matching `expectedVersion`
  beside it.
- `position` — `minimum: 0` with no `maximum`. Now 50, the same cap the reorder puts on one level. A
  paste beyond the end is clamped to the end anyway, so the bound costs no legitimate call and
  refuses the one that exists only to make the server allocate.

The baseline needed **no** edit: `npm run audit:bounds` re-measured at **314 across 112 endpoints**,
exactly the recorded total, so the two bounds cancelled the one new finding and the ratchet is
undisturbed.

### 3. 🔴 M52's own unspent block tail — `SKIPPED_BY_BLOCK_ALLOCATION` 182–184

Not a gate failure; found by the coordinator's audit of all five reservation maps and confirmed
against this file before acting. The block is 180–184 and this milestone spends **T30.180** and
**T30.181**.

**Why it had to be written here and not by a later lane.** M54 and M59 currently carry
`182: "M52's block, in flight."` in `RESERVED_BY_ANOTHER_LANE`. That map's entries are _deleted when
the lane lands_ — correctly, that is its self-cleaning rule. So the moment this branch merges and
they prune, 182–184 become gaps below the maximum id **with no branch left that knows why**, and the
contiguity check fails on a later merge for a reason nobody can reconstruct. It is invisible today
only because nothing on this branch numbers above 181, and a run that simply stops at 181 is
contiguous.

The invariant the two maps need between them, stated because neither states it: **a lane's block is
fully accounted for at the moment it lands** — spent ids exist, unspent ids are permanently skipped,
and "reserved by another lane" is a claim only about blocks that have not landed. "Delete the entry
for the block that landed" is one half of a two-part transaction, and the failing half has no owner
once the branch is gone.

### What was re-run after the gate, stated exactly

The three fixes above landed **after** the green static steps, so this is the subset that covers
them — not a claim that the full gate covered the final commit:

| command                                                                                                      | result                                                                                   |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `endpoint-bundles` + `short-links` + `conformance` + `layout-row-copy`                                       | **64 passed**, exit 0                                                                    |
| `tsc -p tsconfig.build.json --noEmit` and `tsc -p tsconfig.test.json`                                        | exit 0 — **TS1117** is the specific risk on a duplicate key in that map, and it is clean |
| `eslint` on the three changed sources, `prettier --check src test docs/endpoints/input-bounds-baseline.json` | exit 0                                                                                   |
| `gen:inventory`, `gen:bundles`, `gen:collection`, `spec:diff`                                                | exit 0; `openapi.json` picked up the two new bounds                                      |

⚠️ **A hazard worth the next lane's attention:** `/tmp/<name>.log` is shared by all five worktrees. A
run of mine read back another lane's failures because both wrote `/tmp/fix.log`. The output was
coherent, plausible, and about a file I had not touched. **Write gate logs to a session-private
path**, or the log you read is not the log you wrote.
