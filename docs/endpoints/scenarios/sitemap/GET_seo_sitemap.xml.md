---
id: GET /seo/sitemap.xml
auth: public
feature: "—"
test: test/endpoint/public/seo-and-sitemap.test.ts
dependsOn:
  - GET /seo/sitemap-{locale}-{index}.xml
settings:
  - robots_disallow
i18n: n/a
notes: "An index promising a file that 404s is worse than no index — and only an HTTP-level test can tell."
---

# GET /seo/sitemap.xml — scenarios

- **Auth:** public, tokenless · **Test:** `test/endpoint/public/seo-and-sitemap.test.ts`

## An index rather than a file, and what that costs

The protocol caps a sitemap at 50,000 URLs and a file over the cap is **rejected wholesale rather
than truncated** — so exceeding it does not degrade the sitemap, it discards it. Hence shards, hence
an index. The cost of that shape is a new failure mode: the index can promise a document the server
does not serve, and a crawler that meets one treats the whole sitemap as broken.

## 🔴 That failure is invisible from inside the API

`test/integration/sitemap.test.ts` asserts the index against the STORE, which is the right place for
the assembly rules. It cannot see a shard that exists in the store and 404s over HTTP, because it
never asks the server for one.

So S1 walks the promise: fetch the index, parse every `<loc>` out of it, fetch each address, and
require a 200 and a `<urlset>` from each. Sabotaging `shardPath()` to name `index + 1` turns it red,
and turns nothing else in the repository red.

The same walk is the basis of every URL-set assertion in this file — `servedXmlUrls()` — so those
assertions are about the documents that were actually served rather than about an array both formats
were derived from.

## A cold instance answers, rather than waiting for a job

The shard store is empty on a fresh deployment and after any wipe. A miss builds and stores what it
needs, so the first crawler to arrive gets a real sitemap and the second gets it from the store. S2
deletes every shard, asks for the index, and then asserts the store is no longer empty — the second
half matters, because an index that rebuilt from scratch on every request would pass the first half
and cost a full site walk per crawler hit.

## Not applicable

`validation` (no parameters), `round-trip`, `conflict`, `unauth`/`forbidden`/`ownership` (public by
construction — the one exclusion predicate has already removed everything that is not),
`notfound` (the index always exists; the missing-shard 404 belongs to the shard route), `list`,
`feature-gate`, `locale` (the index spans every locale; each shard carries one), `ratelimit` (the
`public-unauthenticated` tier's).

| #   | Given / When                              | Then                                                                           | Class |
| --- | ----------------------------------------- | ------------------------------------------------------------------------------ | ----- |
| S1  | 🔴 every address the index names, fetched | 200 and a `<urlset>` from each — the index promises nothing the server refuses | happy |
| S2  | 🔴 an empty shard store                   | 200 with a populated index, and the store is no longer empty afterwards        | happy |
| S3  | the index document itself                 | `application/xml`, one `<lastmod>` per shard, no `Set-Cookie`                  | happy |
| S4  | an instance with nothing published        | a well-formed index that still contains the home page                          | happy |

## Coverage referenced rather than repeated

`test/integration/sitemap.test.ts` owns the assembly rules: the contributor registry and its
duplicate-key refusal, the detection of a routable content type nothing covers, splitting at the
50,000 limit (which needs a stubbed contributor producing 50,001 URLs), and the debounce — a hundred
changes inside the window producing one rebuild, counted by counting rebuilds rather than by timing
anything.

## Sabotage

`shardPath()` shifted by one → S1 red. `getSitemapShard`'s on-demand build disabled → S2 red. Both
anchors asserted unique; both restored with `git checkout --` on the explicit path.

**Per storefront (F-420).** With a storefront's key the document is that organisation's own, at its address; without one
it leaves out the pages of an organisation that has an address of its own. `test/endpoint/public/seo-two-shops.test.ts`.
