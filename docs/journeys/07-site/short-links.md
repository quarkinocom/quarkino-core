# Short links

A short address on a poster, in a message or behind a printed code that leads to a page or to another
site, and counts who came from where. It lives at the site's own address under `/s/`, so it survives the
page's slug.

## Who, and what must be true first

- **Editor** with `links.list`, `links.view`, `links.create`, `links.edit`, `links.destroy`.
- **Visitor**, who follows it. **Reader of reports**, for the campaigns over all links.
- **The system**, which mints one at the creation of an entry when its type asks (`autoShortLink`, see
  [content types](../05-content-model/content-types.md)).
- The storefront forwards `/s/…` to the API: an inside target is sent as a path, not a full address.
- A link belongs to an organisation; what an editor reaches follows the grant, verb by verb. Keys are
  unique over the instance.

## The map

```mermaid
stateDiagram-v2
  [*] --> Live: minted, by hand or by the type
  Live --> Paused: enabled false
  Paused --> Live: enabled true
  Live --> Expired: the date passes
  Expired --> Live: date moved or cleared
  Live --> Dark: its page is unpublished
  Dark --> Live: published again
  Live --> Retired: deleted, key kept out of use
  Paused --> Retired: deleted
  Retired --> Live: minted again with that key, same organisation only
```

## Journeys

### J1. Make a short link for a poster

**Where they are.** Content, Links, Short links, or the side of an entry.

1. Choose a page or paste an address; leave the key empty or type `spring`; perhaps an end and a note →
   `POST /admin/links/short-links` `{key?, targetType?, targetUrl? or targetEntryId?, expiresAt?, enabled?,
note?}` → 201 with key and target.
2. Empty key: 7 characters for a public target, 26 for a page not yet published, so that it cannot be
   guessed [src/services/seo/short-link.service.ts].
3. Copy the address, or take the code (J3).

**Result.** The address works at once, for a published page.

**If, and else.**

| What is different                             | The answer                                               | What the person sees              | What they can do                                                                                                   |
| --------------------------------------------- | -------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Neither page nor address                      | 422 `short_link.target_required`                         | The target                        |                                                                                                                    |
| The page is another organisation's, or absent | 422 `short_link.target_entry_missing`                    | The same sentence for both        | Act in that organisation                                                                                           |
| An unsafe or not allowed address              | 422 `redirect.target_…`, as in [redirects](redirects.md) | The target                        | The list of allowed hosts applies here too                                                                         |
| Key too short, too long                       | 400 `REQUEST_VALIDATION` / 422 `short_link.key_length`   | 3 to 64                           |                                                                                                                    |
| Capitals, spaces, Persian                     | 422 `short_link.key_charset`                             | `a-z`, `0-9`, hyphen              |                                                                                                                    |
| `admin`, `cart` and other words of the site   | 422 `short_link.key_reserved`                            | Taken by the site                 |                                                                                                                    |
| Own key for an unpublished page               | 422 `short_link.key_manual_private_target`               | "Publish first, or let us choose" | Publish, or leave empty                                                                                            |
| The key is in use                             | 409 `short_link.key_exists`                              | Another key                       | The same answer for a key **retired** by another organisation: nobody here can find it, **dead end** for that word |
| No free key found                             | 409 `short_link.key_generation_failed`                   | Again                             | Again                                                                                                              |
| An end that is no date                        | 400 `REQUEST_VALIDATION`                                 | The date                          |                                                                                                                    |
| An end in the past                            | 201                                                      | Saved, and dead from birth        | Say so on screen; move the date                                                                                    |
| Second click without a key                    | 201 twice                                                | Two links to one page             | Delete one before anything is printed                                                                              |
| Second click with a key                       | 409 for the second                                       | Reload                            |                                                                                                                    |
| A page in the trash                           | 201                                                      | A link to nothing (see below)     | Do not offer trashed pages                                                                                         |

**What else changes.** Audit `create`. Nothing is told to the page.

