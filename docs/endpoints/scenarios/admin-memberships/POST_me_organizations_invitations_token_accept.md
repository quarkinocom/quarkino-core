---
id: POST /me/organizations/invitations/{token}/accept
auth: user
feature: "—"
permission: "— (any session)"
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn:
  - POST /admin/organizations/{id}/invitations
settings: []
i18n: per-locale
notes: "Acceptance is not an admin act — the commonest invitee holds no back-office role anywhere."
---

# POST /me/organizations/invitations/{token}/accept — scenarios

- **Auth:** any signed-in account · **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

## Scenarios

| #   | class                    | actor       | expectation                                                                                                                                                          |
| --- | ------------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy · round-trip · pii | the invitee | 200; the membership row, and the body carries nothing token-shaped                                                                                                   |
| S2  | gone                     | the invitee | 410 — the **organisation** was suspended between invitation and redemption                                                                                           |
| S3  | unauth                   | guest       | 401, **and no membership is minted**                                                                                                                                 |
| S4  | 🔴 gone                  | the invitee | 410 `organization.invitation_membership_suspended` when their membership here is **suspended**; the invitation stays unspent and the membership is unchanged (F-030) |

## 🔴 S2 is the window nobody is watching

The existing suite covers every state of the _invitation_: accepted, revoked, expired, aimed at
another address. S2 is the state of the **organisation**. A valid, unexpired, unrevoked token for a
company that has since been switched off would otherwise mint a membership that
`pickActingOrganization` refuses to resolve — a row that grants nothing and reads to an operator as
access.

Sabotage C removed the `organization.status !== "ACTIVE"` refusal and reddened S2 alone.

## 🔴 S4 — an old invitation does not undo a suspension (F-030)

An invitation sent before a suspension is the earlier decision. Accepting it must not reactivate the
member or change their role, so the answer is 410 and the membership keeps its status **and** its
role. The claim and the membership are written in one transaction, so the refusal also leaves the
invitation unspent: an administrator who lifts the suspension lets it be used.

For a person who is already an active member, accepting spends the invitation and changes nothing:
the role they hold was set later, or by somebody else, and changing it is
`PATCH /admin/organizations/{id}/members/{userId}`, with its rank.
Test: `test/endpoint/admin/organizations.test.ts` (both cases).

## S1 asserts the absence against the whole body

`expect(res.body).not.toContain(token)` rather than a named field, because a field that should not
exist cannot be named. The token leaves the system once, by email.

## Existing coverage, referenced rather than repeated

`test/endpoint/admin/organizations.test.ts` is 791 lines and meets all six acceptance criteria of
T30.67 — the invitation tested as a credential, the invitee with no account, the four lock-out
refusals, root's protections and the lifecycle notifications. None of it is restated here. What this
document adds is the per-endpoint contract around it.
