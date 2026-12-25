---
id: GET /admin/gift-packaging/{id}
auth: admin
feature: cart
test: test/endpoint/admin/gift-packaging.test.ts
dependsOn: [POST /admin/gift-packaging/]
settings: []
i18n: error messages only
notes: "One wrapping, as the list shows it. An id in another organisation is a 404, as an unknown one."
---

# GET /admin/gift-packaging/{id} — one wrapping

- **Tier:** 4 · **Auth:** admin (`shipping.view` ← `shipping:manage`)
- **Test:** `test/endpoint/admin/gift-packaging.test.ts`

The screen opened by link reads the option it edits: the same shape as a row of the list, with its
`prices` and `missingCurrencies`.

| #   | Given / When                  | Then            | Class    |
| --- | ----------------------------- | --------------- | -------- |
| S4  | an option removed, read again | 404 `NOT_FOUND` | notfound |
| S5  | no session                    | 401             | unauth   |

**Not applicable:** `validation` (an id is the only input), `conflict`, `list`, `locale`, `pii`,
`ratelimit`, `round-trip`, `forbidden` (the capability is the list's, S5 there), `ownership`,
`feature-gate`.