**Order and time.** The unique index decides between two people with one key. The automatic link is minted
after the entry is created and outside its transaction: if it fails, the entry has none, and only a log
line says so.

**Can it be taken back.** Pause, or delete (J2).

### J2. Change, pause or retire it

1. The list → `GET /admin/links/short-links` with `enabled`, `search` in the key, sorted by key, clicks,
   end or date → a page of at most 100. Open one → `GET /admin/links/short-links/{id}`.
2. Another target, another end, a note, off → `PATCH /admin/links/short-links/{id}` → 200. `expiresAt: null`
   takes the end away. The key never changes.
3. For good → `DELETE /admin/links/short-links/{id}` → 204. The clicks go with it; the key is retired.

**If, and else.**

| What is different                        | The answer                                        | What the person sees             | What they can do                                                      |
| ---------------------------------------- | ------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------- |
| A new key                                | 400, unknown field                                | Printed keys do not change       | A second link                                                         |
| Both kinds of target without a type      | 422 `short_link.target_ambiguous`                 | Choose one                       |                                                                       |
| To an unpublished page, with a short key | 422 `short_link.key_too_short_for_private_target` | A guessable key on a hidden page | Publish first, or make a new link                                     |
| Gone, or outside the reach               | 404 `short_link.not_found`                        | Reload                           |                                                                       |
| Nothing changed                          | 400, field `_`                                    |                                  |                                                                       |
| Deleting one that hangs in the street    | 204                                               | Every code on paper answers 404  | Offer "pause" and "new target" first; show the clicks in the question |

**What else changes.** Audit; that of a deletion holds key and count. A changed target is followed by the
next visitor: 302 is not remembered by browsers.

**Order and time.** Last writer wins, per field.

**Can it be taken back.** The key can be minted again by the same organisation; counts are lost. If the
organisation is deleted the key is gone for ever.

### J3. Print the code

1. On the link, "QR" with size and margin → `GET /admin/links/short-links/{id}/qr?size=8&margin=4&ecc=M` →
   an SVG, black on white, of the organisation's storefront address and `/s/key`.

**If, and else.**

| What is different                          | The answer                                                    | What the person sees              | What they can do                                                      |
| ------------------------------------------ | ------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------- |
| Expired, or paused                         | 409 `short_link.qr_expired`, `short_link.qr_disabled`         | "Nobody would arrive"             | `includeInactive=true`, then a header says `x-short-link-live: false` |
| Size, margin or level out of range         | 400                                                           | 1 to 64, 0 to 16, `L` `M` `Q` `H` |                                                                       |
| The page is unpublished                    | 200, and the header says live: it knows expiry and pause only | A code that leads nowhere today   | Publish before the poster hangs                                       |
| The storefront's address changed yesterday | 200, perhaps the old code from the browser                    | The old address in a new print    | Reload without the cache                                              |

**Result.** A file for the printer. **What else changes.** Nothing; not audited. **Order and time.** Kept in
the browser a day. **Can it be taken back.** Paper cannot: never delete a printed link, change its target.

### J4. The visitor follows it

1. `GET /s/{key}` with whatever the messenger appended → 302 to the page's path or the other address. Five
   campaign words (`utm_source` and its four sisters) are carried on, at most 200 characters each; where the
   target has its own, the target's stands.
2. The visit is counted for the day (UTC) and the campaign; written every half minute.

**If, and else.**

| What is different                             | The answer                              | What the visitor sees                                                                     |
| --------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------- |
| Unknown, paused, expired, page unpublished    | 404, one and the same                   | "Not found": nobody learns which. Also counted as a [broken address](broken-addresses.md) |
| A rule exists for `/s/…`                      | that redirect                           | The editor can save a retired poster this way                                             |
| The page is in the trash                      | 302 to a page that is 404               | "Not found" after one step, and a click is counted                                        |
| The page has a Persian slug                   | an error (see below)                    | An error page                                                                             |
| A page below another, with composed addresses | 302 to its short path, not its full one | "Not found", or one more step                                                             |
| The fifty-first campaign in one day           | 302                                     | Counted under "(other)"                                                                   |
| A preview robot of a messenger                | 302                                     | Counted as a person                                                                       |
| The API crashes before the half minute        | 302                                     | Up to 30 seconds of clicks are lost; an orderly stop writes them first                    |

