# Reading the site

What a visitor's page is made of: the list, the entry, the whole composed page, the site-wide pieces
(header, footer), the trail that says where one is, the lists that point back, and the form a case
type will ask. Every call is public; signing in only changes what a member may see and what is
remembered about them.

## Who, and what must be true first

- **Visitor, member, storefront.** The session is optional everywhere.
- **Content type**, by its key. Unknown is 404 `content.not_found`, the same as an unknown slug.
- **Entry** published, not deleted, not restricted to staff roles.
- **A storefront bound to one organisation** sees only that organisation's entries, where the read
  applies it (see the table in J2); another shop's entry is 404.
- **Entitlements.** An entry may name one (`requires_entitlement`), an opening date for everybody else
  (`early_access_until`), and a manner (`gate_mode`: absent, or teaser). A name the instance does not
  know counts as public.
- **Caching.** `public, max-age=60` for a guest, `private, no-store` for a signed-in reader, with
  `Vary: Cookie, Authorization`.

## The map

```mermaid
flowchart TD
  list["List and filters"] --> entry["One entry"]
  entry -->|"other locale only"| loc["404 with the locales that exist"]
  entry -->|"members only, teaser"| teaser["Teaser and what it requires"]
  entry -->|"members only, absent"| nf["404"]
  entry --> page["Composed page: entry, trail, reverse lists, specs, opinions, layout"]
  page --> cache{"In the page cache for this reader's audience?"}
  cache -->|"fresh"| ans["Answer"]
  cache -->|"stale under 30 s"| ans2["Answer the old one, rebuild behind it"]
  cache -->|"no"| build["Build, store up to 1 hour"]
  site["Singleton: header, footer"] --> ans
  entry --> case["What would a case ask me?"]
```

## Journeys

### J1. Browse a list and narrow it

**Where they are.** A listing page: articles, products, offices.

1. Draw the filter bar → `GET /content/{typeKey}/filters` → the filters this list takes, each with
   label, value schema and whether an index serves it. The type key is echoed and never looked up, so
   an unknown type gets an answer too, not a 404. `surface` defaults to `content_list`; a panel surface
   or an invented one is 400 `content.surface_unknown`, the same answer for both.
2. Ask → `GET /content/{typeKey}` with `filter`, `terms` + `termMode` (`or` by default) +
   `includeSubtree`, `sort`, `ids`, `notIds`, `page`, `pageSize` (at most 100) → `{entries, total,
page, pageSize}`, each entry as rich as a single read except for window and variants.
3. Type in the search box → the same call with `q` and `locale` → ranked by relevance.
4. Choose "trending" → the same with that sort → plus a `trending` note: the window in days, whether
   bots were filtered, when it was computed.

**Result.** A page of cards. Pinned entries lead when the type allows pinning and no sort was chosen,
and they lead a search as well.

**If, and else.**

| What is different                                    | The answer                                                 | What the person sees                           | What they can do                                   |
| ---------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------- |
| No entries                                           | 200, empty                                                 | "Nothing here yet"                             |                                                    |
| Unknown type                                         | 404 `content.not_found`                                    | Page not found                                 |                                                    |
| `q` with `sort`                                      | 400 `content.sort_with_search`                             | The sort menu must be disabled while searching | Drop one                                           |
| `q` without `locale`                                 | 200, searched in the instance's default language           | No results for entries in another language     | The page must send `locale`                        |
| No `q`                                               | 200, entries of **all** locales mixed; `locale` is ignored | The same article twice, in two languages       | Filter by locale, if the surface offers one        |
| A term that does not exist, `and`                    | 200, empty                                                 | Nothing                                        | Remove it                                          |
| A term that does not exist, `or`                     | 200, the term is ignored; all unknown gives empty          | A wider list than chosen                       |                                                    |
| A filter that is unknown or not for this surface     | 400                                                        | A bug in the page                              |                                                    |
| Entries that became invisible by date (early access) | 200, removed after the query; `total` still counts them    | A page with 18 of 20, or an empty last page    | Tell "end of list" by `total`, not by a short page |
| Signed out in the middle                             | 200 as a guest                                             | Member-only entries vanish from page 2         | Sign in                                            |

