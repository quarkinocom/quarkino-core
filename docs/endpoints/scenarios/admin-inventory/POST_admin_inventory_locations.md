---
id: POST /admin/inventory/locations
auth: admin
feature: "—"
test: test/endpoint/admin/stock-locations.test.ts
dependsOn:
  - GET /admin/inventory/locations
settings: []
perf:
  notBenchable: "a rare settings write"
i18n: error messages only
notes: "In the acting organisation, never the default one. The key is chosen once. Experimental."
---

# POST /admin/inventory/locations — a second place to keep stock

- **Auth:** admin (`inventory.config` ← `settings:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/stock-locations.test.ts`

An organisation had the default location the install gives it and no other, so no transfer could succeed (#341).
The unique index decides a race for a key.

## Not applicable

- **pagination**, **ratelimit**, **locale** (a location's name has one language), **pii** (a place, not a
  person).

## Scenarios

| #   | Given / When                                                                                               | Then                                                                           | Class                                 |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------- |
| S4  | a key and a name                                                                                           | 201, listed, a transfer moves stock into it; audited                           | `happy`, `round-trip`                 |
| S5  | one key twice at once; a key taken; a key that is no key, a blank name; another organisation, the same key | 201 and 409; 409 `inventory.location_key_taken`; 400; 201 in that organisation | `conflict`, `validation`, `ownership` |
| S9  | a role without the capability; no session                                                                  | 403; 401                                                                       | `unauth`                              |
