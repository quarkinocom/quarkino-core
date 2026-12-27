---
id: DELETE /admin/roles/{id}
auth: admin
feature: "—"
permission: roles.destroy
test: test/endpoint/roles/role-endpoints.test.ts
dependsOn:
  - POST /admin/roles
  - PUT /admin/users/{id}/roles
settings: []
i18n: per-locale
notes: "🔴 `?reassignTo=` grants a role and checks nothing about it — #965, and the two scenarios for it are skipped."
---

# DELETE /admin/roles/{id} — scenarios

- **Auth:** admin, `roles.destroy` · **Test:** `test/endpoint/roles/role-endpoints.test.ts`

## Scenarios

| #   | class                            | actor                    | expectation                                                                                                 |
| --- | -------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| S1  | happy · round-trip               | `users:manage`           | 204 on a role nobody holds; the row is gone                                                                 |
| S2  | notfound · ownership             | `users:manage`           | 404 on an invalid `reassignTo`, **and the holder keeps their role** (AC 2)                                  |
| S3  | happy                            | `users:manage`           | 204 — an invalid `reassignTo` is **ignored** when nobody holds the role                                     |
| S4  | notfound                         | `users:manage`           | 404 on an id that is not a role                                                                             |
| S5  | forbidden                        | bare admin               | 403, **and the role survives**                                                                              |
| S6  | unauth                           | guest                    | 401, **and the role survives**                                                                              |
| S7  | 🔴 forbidden · **skipped, #965** | level 50, `users:manage` | 403 — `reassignTo` may not name a role the actor does not outrank                                           |
| S8  | 🔴 forbidden · **skipped, #965** | level 50, `users:manage` | 403 — and the actor may not ride the reassignment up themselves                                             |
| S9  | 🔴 forbidden                     | `users:manage`           | 403 when `reassignTo` names a role carrying a capability the actor lacks, **and the role survives** (F-026) |
| S10 | happy · round-trip               | `users:manage`           | 204; moved grants keep their `expiresAt`, and a lapsed grant is not moved (F-033)                           |
| S11 | conflict                         | `users:manage`           | 409 counting open invitations; `reassignTo` moves them, judged as for a held role (#260, `roles.test.ts`)   |
| S12 | race                             | `users:manage`           | 409 when an invitation is sent while the deletion waits for its lock (#260, `roles.test.ts`)                |

## What the existing suite already proves, and what S2 adds

`roles.test.ts` proves the 409 with the holder count named, and proves that a **valid** `reassignTo`
moves the holders. S2 is the invalid target, which it does not reach.

S2 asserts the holder rather than the status, and that is the point of it. A delete that went through
here would strand somebody's access, which is exactly what "nobody's access disappears as a side
effect" forbids, and the status alone cannot tell a refusal from a refusal that already wrote.
S3 is its pair: the same invalid target against a role nobody holds, where the code never looks at it
and the delete rightly succeeds. Sabotage 2 removed the existence check on the target and reddened S2
alone, which is what says the two scenarios are measuring different things.

## S9 and S10 — what `reassignTo` now asks, and how it moves

`reassignTo` hands the target role to every holder, so the actor must hold every capability the
target carries; if not, 403 and nothing is deleted (S9, F-026). This closes the capability half of
the defect below. Whether the target's **rank** is also asked is still what S7 and S8 are for, so
they stay skipped until they are shown to pass.

The move is part of the same transaction as the deletion and the administrator-floor check, so they
stand or fall together and the floor is counted after both (F-033). A moved grant keeps its
`expiresAt`, so a week-long grant does not come out permanent. A grant that has already lapsed is not
moved, because it was not access anybody had (S10). Test:
`test/endpoint/roles/rank-and-reach.test.ts`.

## 🔴 S7 and S8 — the defect this bundle found

`?reassignTo=<roleId>` **assigns** a role to every holder of the one being deleted. It is the only way
this endpoint hands anybody a capability, and it is unguarded.

`deleteRoleForAdmin` runs `assertOutranks` against the role being **deleted** and never against the
role the holders land in; the target is read as `select: { id: true }`, so its level and its grants
are never loaded. The same act through `PUT /admin/users/{id}/roles` is guarded in both directions,
with a comment naming the quiet one, and `assertOutranks`'s own doc comment already claims the case:
_"Applies to editing a role, changing its grants, deleting it, and assigning it to somebody."_

Measured, with an actor at level 50 holding exactly `users:manage`:

| step                                                                                          | result        |
| --------------------------------------------------------------------------------------------- | ------------- |
| the actor grants itself `settings:manage` directly, via `PUT /admin/roles/{own}/capabilities` | **403**       |
| `DELETE /admin/roles/{level-10}?reassignTo={level-90}`                                        | **204**       |
| the actor's `GET /admin/settings/`, before → after                                            | **403 → 200** |

The first row and the last are the finding. The guard refuses the direct request and the indirect one
succeeds, for the same actor, against the same capability, seconds apart. The actor can hold the
doomed role themselves because `resolveActorAuthority` takes the **maximum** level over their roles,
so holding a level-10 role does not stop a level-50 operator outranking it.

Both scenarios are `skip`ped with a comment linking #965. The fix is shared authorisation logic, so it
does not ride in the T30.65 branch. Unskip them with it.
