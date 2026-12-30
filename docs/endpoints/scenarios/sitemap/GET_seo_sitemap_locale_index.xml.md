---
id: GET /seo/sitemap-{locale}-{index}.xml
auth: public
feature: "—"
test: test/endpoint/public/seo-and-sitemap.test.ts
dependsOn: []
settings:
  - robots_disallow
i18n: per-locale
notes: "A miss builds exactly the ONE missing shard — asserted by counting what the store holds afterwards."
---

# GET /seo/sitemap-{locale}-{index}.xml — scenarios

- **Auth:** public, tokenless · **Test:** `test/endpoint/public/seo-and-sitemap.test.ts`

## One shard, and the shape of a miss

A stored shard is an indexed read. A miss is not a 404: the handler assembles the URL set, takes the
one slice that was asked for, renders it, stores it and answers. That is what lets a cold instance be
correct rather than empty.

**"Exactly the one" is the half worth asserting**, and it is asserted by counting what the store holds
afterwards rather than by timing anything. A miss that quietly rebuilt the whole site would answer
identically and cost a full walk per crawler hit; S2 empties the store, asks for one shard, and
requires that precisely one row exists when the request is done.

## The refusals are all 404, and none of them is XML

An index past the end, a locale with no shard, a non-numeric index and a negative one are four
different mistakes with one answer. The assertion includes the content type, because a 404 rendered
as XML would be a document a crawler tries to parse.

The parameters carry a `maxLength` — 16 for the locale, 8 for the index — so an absurd value is a 400
from the schema rather than a lookup. S4 covers both, and the distinction from S3 is deliberate: a
bad value that reaches the handler and a bad value that does not are different guarantees.

## Not applicable

`round-trip`, `conflict`, `unauth`/`forbidden`/`ownership` (public — the exclusion predicate has
already removed everything that is not), `list` (a shard IS the page, and the index is its pagination),
`feature-gate`, `pii` (a rendered document of public URLs; the disclosure question is answered by the
exclusion scenarios on `GET /seo/sitemap`), `ratelimit` (the public tier's).

| #   | Given / When                                                        | Then                                                                                                            | Class      |
| --- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | the first shard the index names                                     | 200 with `<loc>`, `<changefreq>` and a one-decimal `<priority>`                                                 | happy      |
| S2  | 🔴 an empty store, then one shard requested                         | 200, and the store holds exactly that one shard afterwards                                                      | happy      |
| S3  | an index past the end, an unknown locale, `abc`, `-1`               | 404 each, and none of them rendered as XML                                                                      | notfound   |
| S4  | a 40-character locale, a 20-digit index                             | 400 from the schema — refused before anything is looked up                                                      | validation |
| S5  | 🔒 a page in early access, and gated sisters of an open page (#336) | neither listed nor named as an `hreflang` alternate; when the window opens the content sweep asks for a rebuild | pii        |

## Sabotage

`getSitemapShard`'s on-demand build disabled → S2 red. Anchor asserted unique; restored with
`git checkout --` on the explicit path.

**Per storefront (F-420).** With a storefront's key the document is that organisation's own, at its address; without one
it leaves out the pages of an organisation that has an address of its own. `test/endpoint/public/seo-two-shops.test.ts`.
