# T7A.3 — sabotage, and the technique that finds what breaking code cannot

Three breaks against the committed T7A.3 tree, each predicted by name first,
each restored with `git checkout --` and verified by `sha256sum -c`.

Baseline: **33 passed** across `permission-reachability.test.ts` (8),
`permission-gate-reachability.test.ts` (7) and `authz-vocabulary.test.ts` (18).

---

## Sabotage I — un-grant `membership_plans`

Deleted `"membership_plans"` from `settings:manage`'s resources: #691's own
defect, restored on one of the three resources.

**Predicted: 5.** Two in the reachability guard, three in the gate test.
**Got: 5 failed.** And the message is the point — the DoD asked for the
permission **and the file it is declared in**, never a count:

```
these endpoints are gated on a permission NO capability expands to, so they answer 403 to
every actor including a super-admin. Grant them in `legacy-aliases.ts`:
  membership_plans.list     [src/routes/admin/membership-plans.routes.ts:47]
  membership_plans.view     [src/routes/admin/membership-plans.routes.ts:48]
  membership_plans.create   [src/routes/admin/membership-plans.routes.ts:49]
  membership_plans.edit     [src/routes/admin/membership-plans.routes.ts:53]
  membership_plans.destroy  [src/routes/admin/membership-plans.routes.ts:54]

declared in the catalogue and expanded to by no capability. Either grant it in
`legacy-aliases.ts`, or add it to KNOWN_UNREACHABLE with the reason:
  membership_plans.view      [src/services/authz/catalog.ts:217]
  … nine in all
```

The gate test failed differently and usefully: `granterOf` threw
_"no capability expands to `membership_plans.list` — that is #691 itself, and
this file cannot build an actor who may pass the gate"_. A test that cannot
construct its own subject says so rather than reporting a 403 as a pass.

---

## Sabotage J — a migration that grants nobody anything

Deleted the two `claims:manage` rows from the migration's `VALUES` list, leaving
a file that is present, valid, and does half of nothing.

**Predicted: 1** — AC 5 only. The rest of the suite reaches `claims:manage`
through `SUPER_ADMIN_CAPABILITIES`, which is derived in code, so nothing else
can see the difference. **Got: 1 failed | 6 passed.**

That isolation is the finding rather than a detail of it. **Every other test in
this branch would pass on a database that never runs the migration** — which is
every database already deployed, and the population #691 is actually about.

---

## Sabotage K — break the INSTRUMENT, not the code

Narrowed the route scan from `requirePermission\(\s*"…"` to
`requirePermission\("…"`. Counted rather than estimated: **214 calls under
`src/routes/`, 196 matched by the single-line form, 18 lost across 7 files.**

**Predicted: the corpus rule fails.** It did not. **8 passed.**

The first version of that rule asked whether every file _mentioning_
`requirePermission` yielded at least one permission. Files like
`organizations.routes.ts` hold both shapes, so its four unwrapped calls kept it
from looking silent while **seven of its eleven gates went unmeasured**. A
presence check cannot see a partial loss.

Rewritten to count per CALL — `requirePermission\(` occurrences against
permissions read — and K re-run:

```
the scan did not read a permission out of every `requirePermission` call — whatever it
skipped is a gate this file is not measuring:
  src/routes/admin/layout-templates.routes.ts:  4 calls, 2 read
  src/routes/admin/membership-plans.routes.ts:  5 calls, 3 read
  src/routes/admin/orders.routes.ts:           11 calls, 7 read
  src/routes/admin/organizations.routes.ts:    11 calls, 4 read
  src/routes/admin/payment-methods.routes.ts:   5 calls, 4 read
  src/routes/admin/refund-attempts.routes.ts:   2 calls, 1 read
  src/routes/admin/user-sessions.routes.ts:     4 calls, 3 read
```

### The technique, because this is the fourth time on this branch

Three misses in `organization-scope-parent-reads`'s predicate were found by
reading a pass and disbelieving it, and none of the three was reachable by
sabotage — **breaking correct code cannot make a predicate that wrongly passes
fail.** That is a real limit, and it made those three sound like they needed
luck.

They do not. K is the general form:

> Sabotage the guard's own **predicate**, not only the code it guards, and ask
> whether the corpus rule notices. A guard whose corpus rule survives a
> deliberately narrowed predicate is a guard measuring an unknown fraction of
> its subject.

Breaking correct code tests the verdict. Breaking the predicate tests the
_reach_, and reach is the half that fails silently.

---

## The three failing sets

|                                              |  I  |  J  |  K  |
| -------------------------------------------- | :-: | :-: | :-: |
| gated permission is grantable                | 🔴  | 🟢  | 🟢  |
| declared permission is reachable             | 🔴  | 🟢  | 🟢  |
| the scan read every `requirePermission` call | 🟢  | 🟢  | 🔴¹ |
| the table has a granter for every row        | 🔴  | 🟢  | 🟢  |
| an operator holding the grant passes         | 🔴  | 🟢  | 🟢  |
| an operator holding nothing is refused       | 🟢  | 🟢  | 🟢  |
| a super-admin reaches all fourteen           | 🔴  | 🟢  | 🟢  |
| AC 5 — the migration, executed               | 🟢  | 🔴  | 🟢  |

¹ after the rule was rewritten. On the first run K passed, and that is recorded
above rather than tidied away.

---

## Restore

```
git checkout -- src/services/authz/legacy-aliases.ts
git checkout -- prisma/migrations/20260904100000_r7a_claims_and_subscriptions_capabilities/migration.sql
git checkout -- test/unit/permission-reachability.test.ts
sha256sum -c …/t7a3-baseline.sha256   →  all OK
```
