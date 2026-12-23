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
  Live --> Dark: its page is unpublished or trashed
  Dark --> Live: published again, or restored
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
| An end in the past                            | 422 `short_link.expiry_in_past`                          | The date                          | A date in the future                                                                                               |
| Second click without a key                    | 201 twice                                                | Two links to one page             | Delete one before anything is printed                                                                              |
| Second click with a key                       | 409 for the second                                       | Reload                            |                                                                                                                    |
| A page in the trash                           | 422 `short_link.target_entry_missing`                    | The same sentence as for absent   | Restore the page first                                                                                             |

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

**Order and time.** Last writer wins, per field. An end in the past is refused on a change as on a
create (422 `short_link.expiry_in_past`), unless it is the end the link already has: an end that lapsed is
sent back unchanged without a refusal.

**Can it be taken back.** The key can be minted again by the same organisation; counts are lost. If the
organisation is deleted the key is gone for ever.

### J3. Print the code

1. On the link, "QR" with size and margin → `GET /admin/links/short-links/{id}/qr?size=8&margin=4&ecc=M` →
   an SVG, black on white, of the organisation's storefront address and `/s/key`.

**If, and else.**

| What is different                          | The answer                                            | What the person sees                                               | What they can do                                                      |
| ------------------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Expired, or paused                         | 409 `short_link.qr_expired`, `short_link.qr_disabled` | "Nobody would arrive"                                              | `includeInactive=true`, then a header says `x-short-link-live: false` |
| Size, margin or level out of range         | 400                                                   | 1 to 64, 0 to 16, `L` `M` `Q` `H`                                  |                                                                       |
| The page is unpublished or in the trash    | 200, with `x-short-link-live: false`                  | A code that leads nowhere today                                    | Publish before the poster hangs                                       |
| The storefront's address changed yesterday | 200, a new code                                       | The new address: the entity tag holds the address the code encodes |                                                                       |
| Asked again, nothing changed               | 304 on `If-None-Match`                                | The kept file                                                      |                                                                       |

**Result.** A file for the printer. **What else changes.** Nothing; not audited. **Order and time.** Kept in
the browser a day. **Can it be taken back.** Paper cannot: never delete a printed link, change its target.

### J4. The visitor follows it

1. `GET /s/{key}` with whatever the messenger appended → 302 to the page's path or the other address. Five
   campaign words (`utm_source` and its four sisters) are carried on, at most 200 characters each; where the
   target has its own, the target's stands.
2. The visit is counted for the day (UTC) and the campaign; written every half minute.

**If, and else.**

| What is different                                          | The answer                              | What the visitor sees                                                                     |
| ---------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------- |
| Unknown, paused, expired, page unpublished or in the trash | 404, one and the same                   | "Not found": nobody learns which. Also counted as a [broken address](broken-addresses.md) |
| A rule exists for `/s/…`                                   | that redirect                           | The editor can save a retired poster this way                                             |
| The page has a Persian slug                                | 302, the target percent-encoded         | The page                                                                                  |
| A page below another, with composed addresses              | 302 to its short path, not its full one | "Not found", or one more step                                                             |
| The fifty-first campaign in one day                        | 302                                     | Counted under "(other)"                                                                   |
| A preview robot of a messenger                             | 302                                     | Counted as a person                                                                       |
| The API crashes before the half minute                     | 302                                     | Up to 30 seconds of clicks are lost; an orderly stop writes them first                    |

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
2. **Fixed (F-424):** following needs the page published **and** outside the trash, and a trashed page
   cannot be chosen as a target (`src/services/seo/short-link-resolver.ts` `destinationOf`,
   `src/services/seo/short-link.service.ts`).
3. **Fixed (F-411):** the target is percent-encoded where a header cannot carry its letters
   (`encodeUrlNonAscii`, `src/services/seo/short-link-resolver.ts`): a link to a Persian slug is a 302.
4. **Found (F-419):** the path of a page below another is still not composed here: `destinationOf` builds
   the path from slug and declared canonical alone, so the link leads to the short path while canonical and
   sitemap now name the composed one (src/services/seo/short-link-resolver.ts:140, `entryPublicPath`
   without `composedPath`; [SEO](seo-and-sitemap.md), item 3). Checked.
5. **Fixed (F-425):** an end in the past is refused, 422 `short_link.expiry_in_past`, unless it is the end
   the link already has; the code of a page that is a draft or in the trash says `live: false`
   (`src/services/seo/short-link.service.ts` `parseExpiry`, `shortLinkQrCode`).
6. **Fixed (F-426):** the entity tag of the code holds a hash of the address it encodes, and a matching
   `If-None-Match` is answered 304 (`src/controllers/admin/admin-short-link.controller.ts`).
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
