# T30.71 — What an instance asks its people (#640)

The seven profile-field endpoints, taken from the inventory rather than from the surface.

Branched from `50de833b`. This branch does not touch `docs/endpoints/INVENTORY.md`.

Closes #640.

## No defect, and one near-miss I want on the record

The near-miss first, because it is the useful part.

Every AC 5 refusal in this file came back **201 instead of 403** on the first run — a user
administrator creating, editing, retiring and deleting profile field definitions. That reads exactly
like a defect against the acceptance criterion, and it is the sharpest-looking thing I found all day.

It was my fixture. `asAdmin(app, ["users:manage"])` resolves a capability list to the
**least-privileged system role that grants it**, and that role holds whatever else it holds — here it
also carries `settings:manage`. The kit documents this. `asAdminWithCapability` mints a role holding
exactly what is named, and with it all four refusals are 403.

**"Also carries `settings:manage`" understates it, and the understatement is the dangerous part.**
Measured since (#1014): `roleGranting` returns the first entry of `ROLES_BY_PRIVILEGE` holding
everything asked for, and that list has a cliff —
`[ editor(6), fulfillment(4), support(4), super_admin(37), developer(39) ]`. Anything the narrow three
do not carry resolves straight past them. `asAdmin(app, ["users:manage"])` is **`super_admin`, holding
37 capabilities**, 36 of them unrequested. Of the 39 capabilities some system role holds, 25 resolve to
`super_admin` or `developer`. So this is not a quirk of one capability: over-resolution is the common
case and the narrow resolution is the accident.

So: **an over-privileged fixture and a missing permission produce the same status code**, and the
difference is invisible in the test output. The check that separates them is asking what the actor
actually holds before believing what the endpoint answered.

## 🔴 The first non-degenerate actor matrix in this lane

| permission                                   | capabilities that grant it        |
| -------------------------------------------- | --------------------------------- |
| `profile_fields.list`, `.view`               | `users:manage`, `settings:manage` |
| `profile_fields.create`, `.edit`, `.destroy` | `settings:manage` **only**        |

`/admin/roles`, `/admin/organizations` and the membership surface each collapse every permission into
one capability, so no actor distinguishes them (#956) and no 403 there is attributable. This surface
is different: `users:manage` names `profile_fields` under `readOnlyResources`, one of the handful of
deliberate narrowings in `legacy-aliases.ts`, with its reason written beside it.

**So AC 5 is the one acceptance criterion on this lane's whole surface that a real actor can
witness**, and sabotage A proves the scenarios witness it: widening `users:manage` to full write on the
resource reddened exactly the four AC 5 scenarios and nothing else.

## What was already here

`profile-fields.test.ts` (462 lines), `profile-field-metadata.test.ts` and `capability-flags.test.ts`
meet AC 1 to AC 5 between them: the type allow-list, the unique flag as a real partial index with the
database refusing the second answer, the flag refused when answers already collide, the key that could
not name an index, the delete refused while answered, the read/write split, and a database constraint
behind every field flagged unique.

Nothing is repeated. What was missing is the endpoint **shape** — no describe title is `METHOD /path`,
so `conventions.test.ts` mapped none of the seven `INVENTORY.md` rows — the contract classes, and two
scenarios nothing covered.

## 🔴 AC 4's first clause was untested, and it is guarded twice

**`key` cannot be changed after creation.** No test asserted it. The key is the address of every
answer already given: it names a JSON path inside each person's metadata bag **and** a partial unique
index, so renaming it would orphan every value silently — an orphan in a shared JSONB bag is
invisible, and the only way anybody learns one exists is a later definition claiming the same key and
inheriting somebody else's answer.

Which layer stops it turned out to be both, measured rather than assumed:

| sabotage                                          | result                                       |
| ------------------------------------------------- | -------------------------------------------- |
| the service writes `key` when given it            | **green** — the schema never lets it through |
| the body schema stops refusing unknown properties | **green** — the service never writes it      |
| **both at once**                                  | **the scenario reddens**                     |

Defence in depth rather than one guard with a comment beside it. Worth recording because a single
sabotage here looks like a test that cannot fail, and it is not.

The other new one is the reader's half of AC 4: `GET /me/profile-fields` stops offering a deactivated
field while the answer already given survives on the row. The existing suite proves the answers
survive; nothing proved the person stops being asked.

## Scenarios

`docs/endpoints/scenarios/admin-profile-fields/` — seven documents, one per endpoint.
`test/endpoint/admin/profile-field-endpoints.test.ts` — **28 scenarios, all passing, none skipped.**

| endpoint                                     | scenarios                                                                                                         |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `GET /me/profile-fields`                     | 🔴 deactivation leaves the question set, the answer survives                                                      |
| `GET /admin/profile-fields/`                 | list + both directions of `includeInactive` · validation · 🔴 read allowed to `users:manage` · forbidden · unauth |
| `POST /admin/profile-fields/`                | happy + round-trip · conflict · validation on an unindexable key · 🔴 AC 5 · unauth                               |
| `GET /admin/profile-fields/{id}`             | happy · notfound · unauth                                                                                         |
| `PATCH /admin/profile-fields/{id}`           | happy + round-trip · 🔴 key immutability · notfound · 🔴 AC 5 · unauth                                            |
| `POST /admin/profile-fields/{id}/deactivate` | happy + round-trip + reversible · notfound · 🔴 AC 5 · unauth                                                     |
| `DELETE /admin/profile-fields/{id}`          | happy · 🔴 refused with the count · notfound · 🔴 AC 5 · unauth                                                   |

Every write scenario asserts the row, not only the status.

## Sabotage

Each anchor asserted unique, each **typechecked** before the run, each restored with
`git checkout -- <path>`.

| #   | sabotage                                                 | predicted               | measured                                  |
| --- | -------------------------------------------------------- | ----------------------- | ----------------------------------------- |
| A   | `users:manage` widened to full write on `profile_fields` | the four AC 5 scenarios | as predicted, exactly those four          |
| B   | the service writes `key` when given it                   | `PATCH` S2              | **green** — the schema is a second guard  |
| C   | the body schema stops refusing unknown properties        | `PATCH` S2              | **green** — the service is a second guard |
| D   | B and C together                                         | `PATCH` S2              | as predicted, alone                       |
| E   | the delete's holder threshold raised beyond reach        | `DELETE` S2             | as predicted, alone                       |

E was written twice. The first version used `if (false)`, which reddened the right scenario **and
broke the types** — TypeScript lost a null narrowing further down the function. Vitest does not
typecheck, so the red arrived anyway and looked clean. Raising the threshold instead leaves control
flow untouched, typechecks, and gives the same red for a reason that is actually about the guard.

## Checks

Measured on this branch rebased onto `50de833b`, not on the base it was written against.

- `npm run typecheck` — exit 0 (all four tsconfigs, including the strict test one).
- `npx vitest run test/endpoint/admin/profile-field-endpoints.test.ts` — **1 file, 28 passed, 0 skipped**.
- `npx vitest run test/endpoint/admin` — **106 files, 2814 passed, 111 skipped**, 0 failed. The skips
  are other bundles' scenarios pinned to open issues; this file contributes none of them.
- `npx vitest run test/endpoint/_meta/` — **21 files, 146 passed**.
- `npx eslint` and `npx prettier --check` — clean on everything this branch touches.
- `npm run gen:inventory` — see below. The seven rows come out complete, scenario counts
  1 + 5 + 5 + 3 + 5 + 5 + 4 = 28, every row `☑ scen · ☑ tests · ☑ green` with the test path set.
  The generated artefacts are **not** committed.

`perf: pending` on all seven.

## 🔴 `gen:inventory` does not run on `main`, and it is a gate step

Filed as #1005. Not this bundle's doing and not repaired on this branch — the three files belong to
the order-desk bundle, which may still have a branch open over them. Recorded here because verifying
my own seven rows is what found it.

`npm run gen:inventory` exits **1** on `50de833b`:

```
docs/endpoints/scenarios/admin-orders/DELETE_admin_orders_drafts_id_lines_lineId.md:
front-matter is not valid YAML — Missing , or : between flow sequence items at line 5, column 39
dependsOn: [POST /admin/orders/drafts/{id}/lines]
                                      ^
```

An unquoted YAML flow sequence whose item contains `{`: inside `[...]`, `{` opens a flow mapping, so
`[POST /admin/orders/drafts/{id}/lines]` is not a one-item list, it is a parse error. Every other
`dependsOn` in the tree happens to name a path with no parameter, which is why this is the first time
it has mattered. Quoting the item parses.

Two things make it worse than one bad line:

1. **Three docs carry it, and the error names one.** The generator throws on the first and exits, so
   fixing what the message names and re-running produces a _different_ file's error. Found by parsing
   every scenario doc's front-matter rather than by re-running the generator:
   `DELETE_..._lines_lineId.md`, `POST_..._finalise.md`, `PUT_..._shipping.md`, all in `admin-orders`.
2. **It takes out three gate steps, not one.** `gen:inventory:check` → `gen:bundles:check` →
   `gen:collection:check` are `chained: true` in `scripts/gate/definition.ts`, joined by `&&` because a
   downstream generator reads what an upstream one wrote and would otherwise _succeed on stale input_.
   The runner stops at the first failure in the group, so the whole `generators` group is red.

**Retracted.** This report originally claimed, as a measurement, that the generator still writes
`INVENTORY.md` before it dies and that the rows it writes are structurally complete but
scenario-blank. That is wrong: a failing `gen:inventory` writes nothing — same hash, same mtime and no
diff on all three artefacts, confirmed against the same front-matter failure.

What I actually saw was the committed baseline, which legitimately shows blank scenario data for
endpoints whose documents are not yet committed. I read the file after the failure and never before
it, so the observation could not tell "the crash wrote this" from "this was already here". The
generator loads and validates every document before writing any output: it fails closed, which is the
opposite of what I claimed. Full retraction on #1005.

The two supporting facts either side of this are unaffected and were independently confirmed: three
documents carry the defect while the error names one, and the failure takes out the whole chained
`generators` group rather than a single step.
