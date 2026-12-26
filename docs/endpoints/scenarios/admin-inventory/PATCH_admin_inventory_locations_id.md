---
id: PATCH /admin/inventory/locations/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/stock-locations.test.ts
dependsOn:
  - GET /admin/inventory/locations
settings: []
perf:
  notBenchable: "a rare settings write"
i18n: error messages only
notes: "Retired, not deleted: the ledger names it. Refused for the default one, one that holds stock, one being counted. Experimental."
---

# PATCH /admin/inventory/locations/{id} — rename, retire, bring back

- **Auth:** admin (`inventory.config` ← `settings:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/stock-locations.test.ts`

Retiring takes the location out of the pickers and refuses it as a destination. The row is locked while its
stock is summed, and a transfer reads its destination under a lock, so neither can miss the other.

## Not applicable

- **pagination**, **ratelimit**, **locale** (a location's name has one language), **pii** (a place, not a
  person).

## Scenarios

| #   | Given / When                                                                                      | Then                                                                                         | Class                             |
| --- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------- |
| S5  | another organisation's location                                                                   | 404                                                                                          | `ownership`                       |
| S6  | renamed; retired holding stock, then empty; a transfer into it; brought back; a change of nothing | 200; 409 with `details.units`, then 200; 409 `inventory.location_retired`; 200; no audit row | `happy`, `conflict`, `round-trip` |
| S7  | the default one; one being counted                                                                | 409 `inventory.location_is_the_default`; 409 `inventory.location_being_counted`              | `conflict`                        |
| S8  | 🔴 stock being written into it as it is retired                                                   | the retirement waits, and is refused                                                         | `concurrency`                     |
| S9  | no session                                                                                        | 401                                                                                          | `unauth`                          |
