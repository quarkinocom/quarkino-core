---
id: POST /admin/organizations/{id}/invitations
auth: admin
feature: "—"
permission: memberships.create
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "The role an invitation names is checked at the mint: rank (#978) and every capability it carries (#249)."
---

# POST /admin/organizations/{id}/invitations — scenarios

- **Auth:** admin, `memberships.create`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

## Scenarios

| #   | class                    | actor              | expectation                                                                                                                        |
| --- | ------------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy · round-trip · pii | platform admin     | 201; what is stored is **the hash of what was sent**                                                                               |
| S2  | validation               | platform admin     | 400 on an address that is not one, **and nothing is written**                                                                      |
| S3  | notfound                 | platform admin     | 404 on a `roleId` that is not a role, **and nothing is written**                                                                   |
| S4  | unauth                   | guest              | 401, **and nothing is written**                                                                                                    |
| S5  | forbidden                | organisation admin | 403 — a role the inviter does not outrank, **and nothing is written** (#978)                                                       |
| S6  | happy                    | organisation admin | 201 — a role below them, within what they hold (#978)                                                                              |
| S7  | forbidden                | organisation admin | 403 `role.cannot_grant_capability_you_lack` — a role below them carrying a capability they lack, **and nothing is written** (#249) |

## S1 asserts the hash is of THIS token, not merely that it differs

`expect(row.tokenHash).toBe(hashToken(token))`, not `not.toBe(token)`. A hash of the wrong thing would
also differ from the token, and would store something unusable **and** wrong. The assertion as written
says both halves at once: unusable to a reader of the database, and correct for the one redemption it
has to serve.

Sabotage D stored the token raw and reddened S1 — along with four other scenarios, because redemption
looks the row up by `hashToken(token)`, so a raw store breaks acceptance entirely. The extra failures
are the fixture depending on the property rather than the assertion being imprecise.

## S5 to S7 — the role is checked at the mint

An invitation is a role assignment with a delay on it: `acceptInvitation` writes its `roleId` onto the
membership. `assertRoleGrantable` (`src/services/organization/invitation.service.ts`) therefore asks,
before the token exists, both that the inviter outranks the role (`assertOutranks`, #978) and that they
hold every capability it carries (`assertMayHandOutRole`, F-026, #249), globally or through their own
role in this organisation. S6 is the control: a guard refusing every invitation would satisfy S5 and S7.

## Existing coverage, referenced rather than repeated

`test/endpoint/admin/organizations.test.ts` is 791 lines and meets all six acceptance criteria of
T30.67, including every lock-out refusal on this surface. None of it is restated here. What this
document adds is the per-endpoint contract around it.
