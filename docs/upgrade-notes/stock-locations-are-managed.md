---
kind: migration
action: none
---

`20270215090000_commerce__stock_location_retired` adds a nullable column to `stock_locations`. No table is
rewritten, and no location changes: each stays in use until an operator retires it.
