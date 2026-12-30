---
id: GET /seo/sitemap.html
auth: public
feature: "—"
test: test/endpoint/public/seo-and-sitemap.test.ts
dependsOn:
  - GET /seo/sitemap.xml
settings:
  - robots_disallow
i18n: n/a
notes: "Compared to the XML as SETS, parsed back out of both RENDERED documents — comparing two derivations of one array proves nothing."
---

# GET /seo/sitemap.html — scenarios

- **Auth:** public, tokenless · **Test:** `test/endpoint/public/seo-and-sitemap.test.ts`

## The claim is agreement, and agreement has to be measured from the outside

Both formats are built from one assembled set in one pass, which is what makes "the two contain the
same URLs" a structural fact rather than something two code paths happen to agree on today. But a
test that compared the two derivations of that one array would be trivially equal and would prove
nothing at all.

So S2 parses the URLs back out of the **served** documents: the XML set is collected by walking the
index and fetching every shard; the HTML set is read out of the page's own links. What that catches
is a RENDERER quietly filtering, which is the only way the structural claim can still be false — and
it is exactly what the sabotage does.

## 🔴 `<li><a href>`, not every `href`

The page carries a `<link rel="canonical">` pointing at **itself**. It is page chrome: the human
sitemap is a public, indexable page and its canonical stops it competing with the pages it lists.
A set comparison over every `href` therefore differs by that one entry, for ever, and reads as a
defect that is not one.

Worth writing down because AC 2 says "parsed back out of the RENDERED documents" and the obvious
reading of that is "every link in them". The right reading is every **listed** URL, and the helper
says so where it is defined.

(The canonical names `/seo/sitemap.html`, where the document is served (F-622). The page's `lang`
and `dir` are the request's negotiated locale, set when it is served.)

## One document rather than shards

It is for a person, and nobody pages through a sitemap. It is grouped by the contributor's declared
group for the same reason: an ungrouped list of every URL on a site is a wall of links nobody reads,
which would make the page exist without doing its job.

## Not applicable

`validation` (no parameters), `round-trip`, `conflict`, `unauth`/`forbidden`/`ownership` (public),
`notfound` (the document always exists once the store has been built, and a miss builds it),
`list`, `feature-gate`, `locale` (one document across every locale — the per-locale split is the
XML's, because a crawler pages and a person does not), `ratelimit` (the public tier's).

| #   | Given / When                                          | Then                                                                           | Class |
| --- | ----------------------------------------------------- | ------------------------------------------------------------------------------ | ----- |
| S1  | a corpus with several published pages                 | 200 `text/html`, an `<h1>`, grouped `<section>`s, and more than one listed URL | happy |
| S2  | 🔴 both documents, parsed back out of what was SERVED | the two URL sets are equal, compared as sets                                   | happy |
| S3  | the same corpus, including every restricted page      | a valid document with its own canonical, listing none of the restricted paths  | pii   |

## Sabotage

`renderSitemapHtml` made to skip its first URL → S2 red, naming the set difference. Anchor asserted
unique; restored with `git checkout --` on the explicit path.

**Per storefront (F-420).** With a storefront's key the document is that organisation's own, at its address; without one
it leaves out the pages of an organisation that has an address of its own. `test/endpoint/public/seo-two-shops.test.ts`.
