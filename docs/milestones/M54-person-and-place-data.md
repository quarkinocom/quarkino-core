# Milestone M54 — Person & Place Data (task breakdown)

**Status:** ✅ **Approved by the owner, 2026-09-05.** Every decision in this document is answered; the breakdown itself was approved with the other seven of its round.
**Milestone:** `M54 — Person & Place Data` (GitLab milestone id 455)
**Issues:** #554 (IDEA-QUARK.2 — geography below province), #557 (IDEA-QUARK.5 — more than one phone)
**Closed during breakdown:** #172 (session location from IP) — **declined by the owner, 2026-09-05**;
see the closing note on the issue. It is a disclosure decision rather than an implementation, and the
capability it serves is already answered well enough by the IP and user agent the session directory
shows. M54's `Division` tree gives it somewhere to resolve _to_ if it is ever reopened.

---

## Recap — the goal, from → to

**The thesis:** this system stores facts about people and places as **free text**, so it can hold
them and cannot ask anything of them.

**From.** An address is `city String`, `province String?`, `countryCode String` — three strings, no
foreign key to anything. "Milano", "milano" and "Milan" are three cities. A person has exactly one
phone number, and that column is simultaneously their **OTP login identity** and the number a courier
would ring, which is why two people sharing a household landline cannot both be stored.

**To.** A **place is a row** — one `Division` tree from continent to neighbourhood, with coordinates
and per-locale names — that an address points at, a shipping zone can name, a coupon can gate on, and
a report can group by. A person holds as many contact numbers as they have, with the identity column
left exactly as it is.

**Effort:** L. **Dependencies:** none blocking. `Term`'s tree machinery is reused, not rebuilt.

---

## What the code says — read before planning

### F1 — 🔴 `Address` does not reach `Province`. It does not reach `Country` either.

#554 opens _"Today `Address` stops at `Province`."_ It does not get that far:

```prisma
city        String   // free text
province    String?  // free text
countryCode String   // a code, and NOT a foreign key
```

`Country` (`schema.prisma:2349`) and `Province` (`2360`) exist as models with a proper
`@@unique([countryCode, code])`, and **no address references either of them.** The gap starts one
level higher than the issue believes: grouping orders by **province** is not possible today, never
mind by city.

### F2 — 🔴 The shipping claim in #554 is wrong, and the correction matters

#554 argues _"Shipping zones stay coarse. `ShippingZone` resolves by country and province. A
city-level or district-level rate is not expressible."_

`zone-match.ts` resolves at **four** levels, most-specific-wins, and reports which level matched:

```
postcodePatterns → regionCodes → countryCodes → matchesUnion
```

`postcodePatterns` takes globs like `"SW1*"`, which in practice is **finer than a city**. A
city-level rate _is_ expressible today, by postcode prefix.

**So shipping is not blocked, and a task built on that premise would be a task for a problem nobody
has.** What is blocked is everything the issue's _other_ two bullets name — grouping and mapping —
plus the thing the owner named that the issue does not: **rules that say what they mean.** A zone
matching `"1001?"` is a postcode pattern that a human has to know means Tehran; a zone naming a
division says so. That is a real gain, and it is a different argument from the one #554 makes.

### F3 — `User.phone` is doing two jobs, and #557's diagnosis is exactly right

```prisma
phone           String?   @unique
phoneVerifiedAt DateTime?
```

One column is the **unique, verified OTP login identifier** and the number a courier rings. Those
want opposite rules: one must be unique and verified, the other must be allowed to repeat and need
not be verified at all. The fix must not touch the identity column, and the whole risk of this issue
is that it will be "simplified" into doing so.

### F4 — 🟢 The tree is already built in this repository, under another name

M54's hardest-sounding component is `Term`'s tree with a different table name:

| M54 needs                      | Already in `main`                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| a self-referencing hierarchy   | `Term.parentId` + `TermChildren`                                                                                   |
| an ancestor path in one query  | a **materialized `path`** + `depth`                                                                                |
| a cycle refused at any depth   | `isWithinSubtree` — a prefix test, so depth is irrelevant to it                                                    |
| a bounded depth                | `assertDepth` / `MAX_TERM_DEPTH`                                                                                   |
| moving a node with its subtree | `reparentTerm` — rebuilds the whole subtree's path by prefix replacement, and shifts descendant depth by one delta |
| subtree reads                  | `descendantsOf` / `includeSubtree`                                                                                 |

**This is the single biggest de-risk available to this milestone, and the DoD requires it be taken:**
if the division tree does not reuse this machinery, the merge request says why.

### F5 — 🟢 Both attachment points the owner named are already plugin seams

- **Coupons.** `src/services/coupon/rules/gates.ts` registers rules through
  `registerRule({ type, kind, validate, evaluate })` — `MIN_TOTAL`, `MIN_ITEMS`, `SCOPE`, `WINDOW`,
  `USAGE_LIMIT`, `AUDIENCE`, `CUSTOMER_ALLOWLIST`. A destination gate is **a new registered rule**:
  no migration, no engine change. `CouponRulebookVersion.rules` is `Json`, so the rulebook needs no
  schema change either.
- **Shipping.** `zone-match.ts` is **pure**, takes a `Destination` and a `MatchableZone`, ranks four
  specificities and reports the winning level. A division level is a fifth rank in a pure function
  with an existing test suite.

Neither integration requires opening the feature that consumes it. That is what makes the owner's
"connect future work to it" realistic rather than aspirational.

### F6 — `Province` has exactly one consumer, and `Country` is load-bearing for a binding client rule

`prisma.province` is read in **one place** — `reference.repository.ts:14`, a `findMany` for an
address-form dropdown. Nothing else references the model. (`order-composition.ts`'s `shipTo.province`
is the free-text string on `Address`, not the model.)

`Country` is the opposite. `Country.code` is a primary key referenced by `Province.countryCode`, and
`Country.isEu` drives `tax-context.service.ts`'s union set and `shipping.service.ts`'s
`isUnionMember` — which is the **VAT treatment and the EU-free-shipping rule**, both binding client
rules. It is not a place table that happens to be there; it is customs reference data.

This asymmetry decides D54.2.

---

## What Quark actually did — and why the issue's own sketch is not it

#554 proposes weighing _"Quark's own second answer: ONE `Division` table with a `type` and a
self-referencing parent."_ The knowledge base says Quark did not choose between the two. It shipped
**three** overlapping mechanisms:

1. **Nine geography models** — `Continent`, `Country`, `Province`, `City`, `Town`, `Village`,
   `Neighbourhood`, `Division`, `MapLink`. Seven of them carry **25 fields, 18 own electors and 21
   own resources each** (`18-quark-api-surface.md:150-170`).
