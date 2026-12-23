---
id: GET /reference/divisions
auth: public
feature: "—"
test: test/endpoint/reference/divisions-public.test.ts
dependsOn:
  - GET /reference/countries/{code}/provinces
settings:
  - address_division_depth
i18n: names, ancestors included, in the request locale, else the default language, else the base name (as F-227 does for the provinces)
notes: "Only visible places: active, under active ancestors. A retired parent is 404, so a form never lists the children of a place it may not offer."
---

# GET /reference/divisions — scenarios

- **Tier:** 2 (derived by the inventory)
- **Auth:** public
- **Depends on:** `GET /reference/countries/{code}/provinces` — its `id` is the first `parentId`.
- **Test:** `test/endpoint/reference/divisions-public.test.ts`

## A form walks the tree one list at a time

The address form shows the provinces, then this list for the chosen province, then this list again for
the chosen city, down to the depth `address_division_depth` asks for. `hasChildren` tells it whether
there is a next list at all, so a country whose tree stops early never shows an empty select.

## Only what the address check accepts

A retired place, and everything under it, is left out. Retiring does not touch the children's own
flag, so this is a read rule (`division-public.repository.ts`, `VISIBLE`), the same one the search
and the by-id read use. An address naming a place this list never offered would be refused by
`geo.retired`; the two cannot disagree.

| #   | Given / When                                             | Then                                                                              | Class      |
| --- | -------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------- |
| S1  | a province's id                                          | 200; its cities in the operator's order, `hasChildren` each, ancestors root first | happy      |
| S2  | 🔴 one child retired, another's only child retired       | the retired one left out; the other's `hasChildren` is false                      | list       |
| S3  | a retired parent · a place under one · an unknown id     | 404 each                                                                          | notfound   |
| S4  | no `parentId` · an unknown parameter                     | 400 each                                                                          | validation |
| S5  | `?locale=fa`, a city with a Persian name and one without | the Persian name, and the base name for the other; an ancestor's too              | locale     |

**Round-trip:** not applicable — read-only. **Cache:** `public, max-age=3600`, varying by language.

**Not applicable.** `auth`, `forbidden` (public), `conflict`, `feature-gate`, `pii` (a place names
nobody), `ratelimit` (the instance's global limit, as every public read).

**Perf:** benchable, tier 2.
