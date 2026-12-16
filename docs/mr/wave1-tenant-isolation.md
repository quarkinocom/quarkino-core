# Wave 1 — Tenant isolation (family T, 23 issues)

Branch `qa/wave1-tenant-isolation`, cut from `16e5be91`. **Live progress log — updated after every
issue, so that a lost context window costs nothing.** The MR body is assembled from this file at the
end.

## The root, stated once

> **The surface that enumerates is scoped and the surface that acts by id is not.**

A list handler narrows by the acting organisation. The by-id handler beside it resolves through a
repository function that takes an id and nothing else. An id is not a secret — it is on invoices,
payment links, support threads and the buyer's own email.

`src/repositories/content/entry.repository.ts` holds the clearest case: `findEntryById(id, {viewer})`
and `findEntryInOrganization(id, {organizationId, orgScope, viewer})` are **siblings in the same
file**, and the second is the correct one. The by-id path picked the wrong sibling — 32 times by
#1025's count.

## Order of work, and why

Not issue order. Mechanism order, so each commit is coherent and the instrument lands last, over a
surface that is already clean.

| phase                             | issues                                       | why together                                                            |
| --------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------- |
| **A — the entry cluster**         | #966 #983 #991 #1010 #976 #1025              | all reach `findEntryById` / `requireEntry`; one root, six symptoms      |
| **B — the other by-id resolvers** | #1052 #850 #957 #1062 #1032 #1006 #1051 #826 | #1053's queue, one resolver at a time                                   |
| **C — the instrument**            | #972 #984 #986 #1065 #1072 #1053             | re-key the registry per caller; lands last so it grades a clean surface |
| **D — the narrow reads**          | #988 #990 #806                               | instance-wide reads that owe a narrowing, cheap                         |

## Test policy for this wave (owner, 2026-09-14)

Run tests **on the files that change**, not the full gate, and widen only where the change has
side effects or its importance demands it. **One full gate at the very end.**

```bash
npx vitest run <the touched test files>     # per issue
npm run typecheck && npm run check:changed  # per commit
TEST_WORKERS=4 npm run gate                 # once, at the end
```

## Progress

Legend — ⬜ not started · 🟦 in progress · ✅ done (commit) · 🟨 partly done, rest needs the owner · ⏭️ deferred (reason)

| #   | issue | phase | state | commit     | note                                                                                                                                                                          |
| --- | ----- | ----- | ----- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | #966  | A     | ✅    | `3f110d93` | 6 routes → `findEntryInOrganization`; new `AdminAccess`; 7 scenarios un-skipped; sabotage fails exactly those 7                                                               |
| 2   | #983  | A     | ✅    | `a9989291` | mint+revoke scoped; `includeDeleted` moved onto the SCOPED sibling                                                                                                            |
| 3   | #991  | A     | ✅    | `153ee932` | create + read scoped; the read also asserts the job belongs to the entry in the path; parent-reads exemption DELETED; 4 scenarios, each independently sabotage-attributable   |
| 4   | #1010 | A     | ✅    | `fb5822a2` | pin/unpin/re-parent scoped; the PARENT is narrowed too (404, not 400); `BulkActionContext` gains a viewer; 5 scenarios, 4 independent sabotages                               |
| 5   | #976  | A     | ✅    | `7b7791e8` | cross-tenant half closed by #966; `includeData` REMOVED, so a capture is a shape by construction                                                                              |
| 6   | #1025 | A     | ✅    | `e9a1b6fe` | narrowing params made required; new `_meta/narrowing-parameter.test.ts`; sisterhood surface scoped; **found #1075: every entry was created in root**                          |
| 7   | #1052 | B     | ✅    | `2f2dce4d` | every by-id order handler narrows; the desk narrows ONCE in `loadDraft`; 5 defect-recording tests flipped to refusals (the WORKFLOW one with the next commit)                 |
| 8   | #850  | B     | ✅    | `2f2dce4d` | same defect, filed statically — closed by the same change; the exemption's sentence is true again                                                                             |
| 9   | #957  | B     | 🟨    | `012c6c3f` | post read/moderate/privatise/reply scoped; the PROFILE half stays open — `PublicProfile` is `global_` by design                                                               |
| 10  | #1062 | B     | ✅    | `012c6c3f` | entry, UGC post and case by-id reads scoped; found the block surface and the rollback too; new `by-id-organisation-scope.test.ts`                                             |
| 11  | #1032 | B     | ✅    | `012c6c3f` | serial lookup narrowed; S7 flipped to assert BOTH tenants see their own piece; the verification exemption deleted                                                             |
| 12  | #1006 | B     | 🟨    | `56e9fa82` | the ENTRY-target half narrowed across all six verbs; the URL-target half needs the owner — **option 1 as written is unshippable**, no seeded role holds `:all_orgs`           |
| 13  | #1051 | B     | ✅    | `cec52f82` | new `labels/label-owner.ts` — thirteen owner-type predicates, complete by the compiler; apply AND remove resolve the owner; the scoped-tables reason rewritten                |
| 14  | #826  | B     | ✅    | `5f2f2d5a` | both hard-coded roots removed; the desk narrows its code lookup by the ORDER; **filed #1076** for the storefront half, which #712 blocks                                      |
| 15  | #972  | C     | ✅    | `31ec6cd2` | measured first: the re-key is the wrong shape. Pin trigger moved from a property of the PROSE to a property of the CODE; 25 pins added, three justifications rewritten        |
| 16  | #984  | C     | ✅    | `71de9b71` | the three organisation models reclassified `scoped()`; twelve hidden reads surfaced, eight narrowed through the helper, four exempted per function; three row factories       |
| 17  | #986  | C     | ✅    | `10d54577` | the bust is now paired per FUNCTION, with a declared exception list; the offender scan widened to transaction clients, which it had never seen                                |
| 18  | #1065 | C     | 🟨    | `b335e771` | both entries it names are repaired; **its preferred option measured and ruled out at module granularity** — 1204 of 1499 modules are admin-reachable. Left open, not blocking |
| 19  | #1072 | C     | ✅    | `31ec6cd2` | a delegation must be declared; **found a new three-hop instance** — `claimOrderRefund` → `transitionOrder` → `findOrderById`, invisible to every pin                          |
| 20  | #1053 | C     | ✅    | `b335e771` | the fifteen audited one by one; the audit **found a sixteenth** — the entry-PRICE admin surface, a fourth `requireEntry` on the unnarrowed read                               |
| 21  | #988  | D     | ✅    | `5a033a8a` | the savings read narrows; `ModelUsage` stays instance-wide and its note now says which read is the exception and why                                                          |
| 22  | #990  | D     | ✅    | `5a033a8a` | the reach comes from `supervision.list`, the permission the quota read next door already uses for the same question                                                           |
| 23  | #806  | D     | ✅    | `5a033a8a` | the badge counts through the document's Case; S4 inverted with the stranger's own count beside it; the parent-reads exemption DELETED                                         |