2. **A unified `Division` table** beside them, with coordinates and `title_en`/`title_fa`.
3. **A denormalised ancestor stamp on the consuming row.** `content_posts` carries
   `continent_id / country_id / province_id / city_id / neighbourhood_id` as five columns — the
   `DivisionFeature` (`16-legacy-cms-db-study.md:22`).

And the cost is on the record: **192 of Quark's 207 elector definitions exist to filter by these
levels**, singular and plural, on every model that references a place. The gap analysis calls it
_"by a wide margin the most invested-in idea in that whole surface."_

**So the useful question is not "ladder or tree". It is which of the three to take.**

| Quark's mechanism               | Ours                                | Why                                                                                                                                                                                                      |
| ------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the unified tree                | ✅ **take it**                      | one table, one set of rules, and depth becomes data rather than a migration per level                                                                                                                    |
| the denormalised ancestor stamp | ✅ **take the idea, not the shape** | it is what makes "orders in this province" one indexed query instead of a recursive walk — but as **one materialized `path` column**, not five FK columns. Strictly better and already proven on `Term`. |
| nine models · 192 electors      | ❌ **decline**                      | this is the shape the owner's own grievance list is about: capability delivered by multiplication. The tree plus a path prefix answers the same questions with one table and one index.                  |

The `DivisionFeature` insight is the one worth stealing outright, and it is easy to miss because it
looks like sloppy denormalisation. It is not: **a place question is always "is this inside that",
and a materialized path turns that into a prefix comparison** — the same operation `isWithinSubtree`
already performs, on the same kind of column, in this repository, today.

---

## Technical research

| Finding                                                                                                                                                                                                                                                               | What it decides                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A self-referencing adjacency list with a **materialized path** is the standard shape for a shallow, read-heavy hierarchy: writes touch a subtree, reads are a prefix scan on one index. It is what this repo already chose for `Term` and what Quark's `Division` is. | D54.1. Nothing here needs `ltree`, a closure table, or nested sets — those pay off at depths and write rates a geography table does not have.                       |
| Administrative depth is **not uniform across countries**. Iran runs ostan → shahrestan → bakhsh → dehestan; Italy runs regione → provincia → comune; several countries have no province tier at all.                                                                  | The argument against a typed ladder, and it is decisive: a ladder means **a migration for every level the next country needs**. A tree makes depth a data question. |
| ISO 3166-2 is the interoperable identifier for a first-level subdivision and is what `ShippingZone.regionCodes` already stores.                                                                                                                                       | D54.3 — a `Division` carries an optional ISO code, so existing zones keep matching and the tree does not become a private vocabulary.                               |
| A gazetteer is large: a worldwide place database runs to hundreds of thousands of rows, while the countries a shop actually ships to run to thousands.                                                                                                                | D54.6 — seed by shipping footprint, not by completeness, with the source and its licence recorded.                                                                  |

---

## Decisions

### D54.1 — 🔴 One `Division` table: self-referencing, typed level, materialized path

**The owner's decision, 2026-09-05**, and the evidence above supports it. `Division` carries:
`parentId`, a `level` enum (`CONTINENT | COUNTRY | PROVINCE | CITY | TOWN | NEIGHBOURHOOD`), a
materialized `path` and `depth`, `latitude`/`longitude`, an optional ISO code, and per-locale names
through the existing `Translation` mechanism.

**Every tree rule is `Term`'s, reused:** the cycle guard is a path-prefix test, the depth cap is
declared and enforced, a reparent rebuilds the subtree's paths by prefix replacement.

One rule is M54's own: **a child's `level` must be deeper than its parent's**, but need not be the
next one down — so a country with no province tier holds cities directly, which is the whole reason
this is a tree.

### D54.2 — `Country` stays. `Province` is retired into the tree.

Not symmetry — F6. `Country` is customs reference data whose `isEu` flag drives VAT treatment and the
EU-free-shipping rule; retiring it would put a binding client rule through a migration for no gain. A
`Division` at `COUNTRY` level carries `countryCode` referencing it, so the tree covers all six levels
while country **attributes** keep exactly one home. That is one source per fact, not two.

`Province` is a lookup list with a single consumer and no dependents. It is duplicated by the tree
outright, and **a milestone that adds without retiring leaves a second place that knows what a place
is** — the M58 T58.8 rule. T54.8 retires it.

### D54.3 — An address keeps its free text **and** gains `divisionId`

Additive, both live. Existing rows are untouched, nothing breaks while a backfill runs, and the
free-text columns remain what the user typed — which is evidence, and worth keeping even after a
division is resolved. Which one wins where a read needs one answer is stated per read, not left to
whichever the mapper touches first.

### D54.4 — `UserPhone` is contact data. `User.phone` is identity and is not touched.

A new model with the user, an E.164 number, a country code, a label, `verifiedAt` and `isPrimary`.
**No unique constraint across users** — two people sharing a landline is the case that motivates it.
`Address` may reference one, because "which number should the courier ring" is a per-delivery
question.

🔒 A phone number is personal data: `personal-data.ts` classifies it for export and erasure, and it
goes on the never-send list for external providers.

### D54.5 — The two integrations are **gates**, not new subsystems

A `DESTINATION_DIVISION` coupon gate registered through `registerRule`, and a fifth specificity in
`zone-match.ts`. Both evaluate by **path prefix**: a rule naming Tehran province matches an address in
a Tehran neighbourhood because the address's division path starts with the province's. One
comparison, one index, no recursion, and the same operation in both places.

### D54.6 — Seed to **province** only. Everything below it is an operator action.

**The owner's answer to Q54.1/Q54.2, 2026-09-05.** Continents, countries and provinces — a few
thousand rows — and nothing below. The `level` enum still declares all six tiers, because extending
an enum is cheap and seeding a tier is what costs.

**The corollary is the important half:** if the seed stops at province, then every city, town and
neighbourhood the business ever needs arrives **through the admin panel**. That makes T54.4 a
first-class task rather than a supporting one, and it changes what "done" means for it — an operator
must be able to add a node under any parent, at any legal level, and have its path and depth derived
for them.

The source, its licence and the retrieval date are recorded in the seed file. A gazetteer without a
provenance line is one nobody dares refresh — and, as #711 shows, the licence line is the one that
turns out to matter.

---

## Entry criteria

- [ ] Worktree provisioned; databases and Redis allocated; harness green and naming this lane's database.
- [ ] Rebased onto `origin/main`; **`npm ci`, `prisma generate` and `node scripts/vendor/renderer.mjs`
      all re-run.** Three artefacts live outside the tree — installed packages, the generated client,
      the vendored renderer — and each one presents, when stale, as somebody else's feature being
      broken. This session hit all three in one afternoon.
