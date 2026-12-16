---
id: POST /admin/organizations/{id}/invitations
auth: admin
feature: "—"
permission: memberships.create
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "🔴 `roleId` is checked for EXISTENCE only — the invitation carries any role on the instance (#978)."
---

# POST /admin/organizations/{id}/invitations — scenarios

- **Auth:** admin, `memberships.create`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

## Scenarios

| #   | class                            | actor              | expectation                                                          |
| --- | -------------------------------- | ------------------ | -------------------------------------------------------------------- |
| S1  | happy · round-trip · pii         | platform admin     | 201; what is stored is **the hash of what was sent**                 |
| S2  | validation                       | platform admin     | 400 on an address that is not one, **and nothing is written**        |
| S3  | notfound                         | platform admin     | 404 on a `roleId` that is not a role, **and nothing is written**     |
| S4  | unauth                           | guest              | 401, **and nothing is written**                                      |
| S5  | 🔴 happy, **and the defect**     | organisation admin | 201 — the invitation carries a role the inviter does not hold (#978) |
| S6  | 🔴 forbidden · **skipped, #978** | organisation admin | 403 — and nothing is written                                         |

## S1 asserts the hash is of THIS token, not merely that it differs

`expect(row.tokenHash).toBe(hashToken(token))`, not `not.toBe(token)`. A hash of the wrong thing would
also differ from the token, and would store something unusable **and** wrong. The assertion as written
says both halves at once: unusable to a reader of the database, and correct for the one redemption it
has to serve.

Sabotage D stored the token raw and reddened S1 — along with four other scenarios, because redemption
looks the row up by `hashToken(token)`, so a raw store breaks acceptance entirely. The extra failures
are the fixture depending on the property rather than the assertion being imprecise.

## 🔴 S5 and S6 — the role is checked for existence and nothing else

`assertRoleExists` is `findUnique({ where: { id: roleId }, select: { id: true } })`. The role's level
and capabilities are never loaded, so no guard can read them, and neither `assertMayGrant` nor
`assertOutranks` is called. An organisation administrator can therefore invite somebody into any role
on the instance, and the invitee holds it on arrival with no prior standing.

S5 measures it live. The two 403 baselines are load-bearing: without them, "the invitee reaches the
settings surface" would be true of an invitee who could reach it anyway.

S6 asserts the refusal #978 asks for and is skipped. It is kept **separate** from the member-role
scenario in the sibling document because the defect has two call sites, and guarding one of them is
the likely shape of a first attempt — a single skipped scenario would not say which half was done.

## Existing coverage, referenced rather than repeated

`test/endpoint/admin/organizations.test.ts` is 791 lines and meets all six acceptance criteria of
T30.67, including every lock-out refusal on this surface. None of it is restated here. What this
document adds is the per-endpoint contract around it.
