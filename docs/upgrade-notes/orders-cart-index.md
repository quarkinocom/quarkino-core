---
kind: migration
action: none
---

`orders` gets an index on `cart_id`, built with `CREATE INDEX CONCURRENTLY`: orders are read and
written while it is built. The release before works with it as it did without.
