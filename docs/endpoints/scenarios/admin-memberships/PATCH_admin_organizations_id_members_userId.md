---
id: PATCH /admin/organizations/{id}/members/{userId}
auth: admin
feature: "—"
permission: memberships.edit
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "A role given here is checked for rank (#978) and for every capability it carries (#249)."
---

# PATCH /admin/organizations/{id}/members/{userId} — scenarios

- **Auth:** admin, `memberships.edit`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

## Scenarios

| #   | class                | actor              | expectation                                                                                                                           |
| --- | -------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy · round-trip   | platform admin     | 200; suspending refuses the member's **very next request**                                                                            |
| S2  | notfound · ownership | organisation admin | 404 — a member of another organisation through their own                                                                              |
| S3  | unauth               | guest              | 401, **and the membership is unchanged**                                                                                              |
| S4  | forbidden            | organisation admin | 403 — they may not give **themselves** a role that outranks them (#978)                                                               |
| S5  | forbidden            | organisation admin | 403 — nor reach the **install tier** this way (#978)                                                                                  |
| S6  | happy                | organisation admin | 200 — a role below them, within what they hold                                                                                        |
| S7  | 🔴 forbidden         | organisation admin | 403 on `status` or `expiresAt` for a member whose role outranks theirs (F-028)                                                        |
| S8  | 🔴 forbidden         | platform admin     | 403 on suspending, in root, a member who holds a higher instance role (F-028)                                                         |
| S9  | 🔴 forbidden         | time-boxed member  | 403 on moving their **own** `expiresAt`, **and the date is unchanged** (F-028)                                                        |
| S10 | forbidden            | organisation admin | 403 `role.cannot_grant_capability_you_lack` — a role below them carrying a capability they lack, **and the role is unchanged** (#249) |
| S11 | 🔴 conflict          | platform admin     | 409 on dating the last undated administrator while the other's membership ends on a date (#250)                                       |
| S12 | 🔴 race              | platform admin     | two requests each dating one of the last two undated administrators: one 200, one 409 (#250)                                          |

## S1 ends at a request, not at a row

A `SUSPENDED` row is the smaller half; what suspension has to mean is that the membership stops
resolving. The 200 before it is what makes the 403 after it mean the suspension rather than a member
who never had access — those two are the same status code.

## S4 to S6 and S10 — the role is checked for rank and for what it carries

`updateMember` (`src/services/organization/membership-admin.service.ts`) loads the role's level and
capabilities. It refuses a role at or above the actor (`assertOutranks`, #978), which closes giving
oneself the install tier (S4, S5). A role ranked below the actor can still carry what they do not
hold, so a role that changes is also put through `assertMayHandOutRole` (F-026, #249, S10): every
capability must be in the set the actor is acting with (#302): their membership role's in the
organisation they act in, their global roles' when they act for the instance. S6 is the control: an organisation admin handing out a role within what
they hold is the endpoint's purpose.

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

## S11 and S12 — the last administrator is an undated one

Demoting, suspending or dating the organisation's last **undated** administrator is 409
`organization.would_leave_no_administrator`: one whose membership ends on a date still to come does
not count (#250), as the instance's floor counts only undated grants. The count and the write are one
transaction under the organisation's own advisory lock, so two requests each dating one of the last two
cannot both pass (S12). Tests: `test/endpoint/admin/organizations.test.ts`.
