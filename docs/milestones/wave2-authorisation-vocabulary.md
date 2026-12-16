# Wave 2 — Z: authorisation vocabulary (27 issues)

> Planning artifact. **No feature code until the owner approves**, and one phase of it cannot
> start at all until the owner answers the question in §5.
>
> Companion to `docs/milestones/issue-triage-2026-09-14.md` (the triage that cut the waves) and
> `docs/mr/wave1-tenant-isolation.md` (the wave that shipped before this one). Measurements here
> were taken on `cd083447`; every one is reproducible by the commands quoted beside it.

## 1. Recap

**From:** routes declare 167 fine-grained permissions; roles hold 42 coarse capabilities; one
function converts between them and for 31 of 35 multi-permission resources it grants everything.
Four workflow/registry tables store authorisation strings in a _third_ vocabulary that nothing
validates. Several gates are opt-in, and the ones that forgot are silent.

**To:** every authorisation string in the system resolves against the catalogue or fails at boot;
no admin surface can be reached by an actor the workflow would have refused; no operator can grant
themselves a role they do not outrank; and the gap between what a route _declares_ and what any
actor can _hold_ is measured, committed, and either closed or written down as a decision.

**Effort:** phases 1–3 are ≈15 issues of bounded work with no open question. Phase 5 is 12 issues
whose size is decided entirely by the answer to §5. Phase 6 is a programme, not a task.

**Entry criteria:** Wave 1 merged (`00a45921`, `main` at `cd083447`); `main` green on the ten-command
gate; no other lane live in this worktree.

## 2. The census — what is actually true today

**How it was taken, so it can be retaken:** expand every member of `CAPABILITIES` through
`expandAlias`, read the declared permissions out of the `Permission` column of the committed
`docs/endpoints/INVENTORY.md` (which is generated from `x-permission`, so it is the routes' own
word), and for each permission ask `permissionGranted(expansion, permission)` — the function the
route gate itself calls (`auth.plugin.ts:420`). A resource is **collapsed** when every one of its
declared permissions has an identical holder set.