- [x] Owner approval of this breakdown, and of **D54.2** (retiring `Province`) specifically.
- [ ] Owner answers **Q54.1** (depth) and **Q54.2** (which countries seed) before T54.7.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs covered by tests; every new guard verified against deliberately broken code, the
   break recorded in `docs/mr/<branch>.md`.
2. The ten-command gate green locally — each command unpiped, its own exit code read.
3. 🔴 **The tree machinery is `Term`'s, reused.** If any part could not be, the merge request says
   which and why. A second tree implementation in this codebase is a milestone failure, not a detail.
4. 🔴 **Nothing that existed still works differently.** Every existing address read, shipping quote
   and coupon redemption behaves exactly as before for data that has no division. Adoption is
   invisible until somebody resolves one.
5. 🔴 **`Province` is retired, not merely superseded** — the model gone, its one consumer moved, and
   the migration reversible.
6. 🔒 `UserPhone` and `Division` are declared in **every** standing registry — `scoped-tables.ts`,
   `personal-data.ts`, `retention/policy.ts`, `history/registry.ts` — **plus row factories in
   `organization-leakage-matrix.test.ts`**.
7. 🔒 A phone number never reaches an external provider that has not been given one deliberately.
8. No AI trace.

---

## Task dependency order

```
T54.1  UserPhone                      ── independent, small, high priority. Do it first: it ships value
                                          on day one and shares nothing with the geography chain.
T54.2  Division schema + registries   ── the foundation
   └── T54.3  Tree rules, reused      ── deps T54.2
          ├── T54.4  Admin CRUD       ── deps T54.3
          ├── T54.5  Address.divisionId ── deps T54.3
          │      ├── T54.6  Shipping zone level   ── deps T54.5
          │      └── T54.7  Coupon destination gate ── deps T54.5
          └── T54.8  Retire Province  ── deps T54.4 (its dropdown must move first)
T54.9  Seed + provenance              ── deps T54.2; needed by T54.5's tests
```

**Effort roll-up:** S×1 · M×5 · L×3 → **L**. T54.3 is L only because it is the task that must prove
it reused rather than rewrote; T54.9 is L because data sourcing always is — and now carries #711.

---

### T54.1 — `UserPhone`: contact numbers, and the identity column left alone `effort:S` · deps: none

**Goal / why:** the smallest task here and the one with a `priority::high` label. Today a second
number goes in a free-text note where nothing can dial it, and the `@unique` constraint produces
collisions that surface as a save error on an unrelated form.

**Personas:** 🔒 security · 🗄️ data · 🔌 API

**Current state:** `User.phone String? @unique` + `phoneVerifiedAt` — one column doing identity and
contact at once.

**Target state:** `UserPhone` many-to-one; `User.phone` **byte-for-byte unchanged**.

**Affected files (likely):** `prisma/schema.prisma`, `prisma/migrations/<ts>_m54_user_phones/`,
`src/services/privacy/personal-data.ts`, `src/services/authz/scoped-tables.ts`,
`src/routes/account/me-*.routes.ts`, `test/integration/organization-leakage-matrix.test.ts`

**Sub-tasks:**

- [ ] `UserPhone` in `prisma/schema.prisma`: `userId`, `number` (E.164), `label`, `isPrimary`,
      `verifiedAt`, with `@@unique([userId, number])` — per user, never global.
- [ ] The additive migration; `User.phone` untouched in it.
- [ ] `Address.userPhoneId String?` with `onDelete: SetNull`, and the same-owner check in the service.
- [ ] Classify in `personal-data.ts` and declare in `scoped-tables.ts`, each with its reason.
- [ ] The leakage-matrix row factory (a scoped model with no factory is a row the matrix skips).
- [ ] `/me` read + write endpoints, and the primary-swap in one transaction.

**Acceptance Criteria:**

1. **Given** two different users, **when** each adds the **same** number as a contact, **then** both
   are stored. This is the motivating case and it is the first test.
2. 🔴 **Given** `User.phone`, **then** it is **unchanged**: still `@unique`, still the OTP login
   identifier, still governed by `phoneVerifiedAt`. A test asserts the OTP login path is untouched.
3. **Given** a contact number, **then** it is stored E.164-normalised, and a malformed number is
   refused with a specific error naming the expected format.
4. **Given** a user's numbers, **then** at most one is `isPrimary`, enforced so that setting a new
   primary clears the old one **atomically** — not by two writes that can interleave.
5. **Given** a user with no numbers, **then** reads return an empty list, not a 404.
6. **Given** an `Address`, **then** it may reference one of that user's numbers, and referencing
   **another user's** number is refused.
7. **Given** the referenced number is deleted, **then** the address survives with a null reference —
   deleting a phone number must never delete an address.
8. 🔒 **Given** `personal-data.ts`, **then** `UserPhone` is classified with its reason, and both the
   export and the erasure paths include it. Asserted by the existing right-of-access test, not by
   reading the map.
9. 🔒 **Given** any external provider call, **then** a contact number is not included unless that
   provider was deliberately given one. A test asserts the never-send list covers the new model.
10. **Given** a contact number, **then** whether it can be verified at all is an **explicit
    decision** in the doc comment. `verifiedAt` existing does not oblige a verification flow in this
    milestone; leaving it always-null is acceptable and must be said.

**Definition of Done:**

- [ ] All ACs verified; AC 1 and AC 2 are the two that matter and are named in the merge request.
- [ ] Registries declared with reasons; leakage-matrix row factory present.
- [ ] Sabotage: add `@unique` to the new number column and watch AC 1 fail.
- [ ] No AI trace.

**Test notes:** Unit for the E.164 normaliser (AC 3) and for the primary-swap being one statement (AC 4).
Integration for AC 1 — two users, one number, both stored — and for AC 6/7, where the cross-user
reference must be refused and the delete must leave the address standing. The OTP path (AC 2) is
covered by running the **existing** auth suite untouched: a new test asserting login still works is
weaker evidence than the old ones still passing.

**Risks / edge cases:** the plausible wrong move is "simplify" by making `User.phone` the primary `UserPhone` row.
That merges identity and contact again, which is the entire defect.

---

### T54.2 — The `Division` model and every registry that must know `effort:M` · deps: none

**Goal / why:** one table, and the columns that make a place queryable rather than storable.

**Personas:** 🏗️ architect · 🗄️ data · 🌐 i18n

**Current state:** there is no tree. `Province` (`schema.prisma:2360`) is a flat two-column list under
`Country`, and `Address` stores `city` and `province` as free text (`schema.prisma:606`). Nothing in
the schema can express "this neighbourhood is inside that city".

**Target state:** one `Division` model — self-referencing, `path`-indexed, level-typed — that both the
seed and the admin panel write, and that `Address`, `ShippingZone` and the coupon gate can point at.

