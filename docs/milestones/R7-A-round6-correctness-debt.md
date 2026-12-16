# R7-A — the round-6 correctness debt

**Read `docs/milestones/lane-contract.md` first.** It carries the sabotage rules, the registry map,
the green gate and ~15 documented shapes of _a test that was green for the wrong reason_. This file
carries only what is yours.

> **You are one session doing TEN issues, in one merge request, one commit per issue.**
> **#704 was added on 2026-09-04**, after this lane's own guard found it on its first honest run.
> See the row below and the section that follows the ordering constraints.
> Nothing here is a new feature. Every one of these was found _by_ round 6 — by a lane discovering
> that a guard would not have caught itself, by a merge rehearsal running the suite wider than it
> had ever run, or by an audit of what the merges actually did. None of them has a milestone,
> because none of them belongs to one.

**You are allocated no bundle block.** You add no endpoints. If that turns out to be false — and it
should not — reserve from the registry before writing the route, not after.

## What binds these nine together

**Every one of them is a green that means nothing.** Not a failing test, not a missing feature: a
guard that ran, passed, and measured an empty corpus; a gate whose list was short; a permission
that exists and that nothing can grant; a sort that is right most of the time.

That is why they ship together. A reviewer reading them one at a time sees nine unrelated chores.
Read as a set, they are one finding — **this project's instruments report success in a way that is
indistinguishable from the success you wanted** — and the merge request should say so.

| #   | issue    | what is wrong                                                                                                                                            | effort |
| --- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1   | **#688** | 53 parent-scoped models sit outside BOTH organisation guards, and the brief names one as covering them                                                   | M      |
| 2   | **#692** | 🔒 the admin claim **query** is unbounded by organisation — the endpoint behind it is unreachable, so this is a defect waiting for #691, not a live leak | M      |
| 2b  | **#704** | 🔴 `priority::critical` — the admin hold desk reads **and mutates** every organisation's reservations, and unlike #692 it is reachable today             | M      |
| 3   | **#691** | 14 shipped admin endpoints answer 403 to every actor; 22 of 307 permissions are ungrantable                                                              | M      |
| 4   | **#693** | a model can be mapped into the personal-data export bundle, render nothing, and every guard passes                                                       | M      |
| 5   | **#697** | a sort that decides deletion is not total — two live sites in `password-policy.ts`                                                                       | S      |
| 6   | **#694** | two `where` fragments merged by spread on the admin user list: a silent key collision                                                                    | S      |
| 7   | **#700** | 💸 a workflow authored through the admin API can mark an order `REFUNDED` with no money moving                                                           | M      |
| 8   | **#698** | 🧰 the local gate and CI are two hand-maintained lists of the same ten commands, and they drifted                                                        | M      |
| 9   | **#699** | 🧰 GitLab executes a prefix of a `Closes` list and drops the tail, silently                                                                              | S      |

Every issue carries numbered acceptance criteria and its own Definition of Done. **Do not re-derive
them.** Each also carries a `📌 Re-grounded on main @ 5e29d26f` section appended on 2026-09-04 — the
counts and line numbers in the original bodies had moved, and in three cases the re-grounding found
something the original missed. Read that section before the body it corrects.

## 🔴 The order is not a preference. Two constraints, both load-bearing.

### #692 before #691 — or both in the same commit

**A repair to #691 alone converts a dead surface into a live cross-organisation read.** #691 opens
the gate on `claims.*`; #692 is the unnarrowed read behind that gate. Today the leak is unreachable,
and _that is the only thing keeping it off `priority::critical`_.

> ⚠️ #691 was hand-closed in error on 2026-09-04 and has been reopened. For part of a day the
> tracker said the gate was fixed and the leak was open — the dangerous state, described as if
> already reached. If you find it closed again, that is the error, not the fix.

### #688 before #692 — because the guard should be what finds the leak

Build #688's guard first and **let it redden on `Claim`**. That is a stronger proof than any
sabotage: the guard names a real, independently-filed defect on its first run, and then #692's
commit turns it green. If you fix #692 first, #688's guard has nothing to prove and you are back to
sabotage-only verification — which is fine, but it is the weaker evidence and you paid for the
stronger one by accident.

### #698 last

It changes the gate every command in this lane runs. Land it when there is nothing left to re-run.

### #704 goes beside #692, and it is in this lane for a reason that is not its severity

**Found by T7A.1's guard on its first honest run, and independently verified by the coordinator.**
`listHoldsForAdmin` builds its `where` from the list contract and a status filter and nothing else;
`loadActiveHold` is a bare `findUnique({ where: { id } })` and is the door for all three writes. The
`select` projects `cart.user.email` and `order.email`.

🔴 **Unlike #692, there is no dead gate in front of it.** `reservations.routes.ts:33-34` gates on
`order_desk.list` / `order_desk.edit`; `legacy-aliases.ts:76` expands `order_desk:manage` to
`order_desk` with `MANAGE`; `system-roles.ts:110` gives a seeded role `order_desk:manage` outright.
So an operator of organisation A can list every tenant's holds **with customer emails**, and extend,
release or convert them — moving stock and orders that are not theirs. That is why it is
`priority::critical` and #692 is not.

