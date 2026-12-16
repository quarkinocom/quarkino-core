---
id: DELETE /admin/organizations/{id}
auth: admin
feature: "—"
permission: organizations.destroy
test: test/endpoint/admin/organization-endpoints.test.ts
dependsOn:
  - POST /admin/organizations
settings: []
i18n: per-locale
notes: "🔴 Cascades 35 tables including the organisation's audit log, with no guard and no confirmation — #970."
---

# DELETE /admin/organizations/{id} — scenarios

- **Auth:** admin, `organizations.destroy`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/organization-endpoints.test.ts`

## Scenarios

| #   | class                           | actor          | expectation                                                              |
| --- | ------------------------------- | -------------- | ------------------------------------------------------------------------ |
| S1  | happy · round-trip              | platform admin | 200 on an empty organisation; the row is gone                            |
| S2  | conflict                        | platform admin | 409 — root is refused, **and survives**                                  |
| S3  | notfound                        | platform admin | 404 on an id that is not an organisation                                 |
| S4  | forbidden                       | bare admin     | 403, **and the organisation survives**                                   |
| S5  | unauth                          | guest          | 401, **and the organisation survives**                                   |
| S6  | 🔴 happy, **and the defect**    | platform admin | 200 — an organisation in use is deleted whole, audit log included (#970) |
| S7  | 🔴 conflict · **skipped, #970** | platform admin | 409 naming what holds it, **and nothing is removed**                     |

## S2 is a second line, and the test proves it is not the only one

The service's `isRoot` check exists to answer with a 409 and a message instead of a driver error; the
database refuses root through a `BEFORE DELETE` trigger regardless. Sabotage C removed the service
check and reddened S2 alone, which is what says the 409 comes from the service rather than from the
trigger — the trigger still refuses, but not with a status a client can read.

## 🔴 S6 and S7 — the sibling resource refuses this exact shape, and says why

`deleteRoleForAdmin`, one service over:

> Refused while anyone holds it, because the alternative — cascading the assignments away — silently
> removes people's access. `reassignTo` is the documented way to say where they go instead, so the
> destructive path is a sentence the caller wrote rather than a default they inherited.

Deleting a role with holders is a 409 naming the count. Deleting an organisation with members, orders
and an audit log is a 200. `Organization` declares **35 relations `onDelete: Cascade`**, there is no
`deletedAt`, and there is no confirmation parameter.

**S6, measured and live.** Four of the 35 counted through the endpoint:

|                     | before | after |
| ------------------- | ------ | ----- |
| memberships         | 1      | 0     |
| pending invitations | 1      | 0     |
| audit log entries   | 1      | 0     |
| setting overrides   | 1      | 0     |

The `before` assertion is the load-bearing half. Four counts that were already zero would read
identically to four that were emptied.

`AuditLog` is the row to look at. `legacy-aliases.ts` singles that table out as _"the one record whose
value is that nobody can edit it"_ and gives `audit:read` a read-shaped expansion so that no alias
holder can write to it. This call removes it wholesale, which means the deletion cannot be
investigated from inside the instance afterwards.

**What is not being claimed.** Cascading is probably right for a tenant erasure somebody meant. The
finding is that nothing distinguishes that from a mis-click on the wrong row, and that the evidence
needed to tell the difference afterwards is inside the cascade. The instance already has the
reversible path — `status: SUSPENDED`, which `pickActingOrganization` honours by making a membership
in a suspended organisation unreachable.

S7 asserts the refusal #970 asks for and is skipped until it is decided.