**What else changes.** Nothing. A list counts no views.

**Order and time.** Offset pages: an entry published between two pages shifts the rest. The trending
score moves with the 15-minute fold [src/config/constants.ts:353].

**Can it be taken back.** Not a write.

### J2. Open one entry

**Where they are.** On a card, or arriving from a search engine.

1. With a slug → `GET /content/{typeKey}/{slug}`; with the frozen url key →
   `GET /content/{typeKey}/by-url/{urlEncode}`. Both choose the locale from `?locale`, then the
   browser's languages, then the account, then the default. Back come fields (references and media
   resolved, inherited values merged), blocks in order, terms, the other locales, SEO, price,
   engagement counts, and for a product its options and variants.
2. The page draws; the visit is counted behind it, at most once per reader per window, bots apart.

**Result.** The visitor reads.

**If, and else.**

| What is different                              | The answer                                                     | What the person sees                           | What they can do                                           |
| ---------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------- |
| Exists in other languages only                 | 404 `content.locale_not_available`, `details.availableLocales` | "Not in this language", with links             | Choose one                                                 |
| Draft, deleted, unknown, another shop          | 404 `content.not_found`                                        | Not found                                      | The storefront may ask the redirect list first (`07-site`) |
| Members only, manner `teaser`                  | 200 with `gated.requires` and only the fields marked safe      | A teaser and a join button                     | Join (`13-money`), read again                              |
| The same through `by-url`                      | 404                                                            | Not found where the slug gives a teaser        | Use the slug                                               |
| Members only, manner absent                    | 404                                                            | Not found                                      | Sign in, if they guess                                     |
| Member in grace, entry newer than the end      | As not a member                                                |                                                | Renew                                                      |
| A field only for members                       | 200 without that field                                         | A gap                                          | The page should know the field may be absent               |
| A block only for members, or outside its dates | 200 without that block                                         |                                                |                                                            |
| Slug changed since the link was shared         | 404 here                                                       | The storefront's redirect lookup sends them on | Automatic if the storefront asks                           |

Which reads look at what:

| Read                                            | Locale                                    | Entitlement | Storefront's shop |
| ----------------------------------------------- | ----------------------------------------- | ----------- | ----------------- |
| entry, by-url, related, depth                   | negotiated                                | yes         | yes               |
| react                                           | negotiated                                | no          | no                |
| page                                            | `?locale`, else the default               | yes         | yes               |
| list                                            | none; `q` uses `?locale` else the default | yes         | yes               |
| singleton                                       | none                                      | as a guest  | yes               |
| reverse                                         | `?locale`, else the default               | no          | yes               |
| breadcrumb, specs, compare, case form, opinions | `?locale`, else the default               | no          | no                |

**What else changes.** One visit job per read; `view_count` follows the daily fold, so today's reads
are not in it yet.

**Order and time.** A visit that cannot be queued never breaks the read. Two reads in quick succession
count once.

**Can it be taken back.** Not a write.

### J3. Open a whole page in one call

**Where they are.** A storefront that renders on the server and wants one answer.

1. `GET /content/{typeKey}/{slug}/page?locale=fa` → `{entry, breadcrumbs, reverse, layout?, specs?,
ugc?}`. `layout` only for types with layout on; `specs` only when a form applies; `ugc` only when
   opinions are enabled and shown; every declared reverse list with its first 6.
2. Send the answer's etag next time → 304 when nothing changed.

**Result.** One answer, from the page cache when it is there.

**If, and else.** As J2 for 404s. A teaser is cached per audience like any answer. Without `locale` the
call means the instance's default language, whatever the browser says: a read of an entry that exists
only in another language answers 404 to everybody, with a list of the locales that exist.

**What else changes.** Nothing is recorded: **this read does not count a visit.**

**Order and time.** The cache is per type, locale, audience (the set of entitlements held, plus the
shop) and slug, for at most an hour, or until the next block's date if that is sooner
[src/services/content/content-page.service.ts]. What the page is made of is written beside it, so a
change of any part finds it:

