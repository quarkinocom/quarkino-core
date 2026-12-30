# SEO and the sitemap

What the site says to search engines: the one true address of a page and its other languages, which paths
robots may read, who the site is, and the list of everything. No editor calls these; the storefront and
the robots do. Editors feel them: a page that should be found and is not.

## Who, and what must be true first

- **Storefront**, with its key. **Search engine**, without anything. All of it is public.
- An **editor** governs it from elsewhere: publication, visibility, slug, canonical path, "no index",
  change frequency and priority on the entry ([writing](../06-editorial/finding-and-writing-entries.md));
  the operator by [settings](../04-instance/settings.md): `storefront_url`, `robots_allow`,
  `robots_disallow`, `term_path_pattern` (where a term's page lives, `/{key}/{slug}` by default; a
  vocabulary's own `pathPattern` overrides it, and changing either leaves one redirect rule per
  vocabulary, so the old addresses keep answering: [redirects J5b](redirects.md)), the name, the legal name, the tagline, logo, contact and social profiles.
- A page counts when its type is routable and it is published, public and not in the trash.

## The map

```mermaid
flowchart TD
  save["An entry is created, updated, published, unpublished, trashed or restored"] --> wait["30 s of quiet"]
  addr["The storefront address, robots_disallow or term_path_pattern changes, an organisation's own too"] --> wait
  term["A term is written"] --> wait
  wait --> build["Shards built: 50 000 addresses each, by locale"]
  build --> store["Stored"]
  cold["First reader, nothing stored: the whole site"] --> build
  store --> xml["/seo/sitemap.xml: index, or the one list"]
  store --> shard["/seo/sitemap-LOCALE-N.xml"]
  store --> html["/seo/sitemap.html"]
  store --> json["/seo/sitemap: for a storefront"]
  page["A page is drawn"] --> canon["/seo/canonical"]
  canon --> red["Redirects are followed first"]
  robots["/seo/robots"] --> xml
  site["/seo/site: who the site is"]
```

## Journeys

### J1. The storefront draws a page and names its true address

**Where they are.** A visitor, or a robot, opens `/fa/about?ref=x`.

1. The storefront asks → `GET /seo/canonical?path=/about`, or by `typeKey` with `slug` or `urlKey` → the
   requested path, whether a redirect was followed, the canonical (locale, path, full address), the other
   languages, and the one for "no language in particular".
2. It writes `<link rel="canonical">` and one `hreflang` per language. With `redirected` it sends the
   visitor on.

**Result.** One address per page and language.

**If, and else.**

| What is different                                          | The answer                                | What the visitor or robot gets                                                                                                                                             | What to do                                                                 |
| ---------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| No address, or two                                         | 422 `seo.canonical.one_address_required`  | A fault of the storefront                                                                                                                                                  |                                                                            |
| A full address, or nonsense                                | 422 `seo.canonical.not_a_path`            | The same                                                                                                                                                                   |                                                                            |
| Draft, trashed, restricted, gated, absent                  | 404 `content.not_found`, one and the same | "Not found"                                                                                                                                                                | Nothing leaks                                                              |
| The path leads to another site                             | 404 `content.not_found`                   | "Not found" instead of a step: nothing of ours is canonical there                                                                                                          | Ask the API's own path to get the redirect                                 |
| Two languages share one path                               | 200, `localeAmbiguous`, no alternates     | No language links                                                                                                                                                          | Separate addresses                                                         |
| A page below another, by its full path                     | 200                                       | In a type with composed addresses, found by its last segment and confirmed against the composed address; the canonical is that composed address, where a move redirects to |                                                                            |
| A path with Persian letters                                | 200                                       | Found by its decoded form                                                                                                                                                  | A stored slug with capitals is not found by path: use `typeKey` and `slug` |
| A page of another organisation, on a storefront with a key | 404 `content.not_found`                   | "Not found": it is not on that site                                                                                                                                        |                                                                            |

**What else changes.** Nothing; never cached (`private, no-store`).

**Order and time.** At once after a publication.

**Can it be taken back.** Not applicable.

### J2. A robot asks what it may read, and who this is

1. `GET /seo/robots` → the rules and the address of the sitemap; the storefront writes `robots.txt`.
2. `GET /seo/site` → a description of the organisation and the website for the head of the home page, with
   the search address `/search?q=`.

**If, and else.**

