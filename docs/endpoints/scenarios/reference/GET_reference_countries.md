---
id: GET /reference/countries
auth: public
feature: "—"
test: test/endpoint/reference/countries.test.ts
dependsOn: []
settings: []
i18n: names are seeded in English
notes: "isEu drives the EU-free-shipping rule, so the flag is money-critical, not decorative."
---

# GET /reference/countries — scenarios

- **Tier:** 2 (derived by the inventory)
- **Auth:** public
- **Depends on:** nothing. Reference data, seeded.
- **Test:** `test/integration/reference.test.ts`

## Why the boring endpoint is not a boring endpoint

`isEu` is read by the EU-free-shipping rule. A wrong flag is not a wrong label on a dropdown — it is
a shipping charge that should not have been made, or one that should have been. It is also the reason
`country-state-city` (GPL-3.0) was dropped for a permissive source in M54 (#711): the data behind
this list had a licensing problem that the list itself gave no hint of.

So the assertion that matters is **the count of EU members**, pinned, rather than "the list is not
empty".

| #   | Given / When                | Then                                                  | Class       |
| --- | --------------------------- | ----------------------------------------------------- | ----------- |
| S1  | a guest requests the list   | 200, ~250 countries, each with `code`, `name`, `isEu` | happy 200   |
| S2  | the EU members are counted  | exactly 27                                            | contract    |
| S3  | the seed runs a second time | the counts do not move                                | idempotence |
| S4  | any guest                   | 200, and `cache-control` allows a day                 | contract    |

**Round-trip:** not applicable — read-only.

**Perf:** benchable, tier 2 — `good: 80ms`, `great: 40ms`. It returns ~250 rows on every call, so
this is the bundle's only endpoint whose payload size is worth watching.
