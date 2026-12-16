# Wave 2 — Authorisation vocabulary (family Z, 27 issues)

Branch `qa/wave2-authorisation-vocabulary`, cut from `c649b36f`. **Live progress log — updated after
every task, so that a lost context window costs nothing.** The MR body is assembled from this file
at the end.

The breakdown is `docs/milestones/wave2-authorisation-vocabulary.md`; this file is what actually
happened.

## The owner's decision, 2026-09-14

> **Option 4 — mint narrow capabilities additively.** Leave every `*:manage` untouched; add the
> narrow grant beside it. Nobody loses a power, no migration, no `breaking-change` row.

Run phases 1 → 2 → 3 → 5 end to end without stopping for approval; a commit per task; full gate
once at the end; then push and open the MR.

## Test policy for this wave

Scoped per task; one full gate at the very end (the Wave 1 policy, unchanged).

```bash
npx vitest run <the touched test files>     # per task
npm run typecheck && npm run check:changed  # per commit
TEST_WORKERS=4 npm run gate                 # once, at the end
```

🔴 One vitest run at a time in this worktree — shards are per WORKER, not per RUN:

```bash
for p in $(pgrep -x node); do case "$(readlink /proc/$p/cwd)" in "$PWD"*) echo busy;; esac; done
```

## Progress

| #     | task                                       | issues                                          | commit                | state |
| ----- | ------------------------------------------ | ----------------------------------------------- | --------------------- | ----- |
| W2.0  | breakdown + this log                       | —                                               | `c649b36f`            | ✅    |
| W2.1  | `?reassignTo=` outranks                    | #965                                            | `e1290c2b`            | ✅    |
| W2.2  | `changeMemberRole` outranks                | #978                                            | `e0bcf4a5`            | ✅    |
| W2.3  | wallet self-credit, both directions        | #942a                                           | `cbaff70c`            | ✅    |
| W2.4  | R3 — a role id is read with its level      | — · **found #978's third door**                 | `2271b1b6`            | ✅    |
| W2.5  | claim workflow vocabulary                  | #1028                                           | `93d4ec05`            | ✅    |
| W2.6  | the system actor                           | #930 · **+ a cross-tenant refund**              | `05911c46`            | ✅    |
| W2.7  | `confirmPermission` resolves               | #1047                                           | `77e7233e`            | ✅    |
| W2.8  | R2 — every stored authz string resolves    | —                                               | `77e7233e`            | ✅    |
| W2.9  | entry visibility, all channels             | #867 · **+ 6 unnarrowed entry writes**          | `507116b5`            | ✅    |
| W2.10 | R4 — a read takes a Viewer                 | —                                               | `507116b5`            | ✅    |
| W2.11 | saved views                                | #940                                            | `8a922364`            | ✅    |
| W2.12 | declared ≠ enforced                        | #964 #848 #1074                                 | `896be184`            | ✅    |
| W2.13 | two registries that are conventions        | #1071 #1068                                     | `bb9bba37`            | ✅    |
| W2.14 | misattachments + impossible actors         | #865 #952 #1069a · **+ 5 over-protected reads** | `0e00560d`            | ✅    |
| W2.15 | the narrow capabilities (option 4)         | #690 #925 #942b #981 #1017 #1024 #1033 #1073    | `f4ad1d4a` `87cd7e14` | ✅    |
| W2.16 | the report/record split                    | #1061 #1048                                     | `f1cdf095`            | ✅    |
| W2.17 | what keeps a capability read-shaped        | #1060                                           | `021b0caf`            | ✅    |
| W2.18 | least-privilege tests that prove the split | #1069b                                          | `b02d9772`            | ✅    |
| W2.19 | R5 — the census, pinned                    | #956                                            | `79f5dfe6`            | ✅    |

## Merged — 2026-09-15

`240ca669` on `main`, merging `37300cb7` (!275). `git diff 37300cb7 origin/main` is **empty**, and
the only commit between the gated head `2893b544` and `37300cb7` touches this file — so the nine-of-
ten gate above is a gate on `main`. Do not re-run it.

