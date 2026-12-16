---
id: GET /admin/content-fields/
auth: admin
feature: "—"
test: test/endpoint/admin/content-fields.test.ts
dependsOn:
  - POST /admin/content-fields/
settings: []
i18n: error messages only
notes: "The content-type builder's field picker. `includeInactive` is the ONLY thing separating a retired field from a live one."
---

# GET /admin/content-fields/ — scenarios

- **Auth:** admin · **Permission:** `content_types.list`
- **Depends on:** `POST /admin/content-fields/`
- **Test:** `test/endpoint/admin/content-fields.test.ts`

## The picker, and the one flag that decides what an operator can still choose

This is what the content-type builder reads to offer an operator a field. `includeInactive` defaults
to **false**, and the default is the product decision: a retired field stays in the database so
historical entries keep meaning, and stays out of this list so nobody attaches it to something new.
`listContentFieldsPage` spreads the flag **after** the caller's filter —

```ts
const where = { ...(filter ?? {}), ...(includeInactive ? {} : { isActive: true }) };
```

— so a caller cannot smuggle `isActive: false` past the default through the list contract's filter
keys.

**The first version of this paragraph was wrong, and the sabotage run is what said so.** It claimed
the spread order was the guarantee. Reversing the two spreads and running the whole file left it
**green**, because the list contract's allow-list emits `sort`, `ids`, `notIds` and the `createdAt`
range — and nothing named `isActive`. Today the guarantee is the **allow-list**: the parameter is not
expressible, so there is nothing for the default to lose an argument with. The spread order is the
second line of defence, and it currently defends against nothing a caller can reach.

That is worth keeping and worth testing anyway, because the day someone adds an `isActive` filter to
this list — an obvious, useful thing to want — the order becomes the only thing standing between a
retired field and the picker. S8 pins it: injecting a filter that does reach the key turns S8 red and
nothing else in the file.

## Pagination is the shared contract, not this endpoint's own

`page`, `pageSize` and the ascending list contract come from `paginationQueryProperties` and
`ascendingListQueryProperties`, and `listContentFieldsQuerySchema` declares
`additionalProperties: false`. So the bounds and the unknown-parameter refusal are inherited, and the
rows below assert them here because the endpoint is the thing a caller meets — but they belong to
`_meta/list-pagination-contract.test.ts`, which is where a regression would be caught for every list
at once. Measured: `page=0` → 400 naming `page`, `pageSize=99999` → 400 naming `pageSize`,
`bogus=1` → 400 naming `bogus`.

## Lenses

- **operator** — claimed the picker should say _why_ a field is missing when it has been deactivated.
  Dismissed: `includeInactive=true` answers it in one call, and the row is unchanged either way.
- **ui** — claimed one screen needs the total to page. Already served: the response requires
  `total`, `page`, `pageSize`.
- **super-admin** — claimed the catalogue is instance-wide. Confirmed against the leakage matrix:
  `ContentFieldDefinition` carries no organisation column and is not in `scoped-tables.ts`. No
  cross-tenant row.
- **customer** — dismissed; admin-only surface, no user object in the payload.

| #   | Given / When                                            | Then                                                                                 | Class      |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------- |
| S1  | three fields, one of them deactivated                   | 200; two rows, `total: 2`, and the deactivated key is absent                         | happy      |
| S2  | the same data with `includeInactive=true`               | 200; all three rows, `total: 3` — a different input, a different answer              | happy      |
| S3  | no fields at all                                        | 200 `{ fields: [], total: 0 }` — an empty set, not a 404                             | list       |
| S4  | `pageSize=2` over three fields, then `page=2`           | 2 rows then 1; `total: 3` on both; no row appears twice across the two pages         | list       |
| S5  | `page=0`; then `pageSize=99999`                         | 400 `REQUEST_VALIDATION` naming `page`, then `pageSize`                              | validation |
| S6  | `page` far beyond the end                               | 200 with an empty `fields` and the true `total` — never a 404                        | list       |
| S7  | `bogus=1`                                               | 400 `REQUEST_VALIDATION` naming `bogus` — the schema is `additionalProperties:false` | validation |
| S8  | 🔴 a deactivated field, asked for **by id** and by sort | still absent, `total: 0`; `includeInactive=true` with the same id finds it           | list       |
| S9  | no cookie; then a garbage token                         | 401 both times                                                                       | unauth     |
| S10 | an admin holding `media:manage`; then a customer        | 403 both times                                                                       | forbidden  |

**Not applicable:** `round-trip` (read-only), `notfound` (a collection is empty, never missing),
`conflict`, `ownership` (no owner column), `feature-gate` (unflagged), `pii` (no user object),
`locale` (labels are echoed as authored; the translated picker is
`GET /admin/field-metadata/content/{key}`), `ratelimit` (admin default only).
