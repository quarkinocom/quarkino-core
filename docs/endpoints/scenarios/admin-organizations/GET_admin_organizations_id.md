---
id: GET /admin/organizations/{id}
auth: admin
feature: "—"
permission: organizations.view
test: test/endpoint/admin/organization-endpoints.test.ts
dependsOn:
  - POST /admin/organizations
settings: []
i18n: per-locale
notes: "A cross-organisation read is a 404, never a 403 — the status code must not disclose that a tenant exists."
---

# GET /admin/organizations/{id} — scenarios

- **Auth:** admin, `organizations.view`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/organization-endpoints.test.ts`

## Scenarios

| #   | class     | actor          | expectation                                     |
| --- | --------- | -------------- | ----------------------------------------------- |
| S1  | happy     | platform admin | 200; the record, including its own tax identity |
| S2  | notfound  | platform admin | 404 on an id that is not an organisation        |
| S3  | forbidden | bare admin     | 403                                             |
| S4  | unauth    | guest          | 401                                             |

## The boundary is covered next door, and the pair is what makes it a measurement

`organizations.test.ts` attempts this route against another organisation and asserts **404, not 403** —
a caller must not learn a tenant exists by watching the status code change. Two other scenarios in
that file are what stop the 404 passing for the ordinary reason: _"but DOES manage its own"_ returns
200 for the same route under the caller's own organisation, and _"a platform admin at root reaches
every organisation"_ returns 200 for the same row from root. Without either, a 404 would be
indistinguishable from a row that simply is not there.

Not repeated here. What this document adds is the per-endpoint contract around it.

## And the rule is mechanical, not a review habit

`_meta/organization-scope.test.ts` asserts that **every** route naming an organisation in its path
calls `assertMayAdministerOrganization`, that every route not naming one is a declared platform-admin
act, and that every declared exception still exists so the list cannot go stale. It also tests itself:
one case fails if the route scanner stops finding routes, and two more check that it flags a route
which forgets the call and passes the same route once it checks.

That is why AC 1 is not re-proved per endpoint here. A sixth endpoint added under
`/admin/organizations/:id` next month is covered by that file, and a scenario copied into this one
would not cover it.
