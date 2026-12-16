---
id: GET /me/organizations
auth: user
feature: "—"
permission: "— (any session)"
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "Its contract is the set of values `X-Organization` accepts, so the test is the round trip through the header."
---

# GET /me/organizations — scenarios

- **Auth:** any signed-in account · **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

## Scenarios

| #   | class                          | actor                        | expectation                                                                                  |
| --- | ------------------------------ | ---------------------------- | -------------------------------------------------------------------------------------------- |
| S1  | happy · round-trip · ownership | a member of one organisation | 200; every key returned is accepted by `X-Organization`, **and one not returned is refused** |
| S2  | unauth                         | guest                        | 401                                                                                          |

## Why S1 is a round trip and not a shape assertion

This endpoint's documented contract is _"the values a client may send in `X-Organization`"_. That is a
claim about another endpoint's behaviour, so asserting the payload's fields would test the wrong
thing — a list that merely looked right would pass.

S1 sends each returned key as the header and requires 200, then sends a key belonging to an
organisation the caller is not in and requires 403. The second half is what stops the first passing
against a list of everything: a loop over an over-broad list is all 200s.

## Existing coverage, referenced rather than repeated

`test/endpoint/admin/organizations.test.ts` is 791 lines and meets all six acceptance criteria of
T30.67 — the invitation tested as a credential, the invitee with no account, the four lock-out
refusals, root's protections and the lifecycle notifications. None of it is restated here. What this
document adds is the per-endpoint contract around it.
