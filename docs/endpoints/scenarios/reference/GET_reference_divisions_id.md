---
id: GET /reference/divisions/{id}
auth: public
feature: "—"
test: test/endpoint/reference/divisions-public.test.ts
dependsOn:
  - GET /reference/divisions
settings: []
i18n: the place and its ancestors in the request locale, else the default language, else the base name
notes: "Prefills an address form from a stored `divisionId`. A retired place is 404 here, though the address that names it keeps it."
---

# GET /reference/divisions/{id} — scenarios

- **Tier:** 2 (derived by the inventory)
- **Auth:** public
- **Depends on:** `GET /reference/divisions` — where the id was picked.
- **Test:** `test/endpoint/reference/divisions-public.test.ts`

## Prefilling a form

An address stores one id, the deepest place picked. This read gives back the whole line above it,
root first, so the form can set each of its selects.

| #   | Given / When                                                       | Then                                                                                                           | Class                 |
| --- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | a neighbourhood, `?locale=fa`                                      | 200; `{ id, level, name, isoCode, hasChildren, ancestors }` and nothing else, ancestors in Persian where named | happy · locale        |
| S2  | a retired place · one under it · an unknown id · a 65-character id | 404 · 404 · 404 · 400                                                                                          | notfound · validation |

**Round-trip:** not applicable — read-only. **Cache:** `public, max-age=3600`.

**Not applicable.** `auth`, `forbidden`, `conflict`, `feature-gate`, `pii`, `ratelimit`.

**Perf:** benchable, tier 2.
