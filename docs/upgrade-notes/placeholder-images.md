---
kind: env
action: none
---

A recipe's placeholder images are real files from this release, and media storage has to work when a
recipe that names one is applied: `corporate-site`, `shop` or `showcase`, by `quarkino install --recipe`
or `quarkino recipe apply`. With `MEDIA_STORAGE_MODE=in_process`, `MEDIA_LOCAL_ROOT` must be a directory
that command can write; with `direct`, the `S3_*` values must be real. They are stored before the recipe's
first step, so a storage that refuses leaves nothing of the recipe applied, and the command names the
image and the reason. Nothing changes for an instance that applies no recipe.

An instance installed before this release may hold up to three media records with no file (`logo.png`,
`hero.png`, `product.png`), and its logo and favicon may point at one. Their addresses answered 500 and now
answer 404. After the upgrade, `quarkino doctor` names every media record without a file (`media files`, a
warning). For each: choose another image where it is used (the logo and the favicon are settings, and empty
is a fine value), then delete it in the media library.

`ADMIN_APP_URL` has a second use: when it is set, the link that confirms an operator's new email address
lands on the panel, at `{ADMIN_APP_URL}/account`. Unset, it lands on the storefront, as before.