### What `Closes` did, measured rather than predicted

`node scripts/gitlab/closes-audit.mjs verify 275`:

```
declared 27 · executed by this merge 4 · executed prefix 4
by vector: description 4 · commit message 0 · by hand 23
the description declared 27 and its reach ends at position 4
```

**The reach is four, again** — #699's number, confirmed a second time. What is new is the SHAPE: this
run executed a clean **prefix** (positions 1–4), where wave 1's skipped a contiguous **middle block**
(positions 5–10) after executing four. Two merges, the same reach, two different executed sets.

> So the reach is stable and the selection is not. **Never predict which refs survive — diff the
> declared list against the closed set, every time.** Counting cannot tell a prefix from a gap, and
> both produce the same number.

The other 23 were closed by hand, each with a comment naming the commit that carries it and the
merge that landed it. All 27 are `closed` + `status::done`; #989 stays open at `status::ready`, phase
6, deliberately out of the wave.

## The gate, at the close

`TEST_WORKERS=4 npm run gate` on `2893b544`:

| command                                                                          | verdict                                          |
| -------------------------------------------------------------------------------- | ------------------------------------------------ |
| typecheck · lint · build · format:check                                          | ✅                                               |
| gen:inventory:check · gen:bundles:check · gen:collection:check · gen:index:check | ✅                                               |
| test                                                                             | ✅ **1 044 files · 13 900 passed · 124 skipped** |
| spec:diff                                                                        | ✗ locally — see below                            |

`spec:diff` is **red locally on every branch that changes the API**, break or no break, and
`docs/api-versioning.md` says so in its own words: the local gate runs it without
`--allow-breaking` because there is no merge request on a laptop whose labels it could read, while
`.gitlab-ci.yml` reads `$CI_MERGE_REQUEST_LABELS` and passes the flag. Asked the way CI asks it:

```bash
npm run spec:diff -- --base $(git merge-base HEAD origin/main) --allow-breaking
# → exit 0 · BREAKING (3) · the capability enum on the three auth endpoints
```

So the honest number for this branch is **nine of ten, with the tenth answering green under the flag
the `breaking-change` label supplies** — not ten of ten, and the difference is worth keeping because
a branch that reports 10/10 while carrying a breaking change has mis-stated the one thing the label
exists to record.

The twelve `unclassified` rows are the eight route-permission corrections plus the four surfaces
whose `x-permission` moved. `x-permission` is a vendor extension, so the comparator has no rule for
it and says so rather than guessing — which is the behaviour its own documentation asks for.

## Findings

### F1 — the rank system cannot see a membership role (W2.2, #978)

`resolveActorAuthority` reads `RoleAssignment` rows, which are the **global** grant table. A
membership's role is not one of them. So an organisation admin — somebody whose entire power is
`memberships:manage` inside their own company — ranks at **zero**, and applying `assertOutranks`
naively would have refused them every act on the organisation they administer.

The reported defect was "no rank is checked". The trap underneath it was that **checking the rank
that exists produces the wrong answer for exactly the callers the endpoint exists for.** Fixed with
`resolveActorAuthorityIn(userId, organizationId)` — the higher of the global level and the level
held inside that organisation, reaching only acts scoped to it.

> A guard added to a surface has to be given the authority model that surface actually runs on.
> Borrowing the global one refuses the right people.

### F2 — a whole test file in which no actor outranked anything (W2.2)

`organizations.test.ts` minted **every** role at level 30 through one helper, operators included.
`assertOutranks` is strict (`actor.level > target.level`), so no actor in the file could have passed
a rank guard on any path — the file was structurally incapable of exercising one, and two existing
scenarios went red the moment a guard arrived.

> Same family as #1069 and #1054: **a fixture that gives the actor and the target the same standing
> cannot test a rule about standing.** The tell is a helper with a hard-coded constant where the
> thing under test is a comparison.

