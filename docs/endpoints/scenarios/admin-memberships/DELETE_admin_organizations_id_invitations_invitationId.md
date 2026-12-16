---
id: DELETE /admin/organizations/{id}/invitations/{invitationId}
auth: admin
feature: "—"
permission: memberships.destroy
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn:
  - POST /admin/organizations/{id}/invitations
settings: []
i18n: per-locale
notes: "Idempotent, and the second revoke must not move `revokedAt` — that timestamp is the one fact the row is kept for."
---

# DELETE /admin/organizations/{id}/invitations/{invitationId} — scenarios

- **Auth:** admin, `memberships.destroy`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

## Scenarios

| #   | class                | actor              | expectation                                                            |
| --- | -------------------- | ------------------ | ---------------------------------------------------------------------- |
| S1  | happy · round-trip   | platform admin     | 200; `revokedAt` set, **and the token now answers 410**                |
| S2  | happy · idempotence  | platform admin     | 200 twice; the second **does not move** `revokedAt`                    |
| S3  | notfound · ownership | organisation admin | 404 — another organisation's invitation through their OWN organisation |
| S4  | unauth               | guest              | 401, **and the invitation is untouched**                               |

## S1 ends at the token, not at the row

`revokedAt` being set is the smaller half. What revoking has to mean is that the credential is spent,
and only replaying the token can say that. S1 redeems it afterwards and requires 410.

## S2 is about the timestamp, not the status code

Revoking twice is documented as idempotent. An idempotent call that rewrote `revokedAt` would report
the wrong moment for when access was withdrawn — and that moment is the single fact a revoked
invitation is kept in the table for.

## 🔴 S3 is the cross-organisation attempt the route guard cannot catch

The interesting attempt is not another organisation in `{id}`; `assertMayAdministerOrganization`
refuses that, and it is covered next door. It is the caller's **own** organisation in `{id}`, which
passes that guard, with another organisation's invitation in the second segment.

Only the lookup composing both ids refuses it —
`findFirst({ where: { id: invitationId, organizationId } })` — and `scoped-tables.ts` declares
`OrganizationInvitation` `global_`, so the organisation-scope scanner never checks that it does.
Asserted here rather than assumed. Sabotage A dropped `organizationId` from that lookup and reddened
S3 alone.

## Existing coverage, referenced rather than repeated

`test/endpoint/admin/organizations.test.ts` is 791 lines and meets all six acceptance criteria of
T30.67, including every lock-out refusal on this surface. None of it is restated here. What this
document adds is the per-endpoint contract around it.