## Findings (appended as they are found)

### `EXEMPTION_CALLERS` already exists — part of #972 may be shipped

`organization-scope-reads.test.ts` already pins each caller-justified exemption's caller list and
fails when that list changes. It caught #966's repair within a minute — the layout service stopped
calling `findEntryById`, and the pin went red asking whether the justification still held. **Read
what #972 asks for against what the file already does before building anything.**

### 🔴 A type a repository takes must not drag a web framework behind it

`OrgReach` was declared in `admin-access.ts`, beside `AdminAccess` — which imports `AdminIdentity`
from the Fastify auth plugin. The repositories then took `OrgReach`, and `tsconfig.seed.json`
compiles `prisma/**` without the Fastify module augmentation, so **two errors appeared in
`auth.plugin.ts` from a change that never touched it**:

```
prisma/seed/dashboard.ts → widgets/registry.ts → cases.widgets.ts
  → case-admin.service.ts → authz/admin-access.ts → plugins/auth.plugin.ts
```

`npm run typecheck` runs FOUR tsconfigs and only one of them is the build. The build was green
throughout. `OrgReach` now lives in its own leaf module, `src/services/authz/org-reach.ts`.

The chain was found by walking the import graph rather than by guessing, and the errors were first
confirmed **not** to pre-exist — a temporary worktree at `origin/main`, typechecked there. Attributing
somebody else's red to your own change wastes an hour; attributing your own to theirs ships it.

### 🔴 Two scenarios asked for something the model says otherwise about

#957's six skipped scenarios split four/two. The four about POSTS are live. The two about
`PublicProfile` stay skipped, and the reason changed rather than survived: the model is classified
`global_` on a reason that is **not** stale — _"one public identity per person, whichever
organisation they posted under"_. A person can belong to several organisations, so a per-tenant
profile has to decide which one a handle belongs to. **That is a product question with a migration
behind it, not a missing predicate**, and asserting a 404 there would be asserting against the
design. They are the scenarios waiting for the owner's answer.

### 🔴🔴 The narrowing was filtering a column that only ever held one value

Filed as **#1075**. Found by the registry #1025 asked for, twenty minutes after writing it, and
confirmed by running it rather than by reading: **every entry created through the admin API landed in the root
organisation.**

`createEntryForAdmin` is handed the acting organisation. It uses it three lines below for the
shared-field claims. It did not pass it to `createEntry`, whose own `organizationId?` fell back to
`ROOT_ORGANIZATION_ID`. The docblock recorded the moment it went stale, and stayed literally true
while doing it:

> Only the shared-field CLAIMS use it today — entries take their own column in T33.5b.

T33.5b added the column. Nothing wired the value into it.

**Why nothing caught it, and why nothing was going to.** Every cross-tenant scenario in this wave
seeds its foreign rows through Prisma directly — deliberately, and for a good reason the fixtures
state: seeding through the API would go through the very reach the scenario asserts is refused, so
the fixture would stop working the day the defect was fixed. Correct, and it means **no test ever
created an entry through the service and asked where it landed.**

> A guard over a column, and a writer that never sets it, are each individually testable and were
> each individually tested. What nothing tested was the pair.