The same shape again in `wallet-notifications.test.ts` (W2.3): three call sites passed the
customer's own id as `adminId`, collapsing actor and subject, so the file could not have seen a
four-eyes rule.

### F3 — the registry found a third escalation the issues missed (W2.4)

`select: { id: true }` on a caller-supplied role id turned out to be a **greppable tell**, and
running it over `src/` found a third instance beyond #965 and #978:

`invitation.service.ts` → `assertRoleExists` read the invited role exactly that way, and
`acceptInvitation` writes that `roleId` straight onto the membership. **An invitation is a role
assignment with a delay on it** — an organisation admin could invite an address they control,
naming `developer`, and hold the install tier one click later. Slower than #978 and therefore
harder to see.

The rank is now checked at the MINT, not at acceptance: the actor at acceptance is the invitee, and
asking them to outrank the role they are being given is not a question that means anything.

> Two issues described two doors. The rule that described the _tell_ found the third.

### F4 — a fixture wrong in the same direction as the code (W2.5, #1028)

`claim-organization-scope.test.ts` built its actor holding `claims.process` — a **permission**, in a
set that only ever holds capabilities — under a comment saying it held the capability the transition
required. It matched because the seeded row held the same wrong kind of string.

> **Both sides of a comparison can be wrong and agree.** That is the most durable way for a test to
> be green, because the fixture is written by whoever wrote the code and inherits its misreading.

The companion, from the same file's neighbour: `admin/claims.test.ts` carried an `openTheDoor()`
helper that rewrote the seeded rows before twelve scenarios. It was simultaneously the workaround
and the proof of the diagnosis, and nobody read it as the second.

### F5 — 🔴 `git checkout --` on a sabotage deletes the task

Restoring a sabotage in `prisma/seed/claims.ts` with `git checkout --` took the W2.5 work with it —
uncommitted, twenty minutes after this same trap was written down in the wave plan.

> **A sabotage is restored with an INVERSE PATCH, never with git.** `git checkout --` restores the
> file to its last commit, which is not the same thing as undoing the sabotage, and the difference
> is exactly the work in flight.

The routine that has nothing left to get wrong: one script, `break` and `restore` modes over the
same table of (file, from, to), each edit asserting its anchor count, and `git status --short` read
afterwards to confirm the tree is back — see F11 for why the anchor assertion is not optional.

### F6 — an exemption saying "the caller authorises" is a claim about every caller (W2.6, #930)

Wave 1 exempted `transitionOrder` from the tenancy rule because "the admin HANDLER authorises,
resolving through `findOrderInOrganization`". True of the status handler. Never true of the refund
handler two functions away, which took no reach at all — so an operator holding `orders.process` in
one organisation could refund another organisation's order by id. Money out, across a tenant
boundary, behind a green exemption.

> An exemption naming a **role** ("the caller") rather than a **site** is quantified over every
> present and future member of that role. Write the sites, or write the invariant they must satisfy
> and check it.

### F7 — a positive control that was green BECAUSE of the defect (W2.6)

`order-edit-admin`'s cross-tenant scenario ends by moving the operator's OWN order, so that a
handler refusing everything cannot pass. It moved it to `paid` — which `settle_payment` forbids
admins outright ("an admin does not declare an order paid by hand"). The control passed only because
the workflow gate was never consulted, which is the very defect the file sat next to.

> A positive control proves the instrument moves. It does not prove the instrument moves **for the
> right reason**, and a control chosen from the same file as the defect tends to share it.

### F8 — a census of the callers of the CORRECT function cannot see the callers of the wrong one (W2.9, #867)

Wave 1's entry sweep was built from the callers of `findEntryInOrganization`. Six admin write
channels — PATCH, effective, publish, unpublish, schedule and **DELETE** — resolved through
`findEntryById`, which has no organisation axis at all, and were therefore invisible to it. The main
content write was cross-tenant for the whole of wave 1.

> Enumerate the **resolvers**, not the callers of the one you have in mind. A queue built from the
> right function is a queue of rows that were already right.

