---
id: GET /admin/organizations/{id}/invitations
auth: admin
feature: "—"
permission: memberships.list
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn:
  - POST /admin/organizations/{id}/invitations
settings: []
i18n: per-locale
notes: "The credential class belongs on the LIST too — `INVITATION_SELECT` is one line away from leaking the hash."
---

# GET /admin/organizations/{id}/invitations — scenarios

- **Auth:** admin, `memberships.list`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

## Scenarios

| #   | class              | actor          | expectation                                                                     |
| --- | ------------------ | -------------- | ------------------------------------------------------------------------------- |
| S1  | happy · list · pii | platform admin | 200; **no row carries the token or its hash**                                   |
| S2  | validation · list  | platform admin | 400 — page size beyond the maximum is refused, not clamped                      |
| S3  | list · ownership   | platform admin | 200 — the organisation in the path and no other, in `total` as well as the rows |
| S4  | unauth             | guest          | 401                                                                             |

## S1 puts the credential class on the list, not only on the create route

An invitation is a credential and this is the list of them. The stored hash is not usable as a token,
but it is what a database dump would be searched for, and `INVITATION_SELECT` is a single line away
from carrying it. The assertion is against the whole body, for both the raw token and the stored hash.

## S3 asserts `total`, and that is deliberate

The rows and the count are two queries. A predicate applied to one and not the other is how a list
tells an operator it is showing "1 of 2" — the row set is right and the number is a disclosure.

## Existing coverage, referenced rather than repeated

`test/endpoint/admin/organizations.test.ts` is 791 lines and meets all six acceptance criteria of
T30.67 — the invitation tested as a credential, the invitee with no account, the four lock-out
refusals, root's protections and the lifecycle notifications. None of it is restated here. What this
document adds is the per-endpoint contract around it.