| What is different                  | The answer      | What happens                                                         |
| ---------------------------------- | --------------- | -------------------------------------------------------------------- |
| Nothing was set                    | 200             | `/admin`, `/me`, `/checkout`, `/cart`, `/orders` are closed          |
| The operator set one path to close | 200             | **Only** that one: an own list replaces the defaults. **Trap**       |
| The operator closes `/`            | 200             | The whole site vanishes from search, without a question              |
| A name or logo is missing          | 200, without it | Nothing                                                              |
| Two organisations with two sites   | 200             | Each its own, by the storefront's key; without a key, the instance's |
| Just changed                       | 200             | Up to an hour late, for the robot longer                             |

**What else changes.** Nothing. Kept an hour by everybody on the way.

**Order and time.** As above. **Can it be taken back.** By the settings; a robot forgets slowly.

### J3. A robot reads the list of everything

1. `GET /seo/sitemap.xml` → the list itself, or, with more than one part, an index of parts. A page with
   other languages names them all; a part holds at most 50 000.
2. `GET /seo/sitemap-{locale}-{index}.xml` → one part; `site` is the part of what has no language.
3. A person opens `GET /seo/sitemap.html` → a plain page of links.
4. A storefront that writes its own → `GET /seo/sitemap` → the same as data, by page.

