---
id: PATCH /admin/organizations/{id}/members/{userId}
auth: admin
feature: "—"
permission: memberships.edit
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "🔴 `roleId` is checked for EXISTENCE only — an organisation admin gives THEMSELVES any role on the instance (#978)."
---

# PATCH /admin/organizations/{id}/members/{userId} — scenarios

- **Auth:** admin, `memberships.edit`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

## Scenarios

| #   | class                            | actor              | expectation                                                                    |
| --- | -------------------------------- | ------------------ | ------------------------------------------------------------------------------ |
| S1  | happy · round-trip               | platform admin     | 200; suspending refuses the member's **very next request**                     |
| S2  | notfound · ownership             | organisation admin | 404 — a member of another organisation through their own                       |
| S3  | unauth                           | guest              | 401, **and the membership is unchanged**                                       |
| S4  | 🔴 happy, **and the defect**     | organisation admin | 200 — they give **themselves** a role they do not hold (#978)                  |
| S5  | 🔴 happy, **and the defect**     | organisation admin | 200 — and that role may hold the **install tier** (#978)                       |
| S6  | 🔴 forbidden · **skipped, #978** | organisation admin | 403 — and the membership keeps the role it had                                 |
| S7  | 🔴 forbidden                     | organisation admin | 403 on `status` or `expiresAt` for a member whose role outranks theirs (F-028) |
| S8  | 🔴 forbidden                     | platform admin     | 403 on suspending, in root, a member who holds a higher instance role (F-028)  |
| S9  | 🔴 forbidden                     | time-boxed member  | 403 on moving their **own** `expiresAt`, **and the date is unchanged** (F-028) |

## S1 ends at a request, not at a row

A `SUSPENDED` row is the smaller half; what suspension has to mean is that the membership stops
resolving. The 200 before it is what makes the 403 after it mean the suspension rather than a member
who never had access — those two are the same status code.

## 🔴 S4 and S5 — the role is checked for existence and nothing else

`changeMemberRole` does `findUnique({ where: { id: roleId }, select: { id: true } })` and stops. The
level and the capabilities are never loaded, so no guard can read them; the route above calls only
`assertMayAdministerOrganization`, which answers _"may this admin administer THIS organisation"_, not
_"may they hand out THIS role"_. And `{userId}` may be the caller's own.

S4 measured: an organisation admin holding `memberships:manage` and `organizations:manage` inside
their own tenant goes from 403 to 200 on a `settings:manage` surface in one request, having chosen
both the role and the target.

S5 is the same request with a role carrying `instance:manage`, and the acting capability set comes
back holding it. `capability-resolver.ts` states the invariant in its own header — _"`instance:manage`
reaches a user only through a role that explicitly grants it, so a second role can never launder a
developer-tier capability into someone's set"_ — which is true of the resolver and not of the system,
because this endpoint lets the organisation admin choose which role they hold.

`assertOrganizationKeepsAnAdmin` is the only thing that reads the target role, and it reads one bit:
whether the role carries `memberships:manage`, so that demoting the last administrator is refused. A
role granting **more** sails past it, because more is not less.

S6 asserts the refusal and is skipped. It is deliberately separate from the invitation scenario in
`POST_admin_organizations_id_invitations.md`: the defect has two call sites, guarding one is the
likely first attempt, and one skipped scenario could not say which half was done.

## 🔴 S7 to S9 — acting on a member asks for rank (F-028)

Suspending a member or changing their end date is acting on them. The actor must outrank the role
the member holds in that organisation, and in the **root** organisation also every instance role the
member holds, because there the membership is the person's way into the instance. Without it,
`memberships:manage` could suspend the developer out of root. Otherwise 403, and the membership is
unchanged (S7, S8).

A member acting on **their own** status is asked only the last-administrator rule. Their own end date
is not theirs to move: a time-boxed member who could push it out would keep the access the date was
there to end, so it asks the rank like anybody else, and nobody outranks themselves (S9). That
last-administrator rule counts only **live** memberships; one past its end date does not count as the
administrator left (F-029; see the DELETE sibling).

Tests: `test/endpoint/admin/organizations.test.ts`.

## Existing coverage, referenced rather than repeated

`test/endpoint/admin/organizations.test.ts` is 791 lines and meets all six acceptance criteria of
T30.67, including every lock-out refusal on this surface. None of it is restated here. What this
document adds is the per-endpoint contract around it.
