---
kind: migration
action: none
---

The commerce migration `commerce__product_option_media` creates `commerce_product_option_media`,
one row per value of a product's option that is given images (#1347). It is new and empty: nothing is
backfilled, no existing table is altered or locked. The images are attachments of that row, so an
image a product shows is one the media library refuses to delete unforced. Nothing to do before or
after the upgrade.
