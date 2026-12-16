# SEO and the sitemap

What the site says to search engines: the one true address of a page and its other languages, which paths
robots may read, who the site is, and the list of everything. No editor calls these; the storefront and
the robots do. Editors feel them: a page that should be found and is not.

## Who, and what must be true first

- **Storefront**, with its key. **Search engine**, without anything. All of it is public.
- An **editor** governs it from elsewhere: publication, visibility, slug, canonical path, "no index",
  change frequency and priority on the entry ([writing](../06-editorial/finding-and-writing-entries.md));
  the operator by [settings](../04-instance/settings.md): `storefront_url`, `robots_allow`,
  `robots_disallow`, the name, the legal name, the tagline, logo, contact and social profiles.
- A page counts when its type is routable and it is published, public and not in the trash.

## The map

```mermaid
flowchart TD
  save["An entry is created or updated"] --> wait["30 s of quiet"]
  addr["The storefront address changes"] --> wait
  wait --> build["Shards built: 50 000 addresses each, by locale"]
  other["Publish, unpublish, trash, a term, robots_disallow"] -.->|"does not start it"| wait
  build --> store["Stored"]
  cold["First reader, nothing stored"] --> build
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

| What is different                          | The answer                                | What the visitor or robot gets                 | What to do                                                                 |
| ------------------------------------------ | ----------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------- |
| No address, or two                         | 422 `seo.canonical.one_address_required`  | A fault of the storefront                      |                                                                            |
| A full address, or nonsense                | 422 `seo.canonical.not_a_path`            | The same                                       |                                                                            |
| Draft, trashed, restricted, gated, absent  | 404 `content.not_found`, one and the same | "Not found"                                    | Nothing leaks                                                              |
| The path leads to another site             | 404 `content.not_found`                   | "Not found" instead of a step                  | Ask the API's own path to get the redirect                                 |
| Two languages share one path               | 200, `localeAmbiguous`, no alternates     | No language links                              | Separate addresses                                                         |
| A page below another, by its full path     | 404, or the short path                    | A canonical the visitor never sees (see below) |                                                                            |
| A path with Persian letters                | 200                                       | Found by its decoded form                      | A stored slug with capitals is not found by path: use `typeKey` and `slug` |
| A key of another organisation's storefront | 200, with **its** address                 | A page of one under the address of the other   | See below                                                                  |

**What else changes.** Nothing; never cached (`private, no-store`).

**Order and time.** At once after a publication.

**Can it be taken back.** Not applicable.

### J2. A robot asks what it may read, and who this is

1. `GET /seo/robots` → the rules and the address of the sitemap; the storefront writes `robots.txt`.
2. `GET /seo/site` → a description of the organisation and the website for the head of the home page, with
   the search address `/search?q=`.

**If, and else.**

| What is different                  | The answer      | What happens                                                   |
| ---------------------------------- | --------------- | -------------------------------------------------------------- |
| Nothing was set                    | 200             | `/admin`, `/me`, `/checkout`, `/cart`, `/orders` are closed    |
| The operator set one path to close | 200             | **Only** that one: an own list replaces the defaults. **Trap** |
| The operator closes `/`            | 200             | The whole site vanishes from search, without a question        |
| A name or logo is missing          | 200, without it | Nothing                                                        |
| Two organisations with two sites   | 200             | One identity for both                                          |
| Just changed                       | 200             | Up to an hour late, for the robot longer                       |

**What else changes.** Nothing. Kept an hour by everybody on the way.

**Order and time.** As above. **Can it be taken back.** By the settings; a robot forgets slowly.

### J3. A robot reads the list of everything

1. `GET /seo/sitemap.xml` → the list itself, or, with more than one part, an index of parts. A page with
   other languages names them all; a part holds at most 50 000.
2. `GET /seo/sitemap-{locale}-{index}.xml` → one part; `site` is the part of what has no language.
3. A person opens `GET /seo/sitemap.html` → a plain page of links.
4. A storefront that writes its own → `GET /seo/sitemap` → the same as data, by page.

**Result.** The home page, every page that counts, every active term, without those marked "no index",
those for a role or an entitlement, and those under a closed path. `lastmod` is the last save.

**If, and else.**

| What is different                                       | The answer                  | What the robot gets                                              | What to do               |
| ------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------- | ------------------------ |
| A part that does not exist, or a negative or odd number | 404                         | Nothing; also counted as a [broken address](broken-addresses.md) |                          |
| A locale or number longer than allowed                  | 400                         | Nothing                                                          |                          |
| Nothing stored yet                                      | 200, slow once              | Built on the spot                                                |                          |
| Nothing stored, and the **first** reader wants one part | 200, that part              | From then the index knows only that part (see below)             | Save any entry           |
| A page published a minute ago                           | 200, without it             | Not found until another entry is saved                           | Save the entry once more |
| A page unpublished or trashed                           | 200, with it                | A dead address in the list                                       | The same                 |
| Persian slugs                                           | 200, letters in the address | Many robots repair it; the standard asks for encoding            |                          |
| Two storefronts on one instance                         | 200                         | All organisations' pages under the instance's address            |                          |
| Read in Persian                                         | 200                         | The plain page says it is English, left to right                 |                          |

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
4. Is it in the list? → `GET /seo/sitemap`. If not, and it was published without being saved afterwards,
   it is the fault in item 1 below: save once more.

**Result.** Four answers that no single screen gives today.

## Seen as a product

1. **Found:** only creating and updating an entry asks for a rebuild
   (src/repositories/content/entry.repository.ts:157 and :358). Publishing and unpublishing
   (`writeEntryTracked`, :949) and trashing (`softDeleteEntry`, :790) do not, nor do terms or
   `robots_disallow` (src/services/seo/sitemap/address.ts:31 listens to the address alone). A page published
   by the clock is not in the sitemap until somebody saves something. Checked: no other caller, no
   scheduled rebuild.
2. **Found:** on an empty store the request of one part stores that part alone
   (src/services/seo/sitemap/shards.ts:273); the index then sees a store that is not empty (:330) and lists
   only it, and other locales answer 404. Checked.
3. **Found:** canonical and sitemap take the entry's own path and know nothing of composed addresses
   (src/services/seo/canonical.service.ts:226, src/services/seo/sitemap/contributors.ts:33), while moving a
   page writes redirects **to** the composed address. `/about/team` redirects from the old place and is 404
   here; the list names `/team`. Checked.
4. **Found:** neither canonical nor sitemap is narrowed to the organisation of the storefront, yet the
   address is that organisation's, or the instance's (src/services/seo/canonical.service.ts:174). With two
   sites, every page appears under one address. Checked.
5. **Found:** `/seo/site` reads the settings of the instance while the address is the organisation's
   (src/services/seo/site-jsonld.service.ts:34). Checked.
6. **Found:** paths are put into `<loc>` without percent-encoding (src/services/seo/sitemap/render.ts:46).
   Checked.
7. **Found:** the plain page names `/sitemap.html` as its canonical and is served at `/seo/sitemap.html`
   (src/services/seo/sitemap/render.ts:137); its language is always English and it has no direction.
   Checked.
8. **Found:** a path redirected outside answers 404 in canonical, although the comment there calls it a
   refusal (src/services/seo/canonical.service.ts:171). Checked; a decision rather than a slip.
9. Missing: J4 as one panel on the entry: "in the sitemap since …, canonical …, closed by …".
10. Missing: "rebuild now", and when it was last built.
11. To decide: an own `robots_disallow` replaces the defaults silently. Merge, or show them.
12. To decide: products. The two contributors are entries and terms; whether the catalogue's products reach
    the list depends on their being entries (_unverified_ here).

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
