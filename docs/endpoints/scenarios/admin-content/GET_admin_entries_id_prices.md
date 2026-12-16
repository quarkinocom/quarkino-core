---
id: GET /admin/entries/{id}/prices
auth: admin
feature: "—"
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - PUT /admin/entries/{id}/prices
  - POST /admin/entries/
settings: []
i18n: error messages only
notes: "Returns the entry's base price alongside the paginated rows, on every page — the base is a scalar on the entry, not a row in the set. Ignores per-entry visibility (#867)."
---

# GET /admin/entries/{id}/prices — scenarios

- **Auth:** admin · **Permission:** `content_types.view`
- **Depends on:** `PUT /admin/entries/{id}/prices`, `POST /admin/entries/`
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`

## The base price is not a row, and that is why it survives pagination

The response carries `base` next to `prices`, and `base` is read off the entry's own `data`:

```ts
return {
  prices: rows.map(toDTO),
  // The entry's own base price is a scalar on the entry, not a row in the
  // paginated set — it is returned whole on every page.
  base: readBasePrice((entry.data ?? {}) as Record<string, unknown>),
  ...pageMeta(total, page),
};
```

That is the correct arrangement and it is worth a scenario of its own, because the tempting
alternative — synthesising a base row and paginating it with the others — would put the fallback
price on page 1 and nowhere else. The authoring screen needs "EUR 1,200.00 (base)" beside whatever
page it is looking at. A test that only ever reads page 1 cannot tell the two designs apart, so the
list scenario here asks for page 2 of a three-row set and asserts `base` is still populated.

## What the list contract will and will not take

`entryPriceListContract` declares `currencyCode` and `createdAt` sortable and nothing else, so a
plausible-looking `?sort=amountMinor` is a 400 that names the permitted set. There is no `order`
parameter — direction is the `-` prefix on `sort`, which is the instance-wide convention from #544
and the thing most likely to be guessed wrong by someone writing a client.

## Not applicable

- **round-trip** — a read.
- **conflict**, **feature-gate**, **ratelimit** — no create, no flag, no limiter on the admin surface.
- **pii** — the payload is money and currency codes; no user is reachable from it.
- **locale** — error messages only; a price carries no translatable text.

## Scenarios

| #   | Given / When                                               | Then                                                                              | Class                 |
| --- | ---------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------- |
| S1  | An entry with authored EUR and USD rows                    | 200, both rows, ordered by currency code                                          | `happy`               |
| S2  | An entry with no authored rows at all                      | 200, `prices: []`, `total: 0`, and `base` still populated                         | `happy` · `list`      |
| S3  | Three rows, `?page=2&pageSize=2`                           | 200, one row, `total: 3`, and `base` present on the second page too               | `list`                |
| S4  | `?sort=-currencyCode`, then `?sort=amountMinor`            | 200 descending, then 400 `REQUEST_VALIDATION` naming `sort` and the permitted set | `list` · `validation` |
| S5  | `?createdAtFrom=<tomorrow>`                                | 200 and an empty set — a filter that matches nothing is not an error              | `list`                |
| S6  | No cookie, then a garbage token                            | 401 both times, standard envelope                                                 | `unauth`              |
| S7  | An admin holding `media:manage` only                       | 403, and the body discloses nothing about the entry                               | `forbidden`           |
| S8  | An entry id that does not exist, and a soft-deleted entry  | 404 both, `entry.not_found`                                                       | `notfound`            |
| S9  | An operator holding none of the entry's `visibleToRoleIds` | should be 404; today 200 — **skipped, #867**                                      | `ownership`           |