| What changed                                                                 | What the next reader gets                                                                               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| The entry, its blocks, an entry it shows, a file it shows                    | A new page at once                                                                                      |
| A term's name, the type's configuration, an SEO setting                      | The old page for up to 30 seconds while a new one is built; after that, a new one                       |
| A comment that did not need approval, a price, an entry's title in the trail | The old page for up to an hour (see "Seen as a product")                                                |
| The entry's early-access moment                                              | A stored teaser stays a teaser for up to its hour: only blocks' dates shorten the life of a stored page |

The same writes call the storefront's revalidation address with `{paths, tags, at}`, signed, retried
by the queue, when one is configured. Paths are `/{type}/{slug}` with no locale and no tree.

**Can it be taken back.** Not a write.

### J4. Fetch the header and the footer

**Where they are.** Every page of the site, before anything else.

1. `GET /content/singletons/{key}` → the first published entry of a type whose kind is singleton.

**Result.** Site-wide text and images.

**If, and else.** A type that is not a singleton, unknown, or has nothing published → 404
`content.not_found`; the storefront must draw a default header and not fail. In a second language
there is no way to ask: the call takes no locale and answers the first published row by order. A
members-only singleton is never opened, even for a member: the session is not looked at.

**What else changes.** Nothing. **Order and time.** Not in the page cache; a minute in the browser's
for guests. **Can it be taken back.** Not a write.

### J5. Know where I am, and what points here

**Where they are.** On an entry, looking at the trail above the title, and at "also by this author"
below.

1. Trail → `GET /content/{typeKey}/{slug}/breadcrumb` → `{trail: [...]}`, root first, ending with the
   entry. A type with a page tree uses the tree; another type climbs its parent reference, at most 8
   steps, stopping at anything unpublished.
2. Arrived through a category or another hub → the same with `via=term:topics/visas` or
   `via=hub:germany` → that way's trail.
3. Below → `GET /content/{typeKey}/{slug}/reverse/{relationKey}?page=1` → the published entries that
   refer here through that relation, up to 100 a page.

**Result.** An honest trail and a list.

**If, and else.**

| What is different                             | The answer                                                                                      | What the person sees                     | What they can do                 |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------- |
| `via` badly written                           | 400 `content.breadcrumb_via_term_invalid` or `…_via_type_invalid`                               | The page should fall back to the default | Ask without `via`                |
| `via` names something unknown or inactive     | 400 `…_via_taxonomy_unknown`, `…_via_term_unknown`, `…_via_type_unknown`, `…_via_entry_unknown` | The same                                 | The same                         |
| `via` is real, but this entry is not under it | 400 `content.breadcrumb_not_classified` or `content.breadcrumb_no_ancestor_ref`                 | The same: a stale link                   | The same                         |
| An ancestor in the tree is a draft            | 200; the trail stops below the draft (F-396, fixed)                                             | The draft and what is above it are gone  | An editor publishes the ancestor |
| Relation not declared                         | 404 `content.relation_not_found`                                                                | Hide the block                           |                                  |
| Nothing refers here                           | 200, empty                                                                                      | Hide the block                           |                                  |
| Members-only entries in the list              | 200, they are named                                                                             | A title that answers 404 when opened     | Sign in                          |

**What else changes.** Nothing. **Order and time.** Neither has a cache of its own beyond the
browser's minute. **Can it be taken back.** Not a write.

### J6. See what a case will ask before I open one

**Where they are.** On a service's page whose type is a case type, above a "start" button.

1. `GET /content/{typeKey}/{slug}/case-form` → label, the statuses a case goes through, whether a
   guest may follow it, the documents asked for, and the form's fields.
2. Draw a preview: "you will need these 4 documents". Starting the case is `15-data-support`.

**Result.** The person knows before they begin.

