# T30.68 — Permissions: the vocabulary, and who holds it (#637)

The five permission and user-role endpoints, taken from the inventory rather than from the surface.

Branched from `f4f45964`. **This branch does not touch `docs/endpoints/INVENTORY.md`** — see below.

Closes #637.

## No defect on these five endpoints, and the coverage is why

This is the strongest existing coverage the lane has met, and it meets AC 1 to AC 6 between four files:

- `permissions.test.ts` — the grouped matrix, the developer tier **flagged rather than omitted**
  (AC 2), a content type created a moment ago appearing with no restart (AC 1), the localised labels
  with `Content-Language`, the missing translation degrading to the baseline, and the catalogue's own
  closure.
- `permission-explain.test.ts` — AC 3 as a full matrix: four system roles against seven real routes,
  asserting `allowed === (statusCode !== 403)`, with `order_workflow.config` as the sharp pair because
  `orders:manage` grants reading the workflow graph and not rewiring it. It asserts
  `allowed > 0 && denied > 0`, so it cannot pass vacuously. Plus the five first-refusal cases and the
  closed actor shape (AC 4).
- `roles.test.ts` and `grant-expiry.test.ts` — AC 5 and AC 6.

Whoever wrote the explain matrix had already arrived at the non-vacuity rule this programme has been
writing down all week. Nothing above is repeated here.

What was missing is the endpoint **shape** — no describe title is `METHOD /path`, so
`conventions.test.ts` mapped none of the five `INVENTORY.md` rows — plus the contract classes around
it, and three scenarios that are new rather than restated.

## 🔴 A gate on this surface that no actor can trip

