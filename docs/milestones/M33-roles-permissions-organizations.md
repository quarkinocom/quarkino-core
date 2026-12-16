# Milestone M33 — Roles, Permissions & Organizations (task breakdown)

> **Status (2026-09-28): SHIPPED.** The milestone is closed on the tracker, 28 of 28 issues closed. The status line below is the one this document carried while the milestone was built.
>
> Status: **T33.1 → T33.3 SHIPPED** (2026-08-24). T33.1a–e, T33.2a–d, T33.3a–c plus #537: roles
> are rows, permissions are a generated catalog, record-level scope and per-entry visibility both
> reach the query, and the `AdminRole` enum is gone. **370 files / 2804 tests green.**
>
> **T33.4a is done** (!70): `Organization` and `Membership` are their own tables, the root
> organisation is created and enrolled by the MIGRATION, and AC2 is a partial unique index plus a
> delete trigger.
>
> **T33.4b is done**: `X-Organization` carries the organisation's key, resolution happens inside
> `authenticateAdmin` from memberships read on every request, and the acting context REPLACES the
> capability set rather than adding to it. A second migration makes root enrolment a trigger, so
> the guarantee holds for users created after T33.4a rather than only for those that existed when
> it ran. **373 files / 2856 tests green at `TEST_WORKERS=4`.**
>
> **T33.4c is done**: organisation CRUD, the membership lifecycle, and a signed single-use
> invitation. Thirteen endpoints, each of which checks the organisation NAMED IN ITS PATH against
> the one the caller is acting in — a meta-test proves the fourteenth will too.
> **375 files / 2906 tests green at `TEST_WORKERS=4`.**
>
> **T33.4d is done**: a token is a name. The audit asserts the claim allow-list against a user in
> twenty organisations AND reads every `jwt.sign` call site out of `src/`, so the next one is covered
> before it is written. **377 files / 2922 tests green at `TEST_WORKERS=4`.**
>
> **T33.5a is done**: all 103 models classified in `src/services/authz/scoped-tables.ts`, every
> global one with its reason, guarded by a test that fails when the schema grows past the list — and
> `entry_field_claims` re-keyed to `(organizationId, fieldKey, value)` per the binding decision.
> **⚠️ Seven classifications are judgement calls the owner should confirm before T33.5b writes
> columns — listed under T33.5a below.** **377 files / 2931 tests green at `TEST_WORKERS=4`.**
>
> **T33.5b is done** (`!78`): fifteen scoping columns plus one filtering column on `audit_logs`, all
> backfilled to root and indexed; the scope helper gained an ORGANISATION axis (`own_org` default,
> `:all_orgs` to widen); a leakage matrix generated from the scoped list; a cross-organisation READ is
> audited; query plans recorded; and every scoped read now narrows through the helper or is listed
> with the reason it must not. **380 files / 2983 tests green at `TEST_WORKERS=4`.**
>
> **T33.5c is done** (#147), and with it **M33 is complete**. The scoped-read rule now reads the
> whole source tree — every file, callbacks included — and reports zero. Shipping configuration
> and campaigns were reclassified instance-wide by the owner on 2026-08-25, which deleted
> seventeen of the last eighteen unnarrowed reads rather than narrowing them.
> **382 files / 2987 tests green at `TEST_WORKERS=4`.**
>
> **T33.3b's AC4 has no surface and was not implemented.** There is no entry export — the only
> three exports on this instance are newsletter subscribers, users and form submissions. Content
> export is M42's subject; the rule to apply when it is built is in `docs/authorization.md`.
>
> **A defect found while building T33.3b, fixed there:** `searchEntries` — the `?q=` branch of the
> admin entry list — was handed T33.3a's `scope` fragment and never read it, because a raw-SQL
> query cannot apply a Prisma fragment. Latent rather than live: roles still grant the coarse
> capabilities and the alias expansion never appends a scope suffix, so `scopedWhere` returns `{}`
> in production today. It would have gone live silently on whichever commit first issues a scoped
> grant. T33.3c's meta-test now names that function if it ever comes back.
>
> Corrections applied on 2026-08-22 are marked `(corrected 2026-08-22)`. Two further corrections
> found while building, recorded where they belong: `Entry.authorId` already existed (T33.3a asked
> for a new owner column), and the join table could not be called `UserRole` (that name is an
> existing enum on this schema).
>
> The five issues #31–#35 are the **product scope** for this milestone and stay as written. This
> document is the **engineering cut**: each product task becomes several independently testable
> sub-tasks, numbered `T33.<n><letter>` so the mapping back is unambiguous.

## Recap — goal (from → to)

- **From:** the access model is compiled in. `AdminRole` is a five-value Prisma enum; the capability
  vocabulary is 20 hardcoded `<area>:manage` strings in `src/services/authz/capabilities.ts`; the
  role→capability map is a `const` in the same file. No record has an owner. There is no notion of a
  company. Adding a role, or giving one role one extra capability, is a migration plus a deploy.
- **To:** roles are rows an operator edits from the panel; permissions are `resource.action` pairs
  generated from the registries the system already has; a record can belong to a person and to an
  organisation; and one instance can serve several organisations without forking.

**Effort:** XL — the largest milestone since M30. **Deps:** M25 (response contract), M26 (developer
tier), M30 T30.6 (the QA kit, so an access-control change is provable per endpoint).

## What the Quark precedent actually shows

The legacy platform ran this model across 100+ deployments. Read directly rather than from memory,
its `Modules/Auth` gives us four things to copy and four to refuse.

**Copy:**

| Finding                                                                                                                                                                                                    | Where                                   | Why it matters here                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The action vocabulary is **16 verbs**, not the 9 we guessed: `create · edit · list · view · publish · trash · restore · destroy · report · config · permit · search · pricing · details · process · block` | `Modules/Auth/Services/Permissions.php` | Ours (#32) proposed 9 and omitted `config`, `report`, `permit` and `process` — each of which earned its place over years. `permit` (the right to grant rights) is the one whose absence would hurt most. |
| A permission row is **grouped**: `group_slug · group_title · row_slug · row_title · permits[]`                                                                                                             | same file                               | That is exactly the shape `GET /admin/permissions` should serve, so the panel renders a matrix without inventing a grouping.                                                                             |
| A **numeric `level`** per role, indexed                                                                                                                                                                    | `persons_levels` table                  | It is how "may A act on B" is answered — grant, assign and impersonate all reduce to a level comparison. #31 AC3 and #37 AC6 both need this and neither names a mechanism.                               |
| Permission handlers **register themselves** (`Permissions::addHandler`) so a module contributes its own permission rows                                                                                    | `Modules/Auth/Services/Permissions.php` | Matches our existing registry convention (features, widgets, sale-rules), so T33.2's generator has a house-shaped precedent.                                                                             |

**Refuse:**

| Anti-pattern                                                                                                                                                              | Evidence                                                                                                         | Our rule                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Grants stored as a space-delimited string** with `+`/`-` prefix semantics for append/remove                                                                             | `persons_permits.permits` is `text`; `UserPermit::setPermitsAttribute` does `implode(" ", …)` and string surgery | Grants are rows. A grant is never a substring operation.                                                                                                                                                                                                                                 |
| **The check is a substring match** — `Str::contains($this->permits(), $permit)`, and wildcards are implemented by _deleting the star_ (`str_replace("*", null, $permit)`) | `Modules/Auth/Entities/Traits/UserAuthCanTrait.php:16-29`                                                        | This is an authorisation bug, not a style problem: `content.` matches `content.anything`, and a permit named `orders.view` is matched by a check for `orders.vi`. Our check is **set membership with explicit segment-wise wildcards**, and T33.2 AC covers the collision case directly. |
| **One `persons` table holds both people and companies**                                                                                                                   | `persons_permits.user_id` and `.organization_id` **both** have `->references('id')->on('persons')`               | Separate `User` and `Organization` tables. The epic already says this; the migration above is the proof it was real.                                                                                                                                                                     |
| Roles/permits reachable from the token                                                                                                                                    | the epic records the payload-growth failure                                                                      | Nothing about authorisation enters a token. T33.4d asserts it with a size bound.                                                                                                                                                                                                         |

## Entry criteria

- [x] M30 T30.6 endpoint QA kit merged — `asAdmin(caps)` / `asAdminWithout(cap)` exist, so every
      `forbidden` scenario below is two lines rather than a fixture.
- [x] `main` green: **355 files / 2622 tests** _(corrected 2026-08-22)_.
- [x] **Owner decision, 2026-08-22 — Organizations are IN SCOPE NOW.** Verbatim intent: _if tomorrow
      we want to build a marketplace, or a platform serving organisations, companies and vendors, we
      should not have to come back and refactor — put it in from the start._ T33.4x/T33.5x are
      therefore part of this milestone, not a deferred half.
- [x] Owner approves this breakdown (2026-08-22).

## Contract rules this milestone must satisfy _(added 2026-08-22)_

This breakdown was written before #530, #531 and #532 landed. Those are no longer conventions — they
are **executable gates**, and a task that ignores one turns the suite red rather than earning a code
review comment. Every task below that adds or changes an endpoint inherits these four lines in its
DoD; they are not repeated per task.

| Rule                                 | Enforced by                                                                   | What it means here                                                                                                                                                                                                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pagination + named items key**     | `test/endpoint/_meta/list-pagination-contract.test.ts`                        | `GET /admin/roles`, `/admin/organizations` and every other new list carries `total`/`page`/`pageSize` and names its array (`roles`, `organizations` — **never** `items`). A list that should not paginate must name itself in the test's `EXEMPT` map **with a written reason**. |
| **Per-`httpPart` validation**        | `test/endpoint/_meta/request-schema-strictness.test.ts`                       | Body, querystring and params each get their own schema with `additionalProperties: false`. One merged schema is a failure.                                                                                                                                                       |
| **Input bounds ratchet**             | `docs/endpoints/input-bounds-baseline.json` (`total: 329` over 116 endpoints) | The number **may only go down**. Every new string gets a `maxLength`, every array a `maxItems`, every number a `maximum` — at the moment it is written, because raising the baseline is not an option. Run `npm run audit:bounds` if a legitimate reduction lands.               |
| **Error envelope + response schema** | `test/endpoint/_conformance/rules.ts`                                         | Every new endpoint declares a response schema and returns the standard `{error: {code, message, details}}` envelope. `fast-json-stringify` silently drops anything undeclared.                                                                                                   |

**And one recipe rather than a rule.** T33.3a and T33.5b both have to scope a list _without_ leaking
through its `total`. That exact problem was solved during #531: the settings list filtered gated
groups **after** fetching, so `skip`/`take` sliced the unfiltered set and `total` counted rows the
caller was not allowed to know existed. The fix is `deniedGroups()` in
[`src/services/settings/setting-groups.ts`](../../src/services/settings/setting-groups.ts) — exclude
in the **query**, so skip, take and count all operate on exactly the visible set. Copy that shape;
do not re-derive it.

## Exit criteria — the milestone DoD

1. A role is created, edited, granted and assigned entirely through the API — no migration, no deploy.
2. Every `/admin/*` endpoint's authorisation is expressed against the generated catalog, and
   `GET /admin/permissions` serves that catalog to the panel.
3. Record-level scope (`own` vs `all`) is enforced **in the query**, on at least content entries and
   orders, and a meta-test fails any admin list endpoint on an ownable model that bypasses the helper.
4. Organizations, memberships and a seeded root organisation exist; cross-org leakage is asserted
   per scoped model, not once overall.
5. No authorisation data travels in a token, asserted with a size bound.
6. **No capability regression:** the five current roles behave exactly as they do today, proved by a
   per-user effective-set snapshot taken before and after the migration.
7. Green gate on every commit; no AI trace.

## Task dependency order

```
T33.1a ─→ T33.1b ─→ T33.1c ─→ T33.1d ─→ T33.1e
                       │
                       └─→ T33.2a ─→ T33.2b ─→ T33.2c ─→ T33.2d
                                        │
                                        └─→ T33.3a ─→ T33.3b ─→ T33.3c
                                                         │
   (owner gate) ─────────────────────────────────────────┴─→ T33.4a ─→ T33.4b ─→ T33.4c ─→ T33.4d
                                                                          │
                                                                          └─→ T33.5a ─→ T33.5b ─→ T33.5c
```

## Effort roll-up

| Group                    | Sub-tasks | Effort |
| ------------------------ | --------- | ------ |
| T33.1 roles as data      | 5         | L      |
| T33.2 permission catalog | 4         | L      |
| T33.3 record-level scope | 3         | L      |
| T33.4 organizations      | 4         | XL     |
| T33.5 org-scoped data    | 3         | L      |
| **Total**                | **19**    | **XL** |

---

### T33.1a — Role and RoleCapability tables, with the level column `effort:M` · deps: none

**Goal / why:** Turn the five-value `AdminRole` enum into rows so an operator can express their own
org chart. This sub-task is only the data model and the migration — no API, no behaviour change —
because the migration is the dangerous part and deserves to land alone and be provable on its own.

**Personas:** 🗄️ Data (a migration that must not move anyone's access by one capability) · 🔒 Security

**Current state:** `AdminRole` is a Prisma enum with `SUPER_ADMIN | EDITOR | FULFILLMENT | SUPPORT |
DEVELOPER` (`prisma/schema.prisma`). `User.adminRole` holds one value, nullable. `capabilitiesFor()`
in `src/services/authz/capabilities.ts` maps role → capability list, with `DEVELOPER` returning all
20 and `null`/`SUPER_ADMIN` returning the 18 non-developer ones.

**Target state:** `Role(id, key, name, description, level, isSystem, sortOrder)`,
`RoleCapability(roleId, capability)` and `UserRole(userId, roleId)` as tables. `level` is the
integer rank borrowed from Quark's `persons_levels`, used from T33.1d onward for escalation guards.
`User.adminRole` is retained but no longer read — removed in T33.1e once nothing references it.

**Affected files (likely):** `prisma/schema.prisma`, a new migration, `prisma/seed/security.ts`.

**Sub-tasks:**

- [ ] Model `Role`, `RoleCapability`, `UserRole` with indexes on `roleId`, `userId` and `level`.
- [ ] Seed the five current roles as `isSystem` rows whose grants are generated **from
      `capabilitiesFor()` itself**, so the seed cannot disagree with the code it replaces. **This is
      also IDEA-33.2 (#149), folded in rather than run as a follow-up** _(2026-08-22)_: the five
      system roles _are_ the starter templates, so a fresh instance never faces a blank matrix. A
      separate task would have meant seeding roles twice.
- [ ] Assign `level`: DEVELOPER 100, SUPER_ADMIN 80, EDITOR/FULFILLMENT/SUPPORT 40.
- [ ] Migration backfilling `UserRole` from every user's current `adminRole`, including the `null`
      case, which today means SUPER_ADMIN.
- [ ] A snapshot fixture capturing every existing user's effective capability set pre-migration.

**Acceptance Criteria (AC):**

1. Given a database with users on all five enum values **and** users with `adminRole = null`, when
   the migration runs, then each user's effective capability set is byte-identical to the
   pre-migration snapshot — asserted per user, by set comparison, not by spot check.
2. Given the seeded roles, then their grants are derived from `capabilitiesFor()` at seed time, so a
   capability added to the code and not the seed cannot exist.
3. Given `Role.level`, then DEVELOPER ranks strictly above SUPER_ADMIN, which ranks strictly above
   the three operational roles.
4. Given the migration run twice, then it is idempotent — no duplicate `UserRole` rows.
5. Given a fresh instance with no data, then the seed produces exactly five system roles and the
   bootstrap developer resolves into the DEVELOPER role.
6. Given `RoleCapability`, then `(roleId, capability)` is unique — a grant cannot be duplicated.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests
- [ ] The pre/post effective-set diff is a committed test, not a manual check
- [ ] `npx prisma migrate deploy` clean on a copy of the dev database
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** the snapshot test is the whole point — build the fixture with users on every role
_including_ `null`, run the migration in the test, and diff the sets. Unit-test `level` ordering
separately so a future edit to the seed cannot silently flatten the ranks.

**Risks / edge cases:** the `null` adminRole case is the one that will be missed — today it means
SUPER_ADMIN, and a migration that maps it to "no role" locks out every legacy admin. Assert it
explicitly.

---

### T33.1b — Capability resolution service with per-user caching `effort:M` · deps: T33.1a

**Goal / why:** One function that answers "what may this user do", reading roles from the database
instead of the enum map, cached because it is now on the hot path of every admin request.

**Personas:** 🔒 Security (a stale positive is a hole) · ⚙️ DevOps (cache invalidation) · 🌐 API

**Current state:** `capabilitiesFor(adminRole)` is a pure function over a `const` map — no I/O, no
cache needed. `requireCapability()` in `src/plugins/auth.plugin.ts` calls
`adminHasCapability(admin.adminRole, capability)` synchronously inside an `onRequest` hook.

**Target state:** `resolveCapabilities(userId)` → union of the user's roles' grants, cached in Redis
with an explicit bust on any role, grant or assignment write. The `onRequest` hook becomes async
against it. A user may hold several roles; the effective set is the union.

**Affected files (likely):** `src/services/authz/` (new resolver + cache), `src/plugins/auth.plugin.ts`,
`src/lib/cache/`.

**Sub-tasks:**

- [ ] `resolveCapabilities(userId)` returning the union, with the developer-only set still gated.
- [ ] Redis cache keyed per user, short TTL **plus** explicit bust — never TTL alone.
- [ ] Bust on: role edited, grant added/removed, user assigned/unassigned, role deleted.
- [ ] Keep `capabilitiesFor()` as a thin shim over the resolver during the transition.

**Acceptance Criteria (AC):**

1. Given a user holding two roles, then their effective set is the union, and revoking one leaves
   the other's grants intact.
2. Given any grant or assignment change, when the affected user's **very next** request arrives,
   then it is evaluated against the new grants — authorisation is never eventually-consistent.
3. Given a cache miss, then the resolved set equals the set computed directly from the database.
4. Given a role deleted while a user holds it, then the user loses exactly that role's grants.
5. Given the cache, then a capability check adds no database round-trip on a warm key, asserted by
   counting queries.
6. Given a developer-only capability, then only a role that genuinely grants it resolves it — the
   union must not launder it through a second role.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, including the invalidation cases
- [ ] A test that mutates a grant and immediately re-requests, asserting the new verdict
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** the invalidation tests matter more than the happy path. Write one per bust trigger.
Mock Redis only where the existing suite already does; the cache behaviour itself needs a real one.

**Risks / edge cases:** a long TTL with no bust is the classic hole — a revoked admin keeps working
until it expires. Prefer a short TTL as a backstop and treat the explicit bust as the mechanism.

---

### T33.1c — Admin API for roles, grants and assignment `effort:M` · deps: T33.1b

**Goal / why:** The surface an operator actually uses: list, create, edit and delete roles, grant and
revoke capabilities, assign and unassign users.

**Personas:** 🎨 Admin experience · 🌐 API · 🔒 Security

**Current state:** No role endpoints exist. `src/routes/admin/users.routes.ts` can set
`adminRole` on a user as a plain enum field.

**Target state:** `/admin/roles` CRUD plus grant/revoke and assign/unassign, all behind
`users:manage` for now (it becomes `roles.*` in T33.2c). Uses `describeCrud` from the QA kit.

**Affected files (likely):** new `src/routes/admin/roles.routes.ts`, `src/controllers/admin/`,
`src/services/authz/role-admin.service.ts`, `src/models/admin/role.schemas.ts`,
`src/services/user/admin-user.service.ts`.

**Sub-tasks:**

- [ ] `GET/POST/PATCH/DELETE /admin/roles`, `PUT /admin/roles/:id/capabilities`,
      `PUT /admin/users/:id/roles`.
- [ ] Response shapes + OpenAPI, with the capability list resolved for display.
- [ ] Endpoint tests via `describeCrud` plus the role-specific scenarios.

**Acceptance Criteria (AC):**

1. Given an operator with `users:manage`, when they create a role granting `content:manage` and
   `media:manage` and assign a user, then that user passes exactly those two checks and fails every
   other, **without a restart**.
2. Given a role key that already exists, then the create is refused with a keyed 409.
3. Given a role with users assigned, when deletion is attempted, then it is refused with a keyed 409
   naming the assigned count — unless the documented reassignment parameter is supplied.
4. Given an unknown capability string in a grant request, then it is refused 422 naming the offender.
5. Given the endpoints, then every write round-trips: the row is read back and asserted.
6. Given an anonymous caller, then 401; given an authenticated caller without `users:manage`, then 403.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, using `describeCrud` for the generic classes
- [ ] OpenAPI regenerated; `gen:inventory:check` clean
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** `describeCrud` covers unauth/forbidden/validation/notfound/list/create/update/delete.
Add only the role-specific cases: duplicate key, delete-with-assignees, unknown capability.

**Risks / edge cases:** deleting a role is the destructive path. Decide explicitly whether assignees
are reassigned or the delete is refused, and make the choice loud.

---

### T33.1d — Escalation guards and the lock-out floor `effort:M` · deps: T33.1c

**Goal / why:** The grant path is the attack surface. Without these guards, "edit roles" silently
means "become a developer".

**Personas:** 🔒 Security (this sub-task **is** the security of the milestone) · 🧪 QA

**Current state:** No role editing exists, so no guard exists. The nearest precedent is the M26
developer tier, where `DEVELOPER_CAPABILITIES` is refused to a super-admin.

**Target state:** Four guards, enforced server-side: no actor grants a capability they do not
themselves hold; no actor edits or assigns a role whose `level` is ≥ their own; system roles cannot
be deleted or re-keyed; the last holder of `instance:manage` cannot lose it.

**Affected files (likely):** `src/services/authz/role-admin.service.ts`, `src/services/authz/guards.ts`.

**Sub-tasks:**

- [ ] Self-grant guard: the requested grant set must be a subset of the actor's effective set.
- [ ] Level guard using `Role.level` from T33.1a.
- [ ] System-role immutability (`isSystem`): no delete, no key change; name/description editable.
- [ ] Last-developer floor: a change that would leave zero accounts holding `instance:manage` fails.
- [ ] Audit every grant, revoke and assignment with actor, action, target role and target user —
      **including the before and after grant sets** (IDEA-33.5 / #152, folded in rather than run as a
      follow-up, 2026-08-22). "Role edited" does not answer an audit; the diff does, and adding it
      later means migrating the payload of rows already written.

**Acceptance Criteria (AC):**

1. Given an actor without `settings:manage`, when they create or edit a role granting it, then 403 —
   privilege escalation through role editing is impossible.
2. Given a non-developer super-admin, when they grant a developer-only capability, then 403.
3. Given an actor whose role level is 40, when they edit or assign a role of level 80, then 403.
4. Given a system role, when delete or key change is attempted, then a keyed 409.
5. Given the last account holding `instance:manage`, when a change would remove it, then it is
   refused — an instance can never be locked out of itself.
6. Given any grant, revoke or assignment, then an `AuditLog` row records actor, action, target role
   and target user, asserted by reading the row back.
   6a. Given a role's grants changed, then the audit row carries the **before and after** grant sets, so
   the log answers _what changed_ rather than _that something did_ — asserted by adding one grant and
   removing another in a single request and reading both sets back.
7. Given an actor editing **their own** role, then the self-grant and level guards still apply.

**Definition of Done (DoD):**

- [ ] All ACs verified by tests, each guard with a positive and a negative case
- [ ] 🔒 Security review recorded on the MR
- [ ] Green gate; no AI trace

**Test notes:** write the escalation attempts as explicit adversarial tests — an actor deliberately
trying each of the four routes. `asAdminWithout()` makes each two lines.

**Risks / edge cases:** the self-edit case is the subtle one — an operator editing the role they
themselves hold can widen their own grants unless the subset check runs against their _pre-edit_
effective set.

---

### T33.1e — Retire the AdminRole enum `effort:S` · deps: T33.1d

**Goal / why:** Finish the change. While the enum survives, two sources of truth exist and they will
drift.

**Personas:** 🗄️ Data · 👨‍💻 DX

**Current state:** After T33.1a–d, `User.adminRole` still exists and the enum is still referenced by
`capabilitiesFor()`'s shim, the seed, the dashboard widgets' role option, and `admin-user.service`.

**Target state:** `adminRole` and the `AdminRole` enum dropped; every reader goes through the
resolver. `docs/` and the `architecture` skill updated.

**Affected files (likely):** `prisma/schema.prisma` + migration, `src/services/authz/capabilities.ts`,
`src/services/user/admin-user.service.ts`, `src/services/dashboard/widgets/*`, `test/helpers/actors.ts`.

**Sub-tasks:**

- [ ] Find every `adminRole` reader and move it to the resolver.
- [ ] Update `test/helpers/actors.ts` — `roleGranting()`/`roleWithout()` resolve against rows now.
- [ ] Drop the column and the enum in one migration, after the readers are gone.
- [ ] Update `architecture` and `code-standards` skills where they describe the enum.

**Acceptance Criteria (AC):**

1. Given the codebase after this task, then `grep -r "adminRole"` returns no production reference.
2. Given `test/helpers/actors.ts`, then `asAdmin(caps)` still returns the least-privileged role and
   the kit's own tests pass unchanged.
3. Given the migration, then it runs only after the readers are removed — proved by the suite being
   green at each commit.
4. Given the full suite, then it passes unmodified apart from the actors helper.

**Definition of Done (DoD):**

- [ ] All ACs verified; no production `adminRole` reference remains
- [ ] Skills and docs updated
- [ ] Green gate; no AI trace

**Test notes:** this is the task most likely to break unrelated tests. Run the full suite between
each reader migration, not only at the end.

**Risks / edge cases:** dropping the column too early breaks the rollback path. Land the readers
first, in their own commit.

---

### T33.2a — The action vocabulary and resource-key convention `effort:S` · deps: T33.1b

**Goal / why:** Decide, once and in writing, what an action is and how a resource is named — before
any generator exists. Quark proves the cost of getting this wrong late: a third shape appears and
the check turns into string matching.

**Personas:** 🌐 API (the catalog is a contract) · 🔒 Security · 📚 Docs

**Current state:** 20 capabilities in `src/services/authz/capabilities.ts` — **19 of the form
`<area>:manage`, plus `audit:read`, which is not** _(corrected 2026-08-22)_. Two of the twenty
(`instance:manage`, `locales:manage`) are the developer-only tier, listed separately as
`DEVELOPER_CAPABILITIES`. No convention document exists.

**Target state:** A documented vocabulary. **Actions**, adopting Quark's proven set rather than our
guessed nine: `view · list · create · edit · publish · trash · restore · destroy · report · config ·
permit · search · process · block · export`. **Resource keys** are dot-segmented and lower-snake:
`content.<typeKey>`, `orders`, `media`, `roles`. A permission is `<resource>.<action>`.

**Affected files (likely):** `docs/authorization.md` (new), `src/services/authz/actions.ts`,
`.claude/skills/architecture/SKILL.md`.

**Sub-tasks:**

- [ ] Write `docs/authorization.md`: the action list with a one-line meaning for each, the resource
      convention, the wildcard rule, and the deny-by-default statement.
- [ ] Encode the action list as a `const` with a type, so an unknown action is a compile error.
- [ ] Map each of the 20 legacy capabilities onto its expansion set; the table is reviewed before
      any code depends on it. **`audit:read` is the one that must not be expanded mechanically** — it
      is a read grant, and giving it a manage expansion would hand every alias holder write access to
      the audit log.
- [ ] Record which actions are developer-only.

**Acceptance Criteria (AC):**

1. Given the action list, then each action has a written meaning distinguishing it from its
   neighbours — in particular `trash` vs `destroy`, and `config` vs `edit`.
2. Given the resource convention, then a resource key is derivable from a content type key without a
   lookup table.
3. Given the legacy alias table, then every one of the 20 capabilities has an explicit expansion,
   and the table is asserted by a test so shrinking an expansion is a deliberate act.
   3a. Given `audit:read`, then its expansion contains **only** read-shaped actions — asserted directly,
   because it is the single capability whose suffix is not `manage` and the one a generated table
   would get wrong.
4. Given `permit` as an action, then the document states that holding it on a resource is what
   allows granting others rights to that resource.
5. Given the wildcard rule, then it is defined **segment-wise** (`content.*.view`), and the document
   states explicitly that substring matching is forbidden, with the Quark bug as the rationale.

**Definition of Done (DoD):**

- [ ] The document exists and is linked from the `architecture` skill
- [ ] The alias table is a committed test fixture
- [ ] Green gate; no AI trace

**Test notes:** this task is mostly a document, but the alias table must be a fixture the later
tasks assert against, not prose.

**Risks / edge cases:** adopting all 15 actions for every resource explodes the matrix. The catalog
generator (T33.2b) must let a resource declare only the actions that apply to it.

---

### T33.2b — The catalog generator with boot-time guards `effort:M` · deps: T33.2a

**Goal / why:** Generate the permission catalog from the registries the system already has, so a new
content type contributes its permissions without a deploy, and an endpoint cannot declare a
permission that does not exist.

**Personas:** 🌐 API · 🔒 Security · 👨‍💻 DX

**Current state:** The registries exist and are introspectable — `ContentType` rows, the feature
registry (`src/services/features/registry.ts`), dashboard widgets, admin-search and admin-bulk. None
of them contributes permissions.

**Target state:** `buildPermissionCatalog()` producing grouped rows in Quark's proven shape —
`{ groupKey, groupLabel, resourceKey, resourceLabel, actions[] }` — from the static area list ×
declared actions, plus a per-content-type expansion. Boot fails on a duplicate key or on an endpoint
declaring an unknown permission.

**Affected files (likely):** new `src/services/authz/catalog.ts`, `src/services/features/registry.ts`,
`src/services/content/content-type-admin.service.ts`.

**Sub-tasks:**

- [ ] Generator over the static resource list, each declaring its applicable actions.
- [ ] Per-content-type expansion, computed at read time so a runtime-created type is included.
- [ ] Boot guards: duplicate key, unknown action, endpoint declaring a permission not in the catalog.
- [ ] Segment-wise wildcard matcher with an explicit deny-by-default and a developer-only exclusion.

**Acceptance Criteria (AC):**

1. Given an endpoint declaring a permission absent from the catalog, then **boot fails** naming the
   endpoint — an unknown permission can never reach production.
2. Given a content type created through the API, then its
   `content.<key>.{view,list,create,edit,publish,trash,restore,destroy}` permissions exist with no
   restart and no migration.
3. Given `content.*.view`, then it passes for every content type, including ones created afterwards.
4. Given `content.blog.view` as a grant and `content.blog_post.view` as the check, then it is
   **denied** — the Quark substring collision is asserted as a negative test.
5. Given a wildcard grant, then it never resolves a developer-only permission.
6. Given a duplicate resource key, then boot fails naming both contributors.
7. Given the catalog, then developer-only entries carry a flag so the panel can hide them.

**Definition of Done (DoD):**

- [ ] All ACs verified, including the substring-collision negative
- [ ] A meta-test asserting every route's declared permission is in the catalog
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC4 is the one that earns this task. Write it first, from the Quark bug.

**Risks / edge cases:** combinatorial explosion — 20 content types × 8 actions is 160 rows before
anything else. Group aggressively and let wildcards carry the common cases.

---

### T33.2c — Migrate the endpoints onto the catalog `effort:L` · deps: T33.2b

**Goal / why:** Replace `requireCapability("x:manage")` with a real permission on each route, so
least privilege becomes expressible rather than theoretical.

**Personas:** 🔒 Security · 🌐 API · 🧪 QA

**Current state:** **36** group-level `requireCapability(...)` hooks and 40 references in total,
all coarse _(counted 2026-08-22)_. After #78 they run in `onRequest`.

**Target state:** Each route declares `requirePermission("orders.refund")` etc. The legacy aliases
stay resolvable so the migration can be incremental, with a removal criterion recorded.

**Affected files (likely):** every file under `src/routes/admin/`, `src/plugins/auth.plugin.ts`.

**Sub-tasks:**

- [ ] `requirePermission()` alongside `requireCapability()`, sharing the resolver.
- [ ] Migrate route groups one area at a time, each its own commit.
- [ ] Split the coarse ones where a real distinction exists — publish vs edit; refund vs view.
- [ ] Record the alias-removal criterion: aliases go when the last route stops using them.

**Acceptance Criteria (AC):**

1. Given a role granted `content.blog_post.edit` but not `.publish`, then editing succeeds and
   publishing is 403 with the standard envelope.
2. Given a legacy alias holder, then they pass every permission the alias expands to, asserted
   against the T33.2a fixture.
3. Given the full endpoint surface, then `gen:inventory` records the declared permission per
   endpoint in the Auth column.
4. Given the conformance sweep, then every protected endpoint still answers 401 anonymous and 403
   to an authenticated actor lacking its permission.
5. Given the migration complete, then no route references a `<area>:manage` capability directly.

**Definition of Done (DoD):**

- [ ] All ACs verified; the conformance sweep green across all 404 endpoints
- [ ] Inventory regenerated; `gen:inventory:check` clean
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** the conformance sweep is the safety net here — it already asserts 401/403 across the
whole surface, so run it after each area.

**Risks / edge cases:** splitting a coarse capability narrows someone's access. Every split is a
behaviour change and needs a line in the MR.

---

### T33.2d — `GET /admin/permissions` and the panel contract `effort:S` · deps: T33.2c

**Goal / why:** Serve the catalog so the panel renders a real matrix and never hardcodes a
permission string.

**Personas:** 🌐 API · 🎨 Admin experience · 🌍 i18n

**Current state:** Nothing exposes a machine-readable permission list.

**Target state:** `GET /admin/permissions` returning the grouped catalog with localised labels and
the developer-only flag.

**Affected files (likely):** `src/routes/admin/permissions.routes.ts`, `src/i18n/messages/*`.

**Sub-tasks:**

- [ ] The endpoint, grouped for display, behind `roles.view`.
- [ ] Localised group/resource/action labels through the message catalog, en + fa.
- [ ] Endpoint scenarios per the `endpoint-testing` skill.

**Acceptance Criteria (AC):**

1. Given a holder of `roles.view`, then the grouped catalog returns with labels in the caller's
   locale; given a guest, then 401.
2. Given a non-developer caller, then developer-only entries are flagged (not omitted), so the panel
   decides presentation.
3. Given `?locale=fa`, then labels are Farsi and `Content-Language` is set.
4. Given a missing translation, then it degrades to the default locale, never to a key or a 500.
5. Given a content type created at runtime, then it appears in the next response.

**Definition of Done (DoD):**

- [ ] All ACs verified; en/fa catalog parity asserted
- [ ] OpenAPI regenerated
- [ ] Green gate; no AI trace

**Test notes:** reuse the existing message-catalog parity test rather than adding a second one.

**Risks / edge cases:** payload size on an instance with many content types — support grouping and,
if needed, a per-group query.

---

### T33.3a — Owner columns and the scoped-query helper `effort:M` · deps: T33.2b

**Goal / why:** Make "may this actor edit _this_ row" answerable, and answerable **in the query** —
the difference between a scoped list and a leak through pagination totals.

**Personas:** 🔒 Security · 🗄️ Data

**Current state:** Ownership exists ad hoc: `Case.userId`, `UgcPost` author, `Order` customer, each
checked by hand in its service. `Entry` has no owner column. All authorisation is global.

**Target state:** `createdById` / `ownedById` on ownable models with indexes, and one helper that
turns (actor, permission, scope) into a Prisma `where` fragment. Scope modifiers on a grant:
`content.blog_post.edit:own`.

**Affected files (likely):** `prisma/schema.prisma` + migration, new `src/services/authz/scope.ts`,
`src/repositories/content/entry.repository.ts`.

**Sub-tasks:**

- [ ] Owner columns + indexes on `Entry` and the other ownable models; backfill.
- [ ] **Decide and record** the null-owner rule for legacy rows — visible to `all` only, or to
      nobody. It is a security decision, not a default.
- [ ] Scope parsing (`:own` suffix) and the `where`-fragment helper.
- [ ] Apply to content entries and orders; write the recipe for the rest.

**Acceptance Criteria (AC):**

1. Given `content.blog_post.edit:own`, when the holder edits their own entry, then success; another
   user's entry, then 403 — and the error does not disclose the entry's existence.
2. Given the same grant, when they list, then only their own appear **and the pagination total
   reflects the scoped count**, not the global one.
3. Given a null-owner legacy row, then the recorded rule holds, asserted by a test.
4. Given the helper, then the scope is applied as a `where` fragment — proved by asserting the
   generated query, not just the result set.
5. Given an actor with `:all`, then behaviour is identical to today.
6. Given an aggregate (count, sum) on a scoped model, then it is computed over the scoped set.

**Definition of Done (DoD):**

- [ ] All ACs verified, including the pagination-total case
- [ ] The null-owner decision recorded in `docs/authorization.md`
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC2 and AC6 are the ones that catch filter-after-fetch. Assert totals and aggregates,
not just the rows.

**Risks / edge cases:** filtering after fetching passes a naive list test and leaks through totals,
exports and aggregates. Push the scope into the query and assert the query.

---

### T33.3b — Per-entry visibility and the derived surfaces `effort:M` · deps: T33.3a

**Goal / why:** An entry that only some roles may see, honoured everywhere it could leak — not only
on the endpoint someone remembered.

**Personas:** 🔒 Security · 📊 Product

**Current state:** `EntryStatus` controls published/draft only. There is no per-record visibility.

**Target state:** `Entry.visibleToRoleIds`, honoured by admin reads, public reads, search, sitemap
and bulk actions.

**Affected files (likely):** `prisma/schema.prisma`, `src/services/content/content-read.service.ts`,
`src/services/search/*`, `src/services/seo/sitemap*`, `src/services/admin/admin-bulk/*`.

**Sub-tasks:**

- [ ] `visibleToRoleIds` + index; empty means "no restriction".
- [ ] Honour it in: admin list/detail, public read, search, sitemap, bulk actions, exports.
- [ ] Make admin-search and bulk-actions scope-aware.

**Acceptance Criteria (AC):**

1. Given an entry restricted to `editor`, when a support admin lists or searches, then it is absent;
   when an editor does, then present.
2. Given a public read of a restricted entry, then 404 to anonymous callers **regardless of publish
   status**, and it is absent from search results and the sitemap.
3. Given a bulk action over a selection containing rows the actor may not see, then it fails
   atomically with a keyed error naming the forbidden count, and **no row is modified**.
4. Given an export, then restricted rows are absent.
5. Given an empty `visibleToRoleIds`, then behaviour is exactly as today.

**Definition of Done (DoD):**

- [ ] All ACs verified, one per leak channel
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** write one test per channel — list, detail, search, sitemap, bulk, export. The
forgotten channel is the vulnerability.

**Risks / edge cases:** the sitemap and search index are the two that are populated asynchronously;
a restriction applied after indexing must bust them.

---

### T33.3c — The scope meta-test `effort:S` · deps: T33.3b

**Goal / why:** Make the rule mechanical, exactly as T30.6's conventions meta-test did for
round-trips. A new endpoint must not be able to forget scoping.

**Personas:** 🧪 QA · 🔒 Security · 👨‍💻 DX

**Current state:** `test/endpoint/_meta/conventions.test.ts` exists and proves the pattern works,
with `__fixtures__` proving it can fail.

**Target state:** A meta-test failing any admin list endpoint reading an ownable model without the
scope helper, with fixtures proving it fails.

**Affected files (likely):** `test/endpoint/_meta/conventions.test.ts`, `test/endpoint/_meta/__fixtures__/`.

**Sub-tasks:**

- [ ] Declare the ownable-model list in one place, shared with the helper.
- [ ] The rule + a deliberately-violating fixture and a compliant one.

**Acceptance Criteria (AC):**

1. Given a repository function reading an ownable model without the helper, then the meta-test fails
   and names the function.
2. Given the violating fixture, then the checker flags it; given the compliant fixture, then it does not.
3. Given a model added to the ownable list with no scoped reader, then the test fails.

**Definition of Done (DoD):**

- [ ] All ACs verified; fixtures committed
- [ ] Green gate; no AI trace

**Test notes:** follow the shape of the existing conventions meta-test exactly — same fixture
convention, same failure-message style.

**Risks / edge cases:** a purely textual check produces false positives on helper functions. Scope
the rule to repository/service files that take an actor.

---

### T33.4a — Organization and Membership model `effort:L` · deps: T33.3a · **owner gate**

**Goal / why:** A company as a first-class party, so one account can act inside several with a
different role in each. This is the milestone's expensive, hard-to-reverse decision.

**Refs:** #5 (IDEA-B2B.1) — this is its foundation.
**Personas:** 🔒 Security · 🗄️ Data · 📊 Product

**Current state:** Nothing. Users are individuals. `Address` carries a free-text company name for
shipping; `CustomerTaxProfile` holds a VAT id against a **user**, already the wrong shape for a
company buying on behalf of staff.

**Target state:** `Organization` as **its own table** — the Quark migration shows both `user_id` and
`organization_id` pointing at one `persons` table, and that unification is the recorded source of
its problems. `Membership(userId, organizationId, roleId, status)`, several per user. A seeded root
organisation so no code path needs a null branch.

**Affected files (likely):** `prisma/schema.prisma` + migration, `prisma/seed/security.ts`, new
`src/services/organization/`.

**Sub-tasks:**

- [ ] `Organization`: legal name, VAT/tax id, registration number, billing address, contacts, status.
- [ ] `Membership` with `(userId, organizationId)` unique and a status enum.
- [ ] Seed the root organisation; migrate every existing user into it.
- [ ] Decide and record the `CustomerTaxProfile` ↔ organisation relationship.

**Acceptance Criteria (AC):**

1. Given the migration on an existing database, then every user holds a membership in the root
   organisation and every user's effective access is unchanged.
2. Given the root organisation, then it cannot be deleted.
3. Given a user with memberships in A and B, then each carries its own role independently.
4. Given `(userId, organizationId)`, then it is unique — a user cannot hold two memberships in one org.
5. Given a suspended organisation, then its memberships resolve as suspended.
6. Given the schema, then `Organization` and `User` are separate tables with no shared-table
   inheritance — asserted by a schema test.

**Definition of Done (DoD):**

- [ ] All ACs verified; the tax-profile decision recorded
- [ ] Migration proved on a copy of the dev database
- [ ] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC1 is the regression net — run the pre-existing suite unmodified after the migration.

**Risks / edge cases:** this is the decision worth a short spike first. Reversing it later is a data
migration across every scoped table.

---

**Decision recorded (T33.4a sub-task 4) — `CustomerTaxProfile` stays personal.** An organisation
carries its own `vatId`/`vatIdCountry`/`registrationNumber` on `Organization`. One profile row
serving either owner, keyed by whichever column is not null, is the `persons` shape this milestone
refused. The validation columns are duplicated in shape but not in truth — each row validates its
own id. **T33.5c** decides which of the two a checkout reads for an order placed on behalf of an
organisation.

---

### T33.4b — Acting-organisation resolution `effort:M` · deps: T33.4a

**Goal / why:** Decide how a request says which organisation it is acting as, and validate it on
every request. Quark chains it (`at($this->getChainedOrg())`); we make it explicit.

**Personas:** 🔒 Security · 🌐 API

**Current state:** No organisation context exists.

**Target state:** The acting organisation arrives as a documented header, is validated against the
caller's memberships on **every** request, and the zero/one/many-membership defaults are documented.

**Affected files (likely):** `src/plugins/` (request context), `src/services/authz/`.

**Sub-tasks:**

- [x] Header + resolution in `onRequest`, after auth, before the permission check.
- [x] Defaults for zero, one and many memberships.
- [x] Extend the permission check to `(actor, organisation, resource, action)`.

**Acceptance Criteria (AC):**

1. ✅ Given a user with memberships in A and B holding different roles, when acting as A then they
   hold A's capabilities only; switching to B changes them **without a re-login**.
2. ✅ Given an organisation the caller is not a member of, then 403 and the organisation's existence
   is not disclosed.
3. ✅ Given no acting organisation, then the documented default applies — asserted for the zero-,
   one- and many-membership cases separately.
4. ✅ Given a suspended membership or organisation, then every request in that context is rejected,
   **including sessions established before the suspension**.
5. ✅ Given the resolution, then it runs after authentication and before authorisation.

**Definition of Done (DoD):**

- [x] All ACs verified; the default rule documented (`docs/authorization.md` → "The acting
      organisation", plus the `X-Organization` paragraph in the OpenAPI description)
- [x] Green gate; 🔒 security cleared; no AI trace

**Test notes:** AC4 needs a live-session test: establish a session, suspend, then re-request.

**Risks / edge cases:** suspension must invalidate live sessions, not merely block new logins.

---

**What this task actually settled.**

**The header carries the KEY, not the id.** A key is stable, readable and already known to a client
that belongs to the organisation; the id is the thing AC2 is trying not to disclose, and asking the
client to echo it back is a slow way of disclosing it.

**Switching REPLACES the capability set.** A union passes AC1's letter — capabilities do change on
switching — and defeats its purpose: an editor at head office would carry editing rights into a
customer's company. `instance:manage` is the single exemption, on the same two grounds the
per-entry visibility exemption took: without it a holder who switches cannot switch back or repair
anything, and it grants nothing new because that holder can already assign themselves any role
anywhere. The endpoint suite asserts the losing half explicitly, and the union implementation fails
three of its tests.

**A second migration, not an edit.** T33.4a enrolled every user that existed when it ran, which
made the root-membership guarantee true at one instant; T33.4b depends on it holding permanently,
because an acting organisation is resolved from memberships and a user with none is locked out of
everything. `20260824160000_enrol_new_users_in_root_organization` makes it an `AFTER INSERT`
trigger — the same argument as the root-delete guard: an invariant belongs where signup, Google
login, the admin create endpoint, the seed and a console session cannot each forget it.

It is a separate file because `20260824150000_…` had already merged. Prisma records an applied
migration by name **and checksum**, so appending to a file stage has run turns every later
`migrate deploy` into a "migration modified after being applied" failure. That also fixed the
sharded-run failure this task hit: the test template is migrated by `migrate deploy`, which skips a
name it has already recorded, so a new file is what reaches it.

**A consequence worth knowing:** Prisma inserts the user before a nested `memberships.create`, so
the trigger has already written the root row. A caller that also creates one gets T33.4a AC4's
one-per-person-per-organisation refusal. Root enrolment is the database's; no caller needs to
repeat it, and the integration suite pins that.

**`GET /admin/me` echoes the acting organisation**, because `capabilities` is now an answer about a
context rather than about an account — a panel that renders the set without saying where it applies
is showing a claim the operator cannot check. The list of organisations to switch _to_ is T33.4c's.

---

### T33.4c — Membership lifecycle and organisation CRUD `effort:M` · deps: T33.4b

**Goal / why:** Invite, accept, change role, suspend, remove — plus the admin and self-service
surfaces.

**Personas:** 🎨 Admin experience · 🔒 Security · 🔔 Notifications

**Current state:** Nothing.

**Target state:** Full lifecycle with a signed, expiring, single-use invitation, and an organisation
admin who may manage their own organisation and nothing outside it.

**Affected files (likely):** `src/services/organization/`, `src/routes/admin/organizations.routes.ts`,
`src/routes/account/me-organizations.routes.ts`.

**Sub-tasks:**

- [x] Organisation CRUD for platform admins.
- [x] Membership invite/accept/change-role/suspend/remove.
- [x] Signed, expiring, single-use invitation bound to org + address.
- [x] 🔔 Notifications: invitation sent, invitation accepted, membership suspended/removed, role
      changed — each through `notify()`, in the recipient's locale.

**Acceptance Criteria (AC):**

1. ✅ Given an invitation, then it is single-use, expires, is bound to the inviting organisation and
   the invited address, and replaying it after acceptance fails.
2. ✅ Given an organisation admin, then they may manage their own organisation's memberships and
   nothing outside it — proved by a cross-org attempt **per membership endpoint**.
3. ✅ Given an invitation to an address with no account, then the documented flow applies and is
   tested.
4. ✅ Given each lifecycle event, then the corresponding notification is raised with the right
   recipient and locale.
5. ✅ Given removal of the last admin of an organisation, then it is refused — and so are suspension
   and demotion, which lock it equally.

**Definition of Done (DoD):**

- [x] All ACs verified; every notification asserted
- [x] Green gate; 🔒 security cleared; no AI trace

---

**What this task actually settled.**

**Two capabilities, not one.** `organizations:manage` administers a company's record;
`memberships:manage` administers who may act inside it. Collapsing them would mean anyone who can
rename a company can also let themselves into it — the same argument that keeps `order_workflow`
separate from `orders`.

**Every `:id` route checks the organisation twice, and a meta-test says so.** The permission gate
answers a question about the organisation the caller is ACTING in (T33.4b); the path names a
possibly different one. Without the second check an org admin passes the gate on their own role and
then edits somebody else's company. The breakdown's test note asked for a per-endpoint cross-org
attempt "because that is where a missed scope check hides" — so there are eight of those AND
`test/endpoint/_meta/organization-scope.test.ts`, which covers the fourteenth endpoint before
anybody writes it. Removing the boundary fails eight tests; removing one route's check makes the
meta-test name that route.

**A cross-organisation attempt is 404, not 403**, for the reason per-entry visibility settled: a
caller must not learn an organisation exists by watching the status code change.

**The failure mode is closed.** An organisation admin who omits `X-Organization` acts at root, holds
nothing there, and is refused. This was found by a test that expected 201 and got 403 — the test was
wrong, not the code, and it now asserts the behaviour deliberately.

**An invitation is a credential, so four properties are four mechanisms.** Unguessable
(`randomBytes(32)`, not a structured id); bound to organisation AND address, compared in constant
time; single-use through a conditional `updateMany`, so concurrent redeems cannot both win;
expiring, asserted at redemption rather than swept, so a missed cron job cannot silently extend a
credential's life. Only the SHA-256 hash is stored and no response body carries the token. One
PENDING invitation per address — several live tokens for one address are several ways in, and only
one of them is expected.

**AC3 needed no new flow.** OTP sign-in already creates an account for an unknown address, so an
invitee with no account signs in and then redeems. The alternative — a token that itself mints an
account — would make the emailed string a full credential rather than a claim to be matched.

**AC5 covers three verbs, not one.** Removal, suspension and demotion lock an organisation equally.
It fires only when there WAS an administrator to lose, or a fresh organisation would be impossible
to populate. Root is stricter: no delete, no re-key, no suspend, and no removing members — a trigger
would re-enrol them anyway, so suspension is the expressible act.

**Two guards had to widen to stay honest.** `system-roles.test.ts` compared the code against a grant
snapshot in ONE migration, which has shipped and is therefore immutable; it now reads the union of
every migration, so the vocabulary can grow the only way it legally can. And the pagination contract
caught the invitation list returning an unpaginated array — it is now paginated for real, because
accepted and revoked invitations are kept as history and the list grows with every invite ever sent.
Only the `/me/organizations` switcher list is exempt, with the reason recorded.

**Test notes:** the cross-org attempt must be written per endpoint, not once — that is where a
missed scope check hides.

**Risks / edge cases:** an invitation is a credential. Sign it, expire it, bind it, and never make it
guessable.

---

### T33.4d — The token audit `effort:S` · deps: T33.4c

**Goal / why:** Prove, mechanically and permanently, that no authorisation data enters a token. Quark
packed roles into its payload until it could no longer be parsed; this is the guard that makes the
same mistake impossible here.

**Personas:** 🔒 Security · 🧪 QA

**Current state:** The access token carries `userId` only (`src/services/auth/token.service.ts`).

**Target state:** A test asserting the token's claim set and a size bound, run against a user with
many memberships.

**Affected files (likely):** `test/integration/auth-token-shape.test.ts` (new).

**Sub-tasks:**

- [x] Assert the exact claim allow-list.
- [x] Assert a size bound with a user in 20 organisations.

**Acceptance Criteria (AC):**

1. ✅ Given a user with memberships in 20 organisations, then the access token contains no
   membership, role, permission or organisation data.
2. ✅ Given the token, then its claim set is exactly the documented allow-list — a new claim fails
   the test.
3. ✅ Given the token, then its encoded size is within the asserted bound.

**Definition of Done (DoD):**

- [x] All ACs verified
- [ ] ~~the test lands in the same MR as memberships, not later~~ — **missed.** T33.4c (#143) merged
      as `!74` before this was written, so the audit lands one MR later. The intent of that clause
      was that memberships must not ship with the token unaudited; the gap was one MR and no
      release, and the audit shows the token never carried any of it.
- [x] Green gate; 🔒 security cleared; no AI trace

---

**What this task actually settled.**

**It is a security rule before it is a size rule.** A token that carries what a caller MAY DO keeps
saying so after the answer changes, so revoking a role would mean waiting out an expiry. T33.4b
resolves capabilities and memberships from rows on every request precisely so a suspension lands on
the next one — and that property holds only while the token stays a name. The precedent platform's
unparseable token was how they found out, not what was wrong.

**An allow-list, and a second one over the call sites.** The runtime test covers the five
`jwt.sign` calls that exist and says nothing about the sixth. So the file also reads every call site
out of `src/` — walking the tree rather than trusting a list — and fails on a claim outside the
declared set. That is what makes it permanent rather than a snapshot, which is what the goal asked
for.

**The size assertion is relative, not just absolute.** A token for a user in twenty organisations is
byte-identical in length to one for a user in none. A payload that grew even slightly with
memberships fails there long before it grows enough to break a header limit.

**Two mistakes the test found in itself.** `jwt.decode` THROWS on a non-JWT rather than returning
null, so the refresh-token assertion had to expect the refusal. And the first call-site regex
matched `name:` only — missing ES6 shorthand, which is exactly how `{ userId }` is written, so it
reported that the access token signs nothing at all. Both were caught by running the guard against a
deliberate regression rather than by reading it.

**Test notes:** assert the allow-list, not a denylist — a denylist misses the claim nobody thought of.

**Risks / edge cases:** none; this task exists to prevent a risk.

---

### T33.5a — Choose and record the scoped-table list `effort:S` · deps: T33.4a

**Goal / why:** Decide explicitly which tables an organisation owns. A table that is deliberately
global is a decision, not an omission.

**Personas:** 🗄️ Data · 🔒 Security · 📚 Docs

**Current state:** No table has an organisation column.

> ⚠️ **`entry_field_claims` did not exist when this breakdown was written** and is the one table that
> cannot simply be classified _(added 2026-08-22)_. #533 gave it the primary key
> `@@id([fieldKey, value])` — **globally unique, with no organisation column** — so that a product's
> translations can share one reference code while two different products cannot. In a multi-tenant
> instance that same key means **organisation A claiming `SKU-1` permanently blocks organisation B**,
> and `claimSharedValues()` refuses with a 409 naming the field and the value — which discloses that
> some other tenant is using that code. A uniqueness constraint is a side channel.
>
> **Decision (T33.5a, binding):** the claim is **scoped**. The key becomes
> `@@id([organizationId, fieldKey, value])`, backfilled to the root organisation, and the 409 is
> raised only against claims within the acting organisation. A global reference namespace would be a
> feature an operator asks for, not a default they inherit from a constraint.

**Target state:** A recorded list: scoped (entries, orders, carts, media, forms, submissions, cases,
UGC) versus deliberately global (settings, currencies, countries, tax rates, taxonomies, roles).

**Affected files (likely):** `docs/authorization.md`.

**Sub-tasks:**

- [x] Classify every model; record the reason for each global one.
- [x] Encode the scoped list as a constant the migration and helper both read.
- [x] **`entry_field_claims`: re-key to `(organizationId, fieldKey, value)`** per the decision above,
      and extend `src/services/content/shared-fields.ts` so a claim is taken, released and mirrored
      within the acting organisation. The eight #533 tests must stay green unchanged for a
      single-organisation instance.

**Acceptance Criteria (AC):**

1. Given the list, then every Prisma model appears in exactly one of the two groups.
2. Given a new model added later with no classification, then a test fails.
3. Given reference data (countries, currencies, tax rates), then it is global — scoping it by
   accident would be a silent functional regression.
4. Given organisations A and B, when each creates a product carrying the reference `SKU-1`, then both
   succeed — and within either organisation a second product with that code is still refused with the
   #533 conflict. Asserted directly: it is the case that proves the constraint is no longer a
   cross-tenant channel.

**Definition of Done (DoD):**

- [x] All ACs verified; the classification is a committed constant, not prose
- [ ] Green gate; no AI trace

**Test notes:** the "every model is classified" test is what keeps this honest as the schema grows.

**Risks / edge cases:** scoping reference data breaks the storefront quietly rather than loudly.

---

**⚠️ Seven judgement calls, for the owner to confirm before T33.5b writes columns.**

Each is classified with a defensible reason, but the reason is a reading of intent rather than
something the code forces — and T33.5b makes them expensive to reverse, because changing one after
the columns exist is a data migration rather than a line edit.

| Model                                | Classified | The argument the other way                                                                                                                                          |
| ------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Wallet` (+ deposits, holds, ledger) | **scoped** | credit issued by A must not be spendable at B — unless the instance means one balance across the whole storefront                                                   |
| `CustomerGroup`, `UserCustomerGroup` | **scoped** | segmentation is the seller's commercial policy — unless groups are instance-wide customer tiers                                                                     |
| `PriceList`                          | **scoped** | pricing is commercial policy; it hangs off `CustomerGroup`, so these two must agree either way                                                                      |
| `Menu`, `MenuItem`                   | **scoped** | per-organisation storefront navigation — unless the instance serves one navigation for all                                                                          |
| `NewsletterSubscriber`               | **scoped** | a list belongs to whoever collected consent, and merging lists across tenants is a consent problem                                                                  |
| `AuditLog`                           | **global** | the instance's record, which a tenant must not be able to leave — but T33.5b may still want an organisation column for FILTERING, which is different from ownership |
| `SavedView`                          | **global** | a per-person filter — though the rows it filters are scoped, so a view could name a context                                                                         |

Everything else follows from an argument already settled in this milestone: people are not tenants'
records (T33.4a), the model is global while the content is scoped, the vocabulary that defines
scoping cannot itself be scoped, and reference data fails quietly when scoped.

**A third distinction the ACs did not ask for.** A scoped row either owns an `organization_id` or
inherits one through a parent it already points at. Giving `cart_lines` its own column would be a
second source of truth that can disagree with its cart, and a query filtering on the wrong one would
be wrong in a way no test would notice. `modelsNeedingColumn()` is therefore what T33.5b migrates —
**31 of the 57 scoped models, not all of them** — and two tests keep the chains coherent: a `via`
parent must itself be scoped, and every chain must terminate.

**On the re-key.** The organisation comes from the ACTING context at write time, not from the entry:
entries take their own column in T33.5b, and until they do the two coincide because every request
acts as root. `releaseStaleClaims` is scoped by organisation as well as by group, or a write in one
organisation could free a claim held in another. The migration adds the column with a root default
to backfill and then DROPS it, so a claim must say which organisation took it.

Two assertions outside the #533 suite reach into the table by its primary key
(`reservation-repo.test.ts`, and one line of `shared-fields.test.ts`); those assert on the table's
shape rather than on the rule and now read by the new key. Every behavioural assertion is untouched.
The breakdown says eight #533 tests; the file has seven.

---

### T33.5b — The organisation column and the wide migration `effort:L` · deps: T33.5a

**Goal / why:** Carry the organisation through the domain, backfilled to the root organisation so a
single-organisation instance is unaffected.

**Personas:** 🗄️ Data · ⚙️ DevOps

**Current state:** Every list query is global.

**Target state:** `organizationId` + index on every scoped table, backfilled to root; every scoped
repository read goes through the extended helper.

**Affected files (likely):** `prisma/schema.prisma` + a broad migration, `src/repositories/**`.

**Sub-tasks:**

- [ ] Migration adding column + index per scoped table, in one ordered migration.
- [ ] Extend the T33.3a helper from own/all to own-org/all-orgs.
- [ ] Route every scoped repository read through it.
- [ ] A cross-organisation permission, audited whenever exercised.

**Acceptance Criteria (AC):**

1. Given the migration on an existing single-organisation database, then every row belongs to root
   and **the pre-existing suite passes unmodified**.
2. Given an A-scoped actor, when they list, search, export, count or bulk-act on any scoped model,
   then no B row is returned or affected — asserted **once per scoped model**.
3. Given the cross-organisation permission, then its holder sees all organisations and each such
   request is audited with actor, permission and scope.
4. Given the biggest scoped tables, then the query plans after the migration are recorded and use the
   new index.
5. Given a scoped model read without the helper, then the meta-test fails naming the function.

**Definition of Done (DoD):**

- [x] All ACs verified; the per-model leakage matrix complete
- [x] Query plans recorded — `docs/endpoints/perf/T33.5b-organization-column-plans.md`, with the
      counterfactual (index dropped: 2.5 ms bitmap index scan → 7.9 ms sequential scan discarding
      45 000 rows), because a plan showing an index _can_ be used proves nothing on its own
- [x] Green gate; 🔒 security cleared; no AI trace

---

**What this task actually settled.**

**The owner's classification, asked BEFORE any column was written.** Reversing one afterwards is a
data migration rather than a line edit, so the seven judgement calls T33.5a flagged were put to the
owner first. Answer (2026-08-24): _one shop whose organisations own CONTENT, not a marketplace of
sellers._ Ten models moved to instance-wide — wallets and their ledger, customer groups and price
lists, menus, the newsletter list — and the migration went from 31 tables to 15.

**`AuditLog` is instance-owned AND carries a column.** For FILTERING only: it must never narrow a
read by the acting context, or a tenant filters itself out of the instance's own audit.
`scopingColumns()` and `modelsNeedingColumn()` are therefore two different lists, with a test
asserting `AuditLog` is in one and not the other.

**AC1 overruled a design instinct.** Columns with no model-level default — on the argument that a
writer should SAY which organisation a row belongs to — produced 274 type errors across ~105 test
files, and AC1 requires the pre-existing suite pass UNMODIFIED. On a one-shop instance the value a
write means when it does not say IS the instance, so `@default("org_root")` is the honest answer.
`memberships`, `organization_invitations` and `entry_field_claims` keep NO default: they name their
organisation as their subject.

**Two enums, not more values on one.** `Scope` answers "whose record is this", `OrgScope` answers
"which organisation is it in". Collapsing them would make `own` ambiguous the moment a second
organisation exists. `own_org` is the default, so a grant silent about organisations reaches only the
acting one; widening is the explicit `:all_orgs` suffix.

**AC2 is generated, not written.** Fifteen hand-written cases would prove fifteen models and say
nothing about the sixteenth, and the sixteenth is the one that leaks. Each case also asserts the
COUNT agrees with the list — a `total` computed without the narrowing is the leak #531 fixed for
settings, one axis over.

**AC5 took two corrections to reach literally.** The first rule matched `organizationId` anywhere in
a function, so an unused parameter passed — the "a parameter is not a control" defect T33.3c already
solved, rebuilt. Requiring the helper RAISED the count 79 → 81. Then "route all 79" turned out to be
the wrong goal: 52 must not narrow (addressed by a stronger credential, uniqueness pre-checks, the
public storefront, hydration for already-narrowed ids). Seventeen admin reads were routed through the
helper; the count reached **0** and the assertion is now `toEqual([])`.

**Two defects the compiler surfaced that were on no list.** The nav badge cache was keyed without the
organisation — the narrowing would have been correct and Redis would have undone it. And write-time
asset validation was unnarrowed, so an admin could attach another tenant's asset id to an entry and
have it validate; it is refused now.

**Test notes:** AC2 is a matrix, not a test — one row per scoped model. Generate it from the scoped
list so a new model cannot be omitted.

**Risks / edge cases:** index-less scoped queries on the biggest tables will not fail, they will just
get slow. Check the plans.

---

### T33.5c — Scope the derived surfaces `effort:M` · deps: T33.5b

**Goal / why:** The subtle leaks are the aggregate ones — a count, a dashboard tile, a report total,
a "3 results" hint on an empty search — because they disclose without returning a row.

**Personas:** 🔒 Security · 📊 Product

**Current state:** Dashboard widgets, reports and admin search all aggregate globally.

**Target state:** Every derived surface computes over the acting organisation's rows only.

**Affected files (likely):** `src/services/dashboard/widgets/*`, `src/services/admin/admin-search/*`,
`src/services/admin/admin-bulk/*`, `src/services/reports/*`, `src/services/notifications/notify.ts`.

**Sub-tasks:**

- [x] Scope every dashboard widget resolver.
- [x] Scope admin search and its result counts.
- [x] Scope reports and exports.
- [x] Scope notification recipient resolution.

**Acceptance Criteria (AC):**

1. Given a dashboard widget or report run by an A-scoped actor, then its aggregates cover A's rows only.
2. Given an admin search by an A-scoped actor, then neither results nor the **result count** reveal B rows.
3. Given a notification triggered by an A-org event, then it reaches only recipients resolvable within A.
4. Given a widget with no organisation awareness, then a test fails naming it.
5. Given an export, then it is scoped and the row count matches the scoped list.

**Definition of Done (DoD):**

- [x] All ACs verified, per widget and per report
- [x] Green gate; 🔒 security cleared; no AI trace

**Test notes:** assert counts and totals, not just row contents — the count is the disclosure.

**Risks / edge cases:** notification fan-out is the least obvious channel; an ops alert naming an
A-org order sent to B's inbox is a leak.

---

**What this task actually settled.**

**T33.5b's rule was reporting a zero it had not earned.** It resolved one `*.repository.ts` per model
by naming convention, and six of the fifteen models have no file under that convention — `Campaign`,
`EntryFieldClaim`, and all four shipping models, which live in `shipping.repository.ts` and
`slot.repository.ts`. Its non-vacuity check asserted that more than **four** models resolved a
repository; nine did, so it passed while hiding exactly the hole it existed to rule out. Two further
blind spots sat behind the same zero: a scoped model read from anywhere other than its own repository
was never in scope (dashboard aggregates, the tax report, every search provider), and the block
splitter only recognised top-level functions, so the object-literal callbacks handed to
`defineDashboardWidget` and `defineAdminSearchProvider` were invisible. Scanning the whole tree with
callbacks split put the count at **56**.

The burn-down: 56 → 48 (dashboard) → 41 (search, reports) → 31 (i18n coverage) → 18 (bulk, shared
fields, and the reads classified as must-not-narrow) → 1 → **0**.

**Seventeen of the last eighteen were deleted, not narrowed.** Asked before writing the code, the
owner reclassified shipping configuration and campaigns as instance-wide (2026-08-25): the same
ruling that kept wallets, customer groups, price lists and menus instance-wide in T33.5b. That also
repaired a split T33.5a had left — `ShippingCarrier` was global because it holds the credentials,
while the zones quoting against it were a tenant's. The migration **refuses rather than discards**: it
raises, naming the table and count, if any row was assigned to a non-root organisation, because
dropping a column throws away what is in it.

**The cache key was half the fix.** Narrowing a widget's query makes its value one organisation's
answer; the key it is stored under decides who is handed that value back. `widget:config:days` would
have left the leak fully intact in Redis with every query in the source reading correctly. The
organisation is in the key unconditionally — not gated on the widget declaring that it touches scoped
data, because that is the question an author should not have to answer correctly for the cache to be
safe.

**AC3 was answered by design, not by code.** Per-record notification recipients come from the record
itself — a form's lead notification goes to that form's `notifyEmails`, and the form is
organisation-owned, so the addresses are within A by construction. The fallback stays the
instance-wide ops inbox deliberately: on one shop, that inbox is the shop's own staff, and the
operator acting on a failed delivery is the one person who must see every organisation's.
Per-organisation recipients are IDEA-33.6, not a narrowing of this.

**Three kinds of aggregate must NOT narrow**, each recorded with its reason: the instance's own
operational record (audit feed, notification-failure badge); delete-guards over something the instance
shares (`usageCount` for a currency, `countOrdersInState` for an order state — a narrowed guard
reports zero and lets one organisation delete an object another's rows depend on); and the storefront,
which has no acting organisation to narrow by.

**A caveat worth carrying forward:** `tsc` did not catch the six `organizationId` writes left behind
in the shipping repository and seed after the columns were dropped. Prisma's `XOR<>` create-input type
defeats excess-property checking, so the generated client was correct and the compiler still said
nothing. The test suite caught them. A dropped column is not a compiler-verified change.

---

## Candidate ideas — reviewed and dispositioned (2026-08-22)

Three of the seven were **folded into the tasks that already touch the same rows**, rather than run
as follow-ups. That is the whole reason to review ideas before starting rather than after: each of
the three would otherwise have cost a second migration or a second change to an audit payload
already written.

| Idea                                               | Size | Disposition                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **IDEA-33.2** #149 — permission templates          | S    | **Folded into T33.1a.** The five seeded system roles _are_ the starter templates. A separate task would seed roles twice.                                                                                                                                                                     |
| **IDEA-33.5** #152 — role-change diff in audit     | S    | **Folded into T33.1d.** That task already writes an audit row; recording the before/after grant sets on the same row is nearly free now and a payload migration later.                                                                                                                        |
| **IDEA-33.4** #151 — "why was I denied?"           | S    | **Follow-up after T33.2b**, kept separate on purpose: it is a read-only diagnostic over a resolver that must exist first, and it is worth its own tests as a QA tool.                                                                                                                         |
| **IDEA-33.7** #154 — `level` for impersonation     | S    | **Not M33 work.** M34 T34.1 consumes the column T33.1a creates. Retargeted, nothing to build here.                                                                                                                                                                                            |
| **IDEA-33.3** #150 — time-bounded grants           | M    | **Decide now, build in M34.** An expiry interacts with T33.1b's cache — an expired grant must not survive in a warm key — so T33.1b's cache entry carries an `expiresAt`-aware TTL from the start even though nothing sets one yet. Retrofitting that is the expensive part, not the feature. |
| **IDEA-33.1** #148 — field-level permissions       | M    | Waits for M35's field metadata. **Duplicate of IDEA-35.5 (#192)**, which says so itself — the two are merged, #192 survives as the one with the right milestone.                                                                                                                              |
| **IDEA-33.6** #153 — organisation settings overlay | L    | Natural once T33.5b lands, and now genuinely reachable since Organizations are in scope. Target M34+.                                                                                                                                                                                         |

## Risks & open questions

1. ✅ **Closed (owner, 2026-08-22): Organizations are in scope now.** The reasoning is forward-looking
   rather than a present requirement — a marketplace or a multi-vendor platform is plausibly next, and
   retrofitting an organisation column across most tables afterwards is a data migration nobody wants
   to schedule. T33.4x and T33.5x are ~60% of the effort and are being built.
2. **The two migrations are the risk, not the code.** T33.1a (enum → rows) and T33.5b (organisation
   column across most tables). Both need a snapshot-and-diff proof, not a review.
3. **Cross-org leakage will not announce itself.** Every list, search, export, aggregate, widget and
   notification is a channel. The scoped-query helper must be the only way scoped rows are read, and
   the meta-test is what enforces that.
4. **Open question:** does an organisation imply a separate storefront surface, or is the public site
   always single-tenant? T33.5a needs the answer to classify the public read paths.
5. **Open question:** when a user belongs to several organisations, does the _customer_ surface
   (`/me/orders`) show one organisation's data or the union? Affects T33.4b's default rule.