**Order and time.** At the second of the end, the link is over. **Can it be taken back.** No.

### J5. Did the poster work?

1. On the link → `GET /admin/links/short-links/{id}/clicks?from=&to=` → a series by day and campaign, the
   total in the window and the total of its life. The first day counts, the last does not.
2. For all links together, the report "short link campaigns" (`links.short_link_campaigns`).

**If, and else.**

| What is different          | The answer                 | What the person sees                       | What they can do        |
| -------------------------- | -------------------------- | ------------------------------------------ | ----------------------- |
| Nobody yet                 | 200, empty series          | "No visits"                                |                         |
| Just now clicked           | 200                        | May lag half a minute with several servers | Wait                    |
| In Tehran after midnight   | 200                        | Yesterday: days are UTC                    | Say so beside the chart |
| Gone, or outside the reach | 404 `short_link.not_found` |                                            |                         |

## Seen as a product

1. Works well: one 404 for every "no", long keys for hidden pages, retired keys never pass to somebody
   else. Checked.
2. **Found:** following asks for `PUBLISHED` and not for "not in the trash"
   (src/services/seo/short-link-resolver.ts:90 and :130), and a trashed page keeps that status; a trashed
   page may be chosen as a target as well (src/services/seo/short-link.service.ts:256). Checked.
3. **Found:** the target is put into the header as it is (src/routes/seo/short-link.routes.ts:52), while
   the not-found redirect encodes it. Node refuses letters outside Latin-1 in a header
   (`ERR_INVALID_CHAR`): a link to a page with a Persian slug fails unless a campaign word was added.
   Checked, including the refusal by Node; the status of 500 is _unverified_ by a run.
4. **Found:** the path of a page below another is not composed, so links lead to the short path
   ([SEO](seo-and-sitemap.md), item 3). Checked.
5. **Found:** an end in the past is accepted (src/services/seo/short-link.service.ts:289 judges only
   whether it is a date), and the code for an unpublished page is called live (:638). Checked.
6. **Found:** the entity tag of the code does not include the storefront's address
   (src/controllers/admin/admin-short-link.controller.ts:184), and the code is kept for a day: after a change
   of address an old code may be printed. A conditional request is not answered with 304. Checked.
7. Missing: the entry's own link on the entry, and a list by entry; a filter by target.
8. Missing: PNG, colour, a logo, and the full address in the answer of the create.
9. Missing: robots told from people in the counts.
10. To decide: days in the site's time zone.

## Operations told here

| Operation                                  | Journey | Scenario document                                                                          |
| ------------------------------------------ | ------- | ------------------------------------------------------------------------------------------ |
| `POST /admin/links/short-links`            | J1      | [scenario](../../endpoints/scenarios/admin-links/POST_admin_links_short-links.md)          |
| `GET /admin/links/short-links`             | J2      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_short-links.md)           |
| `GET /admin/links/short-links/{id}`        | J2      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_short-links_id.md)        |
| `PATCH /admin/links/short-links/{id}`      | J2      | [scenario](../../endpoints/scenarios/admin-links/PATCH_admin_links_short-links_id.md)      |
| `DELETE /admin/links/short-links/{id}`     | J2      | [scenario](../../endpoints/scenarios/admin-links/DELETE_admin_links_short-links_id.md)     |
| `GET /admin/links/short-links/{id}/qr`     | J3      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_short-links_id_qr.md)     |
| `GET /s/{key}`                             | J4      | [scenario](../../endpoints/scenarios/short-links/GET_s_key.md)                             |
| `GET /admin/links/short-links/{id}/clicks` | J5      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_short-links_id_clicks.md) |