All five routes declare `roles.view` or `roles.permit`, and both expand from `users:manage` alone
(#956). So a 403 here says only that an admin holding nothing is refused.

It goes further on `GET /admin/permissions/explain`. Asking about somebody other than yourself is
documented as additionally requiring `users.view` — and `users.view` comes from `users:manage` too,
the same grant that carries `roles.view`. **No actor can hold one without the other, so that second
gate can never be the thing that refuses.**

The existing suite already knows this and says so in a comment, proving the self case through the path
that omits `userId` rather than through an actor that lacks the capability. That is the honest way to
write it. Recorded here because it is #956 wearing a different shape: not two permissions no test can
tell apart, but a guard no test can reach.

## What is new

**`GET /admin/permissions` S1 — the closure in the other direction.** The existing test proves the
catalogue only advertises permissions the catalogue accepts. This proves the **routes** only declare
permissions the catalogue advertises. A route naming a permission no capability expands to is a gate
nobody can pass, which is indistinguishable from one that works until somebody needs to pass it.

**`GET /admin/permissions/explain` S1 — the agreement property extended to `permit`.** The existing
matrix covers six list permissions and one config permission. It does not cover the right to grant
rights, which is this bundle's own write verb. Both sides asserted, because an agreement test that
only ever sees `false === false` has compared nothing.

**`PATCH /admin/users/{id}/roles/{roleId}` S1 — the only mechanical defence for #986's blind spot.**
`_meta/role-writes.test.ts` claims to enforce that every role write busts the capability cache, and
its header names the failure it exists for: _"a cache busted from six call sites is a cache that will
one day be busted from five"_. Its check is a substring search over the whole file, so removing one of
seven busts leaves it green and the whole 21-file fail-closed set green with it. Sabotage A removes
exactly that bust and reddens this scenario. The property survives here whatever is decided about the
registry.

## Registries on this surface were broken before they were trusted

| registry                     | what it claims                                       | sabotage                                          | result              |
| ---------------------------- | ---------------------------------------------------- | ------------------------------------------------- | ------------------- |
| `grant-expiry-reads.test.ts` | a read of a grant filters on the expiry or is listed | `role.repository.ts` loses `...liveGrantFilter()` | 🟢 **caught it**    |
| `role-writes.test.ts`        | every role write busts the cache                     | one of seven busts removed                        | 🔴 **green** — #986 |

Same directory, same models, two granularities. The first scans with `functionBlocks(source)` and
fails closed; the second reads the file and fails open. That contrast is on #986 as the argument that
the fix needs no new machinery.

## Scenarios

`docs/endpoints/scenarios/admin-permissions/` — five documents, one per endpoint.
`test/endpoint/roles/permission-endpoints.test.ts` — **20 scenarios, all passing, none skipped.**

| endpoint                                 | scenarios                                                                    |
| ---------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /admin/permissions`                 | the closure in the other direction · forbidden · unauth                      |
| `GET /admin/permissions/explain`         | 🔴 agreement on `permit`, both ways · validation · forbidden · unauth        |
| `GET /admin/users/{id}/roles`            | 🔴 the expired grant listed and flagged · notfound · forbidden · unauth      |
| `PUT /admin/users/{id}/roles`            | 🔴 round-trip on the resolved capability set · notfound · forbidden · unauth |
| `PATCH /admin/users/{id}/roles/{roleId}` | 🔴 both edges in one sequence · notfound · validation · forbidden · unauth   |

Every write scenario asserts the row, not only the status.

## Sabotage

Each anchor asserted unique, each **typechecked** before the run, each restored with
`git checkout -- <path>`.

| #   | sabotage                                                     | predicted            | measured            |
| --- | ------------------------------------------------------------ | -------------------- | ------------------- |
| A   | `setRoleAssignmentExpiry` stops busting the capability cache | `PATCH` S1           | as predicted, alone |
| B   | the administration surface filters expired grants out        | `GET` users-roles S1 | as predicted, alone |
| C   | the wholesale replace appends instead of replacing           | `PUT` S1             | as predicted, alone |

### 🔴 And one that proved nothing, recorded because the red looked convincing

A first attempt at B used `...liveGrantFilter()` — the helper the sibling reads use. Three scenarios
went red, which read as a broad and decisive result. `liveGrantFilter` is **not imported** in
`role-admin.service.ts`, so the sabotage was a `ReferenceError` and the three failures were the module
throwing, not the behaviour changing.

The rewrite used an inline date predicate needing no import, typechecked clean, and reddened **one**
scenario. So: **a sabotage must typecheck before its red means anything.** A red for the wrong reason
is as misleading as a green for the wrong reason, and it is more persuasive, because a broad failure
looks like a strong signal.

## This branch does not touch `INVENTORY.md`

`docs/endpoints/INVENTORY.md`, `endpoints.graph.yaml` and `.mmd` are generated —
`scripts/endpoint-inventory/lib.ts:25-33` names one writer per fact, and the scenario document owns
`dependsOn`, `settings`, `feature`, `i18n`, `notes`, the test path and the scenario count. The three
earlier bundles in this lane hand-edited those rows; they are correct in substance but they diverge
from what the generator produces, and this one does not touch the file.

One fix rides along: `admin-roles/GET_admin_roles.md`'s front-matter `notes` said _"see the collapse
below"_, a document-internal reference that reads as nothing in a table row. It now carries the
sentence naming #956, so the regenerated row says what the hand-edited one said.

## Twelve markdown files of mine fixed, because they were failing `prettier --check`

Ten scenario documents from T30.65 and T30.66 and two merge-request reports, all already merged, none
of them formatted. They are part of the format failure on `main`.

The cause is narrow and worth stating: I ran `npx prettier --write` on every **test file** I wrote and
never once on a **markdown** file. The lane fast check is typecheck plus the area plus `_meta/`, and
none of those three looks at markdown, so nothing between writing and merging ever did.

`eslint` is clean on all three of my test files, so the lint half of main's red is not mine.

## Checks

- `npm run typecheck` — exit 0.
- `npx vitest run test/endpoint/roles` — counts below.
- `npx vitest run test/endpoint/_meta/` — counts below.

🔴 `npm run gen:inventory -- --check` **fails on `main` itself** at `f4f45964`, with 89 inventory rows
and both graph artefacts stale, none of it from this branch. That is a gate step
(`scripts/gate/definition.ts:98`, group `generators`) and it is the coordinator's to regenerate.

`perf: pending` on all five.
