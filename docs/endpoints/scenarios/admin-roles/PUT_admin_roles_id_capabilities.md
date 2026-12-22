---
id: PUT /admin/roles/{id}/capabilities
auth: admin
feature: "—"
permission: roles.permit
test: test/endpoint/roles/role-endpoints.test.ts
dependsOn:
  - POST /admin/roles
settings: []
i18n: per-locale
notes: "A wholesale replace, so it has to be checked on both edges in one sequence — the added grant and the dropped one."
---

# PUT /admin/roles/{id}/capabilities — scenarios

- **Auth:** admin, `roles.permit` · **Test:** `test/endpoint/roles/role-endpoints.test.ts`

> A system role's grants converge on the next reference-data sync, so a change of them is a 409 `role.system_role_edit_would_be_undone` (F-303), and a value the role already has is no edit. Proved in `test/endpoint/roles/system-role-converging-edits.test.ts`.

## Scenarios

| #   | class                          | actor          | expectation                                                                            |
| --- | ------------------------------ | -------------- | -------------------------------------------------------------------------------------- |
| S1  | happy · round-trip · ownership | `users:manage` | 200; and the change reaches the holder on their **next request**, on both edges (AC 1) |
| S2  | notfound                       | `users:manage` | 404 on an id that is not a role                                                        |
| S3  | validation                     | `users:manage` | 400 on a capability the enum does not declare, **and the grants are unchanged**        |
| S4  | forbidden                      | bare admin     | 403, **and the grants are unchanged**                                                  |
| S5  | unauth                         | guest          | 401, **and the grants are unchanged**                                                  |

## 🔴 S1 is the load-bearing one, and it needs three states rather than two

The existing suite already proves a grant reaching its holder and a revocation refusing them, and
proves them properly — its revocation scenario asserts the allowed state _before_ revoking, so it is
not a before/after pair that would read the same if the cache never changed at all.

What S1 adds is the third state. This endpoint **replaces** the grant set, so one call both adds and
removes, and a cache that appends rather than replaces is green on the added edge and wrong on the
dropped one. The scenario therefore checks both edges in one sequence: with `orders:manage` the
holder's order request is 200 and their media request 403; after a replace with `media:manage` the
answers swap. A single-edge assertion would have passed against an append.

Sabotage 1 removed the `invalidateRole` call and sabotage 3 made the replace append instead of
replacing. Both reddened S1, and nothing else.

## Two people with it open (#95)

The read answers a `version`; a change may send it back. When somebody saved since, the change is
refused with 409 `common.changed_since_read` and their save stands; the form reloads. Without
`version` the last save wins, as before. Two saves of one version at the same moment are one save
and one 409: the write is a claim on the id and the version, so the row lock lets one through.
Test: `test/integration/stale-saves.test.ts`.

The grants are rows of their own, so a change of them moves the role's version by hand, after the
lock every writer of grants takes first. A `PATCH` based on the old grants is refused too.

## Referenced, not repeated

`role-guards.test.ts` covers `assertMayGrant` on this route — a capability the actor does not hold is
refused here as well as at creation — and the lock-out floor, which refuses any replace that would
leave the instance with nobody holding `instance:manage`. `roles.permit` is not separable from the
other five, which on this route is the sharpest instance of #956: the right to grant rights is
conferred by the same single capability as the right to list roles.

## A capability no role holds by default (F-232)

A capability of `UNASSIGNED_BY_DEFAULT` (`history:search`, `supervision:read` and the narrow tier) is
held by no seeded role, so the rule "grant only what you hold" made it ungrantable. The install
tier, which holds `instance:manage`, may now grant one without holding it; a super-admin still may
not. Its holders pass it on like any other capability.

## A project module's capability (F-233)

The body's vocabulary is the capabilities this instance composes, read when the route is registered,
not the core's list alone. A capability a project module declares is accepted, bare or scoped, and
the service's own checks (known here, held by the actor) apply to it as to any other. A capability
nobody declares is still refused by the schema.
