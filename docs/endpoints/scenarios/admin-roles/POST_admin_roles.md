---
id: POST /admin/roles
auth: admin
feature: "—"
permission: roles.create
test: test/endpoint/roles/role-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "Creating a role at a level is the same escalation as promoting one, and is guarded as such."
---

# POST /admin/roles — scenarios

- **Auth:** admin, `roles.create` · **Test:** `test/endpoint/roles/role-endpoints.test.ts`

## Scenarios

| #   | class              | actor          | expectation                                                      |
| --- | ------------------ | -------------- | ---------------------------------------------------------------- |
| S1  | happy · round-trip | `users:manage` | 201; read back, and `isSystem` is **false**                      |
| S2  | validation         | `users:manage` | 400 on a key that is not lower-snake, **and nothing is written** |
| S3  | forbidden          | bare admin     | 403, **and nothing is written**                                  |
| S4  | unauth             | guest          | 401, **and nothing is written**                                  |

## Why S1 asserts `isSystem` rather than the fields it sent

A system role is one the code and the seeds address by key: it cannot be deleted and cannot be
re-keyed. A creation path that let a caller mint one would hand any operator a role nobody can
remove. Sabotage 4 made `createRoleForAdmin` write `isSystem: true` and S1 went red, along with four
other scenarios that had assumed a created role was disposable — which is the useful shape of that
result, because it shows the fixture depends on the property rather than only the assertion.

## Referenced, not repeated

`role-guards.test.ts` already proves the two escalation guards on this route: a role created carrying
a capability the actor does not hold is refused (`assertMayGrant`), and a role created at or above
the actor's own level is refused (`assertOutranks`, the same escalation wearing a different verb).
Both are guards on the actor's authority, not on the `roles.create` permission, and they are the only
things on this surface that two different actors answer differently — see the note in
`GET_admin_roles.md`.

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