✅ **This is now a committed test** — `test/endpoint/_meta/permission-census.test.ts` (W2.19, #956).
It recomputes the census on every run and pins the collapsed and separable resources BY NAME, so a
new alias or a new route permission that silently widens the graph shows up as a diff. The table
below is the state at the START of the wave and is kept as the baseline; the test holds the current
state, and the two should be read together rather than one updated to match the other.

|                                                  |                                                  |
| ------------------------------------------------ | ------------------------------------------------ |
| distinct route-declared permissions              | **167**                                          |
| routes carrying one                              | **453**                                          |
| capabilities in the union                        | **42** (not 38 — see §4)                         |
| aliases granting the full action set             | **33 of 42**                                     |
| aliases that withhold something                  | **9** — five `*:manage`, four read/export-shaped |
| resources with more than one declared permission | **35**                                           |
| …whose permissions **no actor can tell apart**   | **31**                                           |
| …with at least one distinguishable pair          | **4**                                            |
| declared permissions **no capability reaches**   | **0**                                            |

The four separable resources, and what separates them:

| resource         | separable because                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `orders`         | `claims:manage` and `order_desk:manage` carry `orders.list`/`.view`/`.report` through `readOnlyResources`, and not `.create`/`.edit`/`.process` |
| `inventory`      | `settings:manage` holds `.config`; three other capabilities hold `.view` read-only                                                              |
| `order_workflow` | the `readOnlyResources` split the file's own comment argues for                                                                                 |
| `profile_fields` | `users:manage` reads it, `settings:manage` configures it                                                                                        |

**Every one of the four is separable by accident of `readOnlyResources`, which exists to let one
alias borrow another resource — not to split a resource's own actions.**

> **Where it ended.** After W2.15–W2.18 the census reads **57 capabilities, 36 multi-permission
> resources, 22 collapsed, 14 separable** — twelve of the fourteen now separable on purpose, by a
> narrow capability minted for a named issue, and only `order_workflow` and `profile_fields` still
> separable by the `readOnlyResources` accident. Nothing was taken from any existing grant.
> No resource in the system
> is split along its own verbs except through the five narrowing `:manage` aliases, and four of those
> five were minted in pairs at M67 where there was nothing to break.

Two consequences worth stating on their own, because they are what several issues are:

- **`content_types.publish` is reachable by nobody**, including the developer tier. The catalogue
  declares `content_types` as `[...CRUD, config, permit, export, report]` — no `publish`
  (`catalog.ts:71`). `expandAlias` intersects with what the resource declares, so no expansion can
  mint it. `TIMELINE_TARGETS.entry.confirmPermission` names it (`timeline/registry.ts:96`). That is
  #1047: a 403 for every actor on a live endpoint, the exact shape of #691.
- **`orders.report` and `orders.view` have identical holder sets**, as do `content_types.report`
  and `content_types.view`. That is #1061's finding, confirmed independently: three of the four
  drill-through gates can never refuse anybody.

## 3. Four roots, not one

The triage filed Z as one theme. It is four, and they want different work.

### Root A — the grant layer's unit is not the routes' unit

Roles store capabilities; routes declare permissions; `permissionsForCapabilities` is the only
producer of `actor.grants` on the request path (`auth.plugin.ts:419`). For 31 of 35 resources the
expansion is total. **A route's declared permission is therefore documentation, not a control**, and
a misattached one is undetectable by any actor-driven test in this repository — which the T30.44
sabotage proved by staying green.

Instances: #956 (the census) · #981 · #1073 · #690 · #925 · #1024 · #1033 · #1017 · #1061 · #1048 ·
#1060 · #1069 · #865 · #952 · #942's second half.

### Root B — a second vocabulary nothing validates

Three registries store an authorisation string outside the catalogue and compare it against the
wrong set, or against nothing:

| where                                  | stores                                                           | compared against                                                 | state                                                                       |
| -------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `OrderTransition.requiredCapability`   | a capability (`orders:manage`)                                   | `actor.capabilities`                                             | correct — and **validated at write time** (`workflow-admin.service.ts:348`) |
| `ClaimTransition.requiredCapability`   | a **permission** (`claims.process`, `prisma/seed/claims.ts:117`) | `actor.capabilities.has(...)` (`claim-transition.service.ts:62`) | **#1028** — every admin claim transition is 403                             |
| `TIMELINE_TARGETS[].confirmPermission` | a permission                                                     | `permissionGranted`                                              | correct mechanism, **undeclared value** for `entry` — **#1047**             |

And the fourth instance is the same column never being consulted: `patchAdminOrderStatus` calls
`advanceOrderStatus` with no `opts.actor`, so the actor defaults to `{ kind: "system" }`
(`order-admin.service.ts:112`) and `permitted()` returns `null` before it ever reads
`requiredCapability` (`transition.service.ts:106`). That is **#930**. `postAdminOrderRefund` does
the same through `refundOrder(id)` with no actor — and the order controller's _desk_ handlers, two
functions away in the same file, do build `{ kind: "admin", adminUserId, capabilities }`
(lines 336, 546). One file, one convention, applied to two handlers and not two others.

> The order side of every pair is right and the claim/orders side is wrong. The asymmetry is the
> finding: **a validation written for one registry does not travel to its twin.**

### Root C — a gate that is opt-in is a gate that is off

- **#867** — `Entry.visibleToRoleIds` is honoured by the entry detail read. `findEntryById`'s
  `viewer` is an _option_, so eleven sibling endpoints, DELETE among them, simply do not pass one.
  The module's own header says it: _"the forgotten channel is the vulnerability"_
  (`authz/visibility.ts:12`).
- **#940** — `assertResourceAllowed`'s doc-comment says _"callers use this before any read/write"_.
  Two of the five saved-view endpoints do; `updateSavedView`, `deleteSavedView` and
  `makeSavedViewDefault` call `requireOwnedView` and stop (`saved-view.service.ts:135,156,161`).
- **#1071** — `RecordAuditEntry.action` is typed `string`, so `AuditAction` is a convention; 27
  written actions are not in it, three of them gating a customer's security feed.
- **#1068** — the impersonation per-action test keeps a hand-written copy of `DENIED_ROUTES`;
  half the named denials are never driven.
- **#964**, **#848** — the permission a route _declares_ and the one it _enforces_ disagree.

### Root D — no grant layer can express a scope suffix

**#989**, and it is independent of A: a per-permission grant table would still have no column for
`:own` / `:all_orgs` unless it were designed with one. This is why Wave 1's #990 was inert, and why
`orgScopeFor` answers `own_org` at twenty-odd sites for every request that ever arrives. No leak
today — every unreachable reading is the _wider_ one. The risk is the reverse of the usual: whoever
makes suffixes grantable turns on twenty untested widenings in one commit.

### And a fifth thing that is not a root but is the wave's only _live_ escalation

**#965** and **#978** are one shape: a role id the caller supplied is looked up with
`select: { id: true }` — proving the row exists and reading nothing the guard would need — and then
assigned. `assertOutranks` **already exists** (`authz/guards.ts:92`) and is called at six sites in
`role-admin.service.ts`. These two call sites do not call it:

- `deleteRoleForAdmin` asserts the actor outranks the role being **deleted** (line 276) and never
  the role holders are **reassigned to** (line 292).
- `changeMemberRole` takes no actor at all (`membership-admin.service.ts:192`), so it could not
  check if it wanted to.

> **`select: { id: true }` on a caller-supplied role id is the tell.** It is greppable, and it is
> the basis of registry R3 below.

## 4. Corrections to the issues' own premises

Read the code before the issue — the shape that recurred three times in the 2026-09-05 planning run.

1. **#956 says 38 capabilities. There are 42.** The census is four out of date; its _ratio_ (33
   granting the full set, 5 `:manage` aliases narrowing) survives unchanged, so the argument holds
   and the headline number does not. Re-measure before quoting it anywhere.