Fixed, with `createEntry`'s parameter made required so both call sites had to answer, and
`test/integration/entry-create-organization.test.ts` pins all three answers — the acting
organisation, a sister taking its SOURCE's organisation, and root still reachable for a genuine
instance-level caller, which is the case a hard-coded repair would have broken.

### The accessor ratio, measured before and after

|                                        | before the wave |  after |
| -------------------------------------- | --------------: | -----: |
| `findEntryById` — no organisation axis |              32 | **27** |
| `findEntryInOrganization` — has one    |               4 | **11** |

### 🔴 #976 — the repair that adds nothing

`POST /admin/layout-templates/capture` with `includeData: true` copied a page's block **data** into
a `LayoutTemplate`, and a template is instance-wide. Two independent halves:

1. **A cross-tenant read** — the source entry went through the same unscoped resolver as #966.
   Closed by #966.
2. **A deliberate over-share, which held when the page was your own.** An editor ticking "include
   the content" published their words to every other tenant, and nothing in the request, the
   response or the panel said so.

Three answers were open. **The flag was removed**, because it is the only one of the three that adds
neither a migration nor a concept:

| answer                              | what it adds                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------- |
| scope a captured-with-data template | a migration, and a `LayoutTemplate` that is `global_` on some rows and not others |
| **drop `includeData`**              | **nothing — a template is a shape by construction**                               |
| say so beside the toggle            | nothing, and fixes nothing                                                        |

**AC 2 of the M46 bundle asked for the flag; AC 4 of the same bundle said a template is a shape.**
Only one of those can be true of an instance-wide artefact. AC 4 survives. The withdrawal is recorded
where AC 2's case used to be, rather than by deleting it.

`spec:diff` calls the removal **informational**, not breaking — nothing a client _receives_ changed —
so no `breaking-change` label was owed. That is the same asymmetry `docs/api-versioning.md` spells
out for enums (_outward for responses, inward for requests_) applied to a property, and a client that
**sent** the flag now gets a 400. The reasoning is written into that file anyway, under a new
heading, because a classification the gate did not ask about is exactly the kind that gets lost.

**What `scoped-tables.test.ts` could never have caught**, and this is the durable half: it checks
that every model is classified and that the classification carries prose. **It cannot check whether
the prose is true.** The justification — _"the template holds no organisation's data"_ — was false
for two milestones with the registry green throughout. It is true by construction now.

### A 400 that explains itself is an information leak, and the scenario knew it

`assertPlaceable` compares organisations now, and my first version answered **400** —
"A parent must belong to the same organisation." The scenario expected **404**, and it was right: a
400 with that message confirms the id exists and belongs to somebody else, which is precisely what
the T33.3b rule refuses to tell a caller.

The repair keeps both answers and separates them by who is asking. A caller who cannot reach the
parent gets **404 and nothing else**. A caller who legitimately sees both organisations — `all_orgs`
— gets the **400 with the reason**, because for them the reason discloses nothing they could not
already read. The invariant and the permission are two different rules and they were worth
separating.

### The `findEntryById` caller pin is phase A's queue