### F9 — an optional narrowing parameter is a narrowing nobody applies (W2.9, #867)

`viewer` was optional on both entry resolvers. Measured: **37 of the 38 call sites omitted it.** The
issue reported eleven siblings ignoring the restriction; it was the whole surface. Optional is the
default, and the default is the unsafe one.

### F10 — the comment, the routes and the service disagreed in BOTH directions (W2.12, #964)

The customer-tax routes file, its controller and its service all documented `orders:manage`. Every
guard on the surface was `users.*`. So the order desk the comments describe was refused outright,
**and** an account administrator with no order or tax grant could zero-rate a cross-border sale.

> A mismatch between prose and code is usually read as the prose being stale. Here it was a
> two-sided defect, and reading it as staleness would have closed it by editing the comment.

### F11 — a silent `str.replace` that did nothing, because prettier had moved the anchor

A patch script written against a block that prettier reformatted between writing and running
replaced nothing, exited 0, and the test then failed on a 400 that looked like a product bug.

> **Every scripted edit asserts its anchor count before writing.** `assert s.count(old) == 1`. A
> replace that matches nothing is indistinguishable from a replace that worked, and the failure
> surfaces somewhere else entirely.

It recurred on this document's own table — prettier repads a markdown table's columns — and the fix
there was to rewrite rows **by line prefix** rather than by exact match.

### F12 — the first count was 58 against the issue's 27, and the issue was right (W2.13, #1071)

The first audit probe matched any `action:` key and swept in bulk-action definitions, import ledgers
and sign-in-risk records. Re-measured with the issue's own predicate — balance-scanned `recordAudit`
/ `createAuditLog` bodies — it came to exactly **27**, which is an independent cross-check of the
issue rather than a correction of it.

> **When a count disagrees with a careful issue, suspect the predicate.** The population is rarely
> the thing that moved.

### F13 — the issue's own suggested fix was wrong, and the code says so in one line (W2.14, #1069)

#1069 proposes fixing `order-handover.test.ts` by granting **`orders.view`** — "the dot form" — so
the actor genuinely holds the lesser right. It does not. `capability-resolver.ts:60` filters every
grant row through `KNOWN`, which is `CAPABILITIES`, so a dot-form permission in the capability column
is dropped exactly as the invented `orders:view` was. The actor would still hold nothing and the test
would still pass for the wrong reason.

What works is a capability that already hands out the orders READ set and no orders write:
`claims:manage`, whose `readOnlyResources: ["orders"]` expands to
`orders.view/list/search/report/export`. The split actor the issue wants exists today.

> Third time this wave that an issue's premise needed checking against the code before its fix was
> applied — and the fourth across the programme. **Read the file the issue points at, at the commit
> you are on.**

### F14 — the converse direction was the dense one (W2.14, #952)

The rule written for #952 — a write endpoint must not declare a read permission — found exactly the
one offender the issue named, plus four legitimate POST-as-queries already declared elsewhere. Its
**converse** found five: reads gated on the write beside them, in three files, none reported by any
issue.

| endpoint                                        | declared               | now                    |
| ----------------------------------------------- | ---------------------- | ---------------------- |
| `GET /admin/entries/{id}/translations`          | `content.*.create`     | `content.*.view`       |
| `GET /admin/entries/{id}/specs`                 | `content.*.edit`       | `content.*.view`       |
| `GET /admin/commerce/groups`                    | `customer_groups.edit` | `customer_groups.list` |
| `GET /admin/commerce/price-lists`               | `customer_groups.edit` | `customer_groups.list` |
| `GET /admin/commerce/customers/{userId}/groups` | `users.edit`           | `users.view`           |

The mechanism is the same in all three files: the file minted only the guards its **writes** needed
and put them on its reads as well. `customer-groups.routes.ts` declared two guards for eleven routes.

> Over-protection is the quieter half and nobody goes looking for it — nothing is exposed, so nothing
> reads as a bug. It fails on the same day the under-protection does, in the opposite direction: an
> operator granted `customer_groups.list` cannot list customer groups at all.

