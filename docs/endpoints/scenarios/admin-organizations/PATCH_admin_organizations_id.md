---
id: PATCH /admin/organizations/{id}
auth: admin
feature: "—"
permission: organizations.edit
test: test/endpoint/admin/organization-endpoints.test.ts
dependsOn:
  - POST /admin/organizations
settings: []
i18n: per-locale
notes: "🔴 Re-keying changes the address clients send in X-Organization, and a released key can be taken by another tenant — #971."
---

# PATCH /admin/organizations/{id} — scenarios

- **Auth:** admin, `organizations.edit`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/organization-endpoints.test.ts`

## Scenarios

| #   | class                           | actor              | expectation                                                                                                                                     |
| --- | ------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy · round-trip              | platform admin     | 200; an **absent** field is left alone, not nulled                                                                                              |
| S2  | conflict                        | platform admin     | 409 on a key another organisation currently holds                                                                                               |
| S3  | notfound                        | platform admin     | 404 on an id that is not an organisation                                                                                                        |
| S4  | forbidden                       | bare admin         | 403, **and the record is unchanged**                                                                                                            |
| S5  | unauth                          | guest              | 401, **and the record is unchanged**                                                                                                            |
| S6  | 🔴 happy, **and the defect**    | platform admin     | 200 — re-keying cuts off every client acting under the old key (#971)                                                                           |
| S7  | 🔴 conflict · **skipped, #971** | platform admin     | 409 — a key another organisation has **released** cannot be re-claimed                                                                          |
| S8  | 🔴 forbidden                    | organisation admin | 403 `organization.platform_admin_required` on a change of `key` or `status`, **and the record is unchanged**; a change of `name` is 200 (F-032) |

## 🔴 S8 — the address and the switch are the platform's (F-032)

The `key` is the address every client of the tenant sends, and `status` suspends every member at
once. Only a platform administrator changes either; an organisation's own administrator gets 403
`organization.platform_admin_required`. They may still change the name and the other details.
Test: `test/endpoint/admin/organizations.test.ts`.

## S1 is about the spread, not the schema

`updateOrganization` writes each field only when it is `!== undefined`. That is what makes this a
partial update, and it is a property of the spread rather than of the body schema — a scenario that
sent every field would pass against a mapper that nulls what it is not given. S1 sends one field and
asserts the other two survived. Sabotage A replaced one conditional spread with `?? null` and
reddened S1 alone.

## 🔴 S6 and S7 — the key is an address, and this endpoint moves it

`X-Organization` carries the **key**, not the id, and `acting-organization.ts` says why in its own
header: _"A key is stable, readable, and already public."_ This endpoint is what makes it not stable.

**S6, measured and live.** A member acting under the tenant's key reaches a gated route with 200.
The key is changed. The same request now answers 403, and the new key answers 200.

The 200 before the rename is load-bearing. The refusal is deliberately identical for _"no such
organisation"_, _"not a member"_ and _"suspended"_, so on its own it says nothing; without the
positive baseline, S6 would pass against a member who never had access at all.

**S7, skipped on #971.** Because the uniqueness check looks only at keys held **now**, a key one
organisation releases becomes available to another:

| step                                      | the client's unchanged request acts in |
| ----------------------------------------- | -------------------------------------- |
| before any rename                         | **Org B**                              |
| B's key released, A takes it              |                                        |
| after, same cookie, same header, same URL | **Org A**                              |

Same request, 200 both times, different tenant, nothing in the response saying so. `GET /admin/me`
is the observable, because it is the endpoint whose job is to report which organisation the caller is
acting in — a status code could not tell the two apart.

The precedent points the other way: roles refuse a re-key outright, at two layers, because _"a key is
an address, not a label"_. Organisations apply that reasoning to root alone, whose key the seed uses,
while a tenant's key is used by all of its traffic.

S7 asserts the refusal #971 asks for and is skipped until it is decided. S6 stays live so the current
behaviour cannot change unnoticed while the issue is open.
