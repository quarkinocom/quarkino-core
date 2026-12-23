---
id: GET /reference/countries/{code}/provinces
auth: public
feature: "—"
test: test/endpoint/reference/provinces-shape.test.ts
dependsOn:
  - GET /reference/countries
settings: []
i18n: names are seeded in English; a place with a translated name (PUT /admin/divisions/{id}/translations/{locale}) is answered in the request locale (F-227), else the default language, else the base name
notes: "404 (unknown country) and [] (no subdivisions) are DIFFERENT answers — AC 5."
---

# GET /reference/countries/{code}/provinces — scenarios

- **Tier:** 2 (derived by the inventory)
- **Auth:** public
- **Depends on:** `GET /reference/countries` — a client picks a code there and asks here.
- **Test:** `test/endpoint/reference/provinces-shape.test.ts`

## The distinction AC 5 is about

**An unknown country is 404. A known country with no subdivisions is `{ provinces: [] }`.** Collapsing
them would make an address form unable to tell "we do not ship there" from "that country has no
regions to pick" — and the second is a perfectly normal state for a city-state or a small nation.

The lookup reads two different places, which is worth knowing: existence comes from `Country`, the
list comes from the **division tree** (M54 T54.8 replaced a flat `Province` table). Both uppercase the
code, so `it` and `IT` behave the same.

A subdivision's `code` is its ISO 3166-2 value where it has one and its **division id** where it does
not — the fallback fires only for a place an operator added through the panel, which the flat table
could not hold at all.

| #   | Given / When                             | Then                                                   | Class     |
| --- | ---------------------------------------- | ------------------------------------------------------ | --------- |
| S1  | a country with subdivisions              | 200, each row `{ id, code, name }` and nothing else    | happy 200 |
| S2  | the same request in lower case           | identical answer — the code is case-insensitive        | happy 200 |
| S3  | a country genuinely without subdivisions | 200 with `provinces: []`                               | edge      |
| S4  | an unknown country code                  | 404 in the standard envelope — distinguishable from S3 | notfound  |
| S5  | a country whose tree holds deeper places | only PROVINCE-level rows, never everything inside it   | contract  |
| S6  | the returned order                       | by name — part of the contract, not an accident        | list      |
| S7  | a retired province                       | left out; the addresses that name it keep it           | list      |

**Round-trip:** not applicable — read-only.

**Perf:** benchable, tier 2 — `good: 80ms`, `great: 40ms`.
