---
id: GET /seo/site
auth: public
feature: "—"
test: test/endpoint/public/seo-and-sitemap.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Two JSON-LD nodes built from settings — the one SEO surface with nothing to exclude, because it describes the site rather than its pages."
---

# GET /seo/site — scenarios

- **Auth:** public, tokenless · **Test:** `test/endpoint/public/seo-and-sitemap.test.ts`, `test/endpoint/public/seo-two-shops.test.ts`

## What it is for

The site-wide structured data a storefront embeds in every page's `<head>`: an `Organization` node
and a `WebSite` node, built from settings, with the search action wired to the storefront's own
search URL.

It is the one endpoint in this bundle with no exclusion question. Everything else here answers "which
of our pages may a crawler know about"; this one describes the site itself, and every field in it is
already public by the time an operator has typed it into the panel.

## What the assertions are actually for

Two node types in a fixed order, each carrying its `@context` and an absolute `url`. That sounds like
restating the mapper, and it is not: JSON-LD is only useful if a consumer can parse it, and a node
missing `@context` or carrying a relative `url` is silently ignored by every consumer rather than
rejected. There is no error to observe, so the shape is the only thing that can be asserted.

## Coverage referenced rather than repeated

`test/integration/seo-site.test.ts` owns the settings mapping in detail — the logo resolved to a media
URL, social profiles as `sameAs`, and the rule that a missing optional field is **omitted** rather
than null-filled (a `null` in JSON-LD is a claim about the value, not an absence).

## Not applicable

`validation` (no parameters), `round-trip`, `conflict`, `unauth`/`forbidden`/`ownership` (public),
`notfound` (settings have defaults, so there is always an answer), `list`, `feature-gate`, `locale`,
`ratelimit` (the public tier's).

| #   | Given / When                                            | Then                                                               | Class |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------ | ----- |
| S1  | a default instance                                      | 200, `public, max-age=3600`, exactly `Organization` then `WebSite` | happy |
| S2  | every node in the payload                               | each declares `@context: https://schema.org` and an absolute `url` | happy |
| S4  | a storefront's key, its shop's own name and address set | the shop's name and address, the instance's contact it did not set | happy |
| S3  | the payload, scanned whole                              | no credential material, no `Set-Cookie`                            | pii   |