2. **#956 says 36 multi-permission resources and 164 permissions inside them; the measurement on
   `cd083447` says 35 and 31-collapsed-of-35.** Same direction, different number, and the four
   separable ones matter to the plan because they show the mechanism that already works.
3. **#1074 belongs in Z and is not in the 27.** It duplicates #848's second half (the
   `LEGACY_ENDPOINT_REASON` 400 an `editor` gets from the submissions export). Fold it into #848's
   task rather than filing a twenty-eighth.
4. **#930's own S6 scenario is already written and skipped** in
   `test/endpoint/admin/orders-and-workflow.test.ts:858`, with the issue link and the reason. The
   task is to un-skip it, not to author it.
5. **#1028's premise is exactly right and its blast radius is larger than stated**: not "every
   admin transition 403" on one route — it is every admin-driven claim transition everywhere,
   including the ones `availableClaimTransitions` filters, so the UI shows an empty action list
   rather than a refusal anybody can read.

## 5. 🔴 The decision this wave cannot make for itself

Root A is a product decision, not a defect. Twelve issues are blocked on it and **no code should be
written for any of them until it is answered.** #956 lists three options; the code supports a
fourth that #956 does not name, and it is the one I would take.

|     | option                                                                                                                                                                                                                                                                      | cost                    | breaking?                                                |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------- |
| 1   | **Accept and record.** Write once that route permissions are documentation of intent and the capability is the control.                                                                                                                                                     | ~1 task                 | no                                                       |
| 2   | **Narrow the dangerous aliases** — `notifications:manage`↛`process`, `users:manage`↛`export`, `orders:manage`↛`refund_resolve`.                                                                                                                                             | ~1 task each            | **yes** — removes powers from roles that hold them today |
| 3   | **Make the route declaration the control** — per-permission grants, `role_capabilities` gains a sibling table.                                                                                                                                                              | a milestone             | yes, and it subsumes #989                                |
| 4   | **Mint narrow capabilities additively.** Leave every `*:manage` untouched; add `users:read`, `notifications:read`, `order_desk:read`, `content:author`, `*:report` where an issue asks for a split. Nobody loses a power; a role that wants the split is given a new grant. | ~1 small task per split | **no**                                                   |

**Recommendation: option 4, with option 1's paragraph written anyway.** Reasons from the code:

- It is the precedent the file already sets. `costing_policy:manage` and `stocktake_review:manage`
  are exactly this move — a narrower grant minted beside the wide one — and both carry the argument
  in a comment above them.
- It is additive, so it needs no `breaking-change` row, no migration (a capability nobody holds
  writes nothing — `capabilities.ts` says so for `UNASSIGNED_BY_DEFAULT`), and it cannot revoke
  access from a live instance.
- #690's own evidence is that somebody already reached for it: the test that would not compile was
  `operator(["users:read"])`.
- It makes the split **provable**. A least-privilege test can build an actor who holds the read
  capability and not the manage one, which is precisely what #1069 says no test on the orders
  surface can do today.

**What option 4 does _not_ reach, and must be said plainly:** #1061 needs `orders.report` without
`orders.view`, and `READ_ONLY` contains both — so a plain read capability does not separate a
report from its records; that one needs a `*:report`-shaped grant or option 3. #1017 needs
`content.*.edit` without `content.*.publish`, which is an _author_ capability rather than a read
one — same mechanism, different action set. #989 is untouched by all four options.

## 6. Phase plan

Phases 1–3 need no answer and carry the whole of the wave's live risk. Run them first, land them,
and put §5 to the owner with the census in hand.