Its seventeen pinned callers name the rest of the phase by file: `content-preview.service.ts`
(#983), `translate-job.service.ts` (#991), `entry-pin.service.ts` (#1010), `ugc-post.service.ts`
(#957 / #1062). The registry was already holding the map.

### 🔴 A composite unique key is a statement that the column alone is not a key

`InventoryItem` is keyed `@@unique([organizationId, serial])`. That is the schema saying, in the one
place the database enforces, that **two organisations may hold the same serial and both be right** —
and `lookupSerialForAdmin` asked `findFirst({ where: { serial } })`. An operator searching for their
own serial was shown somebody else's piece: a different state, a different condition, a different
acquisition cost, and a different set of order lines, with nothing in the response saying whose it
was (#1032).

The field that makes it worse is already singled out by the module's own comment —
`acquisitionCostMinor`, _"one wrong argument away from publishing what a shop paid for a handbag"_.
It is excluded from `DISCLOSABLE_FIELDS`, so the **public** endpoint cannot leak it under any
setting. The operator endpoint handed it to any tenant that asked.

> **Where a model carries `@@unique([organizationId, x])`, every lookup by `x` alone is a defect by
> construction.** It is a grep, it is mechanical, and it does not need anybody to have thought about
> that particular surface. The `scoped-tables.ts` registry knows which models are org-scoped; the
> composite keys are in one schema file.

And the exemption that covered this read has been **deleted**, not amended. Its argument — _"an
operator holding a physical object in their hand"_ — was written before anybody asked what
`findFirst({ where: { serial } })` returns when a collision is legitimate. An exemption's sentence is
a claim about the query, and this one described a query that no longer existed by the time it was
read twice.

### The both-directions assertion that a refusal test needs

Every scenario flipped from "records the defect" to "asserts the refusal" in this commit carries a
second half that a 404 alone does not give you:

| flipped scenario                | the half that is not the status code                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------- |
| the foreign address rewrite     | the parcel is still going where it was                                                            |
| the foreign line addition       | the line count and `totalCents` are untouched                                                     |
| the foreign line removal        | the line is still on the order                                                                    |
| the foreign workflow transition | `stateKey` unmoved **and** no `paid` event written — then the operator's OWN order still advances |
| the shared serial (#1032)       | each tenant is shown THEIR piece, in both directions                                              |

A handler that refused everything would pass the status-code half of all five. The row assertions,
and the own-tenant case beside each of them, are what say the narrowing is a narrowing rather than a
wall.

### 🔴 The fix made a second read reachable, and narrowing it too would have been a regression

`createCoupon` wrote every coupon into root (#826). Every read beside it narrowed. So the column had
one value, and a third read — `findCouponByCode`, the storefront redemption — could not leak anything
no matter how unnarrowed it was.

Fixing the create changes that. A coupon now lands in the organisation that minted it, and the
storefront lookup becomes a live cross-tenant path: any shopper on any storefront can redeem any
shop's code. **A fix that opens a path is not finished when the issue's checklist is.**

The obvious repair is wrong. `cart.repository.ts` creates every cart with
`organizationId: ROOT_ORGANIZATION_ID`, hard-coded in three places, because a public request carries
no acting organisation and host-to-organisation resolution is **#712**, still open. Comparing the
coupon's organisation against the cart's would therefore refuse every non-root shop its OWN code on
its OWN storefront, the day it published one. The narrowing is not a missing predicate; it is a read
that cannot narrow until #712 says which organisation a visitor is in.

So the wave did the half that is expressible today and filed the half that is not:

| lookup                               | organisation available? | what shipped                                                                 |
| ------------------------------------ | ----------------------- | ---------------------------------------------------------------------------- |
| `applyDraftCoupon` (the desk)        | yes — the ORDER's       | compares, refusing with the same `coupon.code_invalid` an inactive code gets |
| `applyCouponToCart` (the storefront) | no — every cart is root | filed as **#1076**, blocked on #712                                          |

The refusal is deliberately indistinguishable from an invalid code. Codes are short, unique across
the instance, and therefore guessable; a distinct answer would let one shop enumerate another's
promotions one guess at a time.

### 🔴 And the exemption covering that read described a check nobody had written

> `coupon.repository.ts → findCouponByCode` — _"checkout redemption on the storefront, where there is
> no acting organisation. **The cart's own organisation is what bounds it, applied by
> `coupon-cart.service.ts`.**"_

`applyCouponToCart` compares nothing. It reads the coupon by code, checks `isActive`, checks the
per-cart maximum, and applies it.

That is the **second** exemption in this wave whose sentence was a claim about a query rather than a
description of one — the first was `verification.ts → lookupSerialForAdmin` (#1032), whose _"an
operator holding a physical object in their hand"_ was written before anybody asked what
`findFirst({ where: { serial } })` returns when `@@unique([organizationId, serial])` makes a
collision legitimate.

> **An exemption is a sentence somebody has to be able to falsify.** Both of these were plausible,
> both were read and re-read by the registry's own pin, and neither was ever checked against the
> function it excused. The registry pins the CALLER LIST, which changes when code moves; it cannot
> notice that a justification was never true.

### 🔴 A block of cross-tenant tests that only ever measured root

`coupon-rulebooks.test.ts`'s AC5 block — _"a coupon and its rulebook share an organisation"_ — has
four cases, and every one of them used `org_root`. Both hard-coded constants in
`coupon.repository.ts` were `ROOT_ORGANIZATION_ID`, so root is precisely the one organisation in
which the constant and the correct answer are the same value. The block was green throughout, testing
a guard that, asked from anywhere else, refused the caller their own rulebook and accepted root's —
exactly inverted.

> **A cross-tenant test written in the default tenant measures nothing.** It is the same shape as the
> narrowing over a constant column, one level up: the fixture picked the value that makes the bug
> invisible, because it is the value everything else already uses.

### A polymorphic write needs a table, and the table is what makes it complete

#1051's write had no owner in it at all: `assertResourceAllowed` checks the resource TYPE against
the actor's capabilities, and `ownerId` was a free string. Two harms, and the quieter one is the
worse: a label stuck to an id that never existed can never be cleaned up, because `LabelAssignment`
cannot carry a foreign key to a polymorphic owner. It is permanent, it inflates every count over the
label, and nobody looks.

The resolution is `src/services/labels/label-owner.ts` — thirteen one-line predicates, one per admin
resource, nine narrowed by the acting organisation and four existence-only because
`scoped-tables.ts` declares their models instance-wide (`User`, `Taxonomy`, `SpecForm`,
`PublicProfile`), each naming the declaration it defers to.

> **`satisfies Record<AdminResource, OwnerLookup>` is the point of the file.** A new admin resource
> cannot be added without deciding what a label on it means — the compiler asks. A `switch` with a
> `default`, or a lookup with a fallback, would have taken the same thirteen lines and silently
> accepted the fourteenth.

Two details worth keeping:

- **404 for both the missing and the unreachable, deliberately identical.** A 403 for a foreign row
  and a 404 for a missing one would turn this endpoint into a membership oracle over every id in the
  instance — worse than the mark it was going to write. The test asserts the two answers are the
  same, not merely that each is a refusal.
- **`CaseDocument.caseId` is nullable**, and `CaseDocument` is `scoped("Case")`. A document attached
  to no case reaches no organisation, so the predicate refuses it. There is nothing to compare
  against, and a label is not the surface on which to invent one.

And the third exemption-shaped sentence of the wave, in the registry rather than in a test:

> `LabelAssignment` — global, because _"every write reaches it through the owner, **whose own
> capability check runs first**."_

The capability check is on the owner's TYPE. Nothing reached the owner. The reason has been
rewritten to describe `label-owner.ts`, which is the mechanism it was describing before anybody
wrote it — the same shape as `findCouponByCode`'s exemption and `lookupSerialForAdmin`'s, three
times in one wave.

### 🔴 An issue's own proposed fix was unshippable, and only measuring it said so

#1006 offers two decisions and asks for one. Option 1: the links stay instance-wide and `PATCH` /
`DELETE` require a supervisory grant — "the `:all_orgs` shape" — rather than any `content:manage`
holder in any organisation.

**No seeded role carries an `:all_orgs` grant.** `SYSTEM_ROLES` grants legacy capabilities
(`content:manage`, `orders:manage`, …); `orgScopeFor` returns `own_org` for every one of them, and
`:all_orgs` is a grant string an instance mints by hand on a custom role. Nothing in the seed does.
Shipping option 1 would have made every short link uneditable and undeletable by everybody, the
developer tier included, on a default install.

> **A proposed fix inside an issue is a hypothesis with a confident voice.** It is written by
> somebody who has read the defect closely and the surrounding system less closely — which is exactly
> the position that produces a plausible repair. The cost of checking was one file.

So the wave did the half that is expressible with no migration, no new grant and no new concept, and
described the half that is not:

| link                  | has an organisation?                 | what shipped                                                                                       |
| --------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `targetType: "ENTRY"` | yes — the entry's                    | list, read, edit, delete, click series and QR all narrow; 404, the same answer an invented id gets |
| `targetType: "URL"`   | no — nothing on the row or behind it | still shared. `short-links.test.ts` S14 and S7 assert it as it behaves, named after the issue      |

The entry half is not a new rule: `resolveTarget` has refused to CREATE a link against an
unreachable entry since M47, reporting it as missing rather than forbidden. The other five verbs
simply did not ask. **The narrowing already existed and had one caller.**

Filed as a comment on #1006 rather than decided here, with both remaining options priced: a migration
giving `ShortLink` an owning organisation (consistent with every other scoped model, but it pulls in
the nine-file new-model checklist), or an ownership rule keyed on `createdById` (cheaper, invents a
concept the model does not have, and `createdById` is null for automatically minted links).

### The check now matches the claim, and widening the scan found a hole with nothing in it

`role-writes.test.ts`'s header names the degradation it exists to catch — _"a cache busted from six
call sites is a cache that will one day be busted from five"_ — and checked it with one
`toMatch(/invalidateUser|invalidateRole/)` over the whole file. Six satisfies that exactly as well as
seven.

It is now paired per function: every function block in a declared writer that contains a write must
contain a bust, or appear in `WRITES_WITHOUT_BUST` with its reason. One entry qualifies —
`createRoleForAdmin`, because a role that has just been created has no holders and therefore no
cached answer anywhere to change.

Sabotage-verified in both directions, which is the part worth writing down:

| sabotage                                                                                   | what fired                               |
| ------------------------------------------------------------------------------------------ | ---------------------------------------- |
| remove the bust at the end of `setRoleAssignmentExpiry` — the exact one the issue measured | `missing` names that function            |
| ADD a bust to `createRoleForAdmin`, which is exempted                                      | the exemption is reported as unexercised |

The second only fires because the bust is tested **before** the exemption, so a function that starts
busting leaves its exception unexercised. The other order — check the exemption first — would let a
declared exception outlive its reason silently, which is the same failure one level up.

### 🔴 And the rule's own offender scan had never seen a transaction

`WRITE_CALL` was `/\bprisma\.(role|roleCapability|roleAssignment)\.(create|…)/`. **Six of the nine
writes in `role-admin.service.ts` go through a transaction client** — `tx.roleAssignment.update(...)`
inside `prisma.$transaction` — so the first test, the one that scans all of `src/` for a write behind
the admin service's back, could see three of them. A service elsewhere writing role data inside a
transaction was invisible to the rule written to find exactly that.

Widening it to any client costs nothing: measured over every tracked file in `src/`, the narrow
pattern and the wide one both find **zero** offenders outside the two declared writers. It was a hole
with nothing in it — which is the only kind that can be closed quietly, and the reason to measure
before widening rather than after.

### The issue's own count was one high, for the reason this contract already names

#986 says `role-admin.service.ts` "contains **seven** bust calls". It contains **six**, plus the
import line that names both functions. `grep -c` over a name counts the declaration of the name.

Same shape as the prettier summary line that was counted as a filename: **the artefact counted
itself.** It changes nothing about the finding — six satisfying a check that seven would satisfy is
the same argument — but a number in an issue is a number somebody will later reason from.

## Phase C — the instrument

### #972: the measurement said the proposed fix was the wrong shape

The issue asks for a number before a decision, in its own words: _"First task: of the 186 entries,
how many have more than one caller, and how many have callers of differing standing?"_ Taken with the
registry's own `callersOf`:

|                              |                                                     |
| ---------------------------- | --------------------------------------------------- |
| entries                      | **187** (186 plus one added since)                  |
| no caller this scan can see  | **65**                                              |
| exactly one caller           | **93**                                              |
| more than one caller         | **28** — 146 callers between them, max 18, median 3 |
| …of those 28, already pinned | **3**                                               |

So the proposal — re-key the map from `file → fn` to `file → fn ← caller` — is wrong twice over: for
65 entries there is no caller to key on, and for 93 the longer key adds a word and no property. And
the mechanism that already exists, `EXEMPTION_CALLERS`, covers **three twenty-eighths** of the
population it is for, because its trigger is whether somebody happened to write _"eleven callers"_ —
a property of the sentence, where the defect is a property of the code.

The change is therefore one line of trigger and 25 entries of data:

> **Every exemption with more than one caller pins them**, not only the ones whose prose counts them.

Transitions that are now fail-closed: 1 → 2 callers (the entry becomes pinnable and has no pin), and
n → n+1 on every pinned entry. The one that is not is 0 → 1, stated here rather than discovered
later.

### Adding the 25 pins was the exercise, and it is what found things

A pin is a change detector. Writing one requires reading the justification against the actual caller
list, and that reading — not the assertion — is what the 25 bought:

| entry                                      | what the reading found                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ugc-post.repository.ts → findUgcPostById` | its reason ended _"as well as moderation"_ — one of the two entries #1065 names as wrong on the day they were written. Moderation is **no longer a caller**: the four admin operations moved to `findUgcPostInOrganization` earlier in this wave. Clause deleted rather than reworded.                                                                                                                                                                              |
| `entry.repository.ts → findSisterInLocale` | said _"the public locale switcher"_. **Five of its six callers are the i18n back office** — the translation job, the review queue, the coverage alert, the admin create-a-translation path. Not wrong about safety; wrong about who calls it, which is the half a reader checks the claim against.                                                                                                                                                                  |
| `form.repository.ts → findFormBySlug`      | said _"public form rendering and public submission, both by slug on the storefront"_ and has **three admin callers** — the #846 shape, in the file that carries #846's post-mortem. Checked rather than assumed: `ContentType` and `ContentFieldDefinition` are declared instance-wide, so the configs those two validate have no acting organisation, and the third resolves a `?formSlug` filter into a list that narrows. **Sound, and the entry now says why.** |

> **A flag that turns out clean is the mechanism working.** Two of the three were silent about an
> admin caller and the third was stale in the good direction; none was a live defect. The value is
> that the question got asked 25 times instead of whenever somebody happened to write a number.

### 🔴 #1072: the rule found a new instance, one hop longer than the one it was filed for

#1072's measured circle was two entries: `assignOrderNumber` rested on _"the desk's own
organisation-narrowed read"_, and that read is `findOrderById`, exempt on the grounds that its callers
never act as an organisation — with the desk among them.

Measuring the map for the shape rather than the instance: **four entries rest on an upstream AND name
another exempted function; nineteen more rest on an upstream without naming anything.** Of the four,
one had never been looked at:

```
refund-claim.ts → claimOrderRefund
   rests on → transition.service.ts → transitionOrder        (exempted)
                 whose reason names → order.repository.ts → findOrderById   (exempted, does not narrow)
```

Three entries in a row, each pointing at the next, the last asserting nothing. **Every pin was
correct the whole time** — the counts were right, the memberships were right — because every
instrument in the registry inspects a node and the defect lives in the edge.

The leg is withdrawn and rewritten rather than deleted: what authorises is the admin HANDLER, which
resolves through `findOrderInOrganization` before any transition runs (#1052, fixed earlier in this
wave), and a refund is an effect of that transition rather than a surface of its own. The read stays
unnarrowed for its own row-lock reason, which never depended on a caller.

The rule that keeps it: an exemption resting on an upstream that names another **exempted** function
must appear in `NOT_A_DELEGATION` with a note saying why the reference is not a delegation. Four
entries, each read; both halves sabotage-verified (remove a declaration → named; rewrite a
justification so it no longer leans → the declaration is reported as outliving it).

### 🔴 A parse artefact in my own measurement, caught by checking one row

The first run of the delegation measurement reported **five**, including
`link-check.service.ts → checkOneRun`. Reading that entry showed its justification does not mention
`findOrderById` at all — the **comment block after it** does, and my line-based parser ran the reason
past the closing `",` into the next comment.

Same shape as the 900-character window in the lane contract: **a window terminated by the next
landmark attributes a neighbour's property to the thing being measured.** Fixed by ending a reason at
a comment or the next key — and then the real number was four. Inside the test the problem does not
exist at all, because `DELIBERATELY_UNSCOPED` is a real object there and the reasons are its values;
the parser only existed for the measurement.

### The route graph does not discriminate, measured (#1065)

#1065 proposes deriving "is this exemption reached by an operator" from the route graph rather than
from the prose, and calls it the stronger of its two options with none verified. Taking the
transitive closure of imports from `src/routes/admin/**` and `src/controllers/admin/**`:

**1204 of 1499 modules in `src/` are reachable from an admin route.** `content-read.service.ts`, the
public storefront read service, is in the set. So at module granularity the predicate says "operator"
about 80% of the codebase and separates nothing — a classifier that answers yes to everything is the
same failure as one that answers no.

It is not a refutation of the idea, only of the granularity: the fact that would discriminate is the
reachability of the CALL SITE, not of the module containing it. Recorded on the issue.

### #984: a model-wide waiver hid twelve reads of the three most organisation-shaped models

`Membership`, `OrganizationInvitation` and `OrganizationSetting` were declared `global_`, and the
reasons were facts about the ROW:

> _"what assigns the scope. **It names its organisation by relation already**; a column would be that
> relation written twice."_

All three carry a real `organization_id` column. And "the row can be attributed to an organisation"
answers a different question from "does any query filter by it", which is the only thing the scanner
checks — `scopedTables()` selects organisation-scoped models, so a `global_` model's reads are never
candidates and no exemption is ever required. #984 proved the consequence by introducing two genuine
cross-tenant reads and watching all twenty-one `_meta/` files stay green.

Reclassified to `scoped()`. The cost, measured by making the change and reading what went red:

|                                                          |        |
| -------------------------------------------------------- | ------ |
| reads the scanner had never seen                         | **12** |
| …that simply route through `whereForOrg`                 | **8**  |
| …that genuinely cannot narrow, now exempted per function | **4**  |
| row factories the leakage matrix demanded                | **3**  |
| pinned classifications to update                         | **1**  |

The four exemptions are the interesting part, because each is the old model-wide sentence cut down to
the one function it was actually true of: `findOverride` is addressed by the composite primary key
`(organizationId, key)` and a `findUnique` has no `where` to add a predicate to; `sweepExpiredGrants`
runs as the system over every organisation; `resolveMemberships` is what CHOOSES the acting
organisation, so narrowing it by one would be circular; `acceptInvitation` resolves by token hash,
and the invitee has no acting organisation at the moment of accepting.

Verified by re-running #984's own experiment: with its two reads reintroduced, the registry now names
both, by file and by function.

### Two registries caught this change, one of them immediately

- The **leakage matrix** refused the reclassification until three row factories existed — _"a model
  added to it with no factory below fails immediately rather than being silently skipped"_. That is
  the sixth fail-closed registry doing exactly what it was built for, and the reason a new `scoped()`
  model is never a one-line change.
- The **#972 rule written twenty minutes earlier** named `membership.service.ts → resolveMemberships`
  on the next run: a brand-new exemption with four callers and no pin. A rule catching an entry that
  was five minutes old is the cheapest possible demonstration that its trigger is a property of the
  code rather than of the prose.

### #1053: auditing the fifteen found a sixteenth, and it was the money one

#1053 is the population, not an instance — _"closed when its members are"_. Walking the fifteen at the
end of the wave rather than trusting the list:

| resolver                                         | settled by                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `findOrderById`                                  | #1052 — every by-id order handler resolves through `findOrderInOrganization`       |
| `findCaseById`                                   | #1062 — the three admin operations moved to `findCaseInOrganization`               |
| `findUgcPostById`                                | #957 + #1062 — read, decide, privatise, reply moved to `findUgcPostInOrganization` |
| `findBlockById`, `findRowById`, `findColumnById` | #966 + #1062 — reached through `requireEntry`, which now takes a reach             |
| `findVersionById`                                | #1062 — the rollback narrows                                                       |
| `findFormById`                                   | #846, before this wave — the admin reads use `findFormByIdForOrg`                  |
| `findEntryBySlug`, `findPublishedGroupIdBySlug`  | public storefront reads; exempted, and now pinned                                  |
| `findCaseDocumentById`                           | reached through its case, which narrows                                            |
| `findExportRunById`, `findRunById`               | fired by a WORKER from a schedule; no acting organisation exists at that point     |
| `findShipmentById`                               | no caller in `src/`                                                                |
| `findEntryPriceById`                             | 🔴 **see below**                                                                   |

**`src/services/catalog/entry-price-admin.service.ts` has its own `requireEntry(entryId)`, calling the
unnarrowed `findEntryById`.** A fourth one, after the layout service's (#966), the block service's and
the translation service's — and the one where it matters most, because a price is money. Every read
and write on `/admin/entries/{id}/prices` resolved the entry with no organisation in the query, so an
operator in one organisation could read what another charges and change it.

> **The list was right about its fifteen and silent about the sixteenth, which is what a list is.**
> What found this was walking the members rather than reading the summary — the same reason the issue
> was filed as a population instead of a third instance.

Fixed with the wave's own pattern: `requireEntry(entryId, reach)`, the three routes passing
`adminAccess(request.adminUser!, …)`, and a scenario in `by-id-organisation-scope.test.ts` asserting
the read, the write and the delete are all refused — with the price row's amount checked afterwards,
because a 404 alone would also be produced by a handler that refused after writing.

And the #972 pin caught the repair from the other side: removing `entry-price-admin.service.ts` from
`findEntryById`'s callers made the pinned list wrong, and the next run said so by name.

### #1065: both its entries are repaired, and its preferred option is measured out

Recorded on the issue rather than built. The two entries it names as _"wrong on the day they were
written"_ are both rewritten — `findUgcPostById`'s "as well as moderation" is deleted because
moderation is no longer a caller, and `findCaseById` now describes the one path that is left.

Its preferred mechanism does not survive measurement at the granularity it proposes: the transitive
closure of imports from `src/routes/admin/**` and `src/controllers/admin/**` reaches **1204 of 1499
modules**, `content-read.service.ts` — the public storefront read service — included. A predicate that
answers "operator" about four files in five separates nothing. The issue's stated worry was
under-inclusion producing a false clear; the measurement says the hazard is the other one.

The fact that would discriminate is the reachability of the CALL SITE rather than of the module
containing it, which is a call-graph build rather than an import-graph one. Left open and not
blocking, with option 1 now the cheaper of the two — and with the note that a declared
`reached_by:` could be checked against the caller lists #972 just pinned, so the two mechanisms would
constrain each other instead of being two unverified claims.

## Phase D — the narrow reads

Three instance-wide reads that owe a narrowing, and each one is a different reason for the same
mistake.

### #806 — a comment stated an invariant that is true and not sufficient

`badges.ts`:

> A resolver only ever runs for an item the acting admin already passed the capability filter for, so
> a badge can't leak a count the admin isn't allowed to see.

True. **Capability is not the only boundary in this system** — organisation is the other, and the
sentence does not mention it. `countPendingDocuments()` took no organisation and counted every one,
so an operator who legitimately holds `cases:manage` in their own organisation was handed a number
made of another tenant's work.

`CaseDocument` is `scoped("Case")`, so the narrowing goes through the case like every other read of
the model. The exemption in `organization-scope-parent-reads.test.ts` — _"an instance dashboard stat
and an admin-nav badge — a number, never a row"_ — is **deleted**, not amended: "never a row" is an
argument about what leaks, not about whether the number is the caller's, and the badge's number
disagreeing with the list it links to is a bug on its own terms.

The contrast that makes it an oversight rather than a decision is one line up: `notifications.failed`
is also instance-wide and carries a paragraph saying why.

### #988 — the reason was written about a different reader

`ModelUsage` is declared instance-wide, with a reason that is sound: the spend alerts are measured
against the whole bill, and a read a tenant could narrow would let one filter itself out of the month
it contributed to. **That argument is about the alerts.** `memorySavings` is the only tenant-facing
read on the model, and it was handing a tenant operator every other organisation's translation volume
and money — while the sibling endpoint one route over narrows and its description promises it: _"there
is no parameter that reads another's"_.

The model stays instance-wide. The declaration's note now says which read is the exception and why,
which is the shape the registry asks for everywhere else: the decision written down beside the thing
it excuses.

### #990 — two accidents were holding it up, and both belong to other code

The export job list resolved its organisation reach from `orgScopeFor(actor.grants, "users.list")` —
the CUSTOMER list, unrelated to what is being listed. It was inert twice over: `listTransferJobs`
applies `requestedById` unconditionally, and no grant can carry a cross-organisation suffix at all
(#989).

> **Both of the reasons it is harmless are accidents of other code, and neither would look wrong in
> review.** The day an operator-visible job list arrives the first guard goes. The day #989 is fixed,
> a holder of `users.list:all_orgs` silently gains cross-tenant reach over export HISTORY — a record
> of what has been taken out of the system.

`supervision.list` is the permission the quota read in the same controller already uses for the same
question — one operator reading another's export activity — so the fix is existing vocabulary rather
than a new resource, which is why it did not need the owner call the issue expected.

The scenario cannot observe the difference, and that IS the finding rather than a gap in it. What it
holds instead is that an operator with no users permission of any kind still reads their own history.

## Closing the wave

**20 of 23 closed, 3 half-done with the decision recorded on the issue.** Every row of the table
above carries the commit that settled it.

Two things are owed after the merge and neither is automatic:

1. **Close the tail by hand.** The MR description names twenty issues and GitLab's `Closes` reach is
   **four** (#699). The owner's standing decision is to close the rest manually rather than rewrite
   commit messages — verified through each issue's `resource_state_events`, never through `state`,
   then `status::done`.
2. **Nothing is owed on the `breaking-change` label.** Every route that gained a 404 already declared
   it in its response schema, so no undeclared status is introduced, and the single request-property
   removal (`includeData`, #976) already has its row in `docs/api-versioning.md` with the reason
   `spec:diff` calls it informational and the note that no client exists.
