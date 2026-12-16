# R7-A — round-6 correctness debt · task breakdown

**Nine issues, nine commits, one merge request.** Task ids `T7A.n`, numbered in the mandated commit
order. Read `docs/milestones/R7-A-round6-correctness-debt.md` for the brief and
`docs/milestones/lane-contract.md` for the standing rules; this file is the plan only.

Branch `mhr/r7-a-correctness-debt-91a489`, worktree
`<worktree>`, own databases `qc_r7a` / `qc_r7a_test`, own Redis
on `:6386`. Isolation self-test green (`test/harness/worker-isolation.test.ts`, 4 passed, log names
`qc_r7a_test`).

**Base:** `c76baacc` — `origin/main`'s tip and the merge-base, after a rebase that brought four
milestone breakdowns (M58, M60, M61, M62). Documentation only: `git diff --stat` lists four files,
all under `docs/milestones/`, nothing under `src/`, `prisma/` or `package.json`, so nothing is stale
and no regeneration is owed. Every number below was executed against `b9abf8b2`, which that rebase
did not move.

---

## What was re-derived before planning, and what moved

Every count the nine issues carry is described in them as a moving target. These were re-measured
here; the ref is `b9abf8b2` in every row.

| claim                                                                            | source                            | measured                                                                                  | verdict            |
| -------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------- | ------------------ |
| `scoped-tables.ts` parent-scoped entries                                         | brief says 53 (issues say 51)     | **53**                                                                                    | brief right        |
| `scoped-tables.ts` plain `scoped()` entries                                      | brief says 21                     | **21**                                                                                    | brief right        |
| `Claim: scoped("Order")` line                                                    | brief says `:524`                 | **`:524`**                                                                                | right              |
| `export-bundle.test.ts` `it()` blocks                                            | re-grounding 16, note 15          | **16**                                                                                    | re-grounding right |
| `password-policy.ts` untied survivor sorts                                       | brief says two, `:145` and `:177` | **`:145` and `:177`**                                                                     | right              |
| `user.repository.ts` spread merge                                                | brief says `:146`                 | **`:146`**                                                                                | right              |
| `.gitlab-ci.yml` gate commands                                                   | brief says ten                    | **ten**, at `:191‑193`, `:218‑221`, `:253`, `:195`                                        | right              |
| non-generated files with `deleteMany` **and** `take:`                            | re-grounding says 18              | **18**                                                                                    | right              |
| `legacy-aliases.ts` occurrences of `claims` / `membership_plan` / `subscription` | brief says zero                   | **zero**                                                                                  | right — #691 live  |
| `catalog.ts` declares the three                                                  | brief says `:207/:217/:220`       | **`:207`, `:217`, `:220`**                                                                | right              |
| #700's four claims                                                               | brief lists them                  | `order-invoice.service.ts:187`, `effects.ts:156`, `effects.ts:121`, seed `:191/:291/:318` | all four hold      |

### 🔴 Three corrections the planning turned up

1. **`PaymentTransaction: scoped("Order")` (`scoped-tables.ts:168`) names a parent it has no
   relation to.** The model is polymorphic — `relatedType` / `relatedId`, indexed at
   `@@index([relatedType, relatedId])` — and `"order"` is only one of the values `relatedType`
   takes; a wallet deposit is another. There is no `order Order @relation` field and no `orderId`
   column. It is the **only** one of the 53 whose parent link cannot be derived from the schema, and
   it is also the entry carrying no explanatory comment, unlike its neighbours. This is a finding for
   T7A.1's audit (AC 6) and is filed rather than fixed here — reclassifying it is a design change.
2. **`listClaimQueue` (`claim.service.ts:439`) is a second live instance of #694's shape, with a
   comment claiming the opposite.** It spreads `filter.where` at `:443` and then spreads a top-level
   `AND` over it (`:448‑456`); the comment immediately above says the age filter is _"Merged with the
   contract's own `raisedAt` range through AND rather than spread over it"_. Two spreads writing one
   key is not a conjunction. This is the exact sentence pattern the lane contract's _"a claim in a
   comment is checked by nothing"_ section already records for `list-query.ts`. Handled in T7A.6, in
   a file T7A.2 has already touched.
3. **#691 AC 5 needs a real JOIN-guarded migration for two of the three resources, and none for the
   third.** Planning first read this as "nothing to insert"; the coordinator's approval read it the
   same way for a different reason. **Both were wrong, and the code settles it** — see
   **correction 4**.

### 🔴 Correction 4 — a capability is a STORED ROW, so two of the three grants need a migration

Found while writing down the coordinator's answer to **Q3**, which said AC 5 was _"met and empty:
no `role_capabilities` row is inserted because super-admin's set is derived, not stored."_ The
decision it justifies is right and is adopted. **The reason is not, and the conclusion inverts.**

`capability-resolver.ts:57‑61` answers _"what may this user do"_ by walking
`assignment.role.capabilities` — **rows in `role_capabilities`**, filtered against `CAPABILITIES` as
a deny-by-default vocabulary. `SUPER_ADMIN_CAPABILITIES` is not consulted at request time at all; it
is what `prisma/seed/roles.ts:46‑65` reconciles the rows **to**, and a deployed instance running
`migrate deploy` does not re-run the seed.