```
  W2.0  census + doc                     ─┐
  W2.1  #965  reassign target unchecked   │ Phase 1 — escalation (critical)
  W2.2  #978  changeMemberRole            │
  W2.3  #942a self-credit                 │
  W2.4  R3 registry: level must be read  ─┘
  W2.5  #1028 claim workflow vocabulary  ─┐
  W2.6  #930  the system actor            │ Phase 2 — the second vocabulary
  W2.7  #1047 confirmPermission           │
  W2.8  R2 registry: every stored string ─┘
  W2.9  #867  entry visibility           ─┐
  W2.10 R4 registry: a read takes a Viewer│
  W2.11 #940  saved views                 │ Phase 3 — gates that are off
  W2.12 #964 · #848 (+#1074)              │
  W2.13 #1071 · #1068                     │
  W2.14 #865 · #952 · #1069a             ─┘
  ────────────────────────────────────────── OWNER GATE (§5)
  W2.15+ Phase 5 — the twelve dependents
  ────────────────────────────────────────── separate programme
  Phase 6 — #989
```

### Phase 1 — escalation · 3 issues + 1 registry

#### W2.1 — `?reassignTo=` assigns a role the caller may not grant `effort:S` · deps: none

**Goal / why:** An operator deleting a role can move every holder onto any role on the instance,
including one that outranks them. `assertOutranks` is already imported in the file.
**Personas:** 🔒 Security · Backend
**Current state:** `deleteRoleForAdmin` (`src/services/authz/role-admin.service.ts:257`) asserts the
actor outranks the role being deleted (276), then loads the reassignment target with
`select: { id: true }` (292) and creates the assignments.
**Target state:** the target role is loaded with `level` and `key`, and `assertOutranks(actor,
target.level, target.key)` runs before any write.
**Affected files:** `src/services/authz/role-admin.service.ts`,
`test/endpoint/admin/roles.test.ts`, `test/integration/role-escalation.test.ts`
**Sub-tasks:**

- [ ] widen the target `select` to `{ id, key, level }`
- [ ] call `assertOutranks` on it, before `createMany`
- [ ] scenario: a level-40 operator reassigning onto a level-80 role is 403 **and nothing moved**
      **Acceptance Criteria:**

1. Given an actor at level 40 and a target role at level 80, When they delete a held role with
   `?reassignTo=<level-80 id>`, Then 403 and the original assignments are unchanged.
2. Given the same actor and a target at level 40, Then the reassignment succeeds.
3. Given a target id that does not exist, Then the existing 404
   (`role.reassignment_target_not_found`) is unchanged and fires **before** the outrank check, so a
   probe cannot distinguish "outranks me" from "does not exist".
4. The refusal happens before `roleAssignment.createMany` — asserted by the holders' assignments
   after the 403, not only by the status code.
5. The deleted role still exists after a refused reassignment.
   **DoD:** all ACs green · 🔒 escalation path closed and sabotage-verified (break the new
   `assertOutranks`, watch exactly AC1 fail, restore) · no AI trace.
   **Test notes:** endpoint-level, because the querystring is the vector. One integration case for the
   "nothing moved" half.
   **Risks:** AC3's ordering is a real decision — putting the outrank check first would leak role
   existence to a caller who may not reach it.

#### W2.2 — `changeMemberRole` reaches the install tier in one request `effort:M` · deps: none

**Goal / why:** An organisation admin can set any member's role to any role on the instance,
`developer` included, and there is no actor in the function to check against.
**Personas:** 🔒 Security · Backend · API
**Current state:** `changeMemberRole(organizationId, userId, roleId)`
(`src/services/organization/membership-admin.service.ts:192`) validates only that the role exists,
with `select: { id: true }` (line 199). The route calls it at `src/routes/admin/organizations.routes.ts:292`.
**Target state:** the function takes the acting admin, loads the role with `level`, and refuses a
role the actor does not outrank. A role that is not reachable inside this organisation is refused
the same way.
**Affected files:** `src/services/organization/membership-admin.service.ts`,
`src/routes/admin/organizations.routes.ts`, `src/controllers/**` as the signature requires,
`test/endpoint/admin/organization-members.test.ts`
**Sub-tasks:**

- [ ] add an `actorId` (or `ActorAuthority`) parameter and thread it from the route
- [ ] `select: { id, key, level }`; `assertOutranks` before the update
- [ ] decide and record whether a _system_ role may be assigned to an organisation member at all
      **Acceptance Criteria:**

1. Given an organisation admin at level 40, When they set a member's role to `developer`
   (level 100), Then 403 and the membership is unchanged.
2. Given the same actor and a role at level 40, Then the change succeeds and `invalidateUser` still
   runs.
3. `roleId: null` still clears the role and is not affected by the new check.
4. The last-administrator refusal (AC5 of the original task) still fires and is asserted after the
   new guard, not instead of it.
