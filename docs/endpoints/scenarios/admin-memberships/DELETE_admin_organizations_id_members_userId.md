---
id: DELETE /admin/organizations/{id}/members/{userId}
auth: admin
feature: "—"
permission: memberships.destroy
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "The row going is the smaller half — the round-trip asserts access stops on the member's very next request."
---

# DELETE /admin/organizations/{id}/members/{userId} — scenarios

- **Auth:** admin, `memberships.destroy`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

## Scenarios

| #   | class                | actor              | expectation                                                                                          |
| --- | -------------------- | ------------------ | ---------------------------------------------------------------------------------------------------- |
| S1  | happy · round-trip   | platform admin     | 200; the row is gone **and access stops on the next request**                                        |
| S2  | notfound · ownership | organisation admin | 404 — a member of another organisation through their own                                             |
| S3  | unauth               | guest              | 401, **and the membership survives**                                                                 |
| S4  | 🔴 forbidden         | organisation admin | 403 on a member whose role outranks theirs; in root, also one holding a higher instance role (F-028) |
| S5  | 🔴 conflict          | platform admin     | 409 when the only other administrator's membership has lapsed (F-029)                                |
| S6  | 🔴 conflict          | platform admin     | 409 when the only other administrator's membership ends on a date still to come (#250)               |

S1 asserts the 200 before the removal for the same reason S1 on the sibling PATCH does: a 403 after a
removal and a 403 from an account that never had access are the same status code, and only the
earlier 200 separates them.

S2 is the cross-organisation attempt the route guard cannot catch, because the organisation in the
path is genuinely the caller's. `memberOrThrow` composes both ids —
`findFirst({ where: { organizationId, userId } })` — and sabotage B dropped `organizationId` from it,
reddening this scenario and its PATCH counterpart and nothing else.

## 🔴 S4 and S5 — rank, and who counts as the administrator left

Removing a member asks the actor to outrank the member's role in that organisation, and in the root
organisation every instance role the member holds (S4, F-028). A member removing **themselves**
(leaving) is asked only the last-administrator rule.

That rule counts only **undated** memberships (#250), as the instance's own floor counts only undated
grants. An administrator whose end date has passed administers nothing (S5, F-029), and one whose end
date is still to come is not one the organisation can rely on (S6). The count and the delete are one
transaction under the organisation's own advisory lock, the one the PATCH takes, so a removal and a
concurrent change to the other administrator are counted one after the other. Tests: `test/endpoint/admin/organizations.test.ts`.

## Existing coverage, referenced rather than repeated

`test/endpoint/admin/organizations.test.ts` is 791 lines and meets all six acceptance criteria of
T30.67, including every lock-out refusal on this surface. None of it is restated here. What this
document adds is the per-endpoint contract around it.
