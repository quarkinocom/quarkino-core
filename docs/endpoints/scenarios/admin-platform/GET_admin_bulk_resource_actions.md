---
id: GET /admin/bulk/{resource}/actions
auth: admin
feature: per-action
test: test/endpoint/admin/bulk.test.ts
dependsOn: []
settings: []
i18n: action labels are declared in the registry
notes: "The read half of the feature gate. Paired with the run endpoint's scenario so an action cannot be listed and then refused."
---

# GET /admin/bulk/{resource}/actions — what this admin may run

- **Auth:** admin (per-resource capability) · **Feature:** per action
- **Test:** `test/endpoint/admin/bulk.test.ts`

## Already covered elsewhere

M21 T21.5 proves the listing reflects the admin's capabilities. Referenced.

## The pair that has to stay in step

S1 asserts the same feature toggle from the read side that the run endpoint's S3 asserts from the
write side. An action that is listed and then refused is a button that fails when pressed, and the
two are decided by two different expressions in the same file — so asserting one and inferring the
other is how they drift.

Measured: removing the listing's filter reddens S1 alone, and removing the run's gate reddens S3
alone. Neither covers the other.

## Scenarios

| #   | Class        | Expect                                                                                                                                                                                                                                                                                                                     |
| --- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | feature-gate | 200 — the listing drops an action whose feature is off                                                                                                                                                                                                                                                                     |
| S2  | validation   | 400 — a resource nobody declares                                                                                                                                                                                                                                                                                           |
| S3  | forbidden    | 403 — without the resource capability                                                                                                                                                                                                                                                                                      |
| S4  | unauth       | 401 — no cookie                                                                                                                                                                                                                                                                                                            |
| S5  | happy        | 200 — every action describes its `params`, and a run without them is refused exactly when one is required                                                                                                                                                                                                                  |
| L1  | locale       | 🔴 200 with `Accept-Language: fa`, then `en` — each `label` in Persian, then English (F-588), now with its `labelKey`; a module's own action may name one of its catalogue, and one with none answers its declared label, `labelKey` null (`test/endpoint/admin/bulk.test.ts`, `test/contract/bulk-action-labels.test.ts`) |