So on an existing instance, adding a capability to `CAPABILITIES` and to `SUPER_ADMIN_CAPABILITIES`
and stopping there gives **nobody** anything — which is #691's own defect wearing the fix's clothes,
and is exactly why every capability-adding milestone in round 6 shipped one of these:
`20260902300400`, `20260902300500`, `20260903202100`, `20260903402000`. #552's repair migration
exists because two earlier ones got the _form_ wrong, never because the insert was unnecessary.

| resource           | grant                      | migration                                                                                             |
| ------------------ | -------------------------- | ----------------------------------------------------------------------------------------------------- |
| `claims`           | new `claims:manage`        | 🔴 **required** — JOIN-guarded insert for `role_sys_super_admin` and `role_sys_developer`             |
| `subscriptions`    | new `subscriptions:manage` | 🔴 **required**, same shape                                                                           |
| `membership_plans` | `settings:manage`          | ✅ **genuinely none** — the alias expands in code from a capability those roles already hold as a row |

One of the three is empty for the reason the answer gave; the other two are not, and they are the two
that decide whether the return desk works. **AC 5 is met by the migration, not by its absence.**

---

## Decisions carried in (not re-opened)

- **D7A.1** — #700 is a **refusal** (422), scoped to the two proven pairs: `paid: true` needs
  `effect.mark_paid` on an inbound transition; `category: "REFUNDED"` needs `pre.refund_payment`.
- **D7A.2** — #691's grants: `claims` → new `claims:manage` with `orders` as `readOnlyResources`;
  `membership_plans` → `settings:manage`; `subscriptions` → new `subscriptions:manage`.
- **D7A.2-bis — the "land unassigned" half is WITHDRAWN by its own author (coordinator,
  2026-09-04), and this is recorded as a correction rather than folded in silently.**
  `UNASSIGNED_BY_DEFAULT` is subtracted from **both** derived sets (`system-roles.ts:28‑36`), so
  under D7A.2 as first written `developer` would not hold `claims:manage` either — and #691's
  decisive evidence is `GET /admin/claims/` answering **403 to `super_admin` and `developer`
  alike**. A fix that leaves that measurement unchanged is the same 403 with a new capability behind
  it. Both capabilities therefore go in `CAPABILITIES` and in **neither** exception set.
  The #560 precedent was applied to a class it does not cover: `UNASSIGNED_BY_DEFAULT` holds
  `supervision:read` and `history:search`, both _"see what another operator did"_. `claims` is an
  operational desk in the class of `order_desk:manage`, which `super_admin` already holds beside
  `order_refund_resolve:manage` — so this grants nothing reachable by no other route. `subscriptions`
  is routed nowhere, so withholding it would be ceremony now and a trap when something routes to it.
  **The part worth keeping is not the answer: "register it unassigned" reads as the cautious option
  and was the one that would have shipped the bug again.**

## Decisions this lane takes, and records

- **D7A.3 — one rule file, one shared predicate module.** #688's guard needs the narrowing
  predicates that `organization-scope-reads.test.ts` already owns. Importing a `.test.ts` for a
  helper runs its whole suite a second time (`function-blocks.ts` says so in its own header), so the
  predicates move to `test/endpoint/_meta/org-scope-predicates.ts` and **both** rules import them.
  Share the function, not the answer.
- **D7A.4 — the parent link is derived from `prisma/schema.prisma`, not from a naming convention.**
  For a model declared `scoped("<Parent>")`, the relation field and its foreign-key scalar are read
  out of the schema. `Attachment` → `asset` / `assetId`, `EntryBlock` → `parentEntry` /
  `parentEntryId`, `ExportScheduleRun` → `schedule` / `scheduleId`: three shapes a convention would
  have got wrong, and the derivation is also what surfaced correction 1 above.
- **D7A.5 — three recognised narrowing forms for a parent-scoped read**, in order of strength, and
  each one recorded per row in the audit:
  1. the read applies an organisation predicate itself (`whereForOrg` / `sqlForOrg` / an applied
     `scope.where`) — the existing predicate, unchanged;
  2. the read is addressed **through the declared parent** — the parent relation field or its FK
     scalar appears in the block;
  3. the read calls a **parent-scope helper** — a function elsewhere in `src/` whose body is
     `{ <parent relation>: whereForOrg(...) }`, resolved one hop, derived by scanning rather than
     listed. `attemptOrgWhere` (`refund-resolution.service.ts:130`) is the reference instance and
     the reason this form is needed at all: without it the guard flags M68's correct code.
     Anything matching none of the three is an offender and must be fixed or exempted **with a written
     reason**, exactly as the existing rule does.
- **D7A.6 — form 2 is weaker than form 1, and the guard says so rather than pretending otherwise.**
  Being addressed by a parent id is safe only if that id was resolved in scope, and nothing in the
  type or the call carries that provenance — #688's own third note says as much. The audit records
  which form each model qualifies under, so a later lane can strengthen form-2 rows without
  re-deriving the corpus.

---

## Measured scope, before any code

