---
kind: migration
action: required
---

Only an instance where an organisation has set its own `storefront_url` has something to do.

The instance's sitemap (`/seo/sitemap*` without a storefront key) **no longer lists the pages of an organisation that has an
address of its own**: a sitemap may name only pages of its own site. A marketplace will see its sitemap get shorter by the
pages of those shops. Its main site still serves them. They are listed in that organisation's own sitemap, which its storefront
gets by sending its key to `/seo/sitemap*` and `/seo/robots`. So give each such organisation a storefront key, let its site pass
`/seo/*` on with the key, and hand its `sitemap.xml` to the search engines.

`robots_allow` and `robots_disallow` may now be set for one organisation. `20270301090200_organization_sitemaps` makes the
table of the organisations' documents. The release before starts and serves on the upgraded database, with one sitemap for
everybody.
