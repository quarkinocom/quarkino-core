---
id: GET /admin/permissions/explain
auth: admin
feature: "—"
permission: roles.view
test: test/endpoint/roles/permission-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "🔴 Asking about somebody else is documented as additionally requiring `users.view` — but that comes from `users:manage` too, the same grant as `roles.view`, so no actor can trip the second gate (#956)."
---

# GET /admin/permissions/explain — scenarios

- **Auth:** admin, `roles.view`; another subject additionally `users.view` · **Test:** `test/endpoint/roles/permission-endpoints.test.ts`

## Scenarios

| #   | class              | actor          | expectation                                                               |
| --- | ------------------ | -------------- | ------------------------------------------------------------------------- |
| S1  | happy · round-trip | `users:manage` | 200; `allowed` agrees with the real gate on `roles.permit`, **both ways** |
| S2  | validation         | `users:manage` | 400 — `permission` is required                                            |
| S3  | forbidden          | bare admin     | 403                                                                       |
| S4  | unauth             | guest          | 401                                                                       |
| S5  | i18n               | `users:manage` | each role's `label` and `labelKey` as `GET /admin/roles` says them        |

## S1 extends AC 3 to the verb the existing matrix omits

`permission-explain.test.ts` already runs the agreement property over four system roles and seven
routes, with `order_workflow.config` as the sharp pair and an explicit `allowed > 0 && denied > 0` so
it cannot go vacuous. It does not cover `permit` — the right to grant rights — which is this bundle's
own write verb and the one whose explanation an operator is most likely to be reading.

S1 asserts both sides for that permission: an account that holds nothing is explained as `false` and
really is refused 403 by `PUT /admin/users/{id}/roles`, and an account that holds it is explained as
`true` and really is not. One side alone would have compared nothing.

## 🔴 The second gate on this endpoint cannot be tripped by any actor

Asking about somebody other than yourself is documented as additionally requiring `users.view`. Both
`roles.view` and `users.view` expand from `users:manage` and from nothing else, so **no actor can hold
the first without the second**, and that gate can never be the thing that refuses.

The existing suite knows this and says so in a comment, proving the self case through the path that
omits `userId` rather than through an actor that lacks the capability — which is the honest way to
write it. Recorded here because it is #956 wearing a different shape: not two permissions that no test
can tell apart, but a guard no test can reach.

## Existing coverage, referenced rather than repeated

`permissions.test.ts` and `permission-explain.test.ts` are the strongest pair on this surface and
between them meet AC 1 to AC 4; `roles.test.ts` and `grant-expiry.test.ts` meet AC 5 and AC 6. None of
it is restated here. What this document adds is the per-endpoint contract around it.
