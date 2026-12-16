# T30.102 — The sitemap and robots

Closes #654.

Everything the site tells a crawler: the sitemap index, its shards, the human sitemap, the
storefront's data endpoint, robots, the site JSON-LD and the canonical. **28 scenarios in one file**,
seven scenario documents, two defects filed.

## What is here

`test/endpoint/public/seo-and-sitemap.test.ts` (28 tests, seven `describe` blocks) plus seven
documents under `docs/endpoints/scenarios/{seo,sitemap}/`. Nothing under `src/` is touched.

## The counts

```
npm run typecheck                        4 tsconfigs, clean
npx vitest run test/endpoint/public       2 files, 43 tests passed
npx vitest run test/endpoint/_meta/      21 files, 146 tests passed
```

`gen:inventory` reports all seven rows `☑ scen · ☑ tests · ☑ green`, with 4/4/3/5/4/3/5 scenarios.
Its output was reverted.

## Why an HTTP-level file, when `sitemap.test.ts` already exists

That file is thorough and it drives the claims against the **store**: `sitemapUrlSets()` reads the
assembled set and renders it. This one fetches the index, parses the shard addresses out of it,
fetches each of those, and parses the URLs out of the bodies that came back.

The difference is not pedantry. **A shard that exists in the store and 404s over HTTP passes there
and fails here** — and "every shard the index names is one the server actually serves" is an HTTP
claim that cannot be made anywhere else. Sabotaging `shardPath()` by one turns this file red and
turns nothing else in the repository red.

## Acceptance criteria

| AC                                                                                        | where                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — a restricted URL absent from both formats, one corpus, one predicate                  | **here** — `S1` of the data-endpoint block, over all **three** surfaces (XML, HTML, JSON), five different exclusion rules, with the published controls asserted present in the same test |
| 2 — the XML and the HTML contain the same URL set, parsed out of the rendered documents   | **here** — `S2` of the HTML block                                                                                                                                                        |
| 3 — the entitlement hook exists and excludes                                              | **here** — `S2` of the data-endpoint block. See below: the premise is stale and it is satisfied more strongly than written                                                               |
| 4 — served from shards, a miss builds exactly the one missing shard                       | **here** — `S2` of the index block and `S2` of the shard block, the second asserted by counting what the store holds afterwards                                                          |
| 5 — a hundred changes produce one regeneration, counted by counting rebuilds              | `sitemap.test.ts` — the counter is process-local and an HTTP test cannot reach it                                                                                                        |
| 6 — splitting at 50,000, no URL lost at a boundary, every shard the index names is served | split: `sitemap.test.ts` (it needs a stubbed contributor yielding 50,001 URLs). **The served half is here**, `S1` of the index block                                                     |
| 7 — a locale with no sister emits no alternate                                            | **here** — `S3` of the data-endpoint block, both halves                                                                                                                                  |
| 8 — a routable type nothing covers is detected                                            | `sitemap.test.ts` — `assertEveryRoutableTypeIsCovered` is a service-level report                                                                                                         |

Nothing is skipped. The three referenced criteria are named tests in a named file, and each scenario
document says which one and why it lives there rather than here.

## AC 3's premise is stale, and that is worth recording

> "The entitlement hook (M48 T48.2) EXISTS and excludes, **even though M48 has not landed**."

M48 has landed. `entitlementRestricted` is filled from two independent declarations — the entry's
`requires_entitlement` and the older per-entry `visibleToRoleIds` — so the criterion is satisfied
more strongly than it asks. `S2` asserts both, because they are two code paths into one field and
only one of them existed when the criterion was written, with a control page asserted present so an
over-broad exclusion cannot pass.

## Two defects filed

| #    | what                                                                                                                        | priority |
| ---- | --------------------------------------------------------------------------------------------------------------------------- | -------- |
| #948 | two locale sisters sharing a slug: one is dropped from the sitemap, and both surfaces emit an `hreflang` pointing at itself | medium   |
| #950 | robots and the sitemap index advertise the same documents at two different paths                                            | medium   |

### #948

The slug is unique per `(type, locale)` and `canonicalPathOf` has no locale component, so two sisters
may share one path. Reproduced through the product's own write path — two `POST /admin/entries`, a
`translations/link`, two publishes, all 201/200:

- the index names **two** shards, `fa` and `site`. There is no `en` shard, because the only English
  URL was deduplicated away — a published, indexable page absent from the sitemap entirely;
- the survivor carries `<xhtml:link rel="alternate" hreflang="en" href=".../nike-air"/>` on the URL
  `.../nike-air`, declaring its own address as its other language;
- and `GET /seo/canonical` says the mirror image: canonical `en`, alternate `fa`, same URL.

The contributor's own comment says _"a broken alternate link is worse than an absent one, because a
crawler follows it"_ — this is that failure arriving through a different door. The alternate is not
guessed; it is simply the same URL. Asserted as it behaves in `S4`.

### #950

Three places name the sitemap's documents on the storefront origin and one uses a different
convention: robots says `<storefront>/sitemap.xml`, the HTML sitemap's canonical says
`<storefront>/sitemap.html`, and the index names its shards at `<storefront>/seo/sitemap-en-0.xml`.
Only one can be right, and if it is the wrong one every shard 404s and the whole sitemap is worthless.

**Nothing in this file can fail on it**, because the API genuinely serves the index's paths — which
is precisely why it is filed rather than asserted. The failure lives in the gap between two documents
that are each individually correct.

## A note on AC 2's wording, worth keeping

"Parsed back out of the RENDERED documents" reads as "every link in them". The HTML sitemap carries a
`<link rel="canonical">` pointing at itself — page chrome, so that it does not compete with the pages
it lists — so a set comparison over every `href` differs by that one entry for ever and reads as a
defect that is not one. The helper reads `<li><a href>`, and says so where it is defined.

## Notes for the reviewer

- **One corpus, defined once**, with each restricted path carrying the rule that should have removed
  it. That is what makes `S1` a claim about one world rather than about two fixtures that happen to
  agree, and it is why the published controls are asserted present in the same test.
- **Every test gets its own client address**, for the same reason as the other files in this lane.
- **Seven sabotage runs, all red**: the entitlement, `noindex` and `robots_disallow` exclusions; one
  renderer filtering; `shardPath` shifted by one; the on-demand shard build disabled; and the
  alternate rule's own-locale guard removed. Each anchor asserted unique, each restored with
  `git checkout --` on an explicit path.
- `perf` is omitted from all seven front-matter blocks.
