# T30.65 — Roles, grants & assignment (#634)

Six endpoints under `/admin/roles`, taken from the inventory rather than from the surface, because the
surface was already covered and the inventory was not.

Closes #634.

## What this bundle found

🔴 **#965 — `DELETE /admin/roles/{id}?reassignTo=` assigns a role and checks nothing about it.**
High. Filed, not fixed here.

`?reassignTo=<roleId>` moves every holder of the doomed role into the role named. That is an
assignment, and it is the only way this endpoint hands anybody a capability.
`deleteRoleForAdmin` runs `assertOutranks` against the role being **deleted** and never against the
role the holders land in — the target is read as `select: { id: true }`, so neither its level nor its
grants are ever loaded.

The same act through `PUT /admin/users/{id}/roles` is guarded in both directions, with a comment
naming the quiet one. `assertOutranks`'s own doc comment already claims this case: _"Applies to
editing a role, changing its grants, deleting it, and assigning it to somebody."_

Measured, with an actor at level 50 holding exactly `users:manage`:

| step                                                                                          | result        |
| --------------------------------------------------------------------------------------------- | ------------- |
| the actor grants itself `settings:manage` directly, via `PUT /admin/roles/{own}/capabilities` | **403**       |
| `DELETE /admin/roles/{level-10}?reassignTo={level-90}`                                        | **204**       |
| the actor's `GET /admin/settings/`, before → after                                            | **403 → 200** |

The first row and the last are the finding: the guard refuses the direct request, and the indirect one
succeeds for the same actor against the same capability seconds later. Note which guard the first row
is — the direct refusal is `assertMayGrant`, not `assertOutranks`. So the reassignment bypasses **both**
guards on the grant path, and the boundary here is absent rather than mis-ordered.

The specification is not missing either. `assertOutranks`'s own header already names this case:
_"Applies to editing a role, changing its grants, deleting it, and assigning it to somebody."_
`?reassignTo=` assigns a role to somebody. It is a stated rule with one unenforced caller. The actor may hold the doomed
role themselves, because `resolveActorAuthority` takes the **maximum** level over their roles.

The ceiling is whatever the highest non-developer role holds. Any operator with `users:manage` can
mint a disposable role with `POST /admin/roles` — the same grant opens it — and climb.

Not fixed in this branch: `role-admin.service.ts` is shared authorisation logic, and the lane contract
sends that to an issue. `DELETE` S7 and S8 are `skip`ped with comments linking #965 and are written
against the behaviour it asks for. Unskip them with the fix.

## What was already here, and why the bundle was still worth doing

`roles.test.ts`, `role-guards.test.ts` and `grant-expiry.test.ts` carry 941 lines and between them
meet all five acceptance criteria of #634. None of it is repeated; the scenario documents reference it.

What was missing was the **endpoint shape**. `conventions.test.ts` reads endpoints out of describe
titles of the form `METHOD /path — free text`, and not one title in those three files has it, so all
six `INVENTORY.md` rows mapped to no test. The behaviour was proved and the per-endpoint contract was
not written anywhere a reader could reach from the inventory. That gap is what let #965 sit in the one
class nobody had enumerated per endpoint.

## 🔴 The actor matrix was built before the assertions, and it is degenerate

Expanding all 42 capabilities through `expandAlias` and asking which yield each of the six permissions
these routes declare gives one answer six times:

| permission      | capabilities that grant it |
| --------------- | -------------------------- |
| `roles.list`    | `users:manage`             |
| `roles.view`    | `users:manage`             |
| `roles.create`  | `users:manage`             |
| `roles.edit`    | `users:manage`             |
| `roles.destroy` | `users:manage`             |
| `roles.permit`  | `users:manage`             |

Six rows, one answer. `permit` is the verb `actions.ts` singles out in its own header as the one whose
absence would hurt most — _"it is the right to GRANT rights"_ — and it is conferred by the same single
capability as the right to list roles.

So no actor on this instance can hold `roles.list` without `roles.permit` — the right to grant rights.
Every `forbidden` scenario here can say only that an admin holding nothing is refused; none can
attribute its 403 to the permission in its own title, and a route declaring the wrong one of the six
would be invisible to any actor-driven test. That is #956, measured on this surface.

Two consequences in the code:

- The 403 scenarios say what they prove and no more, and the file header carries the table.
- A final describe asserts the collapse directly, as a measurement of what is true today rather than a
  claim about what should be. If #956 is answered by narrowing `users:manage` — the way
  `stocktake:manage` is already narrowed to withhold `process`, with its reason in a comment above it
  — it goes red at exactly the routes that change hands.

What does separate actors here is not the capability gate at all. It is `assertMayGrant` and
`assertOutranks`, and those need an actor at a chosen level with a chosen grant set, which `asAdmin`
cannot express. `actorWithRole` is that fixture, and #965 is what it found.

## Scenarios

`docs/endpoints/scenarios/admin-roles/` — six documents, one per endpoint.
`test/endpoint/roles/role-endpoints.test.ts` — 30 scenarios: 28 passing, 2 skipped on #965.

| endpoint                             | scenarios                                                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `GET /admin/roles`                   | happy · validation (page size refused, not clamped) · forbidden · unauth                                   |
| `GET /admin/roles/{id}`              | happy · notfound · forbidden · unauth                                                                      |
| `POST /admin/roles`                  | happy + round-trip · validation · forbidden · unauth                                                       |
| `PATCH /admin/roles/{id}`            | happy + round-trip · notfound · forbidden · unauth                                                         |
| `DELETE /admin/roles/{id}`           | happy + round-trip · notfound + ownership · happy · notfound · forbidden · unauth · 🔴 two skipped on #965 |
| `PUT /admin/roles/{id}/capabilities` | happy + round-trip + ownership · notfound · validation · forbidden · unauth                                |
| —                                    | the collapse, asserted (#956)                                                                              |

Every write scenario asserts the row, not only the status. A 403 that had already written tells the
operator the opposite of what happened, and the status cannot tell the two apart.

## Sabotage

Each anchor asserted unique before patching, each restored with `git checkout -- <path>`.

| #   | sabotage                                             | predicted             | measured                               |
| --- | ---------------------------------------------------- | --------------------- | -------------------------------------- |
| 1   | `setRoleCapabilities` stops calling `invalidateRole` | `PUT` caps S1         | as predicted                           |
| 2   | the reassign target is no longer required to exist   | `DELETE` S2           | as predicted                           |
| 3   | the grant replace appends instead of replacing       | `PUT` caps S1         | as predicted                           |
| 4   | a created role arrives as `isSystem: true`           | `POST` S1             | `POST` S1 **and 4 others**             |
| 5   | `users:manage` narrowed to withhold `permit`         | the collapse scenario | the collapse scenario **and 4 others** |

Sabotage 4 and 5 are the informative ones. Both reddened more than predicted, and in both cases the
extra failures are the fixture depending on the property rather than only the assertion: a created
role that cannot be deleted breaks every scenario that disposes of one, and an actor who cannot grant
cannot set up the scenarios that need a grant. Neither is a false positive, and both say the property
is load-bearing further than one test.

#965 needs no sabotage. The defect is the measurement.

## Checks

- `npm run typecheck` — exit 0.
- `npx vitest run test/endpoint/roles` — counts below.
- `npx vitest run test/endpoint/_meta/` — counts below.

`perf: pending` on all six. The coordinator benchmarks per area after merge.