**Result.** The home page, every page that counts (at its composed address where its type composes
addresses), every active term at the path its vocabulary's `pathPattern` gives, else `term_path_pattern` (`/{key}/{slug}` by default), without
those marked "no index", those for a role or an entitlement, those still in early access (#336), and those under a closed path. `lastmod` is
the last save. Every address in `<loc>` and in the alternates is percent-encoded.

**If, and else.**

| What is different                                          | The answer     | What the robot gets                                                  | What to do |
| ---------------------------------------------------------- | -------------- | -------------------------------------------------------------------- | ---------- |
| A part that does not exist, or a negative or odd number    | 404            | Nothing; also counted as a [broken address](broken-addresses.md)     |            |
| A locale or number longer than allowed                     | 400            | Nothing                                                              |            |
| Nothing stored yet, whichever document is asked first      | 200, slow once | The whole site is built on the spot, so the index lists every locale |            |
| A page published, unpublished or trashed half a minute ago | 200, as it was | The rebuild follows after 30 quiet seconds                           | Ask again  |
| Persian slugs                                              | 200, encoded   | `%D8%…` in `<loc>`, as the standard asks                             |            |
| Two storefronts on one instance                            | 200            | All organisations' pages under the instance's address                |            |
| Read in Persian                                            | 200            | The plain page has `lang` and `dir` of the request's locale          |            |

**What else changes.** Nothing for anybody. The first read may write the store.

**Order and time.** The rebuild waits for 30 quiet seconds in the memory of the server that saved: if that
server stops within them, the rebuild is lost until the next save. Two servers may rebuild at once. Kept an
hour outside. Parts of a vanished locale are removed by the rebuild; unrefreshed parts after 30 days.

**Can it be taken back.** Not applicable.

### J4. An editor wonders why the page is not found

**Where they are.** A published entry.

1. Published, public, routable, not "no index"? ([publishing](../06-editorial/publishing-and-scheduling.md))
2. Is its path under a closed path? → `GET /seo/robots`.
3. Does it have the address they think? → `GET /seo/canonical?typeKey=…&slug=…`.
4. Is it in the list? → `GET /seo/sitemap`. A change of the last half minute may not be in it yet.

**Result.** Four answers that no single screen gives today.

## Seen as a product

1. **Fixed (F-417):** publishing and unpublishing (`writeEntryTracked`, also by the clock), trashing
   (`softDeleteEntry`), restoring, a term write, and a change of `robots_disallow` or `term_path_pattern` ask
   for the debounced rebuild (`src/repositories/content/entry.repository.ts`,
   `src/services/content/entry-restore.service.ts`, `src/repositories/taxonomy/taxonomy.repository.ts`,
   `src/services/seo/sitemap/address.ts`).
2. **Fixed (F-418):** on an empty store the first request of any part builds the whole site, so the index
   lists every locale (`src/services/seo/sitemap/shards.ts`).
3. **Fixed (F-419):** canonical and sitemap use the composed address of a type with `composedUrls`, the one
   a move redirects to; canonical finds a composed path by its last segment and confirms it
   (`src/services/seo/canonical.service.ts` `findEntryByPath`, `build`;
   `src/services/seo/sitemap/contributors.ts`).
4. **Fixed (F-420, #356):** with a storefront's key the canonical is found among that organisation's pages, and its
   translations too; another shop's page is the same 404 as no page (`src/services/seo/canonical.service.ts` `inStorefront`).
   The sitemap and `robots` are that organisation's own as well (`src/services/seo/sitemap/site.ts`, `store.ts`). See "Two
   sites, two sitemaps" below.
5. **Fixed (F-421, #356):** with a storefront's key `/seo/site` says who that organisation is: its name, contact, logo
   and social profiles, and the instance's for what it has not set (`src/services/seo/site-jsonld.service.ts`).
6. **Fixed (F-422):** every `<loc>` and alternate is percent-encoded; an address already encoded is left as
   it is (`src/services/seo/sitemap/render.ts` `absolute`).
7. **Fixed (F-622):** the plain page names `/seo/sitemap.html`, where it is served, as its canonical, and
   takes `lang` and `dir` from the request's locale when it is served
   (`src/services/seo/sitemap/render.ts` `withDocumentLanguage`, `src/routes/seo/sitemap-documents.routes.ts`).
8. **Deliberate (F-423):** a path redirected outside answers 404 in canonical; the comment now says so (a
   404 is more honest than an answer about a path the visitor never reaches), so code and comment agree
   (src/services/seo/canonical.service.ts:171).
9. Missing: J4 as one panel on the entry: "in the sitemap since …, canonical …, closed by …".
10. Missing: "rebuild now", and when it was last built.
11. To decide: an own `robots_disallow` replaces the defaults silently. Merge, or show them.
12. To decide: products. The two contributors are entries and terms; whether the catalogue's products reach
    the list depends on their being entries (_unverified_ here).
13. **Fixed (#336):** a page in early access was in the list, and an open page named its gated translations
    as `hreflang` alternates. Neither happens now (`src/services/seo/sitemap/contributors.ts`). Nothing is
    written when a window opens, so the content sweep asks for the list again, within a minute of the date
    (`src/services/content/content-schedule.service.ts`).

### Two sites, two sitemaps

The protocol wants "all URLs in a Sitemap" from "a single host" ([sitemaps.org](https://www.sitemaps.org/protocol.html)), and
Shopify writes one for each address of a shop: "sitemap files are generated for all of your domains"
([sitemaps](https://help.shopify.com/en/manual/promoting-marketing/seo/find-site-map)). So:

- **With a storefront's key**, every `/seo/sitemap*` answer lists that organisation's pages, the pages of every term, and the
  home page, at that organisation's address. `robots` names that sitemap, with the organisation's own `robots_allow` and
  `robots_disallow`, or the instance's for the one it did not set. The site must pass `/seo/*` on with its key.
- **Without a key** it is the instance's, as before, less the pages of an organisation whose `storefront_url` is an address of
  its own. One with no address of its own stays in it. A marketplace that shows every shop's pages on its main site still
  shows them; its sitemap no longer lists those that have a site of their own.
- **An organisation with an address and no key in use** is in no sitemap: make its storefront key.
- `GET /seo/canonical` without a key still answers such a page with the instance's address. **To decide:** whether the main
  site should name the shop's.
- An organisation's documents are built the first time its storefront asks, and rebuilt with the instance's from then on.
  A module's source of addresses is asked for them only when it says it narrows to a site (`perSite`).

## Operations told here

| Operation                               | Journey | Scenario document                                                                 |
| --------------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `GET /seo/canonical`                    | J1, J4  | [scenario](../../endpoints/scenarios/seo/GET_seo_canonical.md)                    |
| `GET /seo/robots`                       | J2, J4  | [scenario](../../endpoints/scenarios/seo/GET_seo_robots.md)                       |
| `GET /seo/site`                         | J2      | [scenario](../../endpoints/scenarios/seo/GET_seo_site.md)                         |
| `GET /seo/sitemap`                      | J3, J4  | [scenario](../../endpoints/scenarios/seo/GET_seo_sitemap.md)                      |
| `GET /seo/sitemap.xml`                  | J3      | [scenario](../../endpoints/scenarios/sitemap/GET_seo_sitemap.xml.md)              |
| `GET /seo/sitemap-{locale}-{index}.xml` | J3      | [scenario](../../endpoints/scenarios/sitemap/GET_seo_sitemap_locale_index.xml.md) |
| `GET /seo/sitemap.html`                 | J3      | [scenario](../../endpoints/scenarios/sitemap/GET_seo_sitemap.html.md)             |