5. The notification still sends on a successful change, and does **not** send on a refusal.
   **DoD:** ACs green · 🔒 the install tier is unreachable from this endpoint · the cache bust is still
   paired with the write (Wave 1's `role-writes.test.ts` rule) · no AI trace.
   **Risks:** the signature change touches the controller and possibly the invitation path — grep
   every caller before editing, not after.

#### W2.3 — an admin can credit their own wallet `effort:S` · deps: none

**Goal / why:** `POST /admin/wallets/:id/adjust` is gated on `users.create`
(`src/routes/admin/wallet.routes.ts:34`) and the self-credit refusal the original AC1 describes was
never written.
**Current state:** any holder of `users:manage` may mint store credit, including onto their own
customer account.
**Target state:** an adjustment whose wallet belongs to the acting admin's own user is refused,
with the reason in the response and an audit row for the attempt.
**ACs:** 1. self-target → 403, nothing written, audit records the refusal · 2. another user's wallet
→ unchanged behaviour · 3. the refusal is by resolved user id, not by email or name · 4. a
`developer`-tier actor is refused too (this is a separation-of-duties rule, not a privilege one).
**DoD:** ACs green · 🔒 money path · sabotage-verified · no AI trace.
**Note:** the _second_ half of #942 — that wallet adjustment is gated on `users.*` at all — is Root
A and belongs to Phase 5. Fix the self-credit here; do not re-gate the route yet.

#### W2.4 — R3: a caller-supplied role id must be read with its level `effort:M` · deps: W2.1, W2.2

**Goal / why:** Make the two bugs above a class that cannot recur, on the Wave 1 pattern
(`test/endpoint/_meta/organization-scope-reads.test.ts` did exactly this for tenancy).
**Target state:** a `_meta/` registry that finds every `prisma.role.findUnique|findFirst` whose
`where` reads a value that came from a request, and asserts the `select` includes `level` **and**
that `assertOutranks` is called in the same function. Exemptions carry a written reason, as Wave 1's
`UPSTREAM_CLAIM` / `NOT_A_DELEGATION` entries do.
**ACs:** 1. the registry is green on `main` after W2.1 and W2.2 · 2. removing `assertOutranks` from
either fixed site turns it red (sabotage-verified, both sites, separately) · 3. every exemption
names the function that authorises instead · 4. a new unlisted call site fails the registry rather
than being silently admitted.
**Risks:** 🔴 the measurement window. Wave 1's delegation count was wrong by one because a reason
string ran past its closing `",` into the next comment block, and the #1053 sweep over-read by 149
characters into the next declaration. **Balance-scan to the function's own closing brace**, and
confirm one row by hand, chosen before the list is produced.

### Phase 2 — the second vocabulary · 3 issues + 1 registry

#### W2.5 — the claim workflow stores a permission where the runner checks a capability `effort:M`

**Goal / why:** Every admin claim transition is refused, so the return queue cannot be worked at all
— by anybody, including the developer tier.
**Current state:** `prisma/seed/claims.ts` writes `requiredCapability: "claims.process"` on five
transitions (117, 127, 135, 157, 167); `claim-transition.service.ts:62` asks
`actor.capabilities.has("claims.process")`, which is never true because capabilities are
`claims:manage`-shaped.
**Target state:** the seeded value is the capability `claims:manage`, **and** the claim workflow
gains the write-time validation its order-side twin already has
(`workflow-admin.service.ts:348`), so a future wrong value fails at the write with an address.
**ACs:** 1. an admin holding `claims:manage` can move a claim through each of the five transitions · 2. an admin holding only `orders:manage` is refused with `claim.transition_capability_required` · 3. `availableClaimTransitions` returns the transitions for the first actor and none for the second · 4. writing a transition with a `requiredCapability` that is not in `CAPABILITIES` is refused at the
write with the key named · 5. a migration or seed re-run leaves no row holding a dotted value.
**Risks:** existing rows in a live database hold the wrong value — decide migration vs re-seed and
say which in the MR. This is the one task in Phase 2 with a data component.

#### W2.6 — `PATCH /admin/orders/{id}/status` moves the order as the system `effort:M`

**Goal / why:** The route's declared `orders.process` is checked; the workflow's own
`requiredCapability` is not, because the actor handed to it is `{ kind: "system" }` and
`permitted()` returns `null` on the first branch.
**Current state:** `patchAdminOrderStatus` (`src/controllers/order/admin-order.controller.ts:93`)
passes no `opts`; `advanceOrderStatus` defaults the actor (`order-admin.service.ts:112`) under a
comment that says _"the route layer passes the real admin and their capabilities"_ — which the desk
handlers in the same file do (336, 546) and this one does not. `postAdminOrderRefund` (123) has the
identical gap through `refundOrder(id)`.
**Target state:** both handlers build `{ kind: "admin", adminUserId, capabilities }` from
`request.adminUser`. The `system` default stays, for the bulk runner and the workers that legitimately
act as the workflow.
**ACs:** 1. **both** already-written `it.skip` scenarios in
`test/endpoint/admin/orders-and-workflow.test.ts` are un-skipped and green — line 738 (`S6`, a
transition marked `allowAdmin:false` refused to an admin, on the status route) and line 858 (`S6`, a
capability-gated refund), each carrying the #930 link · 2. neither is rewritten: if a scenario needs
changing to pass, say why in the MR — a skipped test that had to be edited to go green was testing
something else · 3. an admin holding
`orders:manage` is unaffected on both routes (no regression for the common case) · 4. the bulk path
(`admin-bulk/orders.bulk.ts:34`) still acts as the system, deliberately, with the reason in a
comment · 5. the 404-for-another-organisation behaviour Wave 1 added to `advanceOrderStatus` is
unchanged, and the refund route's organisation narrowing is decided explicitly (see risk).
**Risks:** 🔴 `refundOrder` takes **no** `OrgReach` and `transitionOrder` loads through
`findOrderById`, which does not narrow. Wave 1 recorded this as a three-hop delegation in
`organization-scope-reads.test.ts` rather than fixing it. Fixing the actor here does **not** fix the
tenancy hole; say so in the MR and either close it in this task or leave the registry entry
standing with an updated reason. Do not let a green actor test read as a green tenancy test.

#### W2.7 — nobody can confirm an entry timeline node `effort:S`

**Goal / why:** `confirmPermission: "content_types.publish"` (`timeline/registry.ts:96`) names a
permission the catalogue does not declare, so `permissionGranted` is false for every actor.
**Target state:** the value is a permission the catalogue declares and that expresses _attesting to
an entry_. Two candidates — `content.*.publish` (declared, reachable via `content:manage`) or a new
`publish` action on `content_types`. Prefer the first: it is the permission the entry publish routes
already use, and adding an action to `content_types` widens `content:manage` silently.
**ACs:** 1. an admin holding `content:manage` can confirm an entry timeline node · 2. an admin
holding none of it is 403 · 3. a boot-time assertion covers **every** `confirmPermission` in
`TIMELINE_TARGETS` against the catalogue (this is W2.8's job; the AC here is that `entry` passes it)
· 4. the `order` and `case` targets are unchanged.
**Note:** #1048 — that `orders:manage` grants `orders.process`, so for `order` and `case` the confirm
gate can never refuse a caller `assertMayRead` admitted — is **Root A** and belongs to Phase 5. This
task makes the gate _reachable_; it does not make it _meaningful_.

#### W2.8 — R2: every stored authorisation string must resolve `effort:M` · deps: W2.5, W2.7

**Goal / why:** Three registries store authorisation strings outside the catalogue; one validates,
one does not, and one holds an undeclared value. One rule covers all three.
**Target state:** a boot-time assertion (the shape `assertDeclaredPermissions` already has in
`auth.plugin.ts`) plus a `_meta/` test: every `requiredCapability` in the seeded order **and** claim
workflows is in `CAPABILITIES`; every `confirmPermission` in `TIMELINE_TARGETS` is in the catalogue;
every `requiredCapability` on a sale panel already is (`sale-rules/registry.ts:68` — the precedent).
**ACs:** 1. all three registries pass on `main` after W2.5/W2.7 · 2. a deliberately wrong value in
each of the three fails at boot with the offending key in the message — sabotage-verified **three
times, separately** · 3. the failure names where the value came from, not only what it was.

### Phase 3 — gates that are off · 8 issues + 1 registry

#### W2.9 — per-entry visibility is honoured by one channel of twelve `effort:L`

**Goal / why:** `Entry.visibleToRoleIds` restricts a row _everywhere_ or it restricts it nowhere;
today the entry detail read honours it and eleven siblings, DELETE included, do not.
**Current state:** `findEntryById`'s `viewer` is an optional argument, which makes forgetting it the
default. `whereFor`, `sqlFor` and `mayViewRecord` all exist and are correct
(`src/services/authz/visibility.ts`).
**Target state:** the viewer is **required** on every read that can return an Entry, so omission is a
type error rather than a silent widening. The raw-SQL paths take `sqlFor` unconditionally — the
module's own header already argues for this.
**ACs:** enumerate all twelve channels and give each a scenario: a restricted entry is invisible to
an admin holding no matching role on every list, search, detail, update, delete and sub-resource
path · the install tier still sees everything (`seesRestrictedEntries`) · a 404 rather than a 403,
so existence does not leak · pagination totals and aggregates exclude restricted rows (the #531
rule) · the public reader is unchanged.
**Risks:** L because the surface is wide and the fix is a signature change. Do the census of the
twelve channels **first and commit it**, the way Wave 1 committed its pin list before narrowing.

#### W2.10 — R4: a read that can return an Entry takes a Viewer `effort:M` · deps: W2.9

As R3 is to escalation, this is to visibility: making the viewer required is the fix; the registry is
what stops the next sub-resource service from being added without one.

#### W2.11 — three saved-view endpoints skip the resource check `effort:S`

`updateSavedView`, `deleteSavedView`, `makeSavedViewDefault` (`saved-view.service.ts:135,156,161`)
call `requireOwnedView` and never `assertResourceAllowed`, which its own comment promises every
caller runs. **ACs:** an admin holding `media:manage` and not `orders:manage`, owning an `orders`
view, is 403 on all three · ownership refusals are unchanged · the two endpoints that already check
are unaffected · the bulk service's two call sites (`bulk.service.ts:46,149`) stay as they are.

#### W2.12 — declared ≠ enforced on two surfaces `effort:M` — #964, #848 (folds in #1074)

The customer tax surface documents `orders:manage` and enforces `users:manage`, and its
`reveal: false` masked read has no caller (#964). The submissions export declares `forms.view` and is
gated by `submissions.export`, and an operator without `personal_data:export` gets a 400 instead of
the impersonal file (#848, and #1074 is the same 400 reached as an `editor`). **Decide per surface
which of the two strings is right** and make the other match; a 400 where a file was promised is a
contract bug, not an authorisation one, and gets its own AC.

#### W2.13 — two registries that are conventions `effort:M` — #1071, #1068

`RecordAuditEntry.action` is typed `string`, so 27 written actions are outside `AuditAction` and
three gate a customer's security feed. The impersonation per-action test keeps a hand-written copy of
`DENIED_ROUTES` and drives half of it. Both fixes are the same move: **derive the test's population
from the product's, and make the type the constraint.** ACs must include that adding an entry to the
product list without a test turns the suite red.

#### W2.14 — three misattachments and two impossible test actors `effort:S` — #865, #952, #1069a

`content-fields/{id}/deactivate` declares `content_types.create` where its siblings declare `.edit`
(#865). `PUT /admin/features/` — the bulk setter, which can disable every non-core feature in one
call — declares `features.list` while the single toggle declares `features.config` (#952). Both are
latent under Root A and both stop being latent the day the vocabulary narrows, which is exactly why
they are fixed **before** Phase 5 rather than after. #1069's compile half — two tests granting
capabilities that do not exist — is fixed here; its split half is Phase 5.

### Phase 5 — the twelve dependents (blocked on §5)

#690 · #925 · #942b · #956 · #981 · #1017 · #1024 · #1033 · #1048 · #1060 · #1061 · #1069b · #1073.
Their shape is decided by the answer, so they are listed rather than specified. Under option 4 each
is roughly one small task: mint the narrow capability, write the comment arguing for it beside its
siblings, add the least-privilege test that can now be written, and — for #1060 — record in
`legacy-aliases.ts` that `inventory_cost:manage`'s read-shape depends on `catalog.ts` declaring no
write actions, which nothing currently says.

Phase 5 also owes **one registry regardless of the option chosen**: the §2 census, committed as a
test, so that a new alias or a new route permission that silently widens the graph shows up as a
diff. #956 asks for exactly this and says it must not be added mid-round. Wave 2 is the round.

### Phase 6 — #989

Out of the wave. It is a grant-layer design question ("a layer that can express a suffixed
permission, or retire the suffix handling and the twenty sites that call it"), it subsumes option 3
of §5, and its own reproduction test is written to fail the day it is fixed. **Recommendation:**
answer §5 first, then decide #989 with the answer in hand — option 3 makes it a sub-task and options
1/2/4 leave it a programme.

## 7. The registries this wave owes

| id  | rule                                                                          | catches                        |
| --- | ----------------------------------------------------------------------------- | ------------------------------ |
| R2  | every authorisation string stored outside the catalogue resolves against it   | #1028 #1047, and the next one  |
| R3  | a caller-supplied role id is read with `level` and passed to `assertOutranks` | #965 #978                      |
| R4  | a read that can return an Entry takes a `Viewer`                              | #867                           |
| R5  | the §2 census, pinned — permission → the capabilities that reach it           | #956 and every silent widening |

Wave 1 shipped two registries and they are why its narrowings cannot be undone by a later edit.
These four are the durable half of Wave 2; the 27 fixes are the perishable half.

## 8. Risks & open questions

1. 🔴 **§5 is a hard gate.** Twelve issues, and writing code for any of them before the answer means
   writing it twice. Phases 1–3 are deliberately arranged to need nothing from it.
2. 🔴 **Option 2 is breaking and option 4 is not.** If the owner takes option 2, the standing rule
   applies in full: read every BREAKING row, attempt the additive form first, write the row in
   `docs/api-versioning.md`, and state whether a client exists — before the label goes on.
3. 🔴 **W2.6 fixes an actor, not a tenancy hole.** `refundOrder` still reaches `findOrderById`
   unnarrowed. A green test on the actor must not be reported as closing #1052's neighbourhood.
4. 🔴 **Every census in this document is an instrument.** The Wave 1 record on this is unambiguous:
   a window ended by distance read a neighbour's property, a reason string ran past its terminator,
   and a `prettier` count counted its own summary line. Confirm one row of every list by hand, and
   choose the row **before** seeing the list.
5. **W2.5 has a data component** — live rows hold `claims.process`. Migration or re-seed is a
   decision, and `prisma migrate reset` stays gated.
6. **Open, inherited from Wave 1 and still unanswered:** #957, #1006, #1065, #1076 — plus #11, the
   performance half of M30's own title, which has never been in a bundle.

## 9. The 27, with their phase

| #    | pri      | phase | one line                                                               |
| ---- | -------- | ----- | ---------------------------------------------------------------------- |
| 965  | critical | 1     | `?reassignTo=` assigns a role the caller may not grant                 |
| 978  | critical | 1     | `changeMemberRole` reaches the install tier in one request             |
| 942  | critical | 1 / 5 | self-credit (1); gated on `users.*` at all (5)                         |
| 1028 | critical | 2     | claim workflow stores a permission, runner checks a capability         |
| 930  | high     | 2     | order status/refund move as the system                                 |
| 1047 | high     | 2     | `content_types.publish` is declared by nobody                          |
| 867  | high     | 3     | entry visibility honoured by one channel of twelve                     |
| 964  | high     | 3     | documents `orders:manage`, enforces `users:manage`                     |
| 848  | high     | 3     | declares `forms.view`, gated by `submissions.export`; 400 not a file   |
| 1024 | high     | 3 / 5 | `media.config` vs `media.create` — gate exists (3), split does not (5) |
| 1048 | high     | 5     | timeline confirm has an empty refusal set                              |
| 940  | medium   | 3     | three saved-view endpoints skip the resource check                     |
| 1068 | medium   | 3     | impersonation test keeps its own copy of the denylist                  |
| 1071 | medium   | 3     | 27 audit actions outside the registry                                  |
| 865  | low      | 3     | deactivate declares `.create`, siblings declare `.edit`                |
| 952  | low      | 3     | bulk feature setter declares `features.list`                           |
| 1069 | medium   | 3 / 5 | impossible test actors (3); the split itself (5)                       |
| 690  | medium   | 5     | no role reads customers without importing into them                    |
| 925  | medium   | 5     | `notifications:manage` grants `process`                                |
| 956  | medium   | 5     | the census — **the decision itself**                                   |
| 981  | medium   | 5     | every `content.*` from one capability                                  |
| 1017 | low      | 5     | no grant yields `content.*.edit` without `.publish`                    |
| 1033 | medium   | 5     | `inventory.config` inseparable from `settings:manage`                  |
| 1060 | medium   | 5     | `inventory_cost:manage` read-only only by the catalogue                |
| 1061 | medium   | 5     | three of four drill-throughs inseparable                               |
| 1073 | medium   | 5     | the desk's five permissions collapse to one capability                 |
| 989  | medium   | 6     | no capability can grant a scoped permission                            |

## 10. Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-W2.1: a `*:read` tier across the vocabulary.** Option 4 generalised — every `*:manage`
  gains a read-shaped sibling, minted once rather than issue by issue. Valuable because the split
  most instances actually want is read-vs-write, and because it makes least-privilege tests
  writable everywhere at once. · effort: M · after §5 if option 4 is taken.
- **IDEA-W2.2: `x-permission` vs enforcement, reconciled in the generator.** #964 and #848 are both
  "the declared string and the enforced string disagree". `gen:inventory` already reads
  `x-permission` off the operation; a check that the _enforcing_ hook and the _declared_ string are
  the same object would catch the class. · effort: S.
- **IDEA-W2.3: retire `readOnlyResources` as the only splitting mechanism.** It is why the four
  separable resources are separable by accident. A resource that wants its verbs split should say so
  where the resource is declared. · effort: M · depends on §5.
