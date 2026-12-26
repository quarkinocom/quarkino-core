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
3. Type in the search box → the same call with `q` and `locale` → ranked by relevance. `q` matches only
   the fields the public may read: a field whose assignment names a `readPermission`, and a computed
   field that reads one, is withheld from the payload and is not in the index either (F-654).
4. Choose "trending" → the same with that sort → plus a `trending` note: the window in days, whether
   bots were filtered, when it was computed.

**Result.** A page of cards. Pinned entries lead when the type allows pinning and no sort was chosen,
and they lead a search as well.

**If, and else.**

| What is different                                                                   | The answer                                               | What the person sees                           | What they can do                      |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------- | ------------------------------------- |
| No entries                                                                          | 200, empty                                               | "Nothing here yet"                             |                                       |
| Unknown type                                                                        | 404 `content.not_found`                                  | Page not found                                 |                                       |
| `q` with `sort`                                                                     | 400 `content.sort_with_search`                           | The sort menu must be disabled while searching | Drop one                              |
| `q` without `locale`                                                                | 200, searched in the instance's default language         | No results for entries in another language     | The page must send `locale`           |
| `q` names a word only in a restricted field                                         | 200, the entry is not found                              | Nothing, for every reader                      | —                                     |
| No `q`, no `locale`                                                                 | 200, entries of **all** locales mixed                    | The same article twice, in two languages       | Send `locale`                         |
| `locale` sent                                                                       | 200, that language only, rows and `total` (F-394)        | One language                                   |                                       |
| A term that does not exist, `and`                                                   | 200, empty                                               | Nothing                                        | Remove it                             |
| A term that does not exist, `or`                                                    | 200, the term is ignored; all unknown gives empty        | A wider list than chosen                       |                                       |
| A filter that is unknown or not for this surface                                    | 400                                                      | A bug in the page                              |                                       |
| Entries outside their dates for this reader (early access, a lapsed member's grace) | 200 without them, and `total` does not count them (#336) | A page is full while there are entries for it  | A reader with early access finds them |
| Signed out in the middle                                                            | 200 as a guest                                           | Member-only entries vanish from page 2         | Sign in                               |

**What else changes.** Nothing. A list counts no views.

**Order and time.** Offset pages: an entry published between two pages shifts the rest. Setting or lifting a
field's read permission or computation rebuilds the type's index in the same transaction: the next search
matches by the new rule. The trending
score moves with the 15-minute fold [src/config/constants.ts:353].

**Can it be taken back.** Not a write.

### J2. Open one entry

**Where they are.** On a card, or arriving from a search engine.

1. With a slug → `GET /content/{typeKey}/{slug}`; with the frozen url key →
   `GET /content/{typeKey}/by-url/{urlEncode}`. Both choose the locale from `?locale`, then the
   browser's languages, then the account, then the default. Back come fields (references and media
   resolved, inherited values merged), blocks in order, terms, the other locales, SEO, price,
   engagement counts, and for a product its options and variants. `publishedAt` and `updatedAt`
   date it: `updatedAt` is the entry's own last write, which an "updated on" line and a feed read; a
   value it inherits from a parent does not move it.
2. The page draws; the visit is counted behind it, at most once per reader per window, bots apart.

**Result.** The visitor reads.

**If, and else.**

