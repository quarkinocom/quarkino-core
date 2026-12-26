---
id: POST /admin/organizations
auth: admin
feature: "—"
permission: organizations.create
test: test/endpoint/admin/organization-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "The key set here is the address every client of this tenant will send in X-Organization — see #971."
---

# POST /admin/organizations — scenarios

- **Auth:** admin, `organizations.create`, **and acting at root** · **Test:** `test/endpoint/admin/organization-endpoints.test.ts`

Platform administrators only, and for a reason that needs no policy: there is no organisation to act
inside before one exists.

## Scenarios

| #   | class              | actor          | expectation                                                                               |
| --- | ------------------ | -------------- | ----------------------------------------------------------------------------------------- |
| S1  | happy · round-trip | platform admin | 201; read back, and `isRoot` is **false**                                                 |
| S2  | conflict           | platform admin | 409 on a key another organisation holds                                                   |
| S2b | validation         | platform admin | 400 on an upper-case, padded or otherwise non-conforming key                              |
| S3  | validation         | platform admin | 400 with no name, **and nothing is written**                                              |
| S4  | forbidden          | bare admin     | 403, **and nothing is written**                                                           |
| S5  | unauth             | guest          | 401, **and nothing is written**                                                           |
| S6  | 🔴 conflict        | platform admin | 409 on a key another organisation **retired**, **and no organisation is created** (F-031) |

## 🔴 S2b exists because reading the service alone gives the wrong answer

`createOrganization` opens with `body.key!.trim().toLowerCase()` and then checks uniqueness on the
result. That reads as _keys are normalised, so `ACME` and `acme` collide with a 409_.

They do not collide. The body schema's `^[a-z0-9][a-z0-9_-]{1,62}$` refuses both forms with a **400**
before the service runs, so the normalisation is unreachable through the API and is defence for the
non-HTTP callers — the seed and the tests.

This was measured the expensive way: the first draft of S1 and S2 asserted the collision and both
came back 400. A scenario written from the service's code and never run would have asserted a 409
that the API never produces.

## S6 — a refused key leaves nothing behind (F-031)

The create and the claim of the key now run in one transaction. Before, the organisation was
committed first and the claim's 409 came after, so a retired key answered 409 and still left an
organisation behind. S6 counts the rows after the 409. Test:
`test/endpoint/admin/organizations.test.ts`.

## `isRoot` is never settable

Asserted in the round-trip here and proved from the other side next door: `organizations.test.ts`
shows a create body naming `isRoot` never mints a second root, and a partial unique index in the
migration refuses one underneath. Not repeated.

## What it is given (#348)

| #   | Given / When                       | Then                                                                  | Class |
| --- | ---------------------------------- | --------------------------------------------------------------------- | ----- |
| P1  | 🔴 commerce is composed            | 201, and its default stock location is there, in the same transaction | happy |
| P2  | a module's own provisioning throws | 500; no organisation, and its key is free                             | fault |

Held by `test/contract/organization-points.test.ts`.
