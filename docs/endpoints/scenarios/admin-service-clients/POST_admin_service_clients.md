---
id: POST /admin/service-clients/
auth: admin
feature: "—"
permission: service_clients.create
test: test/endpoint/admin/service-clients.test.ts
dependsOn:
  - GET /admin/service-clients/
settings: []
i18n: n/a
notes: "A client is made with NO key. Scopes from `availableScopes` only (422), ranges are CIDR (422), the slug is unique (409). Fresh step-up, whatever the 2FA policy."
---

# POST /admin/service-clients/ — scenarios

- **Auth:** admin, `service_clients.create` (the capability `service_clients:manage`), **plus an
  unconditional fresh step-up**
- **Depends on:** `GET /admin/service-clients/` (its `availableScopes` are the only scopes accepted)
- **Test:** `test/endpoint/admin/service-clients.test.ts`

Makes a caller that is not a person (M81 T81.13, D81.11): a slug, a name, the scopes it may use, the
address ranges it may call from and its own rate.

## A client is made with no key

The 201 body has `keys: []`. A key is a second, separate act (`POST …/{id}/keys`), so that the
response that carries a secret is one response with one purpose, and so that a client can be
described, reviewed and given its scopes before anything that can authenticate exists.

## Two gates, and the second does not read the policy

`service_clients:manage` is held by the developer and the super-admin and by no operational role.
On top of it every write of the six asks for a **fresh step-up**, unconditionally: creating a client
or giving it a scope mints (or widens) a credential that outlives the session that made it, and an
unattended browser must not be able to do that. A stale step-up is answered with the challenge
(`STEP_UP_REQUIRED`), never a flat 403. The permission is checked first, so an operator without the
capability is told 403 and is not asked to prove themselves for something they may not do.

## A scope is a name somebody declared

`scopes` is checked against the composed `clientScopes` slot, not against a pattern: a scope no
composed module declares is 422 `service_client.scope_unknown`, naming the field. A key nobody
declares would be a grant nobody can describe, waiting for a module that might one day use the name
for something else. The check runs before the insert, so a refused creation writes nothing.

## The slug is fixed, and is not a credential

`key` is what log lines and audit entries name the client by. It is unique (409
`service_client.key_taken`, decided by the unique index, so two operators creating one slug at once
get one row and one 409) and no route changes it afterwards.

## The lenses

- **Operator.** The audit entry carries the slug, the scopes, the ranges and the rate as created: a
  reader of the log sees what the client was allowed from its first minute.
- **UX.** The two 422s name the field (`scopes`, `allowedIps`) and carry the offending value in the
  message, so a form can mark the input. Only the first unknown scope and the first bad range are
  named; a body with two wrong scopes is told about one. Recorded, not changed.
- **UI.** The 201 is the same shape `GET …/{id}` answers, so a panel can render the new client from
  it.
- **Super-admin.** Not organisation-scoped (see the list's document).
- **Customer.** Dismissed: no customer reaches it (S7).

| #   | Given / When                                                                           | Then                                                                                  | Class      |
| --- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------- |
| S1  | the capability, a fresh step-up; slug, name, description, one scope, one range, a rate | 201; `status: ACTIVE`, `keys: []`; the row names the operator as its creator          | happy      |
| S2  | S1's row                                                                               | read back from the table with its scopes, ranges, rate and creator, and no key row    | round-trip |
| S3  | S1                                                                                     | one audit entry `ServiceClientCreated`, by the operator, on the client's id           | round-trip |
| S4  | a **different** input: slug and name only                                              | 201                                                                                   | happy      |
| S5  | a slug another client has                                                              | 409 `service_client.key_taken`; one row in the table                                  | conflict   |
| S6  | 🔒 a declared scope beside one no composed module declares                             | 422 `service_client.scope_unknown` naming `scopes`; no row                            | validation |
| S7  | a range that is not CIDR                                                               | 422 `service_client.address_invalid` naming `allowedIps`; no row                      | validation |
| S8  | an unknown field (`secret`); a slug with capitals and spaces; `ratePerMinute: 0`       | 400 `REQUEST_VALIDATION`; no row                                                      | validation |
| S9  | no cookie, then a token that is not one                                                | 401 both; no table changed                                                            | unauth     |
| S10 | a customer's session; an operator without the capability, with a fresh step-up         | 403; no table changed                                                                 | forbidden  |
| S11 | 🔒 the capability and a stale step-up                                                  | 403 `STEP_UP_REQUIRED`; no table changed; with the step-up the same request is served | forbidden  |

**Not applicable.** `notfound`: no id in the path. `ownership`: clients are the instance's.
`feature-gate`: the kernel's, behind no feature. `locale`: no translatable content. `pii`: the body
carries the creator's id and nothing of the person. `list`: not a collection. `ratelimit`: the admin
surface's general limit; the step-up wall is what paces it.

**Not covered.** Two creations of one slug at the same instant: the 409 is decided by the unique
index, which is the same path S5 takes, and no test races it.

## What the work found

- The name is trimmed after the schema has passed it, so a name of spaces alone would have been
  stored empty: the schema now also asks for one character that is not a space, here and on a
  change. Not asserted by a test.