| What is different                                 | The answer                                                     | What the person sees                           | What they can do                                           |
| ------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------- |
| Exists in other languages only                    | 404 `content.locale_not_available`, `details.availableLocales` | "Not in this language", with links             | Choose one                                                 |
| Draft, deleted, unknown, another shop             | 404 `content.not_found`                                        | Not found                                      | The storefront may ask the redirect list first (`07-site`) |
| Members only, manner `teaser`                     | 200 with `gated.requires` and only the fields marked safe      | A teaser and a join button                     | Join (`13-money`), read again                              |
| The same through `by-url`                         | 200, the same teaser (F-397)                                   | A teaser and a join button                     | Join, read again                                           |
| Members only, manner absent                       | 404                                                            | Not found                                      | Sign in, if they guess                                     |
| Member in grace, entry newer than the end         | As not a member                                                |                                                | Renew                                                      |
| A field only for members                          | 200 without that field                                         | A gap                                          | The page should know the field may be absent               |
| A field that refers to an entry they may not open | 200, the field is null, as for a draft (#336)                  | No link                                        | The page should know the field may be null                 |
| A block only for members, or outside its dates    | 200 without that block                                         |                                                |                                                            |
| Slug changed since the link was shared            | 404 here                                                       | The storefront's redirect lookup sends them on | Automatic if the storefront asks                           |

Which reads look at what:

| Read                                            | Locale                                                                        | Entitlement                  | Storefront's shop |
| ----------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------- | ----------------- |
| entry, by-url, related, depth, singleton        | negotiated                                                                    | yes                          | yes               |
| react                                           | negotiated                                                                    | yes                          | yes               |
| page                                            | `?locale`, else the default                                                   | yes                          | yes               |
| list                                            | `?locale` scopes the list; without it all languages, and `q` uses the default | yes                          | yes               |
| reverse                                         | `?locale`, else the default                                                   | yes, the target and each row | yes               |
| breadcrumb, specs, compare, case form, opinions | `?locale`, else the default                                                   | yes                          | yes               |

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
   `ugc.comments.count` counts what the thread shows: answers under a withdrawn comment, or below the
   type's depth, are not counted.
2. Send the answer's etag next time → 304 when nothing changed.

**Result.** One answer, from the page cache when it is there.

**If, and else.** As J2 for 404s. A teaser is cached per audience like any answer. Without `locale` the
call means the instance's default language, whatever the browser says: a read of an entry that exists
only in another language answers 404 to everybody, with a list of the locales that exist.

The reader's own marks (`engagement.reactions.mine`, `engagement.favourites.mine`) are put in for each
reader and are never in the cache (#336).

**What else changes.** The read counts a visit, as the entry's own read does (F-393), a 304 included; so a
storefront built on this call has views, trending and depth.

**Order and time.** The cache is per type, locale, audience (what each organisation's memberships open
for the reader, a lapsed one's end included, their customer group, and the shop: #336) and slug, for at most an hour, or until the next block's date if that is sooner
[src/services/content/content-page.service.ts]. What the page is made of is written beside it, so a
change of any part finds it:

| What changed                                                                           | What the next reader gets                                                                               |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| The entry, its blocks, an entry it shows, a file it shows                              | A new page at once                                                                                      |
| A term's name, the type's configuration, an SEO setting                                | The old page for up to 30 seconds while a new one is built; after that, a new one                       |
| A comment that did not need approval, a review, a price, an entry's title in the trail | A new page at once: the write refreshes the pages (F-375, F-379)                                        |
| The entry's early-access moment                                                        | A stored teaser stays a teaser for up to its hour: only blocks' dates shorten the life of a stored page |

The same writes call the storefront's revalidation address with `{paths, tags, at}`, signed, retried
by the queue, when one is configured. Paths are `/{type}/{slug}` with no locale and no tree.

**Can it be taken back.** Not a write.

### J4. Fetch the header and the footer

**Where they are.** Every page of the site, before anything else.

1. `GET /content/singletons/{key}` → the first published entry of a type whose kind is singleton.

**Result.** Site-wide text and images.

**If, and else.** A type that is not a singleton, unknown, or has nothing published in the language →
404 `content.not_found`; the storefront must draw a default header and not fail. The language is
negotiated as the entry's read is (`?locale`, the browser, the account, the default), so a translated
header can be asked for (F-395); a language with no published row is that 404, with no fallback to the
default. A members-only singleton opens for a member: the session is looked at.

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

| What is different                                                                    | The answer                                                                                      | What the person sees                      | What they can do                 |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------- |
| `via` badly written                                                                  | 400 `content.breadcrumb_via_term_invalid` or `…_via_type_invalid`                               | The page should fall back to the default  | Ask without `via`                |
| `via` names something unknown or inactive                                            | 400 `…_via_taxonomy_unknown`, `…_via_term_unknown`, `…_via_type_unknown`, `…_via_entry_unknown` | The same                                  | The same                         |
| `via` is real, but this entry is not under it                                        | 400 `content.breadcrumb_not_classified` or `content.breadcrumb_no_ancestor_ref`                 | The same: a stale link                    | The same                         |
| An ancestor in the tree is a draft, deleted, members-only or of another organisation | 200; the trail stops below it (F-396, F-653)                                                    | That parent and what is above it are gone | An editor publishes the ancestor |
| Relation not declared                                                                | 404 `content.relation_not_found`                                                                | Hide the block                            |                                  |
| Nothing refers here                                                                  | 200, empty                                                                                      | Hide the block                            |                                  |
| Members-only entries in the list                                                     | 200 without them, and `total` does not count them (#336)                                        | The entries they may open                 | Sign in                          |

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

1. **Fixed (F-393):** `getPage` counts the read (`countRead`), as `getEntry` and `getEntryByUrl` do
   (src/controllers/content/content-public.controller.ts). A storefront built on the composed page has
   views, trending, and visits for its depth beacons.
2. **Fixed (F-394):** a `locale` the caller sends scopes the whole list, rows and `total`, not only `q`
   (`listPublishedEntries` in src/services/content/content-read.service.ts). Without `locale` the list
   still holds every language.
3. **Fixed (F-395):** the singleton read takes the negotiated language and the reader's session
   (`getPublishedSingleton` in src/services/content/content-read.service.ts), so a translated header can
   be asked for and a member opens a members-only one.
4. **Fixed (F-257):** the page, specs, compare, trail, reverse, case-form and preview reads default to the
   instance's language when no `locale` is sent, no longer to `en`. The entry read beside them still
   negotiates from the browser; these do not, on purpose (a cached page is keyed by the language it was
   asked for). [src/services/content/content-page.service.ts and the services named in the row of J1]
5. **Fixed (F-379):** a price write or delete, and a renamed ancestor, refresh the composed pages
   (`bustContentPagesForEntry` from src/services/catalog/entry-price-admin.service.ts; the descendants'
   refresh in src/services/content/entry-admin.service.ts), and a user's own post does too (F-375). The
   page is no longer up to an hour old after these writes.
6. **Fixed (F-396):** the trail of a tree entry is cut at a draft, deleted or unreadable ancestor and keeps the nodes below it, as `climbEntries` does (`breadcrumbNodesFor` in src/services/content/content-breadcrumb.service.ts).
7. **Fixed (F-054):** specs, compare, trail, case form and reverse list resolve their entry through
   `findReadableEntry` with the reader and the storefront, so a members-only entry, or another shop's, is
   404 there as on its own page (src/services/spec/spec-read.service.ts,
   src/services/spec/spec-compare.service.ts, src/services/content/content-breadcrumb.service.ts,
   src/services/case/case-config.service.ts, src/services/content/content-reverse.service.ts). The trail's
   parents are gated the same way (F-653, fixed).
   **Fixed (#336):** so are the rows. A referrer the reader may not open (members-only, before its
   opening date, published after a lapsed member's term, another organisation's members, restricted to a
   role) is neither listed nor counted, on the reverse call and in the composed page
   (`listPublishedReferrers` in src/repositories/content/entry-reference.repository.ts, by the reader's
   gate `entryReaderGate`). An entry gated with the manner `teaser` is not listed either, as in no public
   list: its teaser is for whoever has its address. A reference field, a term's page and the related list
   pass the same gate, and since then so do the type's own list with its `total`, the search, the
   catalogue's grid, facets and suggestions, a shelf, the sitemap, and the other languages a page or its
   404 names (`availableLocales`): a sister the reader may not open is not offered.
8. **Fixed (F-397):** `getPublishedEntryByUrl` gives the teaser, as the slug read does, for an entry
   gated with the manner `teaser` (src/services/content/content-read.service.ts).
9. **Fixed (F-617):** docs/endpoints/scenarios/content/GET_content_typeKey_slug_case-form.md S3 says a
   DRAFT form is 404 here and at `/forms/{slug}`, as src/services/case/case-config.service.ts answers.
10. Revalidation paths carry neither locale nor the composed address of a page in a tree
    [src/services/content/revalidation.service.ts]; a storefront with such addresses must use the tags.
11. To decide: unknown terms are ignored under `or`. A shared link with a misspelt category shows more
    than was asked.
12. **Fixed (#336):** `total` counted entries dropped by date after the query. The dates are in the query
    now (`readableEntrySql` in src/services/membership/content-gate.ts), and each entry is judged by what
    the reader holds from its own organisation.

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
