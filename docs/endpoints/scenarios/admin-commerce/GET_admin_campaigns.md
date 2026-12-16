---
id: GET /admin/campaigns/
auth: admin
feature: "—"
test: test/endpoint/admin/campaigns.test.ts
dependsOn:
  - POST /admin/campaigns/
settings:
  - campaigns_max_discount_percent
i18n: error messages only
notes: "The only READ on this resource — there is no GET by id. `active` is the window, `isActive` is the switch, and the panel needs both."
---

# GET /admin/campaigns/ — every sale the shop has scheduled

- **Tier:** 4 · **Auth:** admin (`coupons.list` ← `coupons:manage`)
- **Test:** `test/endpoint/admin/campaigns.test.ts`

## There is no `GET /admin/campaigns/{id}`

Four routes: list, create, update, delete. Reading one campaign is not among them, so this list is the
only read on the resource and every write in this bundle verifies itself against the database or
against this endpoint. Worth stating rather than discovering: a reviewer looking for the missing
`notfound` scenarios of a read-by-id will not find them, because the endpoint does not exist.

## Two booleans that are not the same boolean

`isActive` is the switch an operator set. `active` is derived — `isActive && campaignActiveAt(row, now)`
— and answers whether the sale is in force this second. A campaign can be switched on and not applying,
which is the normal state of everything scheduled for next month.

The panel needs both, and S2 asserts all four combinations across four campaigns rather than trusting
one. A mapper that returned `isActive` under the name `active` would look correct on every campaign
with no window at all, which is most of them in a fresh install.

## Instance-wide by ruling, and asserted rather than assumed

`Campaign` is declared `global_` in `scoped-tables.ts`, with the reasoning recorded there: a marketing
campaign is the SHOP's, like the price lists and customer groups the same ruling kept instance-wide.
So there is no cross-organisation refusal to write here.

That absence is exactly what needs a scenario. On a single-organisation instance a list that was
never scoped and a list whose scoping was quietly dropped look identical, and the only way to tell
them apart is to act as a second organisation and assert the rows do **not** narrow. S7 does that.

## The default sort is composite, and the second term is load-bearing

`priority` descending, then `key` ascending. Two campaigns of equal priority have no defined order
without the tie-break, and a list whose order changes between page 1 and page 2 drops rows and repeats
others. S5 pins the tie-break by giving two rows the same priority — which a fixture with distinct
priorities would never exercise.

| #   | Given / When                                                              | Then                                                                                         | Class              |
| --- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------ |
| S1  | one live 15% campaign with a badge                                        | 200; the row carries `value: 1500` **and** the derived `percent: 15` and `active: true`      | happy              |
| S2  | 🔴 four campaigns: live, future, past, switched off                       | `active` is true, false, false, false; `isActive` still true on the future one               | happy + list       |
| S3  | no campaigns                                                              | 200 with `campaigns: []`, `total: 0`, `page: 1`                                              | list               |
| S4  | `?page=0`, `?pageSize=101`; then `?page=5` past the end                   | 400 for each bound; then 200 with `[]` and a truthful `total`                                | validation + list  |
| S5  | 🔴 three campaigns, two sharing a priority; then `?sort=value`            | priority desc then key asc — `bbb, aaa, ccc`; and `sort=value` is a 400, not a silent ignore | list               |
| S6  | one campaign back-dated to 2020; `?createdFrom=2021-01-01`                | one row **and** `total: 1` — the count is narrowed with the rows                             | list               |
| S7  | 🔴 acting as a second organisation via `x-organization`                   | the same list — a campaign is instance-wide, and the scoping was never dropped               | ownership          |
| S8  | no cookie; a garbage token; a customer; an admin without `coupons:manage` | 401, 401, 403, 403                                                                           | unauth + forbidden |

**Not applicable:** `round-trip` (no write), `conflict`, `notfound` (no id in the request),
`feature-gate` (the shop-wide `campaigns_enabled` rule gates the storefront resolver, not this list),
`locale` (`name` and `badgeLabel` are authored; M28 translates them on the storefront),
`pii` (no user object), `ratelimit` (admin default tier).
