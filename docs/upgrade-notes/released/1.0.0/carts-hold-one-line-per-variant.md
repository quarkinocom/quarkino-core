---
kind: migration
action: none
---

`20261006165117_cart_one_line_per_unit` drops the unique index that held a cart to one line per
product, `cart_lines_cart_id_product_entry_id_key`. A cart is now held to one line per unit, by the
index that was already there (`cart_lines_one_line_per_unit`), so two variants of one product can sit
in one basket.

- A product without variants has one unit, so its cart still holds it once.
- A line written before lines named a unit has none. Those rows are still held to one per product,
  by a new partial index, `cart_lines_one_unitless_line_per_product`, created before the old one is
  dropped.
- No row is changed.