**It is here because of where you already are, not because it is urgent.** You are building
`claimOrgWhere` on the `attemptOrgWhere` precedent for T7A.2. `holdOrgWhere` is the same helper, the
same four-surface sweep, the same two-organisation fixture, the same 404-not-403 rule — and your
guard already flags the exact blocks. A separate lane would re-derive all of that from zero to write
the same twenty lines.

So: **commit it immediately after T7A.2**, while the template is in front of you. Same acceptance
shape as #692 — the list, the count, the detail read, and **every** write; the narrowing written
**once** as a named helper; and the fixture asserting its own corpus before its verdict.

Beyond those three, order as you like. #693, #694, #697 and #700 are independent of everything.

## What has already been verified for you, against `main` @ `5e29d26f`

Do not re-measure these; do re-measure anything not on this list.

- `legacy-aliases.ts` has **zero** occurrences of `claims`, `membership_plan` or `subscription`;
  `catalog.ts:207/217/220` declares all three. **#691 is live.**
- `scoped-tables.ts` holds **53** `scoped("<parent>")` entries (the issues say 51) and 21 plain
  `scoped()`. `Claim: scoped("Order")` is at `:524`.
- `export-bundle.test.ts` has **16** `it()` blocks and no `.each`. The "31 cases" in #693 is wrong
  and was propagated by the coordinator without recounting; the argument is unaffected and the two
  weak assertions are now at `:412` and `:471`.
- `user.repository.ts:146` still merges by spread; the two fragments are still disjoint by
  coincidence.
- `password-policy.ts` has **two** untied sites — `:145` (the reuse check) and `:177` (the prune).
  The issue names only the second. **`:145` is the one that mis-answers the question on the spot.**
- `.gitlab-ci.yml` runs **ten** gate commands, not the nine in #698: `gen:index:check` at `:221`
  arrived with M53 MR 2 after the issue was filed, and `spec:diff` is at `:253`, not `:252`.
- #700's four claims all hold: `order-invoice.service.ts:187` guards on `paidAt`;
  `effects.ts:156` is `effect.mark_refunded`; `effects.ts:121` is `pre.refund_payment`; the seed at
  `prisma/seed/order-workflow.ts:191/291/318` gets all three right. **The exposure is entirely in
  workflows authored through the admin API.**

## Explicitly NOT in scope

- **#696** — the `pruneVersions` data loss. **Already fixed in `!123` (M53), awaiting merge.** Do not
  pick it up. #697 is its sibling and is _not_ covered by that merge request.
- **#689** (SavedView's scope contradicts its foreign key) and **#690** (no role can read the
  customer list without also being able to import into it). Both `status::backlog`, both design
  changes with a migration or a capability split behind them, neither a round-6 finding. They are
  named here because **#690 is adjacent to #691**: both live in the capability→permission alias
  layer. Do not design #691's fix in a way that forecloses splitting `users:manage` into a read and
  a write grant later. Say in the merge request that you checked.

## Things that will bite

