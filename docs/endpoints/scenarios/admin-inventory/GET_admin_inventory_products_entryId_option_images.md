---
id: GET /admin/inventory/products/{entryId}/option-images
auth: admin
feature: "—"
permission: inventory.view
test: test/endpoint/admin/product-option-images.test.ts
dependsOn:
  - PUT /admin/inventory/products/{entryId}/option-images
settings: []
i18n: n/a
notes: "Every value of a product's options that has images, by option then value. The storefront reads the same images on the product page, under options[].values[].images."
---

# GET /admin/inventory/products/{entryId}/option-images — scenarios

- **Auth:** admin · **Permission:** `inventory.view` (reachable from `settings:manage` and from the tiers that read `inventory` (`orders:manage`, `order_desk:author`, see `legacy-aliases.ts`), #1033)
- **Test:** `test/endpoint/admin/product-option-images.test.ts`

## What the product screen shows beside its variants

Every value that has images, each with its images in order, as full asset objects so the panel can
show a thumbnail without a second call (#1347). A value whose images were all removed is not listed.
The path takes the entry id the product editor holds and answers for the product's translation group,
so every sister answers the same.

| #   | Given / When                                    | Then                                                                  | Class     |
| --- | ----------------------------------------------- | --------------------------------------------------------------------- | --------- |
| S1  | images on `colour` = `black` and `size` = `m`   | 200; `optionImages` lists both, by option then value, images in order | happy     |
| S3  | read through another translation of the product | 200; the same list                                                    | happy     |
| S7  | an entry that is not a product; a guest         | 404; 401                                                              | unauth    |
| S9  | 🔒 an operator of another organisation          | 404                                                                   | ownership |

**Not applicable:** `validation` (a path id only), `round-trip` (the write's own S2 reads it back
here), `feature-gate`, `locale`, `list` (bounded by the options a type declares), `pii`.