**If, and else.** Not a case type → 404 `case.this_content_type_is_not_a`; inactive type → 404
`content.type_not_found`; entry not published in the locale (the default language unless sent) → 404
`entry.not_found`; the form behind it is a draft or is gone → 404 `form.form_not_found`, the same as
the form's own address. No form at all → 200 with no fields: only documents. Unchanged → 304. Field
labels come in the form's stored language; whether the form's translations apply here is _unverified_.

**What else changes.** Nothing. **Order and time.** A form unpublished after a case was begun blocks
that case's next save (`15-data-support`). **Can it be taken back.** Not a write.

## Seen as a product

1. **Found:** src/controllers/content/content-public.controller.ts (`getPage`) never counts the read,
   while `getEntry` and `getEntryByUrl` do. A storefront built on the composed page has no views, no
   trending, and its depth beacons find no visit to attach to. Checked.
2. **Found:** src/services/content/content-read.service.ts:881 (`listPublishedEntries`): `locale`
   scopes only `q`. A bilingual site's list holds every language. Checked (no locale clause in
   src/repositories/content/content-query.repository.ts).
3. **Found:** src/services/content/content-read.service.ts:764: a singleton has no locale and is read
   as a guest, so a translated header cannot be asked for. Checked.
4. **Fixed (F-257):** the page, specs, compare, trail, reverse, case-form and preview reads default to the
   instance's language when no `locale` is sent, no longer to `en`. The entry read beside them still
   negotiates from the browser; these do not, on purpose (a cached page is keyed by the language it was
   asked for). [src/services/content/content-page.service.ts and the services named in the row of J1]
5. **Found:** the composed page holds price, opinions and ancestors' titles, and none of these is
   written to its dependency list (src/services/content/content-page.service.ts): a price write
   (src/services/catalog/entry-price-admin.service.ts) and a renamed tree ancestor leave it old for up
   to an hour. Checked for the two named; price as part of the stored page is checked.
6. **Found:** src/services/content/content-breadcrumb.service.ts:117 returns an empty trail for the
   whole chain where its comment, and `climbEntries` beside it, cut the trail at the hole. Checked.
   Fixed: the tree's trail is cut at the hole now, as the climb is (F-396).
7. **Found:** specs, compare, trail, case form and reverse list do not look at entitlements, and all
   but reverse not at the storefront's shop. Checked.
   The trail's parents had the same hole after F-054 gated its entry: a members-only parent, or one
   in another organisation, was named to a reader who could not open it (F-653, fixed).
8. **Found:** src/services/content/content-read.service.ts:672 (`getPublishedEntryByUrl`) never gives
   a teaser. Checked.
9. **Found:** docs/endpoints/scenarios/content/GET_content_typeKey_slug_case-form.md S3 still says a
   draft form is served; src/services/case/case-config.service.ts:182 answers 404. Checked.
10. Revalidation paths carry neither locale nor the composed address of a page in a tree
    [src/services/content/revalidation.service.ts]; a storefront with such addresses must use the tags.
11. To decide: unknown terms are ignored under `or`. A shared link with a misspelt category shows more
    than was asked.
12. To decide: `total` includes entries that are dropped by date after the query.

## Operations told here

| Operation                                             | Journey | Scenario document                                                                             |
| ----------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `GET /content/{typeKey}`                              | J1      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey.md)                          |
| `GET /content/{typeKey}/filters`                      | J1      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_filters.md)                  |
| `GET /content/{typeKey}/{slug}`                       | J2      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_slug.md)                     |
| `GET /content/{typeKey}/by-url/{urlEncode}`           | J2      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_by-url_urlEncode.md)         |
| `GET /content/{typeKey}/{slug}/page`                  | J3      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_slug_page.md)                |
| `GET /content/singletons/{key}`                       | J4      | [scenario](../../endpoints/scenarios/content/GET_content_singletons_key.md)                   |
| `GET /content/{typeKey}/{slug}/breadcrumb`            | J5      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_slug_breadcrumb.md)          |
| `GET /content/{typeKey}/{slug}/reverse/{relationKey}` | J5      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_slug_reverse_relationKey.md) |
| `GET /content/{typeKey}/{slug}/case-form`             | J6      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_slug_case-form.md)           |