- **A derived corpus, never a hand-written list.** Four of these nine (#688, #693, #694, #697) ask
  for a guard whose corpus is computed. A guard over a list somebody maintains is the defect it was
  built to prevent, one level up. If a corpus cannot be derived, say so and explain what it costs.
- **A guard is not proven by passing.** Every one of these ships with an audit table in the merge
  request — one row per model, per call site, per mapped section — and every row has a disposition.
  A finding with no disposition is not a finding.
- **Restore sabotage with `git checkout --`, never from a copy in `/tmp`.** A `/tmp` restore silently
  reverts commits made since. It cost M41 a CI cycle on 2026-08-31.
- **#697 AC 2 must be end-to-end.** It exercises `:145`, and a test that asserts the retained _row
  count_ passes on the broken code — the count is right in the failing case, which is exactly why
  #696's count assertion passed while the order was wrong.

  **The absence of an artefact is the severity here.** The prune at `:177` at least leaves a
  shortened history behind, and a wrong window can be counted after the fact. The check at `:145`
  deletes nothing, writes nothing and returns the wrong answer once — **nothing about the system
  differs afterwards**, so there is no state any later query could read to discover it happened. An
  end-to-end assertion is not a nicety on this one; it is the only instrument that can see it.

- **#692 AC 5 is what makes the rest mean anything.** Assert the fixture's own corpus — that both
  organisations' claims exist and would both come back unnarrowed — before the verdict. A leak test
  whose fixture quietly built one organisation is green forever.
- **#693's fixture must be derived from `SECTION_OF` too.** A model added to the map with no fixture
  has to fail as _"nothing furnishes this model"_, not pass on an empty section.
- **#700's error-message fix covers four kinds, not two.** `workflow-admin.service.ts:278-281`
  validates `guard`, `pre`, `effect` and `post` — twelve wrong-list pairs, not one.

## Two decisions the owner has taken — do not re-open them

### D7A.1 — #700 is a **refusal**, not a warning

A `PUT /admin/order-workflow/transitions` (or `/states`) that leaves a state's meaning unbacked is
answered **422**, with a message naming the state, the flag or category that made the demand, and
the effect key that would satisfy it.

The reasoning, and it is why the alternative was declined: **a warning nobody is obliged to read
leaves exactly today's behaviour in place** — the issue says so in its own words. The seeded default
workflow passes this gate unchanged (`effect.mark_paid` on the settle transition,
`preEffectKeys: ["pre.refund_payment"]` on both refund routes), so the only workflows the refusal
blocks are ones that cannot do what they claim.

Scope it to the two demands the issue proves, not to a general theory of workflow semantics:

| a state declaring      | needs, on at least one inbound transition |
| ---------------------- | ----------------------------------------- |
| `paid: true`           | `effect.mark_paid`                        |
| `category: "REFUNDED"` | `pre.refund_payment`                      |

If the work turns up a third pair as clearly load-bearing, add it and say why. Do not invent a rule
engine.

### D7A.2 — #691's grants follow the intent `catalog.ts` already recorded

The catalogue's own comments state the design; only the alias mapping was never written. Take them
at their word rather than re-deciding.

| resource           | grant                                                           | the comment that decides it                                                                                                                                                                            |
| ------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `claims`           | a new **`claims:manage`**, with `orders` as `readOnlyResources` | _"receiving a return, inspecting it and deciding per item is a different job from fulfilling an order, and collapsing them would mean anyone who may dispatch a parcel can also decide to refund one"_ |
| `membership_plans` | **`settings:manage`**                                           | _"defining what is sold is shop configuration"_ — beside `currencies`, `tax`, `customer_groups`, where it belongs                                                                                      |
| `subscriptions`    | a new **`subscriptions:manage`**                                | _"`process` is the grant and the revoke — the two acts that change what a customer can reach without any money changing hands"_                                                                        |

Two things the lane still decides, and must record:

1. **`claims.config`** is called out in the catalogue as _"shop configuration, not queue work"_ — the
   same split `order_workflow` already has, where the desk holds it read-only and `settings:manage`
   holds the edit. The alias layer expresses that with `readOnlyResources`, and it may not express
   _this_ shape without a change. Say what you did.
2. **`subscriptions` is declared but not routed** — 6 latent permissions. Registering the grant now
   is the honest option and it changes nothing on day one, since nothing routes to it. If you
   instead take #691 AC 3's written exemption, the reason goes in the exemption, not in a comment.

🔒 **`claims:manage` and `subscriptions:manage` land UNASSIGNED**, on the M49/#560 precedent: a
supervisory power is granted deliberately, per instance. The migration registers the capability; it
does not hand it to anybody. `SUPER_ADMIN_CAPABILITIES` is derived as "everything except" and will
pick them up silently — check what that does before you assume it is what you want.

## Registry obligations

You add no models, so the six fail-closed registries are untouched — **unless** #691's answer
introduces a new capability, in which case:

- `CAPABILITIES` in `src/services/authz/capabilities.ts`, and the derived `SUPER_ADMIN` /
  `DEVELOPER` sets, which are computed as exclusions and therefore change silently.
- A **JOIN-guarded** capability migration in `#552`'s shape — the pattern that does not insert blind
  and does not fail on a truncated roles table. #691 AC 5 requires it.
- 🔒 **Registering a capability is an API change, and the grant decides how bad.** A capability that
  lands unassigned changes nothing on day one; one folded into an existing grant changes what every
  holder of that grant can reach, on the migration. Say which you did, in the merge request.

## The gate — ten commands

```
typecheck · lint · build · format:check
gen:inventory:check · gen:bundles:check · gen:collection:check · gen:index:check
spec:diff -- --base $(git merge-base HEAD origin/main)
npm test
```

`format:check` is local-only; `spec:diff` is conditional on `CI_MERGE_REQUEST_DIFF_BASE_SHA` in CI.
Both are in the list because **the list is the thing #698 exists to make singular** — and until #698
lands, this lane runs all ten by hand, every time, and quotes the exit codes.

## Commit and merge-request shape

One commit per issue, in the order above, each with its own `Closes` line in the **body of that
commit** — not gathered at the end. Nine commits, one merge request.

**Merge-time obligations, and this lane is the one that wrote them:**

1. **Ten** `Closes` references is past every prefix length ever observed executing. Measured across
   round 6: 4 of 6 (`!118`), 4 of 8 (`!121`), 6 of 9 (`!119`), and **4 of 5** (`!123`) — which is the
   shortest list yet seen truncated, so the untruncated range is now bounded above by four rather
   than merely unobserved above it. **Expect the tail to be dropped.** That is not a reason to split
   the merge request — declare the truthful set.
2. Run #699's own post-merge check on this merge request and paste the output. If the check you
   built cannot see the tail-drop on the merge that ships it, it does not work.
3. The pre-merge `closes_issues` diff still runs. It catches a different failure — references
   dropped at _parse_ time — and it passed cleanly on `!121` minutes before that merge closed four
   of eight.

## Start

`/do-milestone R7-A` — breakdown first, into `docs/milestones/R7-A-round6-correctness-debt-tasks.md`,
task ids `T7A.n`. Present the breakdown and wait for approval before writing any code.