**Affected files (likely):** `prisma/schema.prisma`, `prisma/migrations/<ts>_m54_divisions/`,
`src/services/privacy/personal-data.ts`, `src/services/authz/scoped-tables.ts`,
`src/services/retention/policy.ts`, `src/services/history/registry.ts`,
`test/integration/organization-leakage-matrix.test.ts`

**Sub-tasks:**

- [ ] The `DivisionLevel` enum — the six levels, declared whole even though the seed stops at three.
- [ ] The model, with the `path` and `(parentId, sortOrder)` indexes the reads in T54.4 need.
- [ ] The CHECK constraint on the coordinate ranges, written in the migration's raw SQL.
- [ ] The four registry declarations, each with the reason in the entry, not in a commit message.
- [ ] The leakage-matrix row factory.

**Acceptance Criteria:**

1. **Given** the model, **then** it carries `parentId` (self, nullable), `level`, `path`, `depth`,
   `latitude`, `longitude`, an optional ISO code and an organisation scope decision.
2. **Given** `level`, **then** it is a Prisma enum, and the doc comment states that **a child's level
   must be deeper than its parent's but need not be the next one down** — a country with no province
   tier holds cities directly, and that is the reason this is a tree.
3. **Given** a `COUNTRY`-level division, **then** it carries `countryCode` referencing `Country`, so
   D54.2's split (the tree owns places, `Country` owns customs attributes) is enforced by an FK and
   not by convention.
4. **Given** coordinates, **then** they are nullable — most neighbourhoods will not have them on day
   one, and a NOT NULL here would make the seed impossible.
5. **Given** latitude and longitude, **then** their ranges are checked **in the database**
   (−90..90, −180..180), on the `report_schedules` CHECK-constraint precedent.
6. **Given** per-locale names, **then** they use the existing `Translation` mechanism and this model
   does not carry `nameEn`/`nameFa` columns. Quark's `title_en`/`title_fa` is the shape to decline —
   two languages hard-coded is how a third becomes a migration.
7. 🔒 **Given** `scoped-tables.ts`, **then** `Division` is declared, and the decision is
   **`instance`-scoped with its reason** — geography is reference data, like countries and
   currencies, and an organisation does not own Milan.
8. 🔒 **Given** `personal-data.ts`, **then** `Division` answers explicitly. A place is not personal
   data; an address's _link_ to one is, and that lives on `Address`. Saying so is the point.
9. **Given** `retention/policy.ts` and `history/registry.ts`, **then** both answer, and a deliberate
   "no retention" carries its reason.
10. **Given** the migration, **then** it is additive and reversible and touches no existing row.

**Definition of Done:**

- [ ] All ACs verified; AC 5 by raw-SQL writes that bypass the service.
- [ ] Every registry entry carries its reason.
- [ ] No AI trace.

**Test notes:** Unit is thin here — the value is in the constraints. Integration writes latitude 91 with
raw SQL to prove AC 5 lives in the database and not in a Zod schema a second writer would bypass, and
asserts the four registry tests fail by name when an entry is removed. The `Translation` decision
(AC 6) is asserted by there being no `name_en`/`name_fa` column, which a schema test can state.

**Risks / edge cases:** the tempting shortcut is `nameEn`/`nameFa` columns because the seed has exactly two
languages. That is Quark's shape and the reason M27 exists; the third language then costs a migration
and every reader. The second is scoping `Division` per organisation "in case a tenant wants its own
places" — geography is reference data, and the day a tenant needs a private place is the day for a
different model, not for making Milan tenant-owned.

---

### T54.3 — 🔴 The tree rules, **reused** from `Term` and not rewritten `effort:L` · deps: T54.2

**Goal / why:** this is the task the milestone is judged on. Every rule it needs already exists,
tested, in `src/services/taxonomy/term-validation.ts` and `taxonomy.repository.ts`. Writing a second
copy would be the exact failure `model-copy.ts`'s own doc comment describes: a mechanism that works
and is invisible to the milestone that needs the eleventh case.

**Personas:** 🏗️ architect · 🧪 test

**Current state:** `term-validation.ts` — `assertDepth`, `assertSameTaxonomy`, `isWithinSubtree`,
`MAX_TERM_DEPTH`; `taxonomy.repository.ts` — `reparentTerm` rebuilding a subtree's paths by prefix
replacement and shifting descendant depth by one delta.

**Target state:** the path/cycle/depth rules live in **one** shared place both taxonomy and geography
call, or geography calls taxonomy's directly. Which of the two, and why, is the task's design output.

**Affected files (likely):** `src/services/taxonomy/term-validation.ts`, `src/repositories/taxonomy/taxonomy.repository.ts`
(or wherever `reparentTerm` lands after the extraction), the new geography service/repository,
`test/unit/tree-rules-shared.test.ts`

**Sub-tasks:**

- [ ] Decide, and write down, whether geography calls taxonomy's helpers or both call an
      extracted module. One paragraph in the doc comment; the decision is the deliverable.
- [ ] Move or expose `assertDepth`, the path-prefix cycle check and the subtree reparent.
- [ ] The structural test that fails when a second implementation appears.
- [ ] The level-skip rule (AC 4) — the one rule geography adds that taxonomy has no use for.
- [ ] The delete behaviour, declared in the doc comment before it is implemented.

**Acceptance Criteria:**

1. 🔴 **Given** the finished code, **then** there is **one** implementation of the path-prefix cycle
   check, the depth assertion and the subtree reparent in the repository. A structural test asserts
   it — a duplicated tree is a defect a reviewer will not see in a diff.
2. **Given** a reparent that would form a cycle, **then** it is refused, at depth 1, 2 **and** 3+.
3. **Given** a child whose `level` is not deeper than its parent's, **then** it is refused naming
   both levels.
4. **Given** a child whose level skips a tier (a city directly under a country), **then** it is
   **accepted** — and this has its own test, because it is the behaviour a reader will assume is a bug.
5. **Given** a node moved to a new parent, **then** its whole subtree's `path` and `depth` are
   rebuilt in one transaction, and a test moves a three-level subtree and checks every descendant.
6. **Given** a declared maximum depth, **then** it is enforced and the error names the limit.
7. **Given** a division with children, **when** it is deleted, **then** the behaviour is **declared**
   in the doc comment and tested — and the declaration is made deliberately, not inherited from
   whatever `onDelete` was typed first. See T54.1's sibling lesson in #431: an implemented behaviour
   with no declaration is indistinguishable from an accident.
8. **Given** an address pointing at a division that is deleted, **then** the address survives. A
   place disappearing must never delete somebody's address.

**Definition of Done:**

