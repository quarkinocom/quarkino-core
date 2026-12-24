---
id: GET /reference/divisions/search
auth: public
feature: "—"
test: test/endpoint/reference/divisions-public.test.ts
dependsOn:
  - GET /reference/countries
settings: []
i18n: matches every name in every locale, folded (Arabic and Persian letter forms, digits, accents, spaces, ZWNJ); answers in the request locale
notes: "A scope is required: `country`, or `within` a place. A search over the whole world's tree answers one name with every place of that name."
---

# GET /reference/divisions/search — scenarios

- **Tier:** 2 (derived by the inventory)
- **Auth:** public
- **Depends on:** `GET /reference/countries` — the country to search inside.
- **Test:** `test/endpoint/reference/divisions-public.test.ts`

## A customer types the start of their city

The same normaliser as the admin search, in the database: `شمير` finds `شمیران`, `tehran` finds
`Tehrān`. A place whose name starts with the query comes first, then the shallower, then by name.
Every hit carries its ancestors, so two places of one name are told apart.

| #   | Given / When                                                           | Then                                                                           | Class      |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | `q=teh&country=IR`                                                     | 200; the province, then the city                                               | happy      |
| S2  | a city that starts with the query and a province that only contains it | the city first                                                                 | list       |
| S3  | `within` a province · `country=IT` for an Iranian name                 | only places inside it · nothing                                                | list       |
| S4  | a Persian query with an Arabic yeh                                     | the Persian name is found and served                                           | locale     |
| S5  | 🔴 a retired city                                                      | neither it nor its neighbourhoods are found                                    | list       |
| S6  | no scope · `within` outside `country` · no `q` · a 101-character `q`   | 400 `geo.search_scope_required` · 400 `geo.within_outside_country` · 400 · 400 | validation |
| S7  | a country the tree has no node for · `within` a retired place          | 404 each                                                                       | notfound   |
| S8  | `q=%`                                                                  | 200, `total` 0 — punctuation is stripped, no wildcard reaches `LIKE`           | validation |

**Round-trip:** not applicable — read-only. **Cache:** `public, max-age=3600`.

**Not applicable.** `auth`, `forbidden`, `conflict`, `feature-gate`, `pii`, `ratelimit` (the global
limit).

**Perf:** benchable, tier 2. The trigram index on `search_text` serves the match.
