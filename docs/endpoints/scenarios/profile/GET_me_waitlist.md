---
id: GET /me/waitlist
auth: user
feature: catalog
test: test/endpoint/inventory/waitlist-account.test.ts
dependsOn:
  - POST /inventory/waitlist
settings: []
i18n: n/a
notes: "The account's own back-in-stock requests. A request an address made before signing in is not listed: nothing ties it to the account but the address."
perf:
  notBenchable: "a list of the caller's own rows, at most 200, two indexed reads"
---

# GET /me/waitlist — scenarios

- **Auth:** user · **Test:** `test/endpoint/inventory/waitlist-account.test.ts`

The account's open requests (not bought, not left), newest first, at most 200. Each names the unit, the product's
title (null where the product is gone), the address the restock will be written to (null for an account made by a
phone number, which is told by text and inbox), when it joined and when it was told.

| #   | Given / When                                                                | Then                                                                                           | Class     |
| --- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------- |
| S1  | the account waits for one unit                                              | 200 `{items:[{productUnitId,title,productId,slug,path,image,email,joinedAt,notifiedAt:null}]}` | happy     |
| S2  | 🔴 another account waits for another unit                                   | not listed                                                                                     | ownership |
| S3  | the account left the unit                                                   | `items: []`                                                                                    | list      |
| S4  | nobody signed in                                                            | 401                                                                                            | unauth    |
| S5  | a product with a picture and a path pattern                                 | `productId`, `slug`, `image` as on its card, `path` as in the sitemap                          | happy     |
| S6  | 🔴 the product a draft, deleted, or behind an entitlement the account lacks | the row stays; `productId`, `slug`, `path` and `image` are null                                | pii       |

**Not applicable.** `validation`, `notfound`, `conflict`, `ratelimit`, `feature-gate` beyond the module's `catalog`,
`locale` (the title is the product's own), `pii` (the caller's own address only), `forbidden` (any account).