- [ ] All ACs verified; AC 1 by a structural test; AC 2 by sabotage at three depths.
- [ ] The merge request states which parts of `Term`'s machinery were reused, and for anything that
      could not be, why.
- [ ] No AI trace.

**Test notes:** Unit for every rule at three depths, since a cycle check that works at depth 1 and fails
at depth 3 is the classic version of this bug. Integration for AC 5 — move a three-level subtree and
assert **every** descendant's `path` and `depth`, not the root's. AC 8 is an integration test that
deletes a division an address points at and reads the address back.

**Risks / edge cases:** the shared-abstraction move can go too far. Extracting a generic "tree service" that both
must bend to is worse than geography calling taxonomy's helpers directly. The test in AC 1 asks for
_one implementation_, not _one abstraction_.

---

### T54.4 — Administering the tree `effort:M` · deps: T54.3

**Goal / why:** the seed stops at `PROVINCE` (D54.6), so this task is not the administrative convenience
it looks like — it is **the only mechanism by which the tree ever grows**. Without it the milestone
ships a three-level gazetteer that can never gain a city.

**Personas:** 🎛️ admin · 🔌 API · 🔒 security · 🌐 i18n

**Current state:** no endpoints exist. `Province` is readable through `GET /countries/:code/provinces`
(`src/routes/reference/reference.routes.ts:52`) and writable by nothing but the seed.

**Target state:** a full admin surface — create, edit, move, reorder, delete and search — gated by a
declared capability, with per-locale names through `Translation`, and every derived column
(`path`, `depth`) computed rather than accepted.

**Affected files (likely):** `src/routes/admin/divisions.routes.ts`, `src/controllers/admin/admin-divisions.controller.ts`,
`src/services/geo/division-admin.service.ts`, `src/repositories/geo/division.repository.ts`,
`src/services/authz/catalog.ts`, `src/services/authz/legacy-aliases.ts`,
`src/routes/admin/index.ts`, `src/plugins/swagger.plugin.ts`, `src/i18n/messages/{en,fa}/geo.ts`

**Sub-tasks:**

