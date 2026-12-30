---
id: GET /seo/sitemap
auth: public
feature: "—"
test: test/endpoint/public/seo-and-sitemap.test.ts
dependsOn:
  - GET /seo/sitemap.xml
settings:
  - robots_disallow
i18n: n/a
notes: "The third surface over one URL set — and the one that carries this bundle's disclosure assertion for all three."
---

# GET /seo/sitemap — scenarios

- **Auth:** public, tokenless · **Test:** `test/endpoint/public/seo-and-sitemap.test.ts`

## What it is for

The JSON the storefront reads when it renders its own sitemap page or builds its own document. It is
the same URL set as the XML and the HTML, from the same assembly — D47.4's rule that there is exactly
one answer to "what does this site publish".

Since #1139 it is served from the same STORE as well, not only from the same assembly. It used to
call `assembleSitemapUrls()` per request: 594 ms p95 against tier 1's 50, and growing with the site,
which is the cost D47.1 materialised the XML to avoid. It is now one indexed read of a stored page,
written in the same pass that writes the XML shards — so it is exactly as fresh as they are, within
the 30 s debounce, and it can no longer disagree with them about what is published.

It is **paged at 50,000 URLs**, the sitemap protocol's own per-file cap, because this is the data a
storefront renders its `sitemap.xml` from and a file over the cap is rejected wholesale rather than
truncated. `page` is 1-based and there is no `pageSize` to send; `total` is on every page. Every
site today fits on page 1.

Being the third surface is why this document carries the bundle's central assertion.

## 🔴 One corpus, three surfaces, every restricted URL absent from each

A sitemap that names a restricted URL **discloses** it. It tells everyone the page exists, tells them
roughly what it is from its slug, hands a crawler a target list — and does it permanently, because the
document is fetched and cached by people nobody here controls.

Two filters that agree today are two filters that drift, and the one that drifts is the one nobody
reads. So there is one predicate and every format calls it, and S1 proves that by driving **one**
corpus through all three surfaces and asserting five different exclusions in each:

| path                 | the rule that must remove it                              |
| -------------------- | --------------------------------------------------------- |
| `/members-only`      | `entitlement` — the entry declares `requires_entitlement` |
| `/staff-only`        | `entitlement` — the older per-entry role restriction      |
| `/hidden-from-index` | `noindex`                                                 |
| `/not-published-yet` | `unpublished`                                             |
| `/admin-area`        | `robots_disallow`                                         |

The published control paths are asserted **present** in all three in the same test. Without that half,
a predicate that excluded everything would pass.

## 🔴 AC 3's premise is stale, and the criterion is now satisfied more strongly than written

AC 3 asks that the entitlement hook "EXISTS and excludes, even though M48 has not landed", on the
argument that an absent hook is one M48 would have to remember to add. M48 **has** landed, and
`entitlementRestricted` is filled from two independent declarations — the entry's
`requires_entitlement` and the per-entry `visibleToRoleIds` that predates it.

S2 asserts both, because they are two code paths into one field and only one of them existed when the
criterion was written. A control page is asserted present in the same test, so an over-broad
exclusion cannot pass it.

Note what the contributor deliberately does **not** do: it states `entitlementRestricted` and never
filters on it. A contributor that dropped its own restricted rows would be a second place deciding
"may this be published", which is the thing D47.4 exists to prevent.

## 🔴 Alternates, and the collision the rule does not test for — #948

AC 7 asks that a locale with no sister emit **no** alternate rather than a guessed one, because a
broken alternate is worse than an absent one: a crawler follows it. S3 asserts both halves — a lonely
entry's `<url>` block contains no `xhtml:link` at all, and a real pair carries one in each direction.

S4 records the case the rule does not cover. Two sisters may share one slug (`@@unique` is per
`(type, locale, slug)`) and `canonicalPathOf` has no locale component, so both become one path. Then:

- the assembled set is de-duplicated by PATH **before** it is split by locale, so one of the two
  published pages disappears from the sitemap entirely;
- the alternate rule tests that the sister's LOCALE differs, never that its PATH does, so the
  survivor declares its own address as its other language.

Asserted as it behaves, with the inverting lines named. #948.

## Not applicable

`round-trip`, `conflict`, `unauth`/`forbidden`/`ownership` (public — and the exclusion set is what
makes that safe), `notfound` (a page past the end is an empty page, not a 404 — S8),
`feature-gate`, `locale`, `ratelimit` (the public tier's).

| #   | Given / When                                                      | Then                                                                                         | Class      |
| --- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 ONE corpus, read through the XML, the HTML and the JSON        | every published path present in all three; every restricted path absent from all three       | pii        |
| S2  | 🔴 an entitlement-gated entry, a role-restricted entry, a control | both restricted pages absent, the control present                                            | pii        |
| S3  | 🔴 an entry with no sister, and a real `en`/`fa` pair             | no `xhtml:link` for the lonely one; one alternate in each direction for the pair             | happy      |
| S4  | 🔴 two sisters sharing ONE slug                                   | one URL instead of two, carrying an alternate that points at itself (#948)                   | happy      |
| S5  | the JSON document itself                                          | `public, max-age=3600`, no cookie, every entry exactly `{loc, lastmod}` with an absolute URL | happy      |
| S6  | 🔴 a request while the shards are stored (#1139)                  | one indexed read, no assembly at all, and the same cost on a site ten times the size         | happy      |
| S7  | 🔴 a published entry, before and after the debounced regeneration | absent from the JSON and the XML before it, present in both after — one pass, three formats  | happy      |
| S8  | 🔴 a page past the end, and a shard index nobody has              | an empty page carrying the total, a 404 for the shard, and neither walks the content tree    | list       |
| S9  | `?page=0`, `?page=-1`, `?page=abc`, `?pageSize=5`, an unknown key | `400` — the page size is the protocol's, not the caller's                                    | validation |

S1–S5 are in `test/endpoint/public/seo-and-sitemap.test.ts`, over HTTP. S6–S8 are in
`test/integration/sitemap.test.ts`, which can reach the assembly counter and the shard store the
claim is about; S9 and the page arithmetic are in `test/integration/sitemap-json-pages.test.ts`,
which replaces the 50,000 cap with 2 so a boundary can be crossed in a test.

## Sabotage

Anchors asserted unique, restored with `git checkout --` on the explicit path:

- the `entitlementRestricted` check disabled → S2 red;
- the `noindex` check disabled → S1 red;
- the alternate rule's own-locale guard removed → S3 red;
- `buildSitemap` put back on `assembleSitemapUrls()` → S6 red (the assembly count moves);
- the JSON store dropped from the regeneration pass → S7 red (the entry never arrives);
- the miss path allowed to build for a populated format → S8 red (the probe walks the tree).

**Per storefront (F-420).** With a storefront's key the document is that organisation's own, at its address; without one
it leaves out the pages of an organisation that has an address of its own. `test/endpoint/public/seo-two-shops.test.ts`.
