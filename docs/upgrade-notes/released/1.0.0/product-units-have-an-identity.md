---
kind: migration
action: none
---

`20261006151623_product_unit_identity` adds two columns to `product_units` and two unique indexes,
ahead of product variants (M79):

- `option_signature`, the unit's combination of option values in one canonical text. It is filled
  from `option_values` for every existing row; a product's own unit has none and holds `''`.
- `retired_at`, null on every existing row. A variant is retired rather than deleted, so the orders
  and stock movements that name it keep their row.
- Among the units that are not retired, a product holds each combination once, and an organisation
  holds each `code` once.

A product's own unit copied the product's reference as its code when it was first used, and the
copy was not kept afterwards. Where a product has since changed its reference and another product
took the old one, two units hold the same code. The migration clears the copy on the unit whose
product no longer carries it; the products and their references are untouched.

It then checks both rules before it changes the table. If two units of one organisation still share
a code, or two units of one product hold the same combination, it stops with a message that says
which rule, and leaves every row as it was. No route has written either case, so this is not
expected on an instance that was only operated through the API.
