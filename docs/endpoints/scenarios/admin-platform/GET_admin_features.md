---
id: GET /admin/features/
auth: admin
feature: n/a
test: test/endpoint/admin/features.test.ts
dependsOn: []
settings: []
i18n: feature labels come from the registry
notes: "The catalogue is the REGISTRY, not the flag table — an instance with no rows still lists every declared feature, and the scenario asserts the row count is zero to say so."
---

# GET /admin/features/ — the catalogue

- **Auth:** admin (`features.list` ← `features:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/features.test.ts`

## Already covered elsewhere

`test/integration/admin-features.test.ts` (M23 T23.3) proves the listing with live state and
dependents, and the 403 on every route for an admin without the capability. Referenced.

## What the empty table proves

S1 asserts the catalogue is non-empty **and** that `featureFlag` holds zero rows. The list is
derived from the code registry with the flag table layered on top, so a fresh instance shows every
module at its declared default. A listing built from the table would show nothing at all on day one,
which is the state in which an operator most needs the screen.

## Scenarios

| #   | Class     | Expect                                                                                                                                                                                                                  |
| --- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | happy     | 200 — every declared feature, with no flag rows written                                                                                                                                                                 |
| S2  | forbidden | 403 — an admin without `features:manage`                                                                                                                                                                                |
| S3  | unauth    | 401 — no cookie                                                                                                                                                                                                         |
| L1  | locale    | 🔴 200 with `Accept-Language: fa`, then `en` — labels, descriptions and the new `groups` headings in Persian, then English, each with its `labelKey` or `descriptionKey` (`test/endpoint/admin/feature-labels.test.ts`) |
