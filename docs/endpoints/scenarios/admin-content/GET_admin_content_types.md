---
id: GET /admin/content-types/
auth: admin
feature: "—"
test: test/endpoint/admin/content-types.test.ts
dependsOn:
  - POST /admin/content-types/
settings: []
i18n: per-locale
notes: "Unlike the field picker, this list does NOT hide inactive types — `isActive` is returned, not filtered on."
---

# GET /admin/content-types/ — scenarios

- **Auth:** admin · **Permission:** `content_types.list`
- **Depends on:** `POST /admin/content-types/`
- **Test:** `test/endpoint/admin/content-types.test.ts`

## The asymmetry with the field picker, which is the thing to get right

`GET /admin/content-fields/` defaults to hiding deactivated rows and takes `includeInactive` to show
them. **This list does neither.** There is no `includeInactive` parameter and no `isActive` default in
`listContentTypeDefs`; a deactivated type is returned like any other, with `isActive: false` on it.

That is coherent — a field picker exists to offer choices, and this list exists to administer types,
including the retired ones — but the two sit side by side in the same area and read as if they should
behave alike. A reader who assumes the field-picker rule holds here will conclude that deactivating a
type hides it from the admin, and be wrong. S3 pins the actual behaviour.

## The filter that exists, and the one that does not

`kind` is the only domain filter, enumerated `COLLECTION | SINGLETON | BLOCK`, so an unknown value is
a 400 rather than an empty page — the difference between "nothing matched" and "you asked wrongly",
which is worth a scenario. Pagination and sort come from the shared list contract, and
`listContentTypesQuerySchema` declares `additionalProperties: false`.

## `name` is translated here and `key` never is

`listContentTypeDefs` batches a `loadEntityTranslations("contentType", …)` and resolves each row's
`name` for the requested locale (M28 T28.8), falling back to the instance default. `key` is canonical
and is never translated — it is what public routes resolve by. Measured: `?locale=fa` returns
`مقاله` with `Content-Language: fa`, and an unknown locale degrades to the authored name with a 200
rather than erroring.

So `locale` is a live class for this endpoint, not an `n/a`. The neighbouring field picker has no such
behaviour — a field's translated label comes from `GET /admin/field-metadata/content/{key}` — which is
the second way these two lists differ while looking alike.

## The list row is not the record

The list deliberately omits the heavy `fields` array, and also omits **`searchable`**, which
`GET /{id}` does return and which `POST` and `PATCH` both accept. Nothing is wrong with that — the
list is a directory — but it means a panel cannot show the search flag in a table without a call per
row. Recorded rather than filed: it is a shape decision, and the endpoint that has the value is one
hop away.

## Lenses

- **operator** — claimed an admin needs to find a retired type to reactivate it. Served, because
  nothing is filtered; the claim is what made the asymmetry above worth writing down.
- **ui** — claimed one screen needs the total to page. Served: `total`, `page`, `pageSize` required.
- **super-admin** — instance-wide, no organisation column, checked against the leakage matrix.
- **customer / ux** — dismissed. Admin-only, no user object, single call.

| #   | Given / When                                                 | Then                                                                    | Class      |
| --- | ------------------------------------------------------------ | ----------------------------------------------------------------------- | ---------- |
| S1  | three types of two different kinds                           | 200; all three returned with `total: 3`                                 | happy      |
| S2  | `?kind=SINGLETON` over the same data                         | 200; only the singleton, `total: 1` — a different input                 | happy      |
| S3  | 🔴 one of the types deactivated                              | still returned, with `isActive: false` — unlike the field picker        | list       |
| S4  | no types at all                                              | 200 `{ contentTypes: [], total: 0 }` — an empty set, not a 404          | list       |
| S5  | `pageSize=2` over three, then page 2                         | 2 then 1; `total: 3` on both; the union is all three, none served twice | list       |
| S6  | `page` far beyond the end                                    | 200, empty page, true `total` — never a 404                             | list       |
| S7  | `page=0`; then `pageSize=99999`; then `bogus=1`              | 400 `REQUEST_VALIDATION` each, naming the parameter                     | validation |
| S8  | `?kind=NOPE`                                                 | 400 naming `kind` — an unknown kind is a bad request, not an empty page | validation |
| S9  | no cookie; then a garbage token                              | 401 both times                                                          | unauth     |
| S10 | an admin holding `media:manage`; then a customer             | 403 both times                                                          | forbidden  |
| S11 | 🔴 a type with a `fa` name translation, read at `?locale=fa` | the fa `name`, `Content-Language: fa`, and `key` unchanged              | locale     |
| S12 | the same at `?locale=zz`                                     | 200 with the authored name — an unknown locale degrades, never a 500    | locale     |

**Not applicable:** `round-trip` (read-only), `notfound` (a collection is empty, never missing),
`conflict`, `ownership` (no owner column), `feature-gate` (unflagged), `pii` (no user object),
`ratelimit` (admin default only).