### F15 — a carve-out cannot be verified from the endpoint it changes (W2.15, #964)

W2.12 minted `tax_confirm:manage` and moved the VAT-confirm route onto
`users.tax_confirm.create`. `SUPER_ADMIN_CAPABILITIES` is derived from `CAPABILITIES`, so a **fresh**
instance got the grant from the seed and every test around the surface was green. On a database
provisioned before the branch, no role held it and the route answered 403 to everybody including the
install tier — #691 exactly, four days after the migration that closed #691.

`system-roles.test.ts` has had the rule since M33 and states it in its own header. It went unrun
because the task ran the suites around the surface it changed, and the rule does not live there.

> **The seed and the migrations are two paths to the same state, and a task that changes the grant
> graph is only ever tested on one of them.** The endpoint's own tests build their super-admin from
> the SEED, so they are green on precisely the databases the migration is not for.

Operationally: **touching `src/services/authz/` means running `test/unit/` before committing.** It is
five seconds and it is the only tier that can see a migration.

### F16 — an inverse patch's anchor must be unique in BOTH directions

Two sabotage restores failed in this phase, for the same reason and never the one that was checked.
The `break` edit asserted `count == 1` on its own anchor and was fine; the `restore` edit is a
DIFFERENT string, and:

- `actions: MANAGE,` appears seven times in `legacy-aliases.ts`;
- `onRequest: can_create,` appears four times in `wallet.routes.ts`.

Both aborted mid-table, leaving part of the tree sabotaged and part restored — the state that is
worse than either, because `git status` looks like work in progress and the suite that would notice
has already been run.

> **Assert the anchor count for the restore direction when you write the break, not when you run
> it.** The patch table is (file, from, to) and BOTH have to be unique; a script that checks one is
> a script that works until the sabotage is interesting enough to be small.

Same family as [F5] and [F11]: three different ways for a scripted edit to do nothing or the wrong
thing, all of them silent, all of them fixed by the same reflex — count before you write.

### F17 — two tripwires fired on the commit they were written for (the gate, #981)

`bulk-translate.test.ts` and `glossary.test.ts` each carried a rule asserting that **no capability
grants `content.*.view` without `content.*.create` / `.edit`**, with the instruction for whoever
made it possible written into the failure message:

> "a capability now grants the estimate's permission without the start's, so the spend gate has
> become separable: add the forbidden scenario that was inexpressible, and **revisit whether this
> role should be able to spend money**."

They went red in the full gate, on `content:read`. Both scenarios are now written — a reader may
price a bulk translation and may not start one; a reader may read the glossary and may not change a
term — and each tripwire is **inverted** rather than deleted, so it now fails if the separation ever
stops existing and the scenario quietly becomes "an actor holding nothing is refused".

> **A tripwire that names the decision its own failure forces is worth more than the fix it is
> standing in for.** Neither bundle could assert what its AC asked; both said so in the one place a
> future change would read, and neither was a comment.

The two are also the reason the wave's own scoped runs were not enough: they live in bundle files
nowhere near `src/services/authz/`, and only the whole suite connects a capability to them. Same
family as [F15] — **the tier that can see a change is rarely the tier the change is in.**

### F18 — seven issues were worked without being claimed

`status::in-progress` goes on before the first edit; it is how another session knows something is
taken. Seven of the wave's issues — #867 #964 #848 #1074 #940 #1068 #1071 — were fixed, committed
and verified while still sitting at `status::ready` or `status::backlog`.

Nothing collided, because nothing else was running. That is the whole reason it happened, and the
whole reason it is worth writing down: **a discipline that only matters under contention is one that
decays exactly while it is cheap to keep.** The phases that were claimed were the ones where the
claim was the first command of the task; the phases that were not were the ones where the first
command was an edit.

The fix is ordering, not diligence: **claim the issues for a phase in the same breath as reading
them**, before the first file is opened, rather than as a step of its own that can be skipped when
nobody is waiting.
