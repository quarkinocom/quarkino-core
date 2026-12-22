---
id: PUT /admin/inventory/products/{entryId}/option-images
auth: admin
feature: "—"
permission: inventory.config
test: test/endpoint/admin/product-option-images.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "Images hang off an option's value (colour = black), not off each variant: every black variant shows them. An image set here is in use, so the media library refuses to delete it unforced."
---

# PUT /admin/inventory/products/{entryId}/option-images — scenarios

- **Auth:** admin · **Permission:** `inventory.config` (reachable from `settings:manage` and from `inventory_config:manage`, #1033)
- **Test:** `test/endpoint/admin/product-option-images.test.ts`

## One value's images, replaced whole

The body names an option of the product type that a variant may vary by (`variantOption`), one value
of its list, and the images in the order a storefront shows them (#1347). The list replaces what the
value had: reordering is sending them in the new order, and an empty list removes them. A value no
variant has yet is allowed, so the photographs can be ready before the variant is. The value is
normalised as a variant's is, so the images find the variants that carry it.

The owner approved images per option value rather than per variant: a colour sold in five sizes is
photographed once. A per-variant override does not exist.

## Kept where the media library can see them

The images are attachments of one row per value (`ProductOptionMedia`, owner type
`product_option_media`). That is the register the library's deletion guard reads: while a value shows
an image, `DELETE /admin/media/{id}` is a 409 and `GET /admin/media/{id}/usages` names the row; forced,
the attachment goes with the asset and the value shows the images that remain (D1). The row itself is
kept once made, even emptied, so a removal never races a write that is filling it again.

| #   | Given / When                                                                                                                  | Then                                                                                                      | Class      |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | two images for `colour` = `black`, then one for `size` = `m`                                                                  | 200 with every value's images, by option then value, in the order given; attachments written; audited     | happy      |
| S2  | the same value reordered, replaced, then given an empty list                                                                  | 200 each, the list exactly as sent; empty removes every attachment, the row stays; audited before → after | round-trip |
| S3  | set through one translation of the product, for a value no variant has; read through another                                  | 200; the same images through every sister                                                                 | happy      |
| S4  | an option a variant may not vary by; an undeclared one; a value outside the list                                              | 422 `inventory.option_not_declared` on `option`, twice; 422 on the option's own key; nothing written      | validation |
| S5  | a document, a private image, another organisation's image, an unknown id                                                      | 422 `inventory.option_image_invalid` on `assetIds` each; the value keeps the images it had                | validation |
| S6  | no `assetIds`; no `option`; an id twice; 21 ids; an undeclared property                                                       | 400 each                                                                                                  | validation |
| S7  | an entry that is not a product; no such entry; a guest; an admin with neither `settings:manage` nor `inventory_config:manage` | 404; 404; 401; 403; nothing written                                                                       | unauth     |
| S9  | 🔒 an operator of another organisation, with an image of their own                                                            | 404, and the product's images are unchanged                                                               | ownership  |
| D1  | an image a value shows is deleted from the library, then forced                                                               | 409 with the row among its usages; forced 204, its attachment gone, the value shows the rest              | conflict   |

**Not applicable:** `feature-gate` (inventory is always on with commerce), `locale` (values are stored
values, not labels), `list`, `pii`.
