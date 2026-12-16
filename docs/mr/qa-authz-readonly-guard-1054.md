# A read-only grant stays read-only

Closes #1054

Four assertions in `test/unit/authz-vocabulary.test.ts` covering every alias in
`LEGACY_ALIASES`, replacing a hand-picked example with the registry construction the file
already uses for `configResources`.

## The gap

`LEGACY_ALIASES` records a capability's reach in three lists — `resources`,
`readOnlyResources`, `configResources` — and **which list a resource sits in is the security
decision**. The test that looks like it guards this unions all three:

```ts
const own = new Set([
  ...alias.resources,
  ...(alias.readOnlyResources ?? []),
  ...(alias.configResources ?? []),
]);
```

A resource moved _between_ the lists stays in the union, so the assertion cannot see the
move. It answers _which resources_ an alias touches; the security question is _with what
rights_.

## Two corrections to #1054 as filed

Both found by auditing the claim before writing to it, and neither changes the conclusion.

**The pattern was not "never applied to `readOnlyResources`".** One screen below the union
test, `a read-only resource really is read-only` asserts exactly this shape — for
`orders:manage → order_workflow`, hand-written, one pair. The gap is that it is an example
rather than a loop, which is a smaller claim than the issue makes and still worth closing.

**The issue names the wrong aliases.** It lists five and three of them carry no read-only
grant at all. Measured against the file:

| #1054 says                                 | actually                                                |
| ------------------------------------------ | ------------------------------------------------------- |
| `order_desk:manage` → orders, inventory    | ✅ correct                                              |
| `claims:manage` → orders                   | ✅ correct                                              |
| `media:manage` → order_workflow, inventory | ❌ declares no `readOnlyResources`                      |
| `subscriptions:manage` → inventory         | ❌ one-line entry, no `readOnlyResources`               |
| `stocktake_review:manage` → profile_fields | ❌ `{ resources: ["stocktake"], actions: ["process"] }` |
| —                                          | ➕ `orders:manage` → order_workflow, inventory          |
| —                                          | ➕ `stocktake:manage` → inventory                       |
| —                                          | ➕ `users:manage` → profile_fields                      |

**The count of five is right and three of the five members are wrong**, which is the whole
argument for pinning members rather than a number — so this guard pins the seven
(alias, resource) pairs by name, and says in its own comment why.

## What the guard asserts

| assertion                                                    | what it stops                                                           |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| declares exactly the read-only grants named here             | a new read-only grant added with nobody stating the separation it makes |
| no write action on a read-only resource, for every alias     | the escalation itself                                                   |
| at least one read on each, so a typo cannot satisfy the rule | a misspelled key granting nothing and passing for having no writes      |
| never names one resource both writable and read-only         | the exact edit #1054 reproduces                                         |

The third is the non-vacuity clause and it is not decorative: without it the second is
satisfied by an empty set, so a typo would _strengthen_ the apparent result.

## Sabotage — proved on an alias the existing partial cover does not reach

T30.89 shipped a partial cover for `order_desk:manage → orders`. It landed on `main` between
my branch point and this measurement, so both sabotages were run against it.

| sabotage                                                                       | this guard   | T30.89's cover (`order-edit-admin.test.ts`) |
| ------------------------------------------------------------------------------ | ------------ | ------------------------------------------- |
| **A** — `users:manage` gains write on `profile_fields`                         | **2 failed** | 13 passed — blind                           |
| **B** — `order_desk:manage` gains write on `orders` (#1054's own reproduction) | **2 failed** | **1 failed** — catches it                   |

Sabotage A is the one that matters: it is the general case, and the only thing in the
repository that notices is this guard. B confirms the partial cover works _and_ is partial —
one alias of five.

Blast radius of sabotage A, everything else green:

```
test/unit (excluding this guard)   Test Files  168 passed (168)
                                   Tests  1885 passed (1885)        exit:0
test/endpoint/_meta/               Test Files  21 passed (21)
                                   Tests  146 passed (146)          exit:0
```

Under sabotage A, `users:manage` expands to include `profile_fields.create`,
`profile_fields.edit` and `profile_fields.destroy` — a user administrator rewriting the
instance's profile-field configuration, which the alias's own comment assigns to
`settings:manage`.

Each sabotage was applied at an anchor asserted unique first and restored with
`git checkout -- src/services/authz/legacy-aliases.ts`; the long run carried an `EXIT INT TERM`
trap so a kill could not leave the tree sabotaged, and the restore was verified by
`git status --short src/` reporting zero rather than by assuming the trap ran.

## A related finding, filed separately as #1060

`inventory_cost:manage` declares `actions: MANAGE_NOT_CONFIG` — thirteen actions including
`create`, `edit` and `destroy` — and expands to four reads **only because the resource
catalogue declares no write actions on `inventory_cost`**. Its read-shaped-ness lives in
`catalog.ts`, a file away from the capability it constrains, so adding a write action to that
resource silently turns the capability into a write grant.

It is the mirror image of #1054: there, the declaration is right and unasserted; here, the
declaration overstates the reach and something else narrows it. This guard does not cover it —
`inventory_cost` is in `resources`, not in anyone's `readOnlyResources` — which is why it is a
separate issue rather than a case in this file. Measured across all 42 aliases, it is the only
one with that property.

## Verified

As printed:

```
typecheck                           exit:0
lint                                exit:0
prettier --check, this branch's files exit:0

test/unit         Test Files  169 passed (169)
                  Tests  1907 passed (1907)          exit:0

test/endpoint/_meta/  Test Files  21 passed (21)
                      Tests  146 passed (146)        exit:0
```

The unit numbers reconcile against the sabotage run rather than being taken on their own:
1885 passed with this file excluded, 22 in this file, 1885 + 22 = 1907; 168 files + 1 = 169.

`npm run gate` not run; the round splits it to the coordinator. Not benchmarked.

## Repository-wide `prettier --check` is still red, and growing

Not this branch — none of the failing files is touched here, so their content is `origin/main`'s
content and they fail there by construction.

It was **5 files** when measured during #644 (all T30.78's). It is **13** now: !252 added seven
`admin-labels` scenario documents and an MR report. So the formatting debt on `main` grows by
merge rather than sitting still, which is the argument for #1021 putting `prettier --check .`
in the lane routine — it is a property of a branch, true before merge, and cheap.