Run against `b9abf8b2`; the commands are in `T7A.1a` and `T7A.6a` and are re-run at task start.

| probe                                                             | result                                      |
| ----------------------------------------------------------------- | ------------------------------------------- |
| parent-scoped models with at least one reading file               | **44 of 53** (9 are read nowhere in `src/`) |
| (file, block, model) triples reading a parent-scoped model        | **211**                                     |
| …already narrowed under form 1 alone                              | **11**                                      |
| …narrowed under form 2 (parent relation or FK in the block)       | **131**                                     |
| …**neither — the offender set the guard starts from**             | **69**, across 40 files                     |
| models in `SECTION_OF`                                            | **69**, across **30** sections              |
| models the current export fixture furnishes                       | **~12**                                     |
| call sites merging a contract `where` by spread (#694 AC 3)       | **8**                                       |
| non-generated files pairing `deleteMany` with `take:` (#697 AC 4) | **18**                                      |

**The 69 offenders are the cost of T7A.1**, and they are not a defect list: most will be narrowed
under form 3 once helper resolution lands, and the remainder are dispositions to write. The audit AC
asks for **53 rows, one per model**; the 69 blocks are the evidence behind those rows.

---

# T7A.1 — #688 · a guard whose corpus is every organisation-scoped model

**Build this first and let it redden on `Claim`.** The guard naming a live, independently-filed
defect on its first run is stronger evidence than any sabotage, and T7A.2 then turns it green.

### T7A.1a — extract the shared predicate module

Move `CALLS_ORG_HELPER`, `SCOPE_VALUE`, `APPLIES_RECEIVED_SCOPE`, `withoutComments`,
`organizationAware`, `readsModel` and `sourceFiles` out of
`test/endpoint/_meta/organization-scope-reads.test.ts` into
`test/endpoint/_meta/org-scope-predicates.ts`. No behaviour change.

- **AC** `organization-scope-reads.test.ts` passes unchanged — same file count, same 0 offenders,
  same exemption ratchet.
- **AC** the module is imported by both rules; a third implementation of `organizationAware` is what
  this task exists to prevent.

### T7A.1b — derive the corpus and the parent links

New `test/endpoint/_meta/organization-scope-parent-reads.test.ts`.

- **AC 1** the corpus is **derived** from `TABLE_SCOPE` — every entry with `scope: "organization"`,
  both `via: null` and `via: "<Parent>"`. Asserted to contain both kinds and to be larger than the
  own-column set, so a corpus that silently narrows to one kind fails.
- **AC** the parent relation field and FK scalar come from `prisma/schema.prisma` (D7A.4). A model
  whose declared parent has **no** link in the schema is a **failure naming the model**, not a skip
  — `PaymentTransaction` is that model today, so this assertion is red on arrival and is what
  carries correction 1 into CI rather than into prose.
- **AC** a corpus assertion in the shape the contract requires: pin what the scan **visited** (the
  model set, the file set), never how many offenders it found.

### T7A.1c — the narrowing predicate and the failure message

- **AC 2** a read of a parent-scoped model that reaches it without form 1, 2 or 3 (D7A.5) fails.
- **AC 5** the message names the **model**, the **parent it should narrow through**, the relation
  and FK it looked for, and the three ways to satisfy it.
- **AC 3** fails closed on a new parent-scoped model: nobody has to remember to add it.
- Form 3's helper set is **scanned**, not listed.

### T7A.1d — disposition: fix or exempt every offender

Every one of the 69 gets a disposition. `Claim`'s five blocks are left **red** by this commit and
turned green by T7A.2 — that is the point of the ordering.

- **AC 6** an audit table, one row per **model**, all 53, each row carrying: the parent, the
  narrowing form it qualifies under, the reads examined (list / detail / internal re-read / write —
  #688's note 3 asks for all four), and the disposition.
- Nine models are read nowhere in `src/` and are dispositioned **"not reachable by a read"** — with
  the query that establishes it, not the assertion that it is so.
- 🔒 Any leak found is **filed as its own issue** and severity-rated. This task is the guard, not the
  fixes (#688 DoD).

### T7A.1e — correct the two documents that name a guard that does not cover this

- **AC 7** `.claude/commands/do-milestone.md` (§5, _"What protects those is
  `organization-scope-reads.test.ts`"_) and `docs/milestones/lane-contract.md` (§2's standing
  checklist) are corrected to name the new rule, and only for what it actually does.

### DoD — T7A.1

- [ ] AC 1–7 verified by tests.
- [ ] **Expected sabotage failures, written before the run:** remove `attemptOrgWhere` from
      `listAttemptsNeedingDecision` (`refund-resolution.service.ts:163`) and the **only** assertion
      that may fail is _"every read of a parent-scoped model narrows through its declared parent"_,
      naming `listAttemptsNeedingDecision` and `[OrderRefundAttempt via Order]`.
      If the corpus assertion or the parent-link assertion moves instead, the break fired through a
      bystander and the guard is unproven.
- [ ] A **second** sabotage in the other direction: widen the corpus filter to `scopingColumns()`
      only, and the corpus assertion — not the offender assertion — must fail. Two sabotages whose
      failing sets are **disjoint** is what proves the two halves are separately covered.
- [ ] Both re-run, because a guard that fires once is trusted forever.
- [ ] Restore with `git checkout --` after committing first; verify with `sha256sum -c`.
- [ ] Audit table in the MR, 53 rows, every row with a disposition and every "does not narrow" row
      with an issue number.
- [ ] 🔒 **Announced to the coordinator the moment it lands**: this is a structural rule, and a rule
      one lane adds is a change to every branch in flight (lane contract §1).

---

# T7A.2 — #692 · narrow the admin claim queue by organisation

Second, so #688's guard is what turns green.

### T7A.2a — one named helper

- **AC 4** 🔒 `claimOrgWhere(orgScope, organizationId): Prisma.ClaimWhereInput` returning
  `{ order: whereForOrg(orgScope, organizationId) }` — `attemptOrgWhere`'s shape exactly, written
  **once**, in `claim.service.ts`.

### T7A.2b — the four surfaces

| surface                                                 | today                                    | after                                                         |
| ------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------- |
| `listClaimQueue` (`claim.service.ts:439`)               | `findMany`/`count` with no org predicate | both take `claimOrgWhere`, so page and total describe one set |
| `requireClaim` (`:410`)                                 | `findUnique({ where: { id } })`          | `findFirst` with the org predicate → **404**                  |
| `inspectClaimItem` / `decideClaimItem` (`:311`, `:363`) | reach the claim through `requireClaim`   | inherit the narrowing, asserted separately                    |
| `transitionClaim` (`claim-transition.service.ts`)       | unnarrowed                               | narrowed on the same helper                                   |

The controller (`admin-claims.controller.ts:46`) has no acting organisation today and must be given
one, the way the neighbouring admin controllers already resolve theirs.

- **AC 1** operator of A sees A's claims and not B's, **and `total` is narrowed too**.
- **AC 2** A reading B's claim is **404**, not 403.
- **AC 3** every write on the same claim refuses across the boundary.

### T7A.2c — the two-organisation test, with its corpus asserted first

- **AC 5** the fixture asserts **both** claims exist and that an unnarrowed read would return both,
  **before** the verdict. A leak test whose fixture quietly built one organisation is green forever.

### DoD — T7A.2

- [ ] AC 1–5; AC 5 is what makes the rest mean anything.
- [ ] **Expected sabotage failures, named:** make `claimOrgWhere` return `{}`. The two-organisation
      case must fail **on the other organisation's claim id** — not on a count, not on a 403 — and
      the detail read must fail with `expected 200 to be 404`. The corpus assertion must stay green,
      because it describes the fixture and not the narrowing.
- [ ] **#688's guard goes from red to green on `Claim` in this commit**, and the before/after output
      is pasted. That is the evidence the whole ordering was for.
- [ ] Sequenced ahead of T7A.3, so the gate is never opened onto an unnarrowed read.

---

# T7A.3 — #691 · make three declared resources reachable

🔴 **Only after T7A.2.**

### T7A.3a — the grants, per D7A.2

- `claims:manage` — new, `resources: ["claims"]`, `readOnlyResources: ["orders"]`, on the
  `order_desk:manage` precedent: the desk must SEE what it is deciding about and must not rewrite it.
- `membership_plans` — added to `settings:manage`'s `resources`, beside `currencies`, `tax`,
  `customer_groups`.
- `subscriptions:manage` — new, `resources: ["subscriptions"]`. Declared but unrouted, so it changes
  nothing on day one; registering it now is the honest option and is taken in preference to AC 3's
  written exemption. **Recorded in the MR, per D7A.2's second open item.**
- **`claims.config`** — coordinator-approved (Q2): `claims:manage` gets the explicit action list
  **minus** `config`, and `claims.config` joins `settings:manage`. That is the `order_workflow` split
  the catalogue's own comment describes (_"shop configuration, not queue work"_), expressed without
  changing the alias layer — the cheaper of the two options, and reversible. Stated in the MR.
- Neither new capability goes into `UNASSIGNED_BY_DEFAULT` or `DEVELOPER_CAPABILITIES` (D7A.2-bis),
  so both reach `super_admin` through `SUPER_ADMIN_CAPABILITIES` on a **fresh** instance and reach
  `super_admin` + `developer` on an **existing** one through T7A.3d's migration (correction 4).
  All fourteen endpoints become reachable, which is what #691 asked for.

### T7A.3b — the derived reachability guard

- **AC 3** 🔒 for every action declared in `catalog.ts`, some capability expands to it — computed
  over the whole catalogue, never a list of the three known today. An exemption is allowed only with
  a written reason, and the exemption list is a **ratchet**: an exemption over an already-reachable
  permission fails, the way M53's #680 exemption sweep does.

### T7A.3c — both directions at the gate

- **AC 4** for each of the fourteen endpoints, an operator **built holding** the grant passes, and
  one without it is refused. A gate that lets everyone through is the opposite failure and equally
  silent. Placed outside `test/endpoint/` (see **Q1**) so it claims no bundle id.
- **AC 4b — owed to T7A.2, added after it landed.** The two-organisation pair for the claim routes,
  over the wire: one organisation served, another **404**. #692's tests are at the service level
  because until this commit no request could reach those handlers at all — `claims.list` /
  `claims.process` are granted by nothing, so every route in `admin/claims.routes.ts` answers 403 to
  everyone including a super-admin. This task is the moment that stops being true, and an HTTP test
  is only possible from here.

  ⚠️ The service-level tests are **not** made redundant by these and must not be deleted. They were
  written at a different moment in the surface's life and they bound a different thing: the query,
  rather than the route in front of it. #704's own test file needed both for the same reason.

### T7A.3d — the JOIN-guarded migration (correction 4)

- **AC 5** one migration in `20260903402000_m68_refund_resolve_capability`'s exact shape: a `VALUES`
  list joined against `roles`, `ON CONFLICT DO NOTHING`, granting `claims:manage` and
  `subscriptions:manage` to `role_sys_super_admin` and `role_sys_developer`. Two top roles only, on
  the `order_reopen` / `order_refund_resolve` precedent (D50.5) — **not** `fulfillment`, because
  M40's route comment is that dispatching a parcel and deciding to refund one are different jobs, and
  that separation is the reason `claims` is its own resource.
- The migration is JOIN-guarded rather than blind so a database whose roles are not yet there gets no
  rows instead of a foreign-key violation that kills the chain — #552's whole subject.
- `membership_plans` gets no rows: `settings:manage` is a capability those roles already hold, and
  the alias expands in code.
- **AC 5 is verified by execution, not by the file existing:** apply it to a database seeded before
  the change and assert an existing `super_admin` resolves `claims:manage` afterwards. A migration
  that is present and grants nobody anything is the failure this issue is about.

### DoD — T7A.3

- [ ] AC 1–5; AC 3 is the one that stops this recurring.
- [ ] **Expected sabotage failure, named:** delete `"membership_plans"` from `settings:manage`'s
      resources. AC 3's test must fail naming `membership_plans` **and the file it is declared in** —
      not a count, and not a generic "some permission is unreachable".
- [ ] **A second sabotage:** delete the migration's two `claims:manage` rows and assert the
      migration test fails with an existing super-admin not resolving it. A capability nobody holds
      is a gate nobody can pass, and that is the bug, not a safe default.
- [ ] `npm run spec:diff -- --base $(git merge-base HEAD origin/main)` run and its classification
      quoted. Registering a capability widens the `admin.capabilities[]` response enum on
      `/admin/auth/login` and both `/admin/auth/me` verbs — endpoints this lane never touches.
      **The grant decides how bad, and here the grant is real:** every holder of `super_admin` or
      `developer` sees two new values from the first request after deploy. Disclosed as such, not
      softened, and the `breaking-change` label discussed with the coordinator before the MR opens.
- [ ] Recorded: the fix does **not** foreclose splitting `users:manage` into read and write later
      (#690) — nothing added here touches `users` or `roles`.

---

# T7A.4 — #693 · a per-model guard over the export bundle

### T7A.4a — the furnishing registry, derived from `SECTION_OF`

- **AC 2** a registry keyed by model, its keys **checked against `SECTION_OF`'s** so a model with no
  factory fails as _"nothing furnishes this model"_ rather than passing on an empty section. The
  `organization-leakage-matrix.test.ts` row-factory pattern, one axis over.
- Each factory writes at least one row carrying a **witness** unique to that model, and says how the
  witness is recognised in the bundle. 69 models, ~12 already furnished by `furnishedCustomer`.

### T7A.4b — the per-model assertion

- **AC 1** for every model in `SECTION_OF`, a bundle built for the furnished account contains at
  least one row **originating from that model** — not "the section exists". The current `:417`
  iterates `[...new Set(Object.values(SECTION_OF))]`, which is 30 deduplicated section names
  standing in for 69 models.
- **AC 3** the message names the model, its section, and what to add.
- **AC 4** fails closed on a new model.

### T7A.4c — the audit, and the existing bespoke cases

- **AC 7** one row per mapped model, all 69, stating whether it renders. 🔒 anything that does not is
  a **data-subject-access defect** and gets its own issue.
- **Any declared subset is visible in the guard's own output** (Q5's condition): the message reads
  _"N of M models furnished; the remainder are owed and listed in &lt;file&gt;"_. A subset nobody can
  see from the failure is a green meaning "not measured".
- **AC 6** the existing per-model cases (M51 T51.2a's, M56's, and `:471`'s hand-written six) are
  subsumed or kept **with a note saying what they add** beyond the derived guard.

### DoD — T7A.4

- [ ] **Expected sabotage failure, named:** delete one model's rendering from `export-bundle.ts`
      while leaving its `SECTION_OF` entry. The failing assertion must be the per-model one, naming
      **that model**; `:417`'s section assertion must stay **green**, because that is the whole
      finding. If both go red, the model was the only one in its section and the sabotage proves
      nothing — pick a model that shares a section.
- [ ] A second sabotage: remove a factory and watch _"nothing furnishes this model"_ fire.
- [ ] Commit before breaking; restore with `git checkout --`.

---

# T7A.5 — #697 · make the survivor sorts total

### T7A.5a — both sites

`orderBy: [{ createdAt: "desc" }, { id: "desc" }]` at **`password-policy.ts:145`** (the reuse
**check**) and **`:177`** (the prune). `id` is a cuid, so the order becomes total;
`@@index([userId, createdAt])` still serves the query, because the tiebreak sorts only within a tied
group. `visitor-salt.service.ts:173` is the site somebody already got right.

### T7A.5b — the end-to-end assertion

- **AC 2** exercises `:145`: a password inside the retained window is **refused**, asserted through
  the change-password path rather than on a retained row count. `:145` deletes nothing and writes
  nothing — **the absence of an artefact is the severity**, and no later query can see it happened,
  so this is the only instrument that can.
- **AC 1** the prune retains exactly `reuseWindow` rows and never evicts a row newer than one it
  keeps, with a fixture whose rows **share one `createdAt`** by construction.
- **AC 3** 🔒 the negative case: a password older than the window is **accepted**, so the suite
  distinguishes "the window is right" from "everything is refused". Without it every assertion is a
  refusal, and a check that never runs refuses too.

### T7A.5c — the sweep, with its corpus recorded

- **AC 4** the guard asserts that each survivor-selection site sorts on a column that is unique or
  monotonic. **Not a behavioural test:** #696's note settles this — a tie leaves Postgres free to
  return either order and does not compel it to return the wrong one, so a behavioural test for this
  class passes on the broken code, which is worse than none.
- The corpus is **18 non-generated files** pairing `deleteMany` with `take:`, re-derived at task
  start, with a stated in/out reason **per file** — the filter behind the issue's four-row table was
  never written down.

### DoD — T7A.5

- [ ] **Expected sabotage failures, named:** revert `:145` alone → AC 2's end-to-end case fails and
      AC 1's prune case stays **green**. Revert `:177` alone → AC 1 fails and AC 2 stays green. The
      two sites fail **different** assertions; if one revert reddens both, the tests are not separate.
- [ ] Revert the tiebreak in `visitor-salt.service.ts` → AC 4's sweep guard names that site.
- [ ] AC 3's positive case present, and confirmed to fail against a check that refuses everything.

---

# T7A.6 — #694 · compose two `where` fragments under `AND`

### T7A.6a — the fix and the derived corpus

- **AC 1** `user.repository.ts:146` composes under `AND` rather than by spread, as #560 did in
  `list-query.ts:424`.
- **AC 3** a **derived** guard over the shape, not a fix to the one instance. Eight call sites
  measured today:

| site                                                                                         | disposition                                                                                                    |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `user.repository.ts:146`                                                                     | 🔴 two fragments, both multi-key — the issue's subject                                                         |
| `claim.service.ts:443`                                                                       | 🔴 **correction 2** — spreads `filter.where`, then a top-level `AND` over it, under a comment claiming it ANDs |
| `newsletter-subscriber.repository.ts:27`                                                     | 🔴 same shape as `user.repository.ts` — `{ ...(opts.filter ?? {}), ...subscriberWhere(opts) }`                 |
| `ugc-post.repository.ts:203` · `wallet.repository.ts:573` · `entry-version.repository.ts:63` | spread against **named literal keys** — assessed individually and dispositioned                                |
| `audit-log.repository.ts:60` · `entry.repository.ts:477`                                     | spread into a larger literal — assessed individually                                                           |

Each is composed safely or listed with a reason. `claim.service.ts` is touched by T7A.2 first, so the
comment and the code are corrected together.

- **AC 3b — a ninth site, and it is a question about the derivation.** T7A.2 found and fixed a second
  clobber in `listClaimQueue`: the contract's own `where.AND` (which `resolve` sets for an ownership
  filter) was overwritten by the age filter's `AND:`, silently, and only for the caller who asked for
  both. Unreachable today because Claim's contract declares no ownership — which is exactly what
  makes it a good test of the corpus rule.

  The audit table must therefore carry a row for it and answer, in writing: **would the derived
  corpus have named this site?** If it would not, that is a fact about the derivation and belongs in
  the merge request beside the count — not a reason to hand-add the row. The eight sites above were
  found by a hand search, and a derivation that reproduces only what the hand search found has
  measured the search rather than the codebase.

### DoD — T7A.6

- [ ] **AC 2's test names the constraint that vanished**, not merely that the result was wrong: a
      filter and a repository rule that **both** write one key, asserting **both** apply.
- [ ] **Expected sabotage failure, named:** restore the spread → AC 2 fails with the colliding key
      and both sources in the message (AC 5). A failure saying only "expected 1 row, got 2" means the
      message half is unbuilt.
- [ ] 🔒 Recorded as an access-control adjacency: the admin user list is the surface, and a silenced
      `deletedAt` shows rows that must not appear.
- [ ] The audit table in the MR, one row per call site, every row with a disposition.

---

# T7A.7 — #700 · refuse a workflow whose state's meaning nothing backs

### T7A.7a — the refusal (D7A.1)

422 from `PUT /admin/order-workflow/states` and `/transitions` when, after the write,

| a state declaring      | has no inbound transition carrying |
| ---------------------- | ---------------------------------- |
| `paid: true`           | `effect.mark_paid`                 |
| `category: "REFUNDED"` | `pre.refund_payment`               |

The message names the **state**, the **flag or category that made the demand**, and the **effect key
that would satisfy it**. Checked against the workflow as it would be **after** the write, so removing
the last backing transition is refused as well as adding an unbacked state. Scoped to these two
pairs; no rule engine.

### T7A.7b — name the kind in the wrong-list error

`invalidEffectKeys` (`workflow/effect-registry.ts:118`) returns one list mixing _unknown_ with
_wrong kind_. Split them: a key that resolves in a **different** kind is reported as
_"`pre.refund_payment` is a pre-effect — move it to `preEffectKeys`"_. **Four kinds**
(`workflow-admin.service.ts:278‑281`: guard, pre, effect, post), so **twelve** wrong-list pairs, not
one special case.

### T7A.7c — the end-to-end test

Author a workflow through the API and drive an order to invoice and refund on it.

### DoD — T7A.7

- [ ] **The seeded default passes the refusal unchanged** — asserted, not assumed, against
      `prisma/seed/order-workflow.ts`. That is the evidence the refusal blocks only workflows that
      cannot do what they claim.
- [ ] **Expected sabotage failures, named:** remove `effect.mark_paid` from the seed's settle
      transition → the _paid-unbacked_ case fails naming the state and `effect.mark_paid`; remove
      `preEffectKeys` from a refund route → the _REFUNDED-unbacked_ case fails naming
      `pre.refund_payment`. Two breaks, two **disjoint** failing sets.
- [ ] A positive case that asserts what acceptance **produced**, not that it was accepted: the order
      reaches `paid` **and** `paidAt` is stamped; the refund records an `OrderRefundAttempt` and a
      non-zero `refundedCents`. A row asserting only `202` would pass against a validator that
      refuses nothing.
- [ ] All twelve wrong-list pairs covered, at least one per kind.

---

# T7A.8 — #698 · one definition of the gate

**Last.** It changes the gate every other command in this lane runs, so it lands when there is
nothing left to re-run.

### T7A.8a — the definition

One module listing the ten commands, each carrying **where it runs** (AC 3): `format:check` local
only; `spec:diff` conditional on `CI_MERGE_REQUEST_DIFF_BASE_SHA`; `npm test` sharded in CI and whole
locally; the four `gen:*:check`s and the three static commands on node 1 only. A definition that ran
everything everywhere would be slower in CI and wrong locally, **and it would look like a
simplification.**

The chain order is load-bearing and the definition records it: `gen:inventory` → `gen:bundles` →
`gen:collection` is `&&`, because a downstream generator cannot tell fresh input from stale.

### T7A.8b — one command, and `.gitlab-ci.yml` invokes it

- **AC 4** `npm run gate` runs the local set and says **which step failed** without re-reading a log.
- **AC 1** `.gitlab-ci.yml` invokes the definition rather than restating it.

### T7A.8c — the drift test

- **AC 2** 🔒 a command added to `.gitlab-ci.yml` and not to the definition **fails, naming it**.
  Without this the duplication has been moved, not removed.

### DoD — T7A.8

- [ ] **Expected sabotage failure, named (AC 5):** add `npm run audit:bounds` to `.gitlab-ci.yml`'s
      test job and the drift test fails naming `audit:bounds`. Then the reverse — remove
      `gen:index:check` from the definition — and it fails naming that. **Both directions**, because
      the issue's own re-grounding is the second one: a command reached CI and nothing else, and only
      a person re-reading the file noticed.
- [ ] The full ten-command gate green **by the new definition**, exit codes quoted individually.
- [ ] Restore with `git checkout --` after committing.

---

# T7A.9 — #699 · a post-merge check that separates parsing from execution

### T7A.9a — the check

`scripts/gitlab/closes-audit.mjs`, on `gl.mjs` like its neighbours.

- **AC 1** given a merge-request iid, report every declared reference whose issue is **still open**.
- **AC 2** distinguish **"never parsed"** (absent from `closes_issues` before the merge) from
  **"parsed and not executed"** (present before, still open after). Different causes, different fixes.
  A pre-merge `snapshot` subcommand captures the parsed set; `verify` reads it back.
- The declared set is scanned from the description **and every commit message** — two independent
  vectors — across GitLab's **whole** closing-keyword set (`close/closes/closed/closing`,
  `fix/fixes/fixed/fixing`, `resolve/resolves/resolved/resolving`,
  `implement/implements/implemented`) and every reference form including cross-project
  `group/project#id`. One rule, not two: **diff against a declared list, and audit every reference in
  the body for a closing keyword** — one catches the drop, the other the addition, and a count
  passes both.
- Polls until the sha matches what was pushed before reading status: a status against the wrong sha
  is not a stale answer, it is an answer about something else.

### T7A.9b — run it on this merge request

- **AC 3** the check is in the merge-time obligations, and **its output is pasted in this MR**. Nine
  refs is past every prefix length ever observed executing (4, 4 and 6 against lists of 6, 8 and 9).
  Expect a dropped tail; declare the truthful set anyway.
- **AC 4** the prefix length is **re-measured** on this merge, since it is an observed behaviour of
  this instance and not a documented limit. If it moves, the runbook number was wrong, not the method.
- If the check cannot see the tail-drop on the merge that ships it, it does not work.

### DoD — T7A.9

- [ ] Verified against a **known** past case before this merge: `!121` declared 8 and executed 4
      (#426, #666, #250, #687 left open); `!119` declared 9 and executed 6. The check must reproduce
      both classifications from the tracker's current state.
- [ ] The pre-merge `closes_issues` diff is **kept**, not replaced — it catches parse-time loss and
      passed cleanly on `!121` minutes before that merge closed four of eight.

---

## The gate, run before every push

Ten commands, unpiped, one per line, each exit code read and quoted individually. A subset of green
is not the gate being green.

```
npm run typecheck            ; echo "TYPECHECK=$?"
npm run lint                 ; echo "LINT=$?"
npm run build                ; echo "BUILD=$?"
npm run format:check         ; echo "FORMAT=$?"
npm run gen:inventory:check  ; echo "INVENTORY=$?"
npm run gen:bundles:check    ; echo "BUNDLES=$?"
npm run gen:collection:check ; echo "COLLECTION=$?"
npm run gen:index:check      ; echo "INDEX=$?"
npm run spec:diff -- --base $(git merge-base HEAD origin/main) ; echo "SPECDIFF=$?"
TEST_WORKERS=5 npx vitest run > /tmp/gate-r7a.log 2>&1; echo "EXIT=$?"
```

After T7A.8 lands, the same ten through `npm run gate`.

---

## Registry obligations

No new models, so the six fail-closed registries are untouched — **except** through T7A.3:

- `CAPABILITIES` in `src/services/authz/capabilities.ts`, plus `UNASSIGNED_BY_DEFAULT`, plus the
  derived `SUPER_ADMIN` / `DEVELOPER` sets, which are computed as exclusions and change silently.
- `LEGACY_ALIASES` in `src/services/authz/legacy-aliases.ts`.
- `spec:diff` run because `catalog.ts` changed, even though no endpoint was added.

**Pinned counts:** none moved yet. Any that move are reported with old and new value, and derived
rather than repinned wherever the number is a fact about the code rather than a claim about the world.

**Structural rules this lane adds, which constrain every branch in flight** — announced to the
coordinator as they land, per lane contract §1:

1. T7A.1's parent-scoped organisation rule.
2. T7A.3's catalogue-reachability rule.
3. T7A.4's per-model export rule.
4. T7A.5's survivor-sort rule.
5. T7A.6's `where`-composition rule.
6. T7A.8's CI/gate drift rule.

Six new rules in one merge request. That is a lot to land on other lanes at once and it is worth the
coordinator knowing before the first of them exists.

---

## The five questions, answered (coordinator, 2026-09-04)

**Q1 — where T7A.3's gate tests live. → Accepted.** A focused reachability test claiming **no**
bundle id; `T30.91` and `T30.120` are left to their owners, and this lane takes no block. **The MR
says both bundles remain owed**, so the M30 programme inherits a note rather than a surprise.

**Q2 — `claims.config`. → Accepted.** Action list minus `config`; `claims.config` joins
`settings:manage`. Folded into T7A.3a.

**Q3 — #691 AC 5's migration. → The decision is taken, the reason is corrected.** Grant both to
`super_admin` (and `developer`) rather than landing them unassigned — D7A.2-bis. The answer's stated
ground, that super-admin's set is _"derived, not stored"_, does not hold: it is derived only by the
**seed**, and read at request time from `role_capabilities` rows. So AC 5 is met by a **real
JOIN-guarded migration** for the two new capabilities, and by nothing for `membership_plans`. See
correction 4; reported back to the coordinator.

**Q4 — `PaymentTransaction: scoped("Order")`. → Accepted, with an addition.** The guard fails on it,
the issue is filed, this lane does not reclassify a model. The issue records that it is the **only**
one of the 53 whose parent link is underivable **and** the only one carrying no explanatory comment
— those two facts together are the finding, because the missing comment is what let an underivable
classification sit unread. If a green guard is needed to merge, the fallback is a written exemption
**naming the issue number**, and the MR says the failure was preferred.

**Q5 — scale. → Cut T7A.4's factory coverage, never T7A.1's dispositions.** One binding condition:
**a declared subset must be visible in the guard's own output.** The failure message reads
_"N of M models furnished; the remainder are owed and listed in <file>"_. A subset that is silent is
a green meaning "not measured" — the defect this lane exists to remove, and the funniest available
way to fail this merge request.

## Standing notes from the coordinator

- `main` moved to `c76baacc` (four milestone breakdowns, documentation only). **Taken** — the rebase
  is the base recorded at the top of this file.
- **A new #699 data point since the brief was written:** `!123` declared **five** refs and executed
  **four**, leaving #9 open. That is the shortest list yet seen truncated, so the untruncated range
  is bounded above by four rather than merely unobserved above it. It changes nothing this lane does
  — declare the truthful set and let T7A.9's check find the tail — but it is a row T7A.9 must
  reproduce and a sentence the MR must not get wrong.
