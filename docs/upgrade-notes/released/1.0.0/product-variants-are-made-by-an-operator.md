---
kind: module
action: none
---

An operator can now give a product variants: one unit per combination of the options its product
type offers, each with its own code, stock and price override. Three admin routes create, edit and
retire them, and the price route accepts the unit a price is for.

- A product without variants is unchanged: it has its one unit and is sold as before.
- The first variant created for a product is that unit, given its option values. Its id, its stock
  and everything sold under it are kept.
- A product with a variant has no unit of its own, and is bought one variant at a time: the cart
  takes the variant's `productUnitId`, and answers 422 `cart.variant_required` without it. A
  storefront must send it before a shop creates its first variant.
- Each variant is held, sold and restocked on its own, and is charged its own price where it has
  one, else the product's.
- The admin units list no longer creates a unit for a product that already has variants, retired or
  not.
- Stock is recorded per unit from the admin API, by one of the shop's declared stock reasons. A
  variant created after the first starts with no stock and is not offered until some is recorded.
- On a product with variants, the `availability` field of the product is no longer an input: it
  reads the best of the product's variants, and an edit of it is put back.
- The product read lists a product's options and its variants on sale, with each variant's price and
  availability, and a product card carries a price range where its variants' prices differ. A
  product without variants reads as before.
- The structured data of a product with variants is a `ProductGroup`.
- Variants can be exported and imported as `catalog.units`. A file creates variants and sets their
  position and whether their quantity is counted; it does not change which combination an existing
  variant is, and it neither retires a variant nor brings one back.
