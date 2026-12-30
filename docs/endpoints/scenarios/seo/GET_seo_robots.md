---
id: GET /seo/robots
auth: public
feature: "—"
test: test/endpoint/public/seo-and-sitemap.test.ts
dependsOn:
  - GET /seo/sitemap
settings:
  - robots_allow
  - robots_disallow
i18n: n/a
notes: "Telling crawlers not to visit a path and then listing it in the sitemap is the site contradicting itself — and the sitemap is the half they believe."
---

# GET /seo/robots — scenarios

- **Auth:** public, tokenless · **Test:** `test/endpoint/public/seo-and-sitemap.test.ts`

## The rules are settings, not a constant

An operator changes `robots_disallow` in the panel and the next request answers with the new list.
The failure this guards against is a list frozen at boot: the setting changes, the endpoint keeps
answering with the defaults, and nothing says so. S2 reads it twice around a write and asserts both
that the new list is there **and** that the defaults are gone — the second half is the one that
catches a merge rather than a replace.

The defaults (`/admin`, `/me`, `/checkout`, `/cart`, `/orders`) apply only while the setting is
unset. An explicit setting replaces them wholesale, which is the right shape for a file an operator
is editing by hand.

## 🔴 The rule that spans two endpoints

`robots_disallow` is read by this endpoint and by the sitemap's exclusion predicate, and S3 asserts
they agree: a path an instance tells crawlers to skip is absent from the sitemap. A site that
disallows `/admin-area` and then lists it is contradicting itself, and the sitemap is the half a
crawler believes.

Asserted with a control in the same test — `/open-page` present, `/admin-area` absent — so an
exclusion that removed everything cannot pass.

## Recorded: the address in `sitemapUrl` is not where the shards live — #950

`sitemapUrl` is `<storefront>/sitemap.xml`. The sitemap index names its shards at
`<storefront>/seo/sitemap-en-0.xml`, and the HTML sitemap's canonical says `<storefront>/sitemap.html`.
Two conventions for one document family on one origin. Nothing here can fail on it — the API serves
the index's paths, so every assertion in this file passes — which is exactly why it is filed rather
than asserted.

## Not applicable

`validation` (no parameters), `round-trip`, `conflict`, `unauth`/`forbidden`/`ownership` (public by
definition — robots is a file crawlers fetch anonymously), `notfound`, `list`, `feature-gate`,
`locale`, `ratelimit` (the public tier's).

| #   | Given / When                                        | Then                                                                                   | Class |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------------- | ----- |
| S1  | an instance with no `robots_disallow` set           | 200, `public, max-age=3600`, the default disallow list, an absolute `.xml` sitemap URL | happy |
| S2  | 🔴 the setting written, then read back              | the new list, and the defaults gone — replaced rather than merged                      | happy |
| S3  | 🔴 a disallowed path that is also a published entry | present in robots' disallow list and absent from the sitemap; a control path present   | pii   |
| S4  | a tokenless read                                    | no `Set-Cookie`, no credential material                                                | pii   |

## Sabotage

The exclusion predicate's `robots_disallow` loop disabled → S3 red. Anchor asserted unique; restored
with `git checkout --` on the explicit path.

**Per storefront (F-420).** With a storefront's key: the organisation's own sitemap address and rules, the instance's where it
set none. `test/endpoint/public/seo-two-shops.test.ts`.