- [ ] The `divisions` resource in `catalog.ts` **and** the capability that expands to it — both,
      because a resource nothing expands to answers 403 to everybody (#691).
- [ ] Create / update / delete, with `path` and `depth` derived server-side.
- [ ] Move, delegating to T54.3's reparent — never a second implementation.
- [ ] Reorder per sibling set, on `Term`'s precedent.
- [ ] Search by per-locale name, returning each hit with its ancestor path.
- [ ] Bounded list reads, paginated per the M25 contract.
- [ ] The new i18n domain file plus its two `index.ts` entries.

**Acceptance Criteria:**

1. **Given** a caller without the capability, **then** every write endpoint refuses; **given** a
   super-admin, **then** every one is reachable. Both asserted — AC 1's first half passing proves
   nothing alone (#691).
2. **Given** a resource key for divisions, **then** it is declared in the catalogue **and** expanded
   to by at least one capability. A resource nothing expands to answers 403 to everyone, including a
   super-admin, and every "unauthorised actor refused" test passes more easily than it should.
3. **Given** a read of a large tree, **then** it is bounded — a country with fifty thousand
   neighbourhoods does not return them all unpaginated.
4. **Given** a search by name, **then** it matches per-locale names and returns each hit **with its
   ancestor path**, because "Springfield" alone is not an answer.
5. **Given** the reorder of siblings, **then** it is per sibling set and not global, on `Term`'s
   precedent.
6. **Given** a division created under a parent, **then** its `path` and `depth` are derived, never
   supplied by the caller.
7. 🔴 **Given** the seed stops at `PROVINCE` (D54.6), **then** an operator can create a node at **any**
   level under any legal parent through the panel — a city under a province, a neighbourhood under a
   city, and a city directly under a country where no province tier exists. This is not a nice-to-have
   in this milestone: it is the **only** path by which the tree grows past what was seeded.
8. **Given** an operator creating a node, **then** they supply a name, a level and a parent, and
   optionally coordinates — and nothing else. Path, depth and ordering are the system's job, and an
   endpoint that accepts a caller-supplied `path` is a defect (AC 6).
9. **Given** the panel's create and edit forms, **then** per-locale names are editable through the
   same `Translation` mechanism the rest of the admin uses, not a second one.
10. **Given** a node with children, **when** an operator moves it, **then** the panel move goes
    through T54.3's reparent — one transaction, whole subtree — and a partial move is impossible.

**Definition of Done:**

- [ ] All ACs verified; AC 1 asserted in **both** directions and AC 2 by a permission-registry test.
- [ ] AC 7 has a test that creates a city under a province, a neighbourhood under a city, **and** a
      city directly under a country — the three shapes the seed cannot produce.
- [ ] Sabotage: accept a caller-supplied `path` and watch AC 6 fail.
- [ ] Endpoints registered in the router and in Swagger; `npm run gen:inventory && npm run gen:bundles`
      run and committed with the change.
- [ ] en/fa parity green for the new domain file.
- [ ] No AI trace.

**Test notes:** Endpoint tests per the `endpoint-testing` skill for all six verbs, including the
unauthorised-and-authorised pair on each. Integration for AC 3's bound — seed a wide sibling set and
assert the response is paginated rather than complete. AC 4's ancestor path is worth a test with two
same-named nodes under different parents, because that is the case that makes the feature necessary.

**Risks / edge cases:** the reorder is the one to get wrong: a global `sortOrder` looks simpler and makes
inserting a node anywhere renumber the world. `Term` already solved this per sibling set and the
answer is to copy it. The second risk is a search that returns bare names — shipped once, it will be
reported as a bug within a week.

---

### T54.5 — `Address.divisionId`, beside the free text `effort:M` · deps: T54.3

**Goal / why:** an address that names a place the system understands is what makes every downstream task
possible — the zone in T54.6, the coupon gate in T54.7, and any report grouped by region. Doing it
**beside** the free text rather than instead of it is what keeps the milestone additive.

**Personas:** 🗄️ data · 🔒 security · 🛒 commerce

**Current state:** `Address` (`schema.prisma:606`) carries `city String`, `province String?` and
`countryCode String` as free text. `order-composition.ts:334` feeds `shipTo.province` into the zone
resolver as `regionCode`, so the free text is already load-bearing at checkout.

**Target state:** `Address.divisionId String?` with `onDelete: SetNull`, the free-text columns retained,
and one written rule for which answers a reader that needs a single value.

**Affected files (likely):** `prisma/schema.prisma`, `prisma/migrations/<ts>_m54_address_division/`,
`src/services/order/order-composition.ts`, `src/services/shipping/quote.ts`,
`src/routes/account/me-addresses.routes.ts`, `src/services/privacy/personal-data.ts`

**Sub-tasks:**

- [ ] The nullable FK and its index; `SetNull`, never `Cascade`.
- [ ] The doc comment stating the precedence between the resolved division and the free text (AC 3).
- [ ] Optional division on the address write endpoints, validated against the tree.
- [ ] A path-prefix helper the reports in AC 6 use, so grouping is one query.

**Acceptance Criteria:**

1. **Given** an existing address with no division, **then** every read, quote and order path behaves
   **exactly** as before. This is the compatibility AC and it has tests on each of those three paths.
2. **Given** an address with a division, **then** its ancestor path is available for grouping in one
   query, without walking parents.
3. **Given** a resolved division, **then** the free-text `city`/`province` columns are **kept**, and
   the doc comment states which wins where a read needs one answer.
4. **Given** the division is deleted, **then** the address survives with a null reference (T54.3 AC 8).
5. 🔒 **Given** organisation narrowing, **then** an address's division does not become a channel to
   read places another organisation curated — trivially satisfied by D54.1's instance scope, and
   asserted so the scope decision is load-bearing rather than incidental.
6. **Given** a report grouping orders by province, **then** it works through the path prefix and its
   query count does not scale with the tree's depth.

**Definition of Done:**

- [ ] All ACs verified; **AC 1 first and by name in the merge request** — it is the whole
      compatibility argument and it has one test on each of the read, quote and order paths.
- [ ] Sabotage: change `SetNull` to `Cascade` and watch AC 4 fail with an address that vanished.
- [ ] `personal-data.ts` re-checked: the link is on a personal record, so the classification is
      revisited rather than assumed unchanged.
- [ ] No AI trace.

**Test notes:** Integration is where this task lives. The compatibility trio for AC 1 — an address with a
null division read back, quoted, and turned into an order — is the suite that must be written before
the column exists, so it is known to pass **before** the change and asserted to still pass after. AC 6
is a query-count assertion, not a correctness one: group a hundred orders and assert the count does
not scale with tree depth.

**Risks / edge cases:** the seductive move is to backfill `divisionId` from the free-text `city` by matching
names. It will match "Springfield" to the wrong Springfield, and a wrong address is worse than a null
one. The backfill, if any, is a separate deliberate task with a review step — not part of this
migration.

---

### T54.6 — A shipping zone that can name a place `effort:M` · deps: T54.5

**Goal / why:** F2 corrected the premise: this is not about expressing a rate that could not be
expressed, it is about expressing it in a form a human can read and audit. A zone matching `"1001?"`
requires somebody to know that means Tehran.

**Personas:** 🛒 commerce · 🎛️ admin · 🏗️ architect

**Current state:** `src/services/shipping/zone-match.ts` matches a `Destination` against zones at four
levels — `postcode` (4) → `region` (3) → `country` (2) → `union` (1) — most specific wins, and the
matched level is reported so the quote can name it. `ShippingZone` (`schema.prisma:3232`) holds
`countryCodes`, `regionCodes`, `postcodePatterns` and `matchesUnion`.

**Target state:** a fifth way to name a destination — a division id — matched by path prefix, slotted into
the existing specificity ladder at a declared rank, with `zone-match.ts` still pure.

**Affected files (likely):** `src/services/shipping/zone-match.ts`, `prisma/schema.prisma` (`ShippingZone.divisionIds`),
`src/services/shipping/shipping-admin.service.ts`, `src/services/order/order-composition.ts`
(populating `Destination`), `src/services/shipping/shipping-engine.test.ts`

**Sub-tasks:**

- [ ] `ShippingZone.divisionIds String[]`, defaulted empty so every existing zone is unchanged.
- [ ] `Destination.divisionPath: string | null`, resolved upstream exactly as `isUnionMember` already is.
- [ ] The prefix comparison and its rank in `SPECIFICITY_RANK`, with the reason for the rank written
      beside it.
- [ ] Depth as the tie-break between two matching division zones (AC 5).
- [ ] The admin surface for picking divisions on a zone.

**Acceptance Criteria:**

1. **Given** `zone-match.ts`, **then** it stays **pure** and its existing four levels behave
   identically. The existing suite passes unchanged, and that is asserted before anything is added.
2. **Given** a zone naming a division, **then** it matches any destination whose division path has
   that division as a prefix — one comparison, no recursion.
3. **Given** a zone naming a division **and** a zone naming a postcode pattern that both match,
   **then** the declared precedence applies and the resolved level is reported, as the existing four
   already are. Where "division" sits among the five is an explicit decision with its reason.
4. **Given** a destination with **no** division, **then** matching falls back to exactly today's
   behaviour.
5. **Given** two divisions at different depths both named by zones, **then** the **deeper** one wins —
   a neighbourhood rule beats a province rule, which is what "most specific wins" already means here.
6. **Given** the union and EU-free rules, **then** they are untouched: they read `Country.isEu`, which
   D54.2 deliberately left where it was.

**Definition of Done:**

- [ ] All ACs verified; **AC 1 by running the existing `shipping-engine.test.ts` unchanged**
      before anything is added, and again after.
- [ ] The rank decision (AC 3) is argued in the doc comment, not just implemented.
- [ ] Sabotage: rank division below `country` and watch AC 5's deeper-wins test fail.
- [ ] `zone-match.ts` still takes no repository and performs no I/O — asserted structurally.
- [ ] No AI trace.

**Test notes:** Unit, and almost entirely so — this module is pure and that is its value. The matrix
worth writing out: division-only, division + postcode, two divisions at different depths, division +
union, and a destination with no division at all. The last is AC 4 and is the regression that would
otherwise be found by a customer.

**Risks / edge cases:** resolving the division path inside `zone-match.ts` would be the easy way to write it and
would end the module's purity, which is the property the whole shipping engine's testability rests
on. The path is resolved upstream and injected, the way `isUnionMember` already is — the precedent is
in the file.

---

### T54.7 — A coupon that can gate on where it is going `effort:M` · deps: T54.5

**Goal / why:** "free shipping to Tehran" is the promotion every shop asks for, and today the rulebook can
only say "to Iran". The gate is small; what makes it worth a task is that it must be registered
through the existing seam and frozen with the published version like every other rule.

**Personas:** 🛒 commerce · 🔌 API · 🧪 test

**Current state:** `registerRule({ type, kind: "gate", validate, evaluate })` in
`src/services/coupon/registry.ts`; the gates live in `src/services/coupon/rules/gates.ts`.
`CouponContext` (`src/services/coupon/types.ts:39`) carries `destinationCountry: string | null` —
**country only, and null in the cart until checkout sets it**.

**Target state:** a `SHIP_TO_DIVISION` gate registered like its neighbours, reading a division path added
to `CouponContext` beside `destinationCountry`, refusing rather than passing when it cannot evaluate.

**Affected files (likely):** `src/services/coupon/rules/gates.ts`, `src/services/coupon/types.ts`,
`src/services/coupon/coupon-cart.service.ts` (populating the context),
`src/services/coupon/engine.test.ts`, `src/i18n/messages/{en,fa}/*` (the refusal reason key)

**Sub-tasks:**

- [ ] `destinationDivisionPath: string | null` on `CouponContext`, documented in the same voice as
      `rulebookRedemptions` and `inAudience` — including what `null` means and why it refuses.
- [ ] The gate, its `validate`, and its translatable reason key.
- [ ] The declared answer for a cart with no address yet (AC 3).
- [ ] The declared answer for deleting a division a published rulebook names (AC 5).

**Acceptance Criteria:**

1. **Given** `registerRule`, **then** the destination gate is registered through it and the engine is
   **not modified**. If the engine had to change, the merge request says what the seam could not
   express.
2. **Given** a rulebook naming a division, **then** a cart shipping to a descendant of it passes and
   one outside it fails with a specific, translatable reason key — on the existing gates' pattern.
3. **Given** a cart with **no** shipping address yet, **then** the gate's behaviour is **declared**:
   it should not silently pass. A gate that cannot evaluate must say so rather than default to `ok`.
4. **Given** a rulebook version published with a division rule, **then** it is frozen with the
   version like every other rule — a later reorganisation of the tree does not retroactively change
   what a redeemed coupon meant.
5. **Given** a division named by a published rulebook, **when** somebody tries to delete it, **then**
   the behaviour is declared and tested. Silently voiding live coupons is the failure to avoid.
6. **Given** the gate's config, **then** `validate` refuses a malformed one at authoring time, not at
   redemption time.

**Definition of Done:**

- [ ] All ACs verified; AC 1 by the engine's own file being untouched in the diff.
- [ ] AC 3 is the one that must not be defaulted: a test asserts the gate **refuses** on a null path,
      following `inAudience`'s written rule that an unasked question is not a passed one.
- [ ] AC 4 verified by publishing a version, editing the tree, and re-evaluating the frozen version.
- [ ] en/fa parity green for the new reason key.
- [ ] No AI trace.

**Test notes:** Unit on the gate in isolation, which is what the registry seam buys. The four cases:
inside the named division, outside it, a descendant several levels down (the point of the feature),
and a null path. Integration for AC 4 — freezing is a property of the rulebook version, and only an
integration test crosses that boundary.

**Risks / edge cases:** `destinationCountry` is null in the cart today, so a gate written against a
still-unpopulated path would appear to work in the cart and refuse everybody at checkout, or the
reverse. Populating the context is part of this task, not an assumption about it. The second risk is
copying `inAudience`'s null-refusal in shape but not in comment — the comment is what stops the next
reader "fixing" the refusal into a pass.

---

### T54.8 — Retire `Province` `effort:M` · deps: T54.4

**Goal / why:** the tree makes `Province` a second place that knows what a place is. M58 T58.8's rule
applies: **a milestone that adds without retiring produces the duplicate it was meant to remove.**
F6 makes this cheap — one consumer, no dependents.

**Personas:** 🗄️ data · 🏗️ architect · 🔌 API

**Current state:** `Province` has **three** real consumers and no more:
`src/repositories/reference/reference.repository.ts:14` (`prisma.province.findMany`),
`src/services/reference/reference.service.ts:27` (`getProvinces`), and the public route
`GET /countries/:code/provinces` (`src/routes/reference/reference.routes.ts:52`), plus
`prisma/seed/reference.ts`. `Country.provinces` is the relation.

**Target state:** the same public response, served from the tree; `Province`, its relation and its seed
gone; a structural test that keeps them gone.

**Affected files (likely):** `prisma/schema.prisma`, `prisma/migrations/<ts>_m54_retire_provinces/`,
`src/repositories/reference/reference.repository.ts`, `src/services/reference/reference.service.ts`,
`src/routes/reference/reference.routes.ts`, `prisma/seed/reference.ts`,
`src/plugins/swagger.plugin.ts:144` (the description mentioning provinces)

**Sub-tasks:**

- [ ] Repoint the repository at `Division` filtered to `PROVINCE` level under the country.
- [ ] Assert the route's response shape is byte-identical before dropping anything.
- [ ] The data migration into the tree, preserving ISO codes — **and its down migration**.
- [ ] Drop the model, the relation and the seed block.
- [ ] The structural test for AC 4, and update the Swagger description.

**Acceptance Criteria:**

1. **Given** `reference.repository.ts:14`'s province lookup, **then** it reads the tree instead, and
   its consumers' responses are **unchanged in shape**.
2. **Given** existing `provinces` rows, **then** the migration moves them into the tree at
   `PROVINCE` level under their country, preserving their ISO codes.
3. **Given** the migration, **then** it is reversible, and reversing it restores the table with its
   rows.
4. **Given** the finished branch, **then** `grep -r "prisma.province"` finds nothing outside the
   generated client — asserted by a structural test, not by having grepped once.
5. **Given** `Country.provinces`, **then** the relation is removed and `Country` keeps `code`, `name`,
   `region` and `isEu` — the customs attributes D54.2 deliberately left alone.

**Definition of Done:**

- [ ] All ACs verified; **AC 1 by a response-shape test written and passing before the model is
      dropped**, so the assertion is about the new reader rather than about the change having compiled.
- [ ] AC 3 verified by actually running the down migration on a seeded database and reading the rows
      back — a reversibility claim that has not been reversed is a claim.
- [ ] AC 4 is a structural test, not a grep somebody ran once.
- [ ] `npm run gen:inventory` re-run if the public route's shape moved at all.
- [ ] No AI trace.

**Test notes:** The response-shape test is the whole safety net and it belongs in `test/endpoint`. Add a
migration test that seeds `provinces`, migrates up, asserts the tree rows, migrates down, and asserts
the table is back with the same rows — the only form in which AC 3 is evidence.

**Risks / edge cases:** the reversibility AC is the one that will be skipped. A place migration that cannot be
undone is a place migration nobody will dare run on production.

---

### T54.9 — Seed the tree, and record where it came from `effort:L` · deps: T54.2

**Goal / why:** a tree with no data is a feature nobody can use on day one. This task fills it, and — more
importantly — records **where the data came from and under what licence**, so refreshing it a year
later is a task rather than an investigation.

**Personas:** 🗄️ data · ⚖️ legal/licensing · 🎛️ admin

**Current state:** `prisma/seed/reference.ts` seeds countries and provinces, and imports
`country-state-city` — a **GPL-3.0** package sitting in `dependencies`, which is #711 and is the
reason AC 7 exists.

**Target state:** continents, countries and the province tier for the countries the shop ships to, loaded
idempotently from a source whose name, licence and retrieval date are written in the seed file.

**Affected files (likely):** `prisma/seed/reference.ts` (or a new `prisma/seed/divisions.ts`),
`prisma/seed/data/` for the source extract, `package.json` if the dependency changes,
`test/integration/seed-divisions.test.ts`

**Sub-tasks:**

- [ ] 🔴 **First**, read #711's answer. If it is unanswered, stop and report — see AC 7.
- [ ] The provenance header: source, URL, licence, version, date retrieved.
- [ ] The loader, idempotent by `(parentId, level, code-or-name)`.
- [ ] Derive `path` and `depth` on insert; never trust the source for them.
- [ ] The declared re-seed policy for hand-edited rows (AC 4), written before it is coded.

**Acceptance Criteria:**

1. **Given** the seed, **then** continents and countries are complete, and levels below that cover
   **the countries the shop ships to** — Q54.2's answer, not the whole world.
2. **Given** the seed file, **then** it records the **source, its licence and the date retrieved**.
   A gazetteer with no provenance line is one nobody dares refresh.
3. **Given** the seed run twice, **then** it is idempotent — no duplicate rows, no orphaned children.
4. **Given** a re-seed after somebody has edited a division by hand, **then** the behaviour is
   declared: hand edits preserved, or overwritten with a warning. Silently discarding an operator's
   correction is the failure to avoid.
5. **Given** the seeded rows, **then** `path` and `depth` are correct for every one, asserted by
   walking a sample rather than trusting the loader.
6. **Given** coordinates in the source, **then** they are loaded; **given** none, **then** the row is
   still created (T54.2 AC 4).
7. 🔴 **Given** #711, **then** the seed does **not** depend on a GPL-3.0 package. Whichever of #711's
   three options the owner takes, T54.9 ships the one that was chosen — and if the decision has not
   been made when T54.9 starts, the task **stops and reports** rather than reproducing the existing
   dependency into new code. Extending a licensing exposure while it is under review is the one
   outcome that is worse than either answer.

**Definition of Done:**

- [ ] All ACs verified; AC 3 by running the seed twice in one test and asserting the row count.
- [ ] AC 5 by walking a sampled branch to its root and checking every `path` and `depth`, rather than
      trusting the loader that wrote them.
- [ ] 🔴 **AC 7 is a gate, not a criterion.** If #711 is open when this task starts, the task stops,
      reports, and ships nothing — extending a licensing exposure while it is under review is worse
      than either answer to it.
- [ ] The provenance block is present and names a real licence, not "public data".
- [ ] No AI trace.

**Test notes:** Integration, against a real database: seed, count, seed again, count again. A second test
edits a row by hand, re-seeds, and asserts whichever behaviour AC 4 declared — the test exists to pin
the declaration, so it is written after the decision and names it.

**Risks / edge cases:** licence. Several obvious sources are share-alike or non-commercial, and finding that out
after loading is expensive. Q54.3.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-54.1: `MapLink`** — Quark's ninth geography model, a stored map reference per place. Only
  worth it once something draws a map. · effort:S
- **IDEA-54.2: Group any report by division.** M43's engine can group by whatever it is given a
  dimension for; the path makes region a dimension. The natural first consumer of this milestone. · effort:M
- **IDEA-54.3: Resolve free-text addresses to divisions in bulk.** The backfill for data already
  collected. Deliberately not in M54 — matching free text against a gazetteer is its own problem with
  its own failure modes, and it must not be attempted before the tree it matches into is stable. · effort:L
- **IDEA-54.4: Verify a contact number by SMS.** T54.1 AC 10 leaves `verifiedAt` always-null; a
  verification flow rides on M41's channels. · effort:M
- **IDEA-54.5: Delivery windows per division.** `delivery-window.service.ts` exists and is currently
  place-blind. · effort:M

---

## Risks & open questions

**Q54.1 / Q54.2 — ✅ ANSWERED by the owner, 2026-09-05.** Seed **continent, country and province
only**, and grow from there. The enum still declares all six levels — extending it later is cheap,
and seeding a level is what costs — but nothing below `PROVINCE` is loaded in this milestone.

**And the corollary the owner attached, which is a scope addition rather than a scope cut:** the
tree must be **manageable and extensible through the admin panel**, with the endpoints that requires.
Growth is an operator action, not a re-seed. That raises T54.4 from a supporting task to a
first-class one — see its AC 7 and AC 8 — because "add a city under this province by hand" is now the
supported path for every level the seed does not cover.

**Q54.3 — 🔴 STILL OPEN, and larger than when it was asked. Now #711.**

Asked as "what licence will T54.9's source carry". Checking the answer found the source **already in
the tree**: `prisma/seed/reference.ts` seeds countries and provinces from **`country-state-city`**,
which is **GPL-3.0** and is declared under **`dependencies`** rather than `devDependencies`. It is the
only copyleft runtime dependency in the whole tree — every other production dependency was checked in
the same pass.

So this is not a question about data M54 will add. It is a question about data `main` already loads,
including the `Country.isEu` rows that VAT treatment and EU-free shipping read from. GPL-3.0's
obligations attach on **distribution**, and the white-label programme's whole direction is that an
instance is handed to a client.

**M54 is the cheap moment to resolve it**, because M54 rewrites how this data is loaded anyway, and
because the owner's answer to Q54.1 shrank the requirement to continents, countries and provinces —
a few thousand rows, well within reach of an explicitly permissive source. T54.9 AC 7 carries it.

**R54.1 — The tree will be rewritten rather than reused unless someone insists.** `Term`'s machinery
is in a file called `term-validation.ts` inside `services/taxonomy/`, and nothing about a geography
task leads a reader there. T54.3 AC 1 exists for exactly this, and it is the AC most likely to be
quietly downgraded to "we wrote a similar one".

**R54.2 — F2's correction must survive into the work.** #554 says shipping is blocked by coarse
zones. It is not. If T54.6 is written to the issue's premise rather than to F2, it will be a task
that adds a capability the postcode patterns already had, and the real gain — a rule a human can read
— will be treated as a side effect rather than the point.

**R54.3 — `Country` and `Division` will look like a duplicate to the next reader.** D54.2 splits them
deliberately: the tree owns places, `Country` owns customs attributes. Both files must say so, or a
future milestone will "clean it up" and put a binding VAT rule through a migration.

**R54.4 — T54.7 AC 4 is the subtle one.** A rulebook version freezes its rules, so a division rule
frozen at publish time must keep meaning what it meant even after the tree is reorganised. The naive
implementation stores a division id and resolves the path at redemption — which silently changes what
a published coupon means when somebody moves a city between provinces.
