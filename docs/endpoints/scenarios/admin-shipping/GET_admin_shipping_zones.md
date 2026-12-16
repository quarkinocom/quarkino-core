---
id: GET /admin/shipping/zones
auth: admin
feature: "—"
test: test/endpoint/admin/shipping-zones-and-rates.test.ts
dependsOn:
  - POST /admin/shipping/zones
settings: []
i18n: error messages only
notes: "Five match dimensions, two of them added after this endpoint shipped. Instance-wide by ruling, so the absence of a tenant filter is asserted rather than assumed."
---

# GET /admin/shipping/zones — where the shop will ship

- **Tier:** 4 · **Auth:** admin (`shipping.list` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/shipping-zones-and-rates.test.ts`

## One capability, five permissions

`shipping.list`, `shipping.view`, `shipping.create`, `shipping.edit` and `shipping.destroy` all expand
from the single `shipping:manage` capability (`legacy-aliases.ts`). An operator who may read the zone
table but not change it is not expressible today, so every `forbidden` scenario in this bundle denies
all five together.

## Five dimensions, and two of them arrived late

A zone matches on `postcodePatterns`, `divisionIds`, `regionCodes`, `countryCodes` or `matchesUnion`.
`regionCodes` and `divisionIds` were both added after M29 shipped this endpoint, and a response that
silently dropped either would look complete — the zone would still list, with a name and a country.
S1 asserts all five on one row rather than the two that a fixture usually sets.

Since #852 each row also carries **`matchable`** — whether the zone has any of those five at all
(§6.6). New writes with none are refused, so a `false` here is a zone stored before that guard: it
lists normally, its rates list normally, and no customer is ever offered them. Publishing it beside
the dimensions is the same answer #904 gave for an unresolvable tax class and W6.17 for an unquotable
rate currency — an operator auditing this table could not otherwise tell a zone that serves nowhere
from one that serves everywhere.

## Instance-wide by ruling, which is why the absence needs a scenario

`ShippingZone`, `ShippingMethod` and `ShippingRate` are all `global_` in `scoped-tables.ts`: a zone is
the shop's, like the price lists and campaigns the same ruling kept instance-wide. There is therefore
no cross-organisation refusal to write here.

On a single-organisation instance a list that was never scoped and one whose scoping was quietly
dropped look identical. S6 acts as a second organisation and asserts the rows do **not** narrow, which
is the only way to tell the two apart.

## The tie-break is the half that fails silently

The default sort is `sortOrder` ascending, then `name`. Two zones sharing a `sortOrder` — the normal
state, since it defaults to 0 — have no defined order without the second term, and a list that
reorders between page 1 and page 2 drops rows and repeats others. S4 gives two zones the same
`sortOrder` on purpose; a fixture with distinct values would never exercise it.

| #   | Given / When                                                                   | Then                                                                                     | Class              |
| --- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 one zone filling all five match dimensions                                  | 200; every dimension returns, `divisionIds` and `regionCodes` included, plus `matchable` | happy              |
| S2  | no zones                                                                       | 200 with `zones: []`, `total: 0`, `page: 1`                                              | list               |
| S3  | `?page=0`, `?pageSize=101`, `?limit=50`; then `?page=7` past the end           | 400 for each; then 200 with `[]` and a truthful `total`                                  | validation + list  |
| S4  | 🔴 two zones sharing `sortOrder: 0` and one at `-5`; then `?sort=matchesUnion` | `Zulu, Alpha, Beta` — the name tie-break holds; and the unknown sort is a 400            | list               |
| S5  | one zone back-dated to 2020; `?createdFrom=2021-01-01`                         | one row **and** `total: 1` — the count narrows with the rows                             | list               |
| S6  | 🔴 acting as a second organisation via `x-organization`                        | the same list — instance-wide by ruling, and the scoping was never dropped               | ownership          |
| S7  | no cookie; a garbage token; a customer; an admin without `shipping:manage`     | 401, 401, 403, 403                                                                       | unauth + forbidden |

**Not applicable:** `round-trip` (no write), `conflict`, `notfound` (no id in the request),
`feature-gate`, `locale` (a zone name is authored, not translated), `pii`, `ratelimit` (admin default).
