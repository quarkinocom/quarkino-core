# Pictures and video

What happens to a file between the library and the eye: where a crop looks, which still stands before a
film, and what the public address gives to a visitor, a browser and a proxy.

## Who, and what must be true first

- **Writer** with `media.edit`, for the focus and the poster.
- **Visitor**, without anything. The file must be public and scanned clean, or never scanned.
- The sizes come from the [upload policy](upload-policies.md). Only sizes that have a height are cut by the
  focus; those with a width alone keep the whole picture.

## The map

```mermaid
flowchart TD
  asset["A picture in the library"] --> focus["Focus point set"]
  focus --> recut["Sizes with a height are cut again, at once"]
  recut --> addr["The same address, other bytes, a new entity tag"]
  addr --> cache["Browsers and proxies ask again and get the new cut"]
  film["A film"] --> poster["Poster: a picture of the library"]
  ask["GET /media/{assetId}"] --> ok{"Public, and clean or never scanned?"}
  ok -->|"no, or no such file"| none["404, one answer"]
  ok -->|"yes"| bytes["Bytes; a document is downloaded"]
```

## Journeys

### J1. Keep the face in the picture

**Where they are.** The panel of a picture, with its cuts beside it.

1. Click on the face → `PUT /admin/media/{id}/focal-point` `{focalPoint: {x, y}}`, 0 to 1 from the top left, or null for
   the middle → the sizes with a height are cut anew, in the storage location the file is in → 200 with
   the file.

**Result.** The point is kept exactly; the cut follows the nearest of nine places (corner, edge, middle).

**If, and else.**

| What is different                                             | The answer                           | What the person sees                                                                  | What they can do                                                 |
| ------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| A film, an SVG, a document                                    | 400 `media.focal_point_not_an_image` | No focus tool                                                                         |                                                                  |
| Outside 0 to 1, half a point                                  | 400 `REQUEST_VALIDATION`             |                                                                                       |                                                                  |
| Gone, or another organisation's                               | 404 `media.asset_not_found`          |                                                                                       |                                                                  |
| No size has a height (the default)                            | 200                                  | Nothing changes; a storefront may use the point itself                                | Sizes with a height in the policy                                |
| A large picture                                               | 200 after seconds                    | Disable the button                                                                    |                                                                  |
| The old crop still shows                                      | 200                                  | Not for long: a size is asked again on every view, and its entity tag holds the point | Reload                                                           |
| The file was moved to another location twice while it was cut | 409 `media.asset_moving`             | "Try again"                                                                           | Set the point again; a single move is redone where the file went |
| Right to left                                                 | 200                                  | The point is of the picture, never mirrored                                           |                                                                  |
| A second click, a retry                                       | 200                                  | The same                                                                              | Safe                                                             |

**What else changes.** The storefronts are told of a public picture (`kernel.asset.changed`,
[webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)). New bytes under the keys of this organisation and policy; the cuts of the same
picture in another organisation or under another policy are their own files and do not move. Pages that
show the picture are refreshed. Audit `media.focal_point_set`, with the point before and after and not the file's name (#331).

**Order and time.** Last writer wins; two at once may leave cuts of one and the point of the other
(_unverified_). **Can it be taken back.** Null, and the cuts are made in the middle again.

### J2. Give a film a cover

1. In the panel of the film choose a picture → `PUT /admin/media/{id}/poster` `{posterAssetId}`, null to
   take it away → 200.

**If, and else.**

| What is different                 | The answer                      | What the person sees           | What they can do |
| --------------------------------- | ------------------------------- | ------------------------------ | ---------------- |
| Not a film                        | 400 `media.poster_not_video`    | No such tool                   |                  |
| The picture is gone, or another's | 404 `media.poster_not_found`    | Reload                         |                  |
| Not a picture                     | 400 `media.poster_not_image`    | The picker shows pictures only |                  |
| A private cover for a public film | 400 `media.poster_visibility`   | "Not visible to visitors"      | A public one     |
| The film is gone                  | 404 `media.asset_not_found`     |                                |                  |
| The cover is deleted later        | (its deletion is refused first) | Forced: the film has none      |                  |

**Result.** Players show it before the film. **What else changes.** Pages with the film are refreshed, and the storefronts told
(`kernel.asset.changed`).
Audit `media.poster_set`, without the file's name (#331). **Order and time.** Last writer wins. **Can it be taken back.** Null.

### J3. The visitor sees it

1. The page uses the `url` an answer gives: `GET /media/{assetId}` for a file, and for a size
   `GET /media/{assetId}/{variant}/{name}` → the bytes, with "do not guess the type". `name` is
   the picture's name and the size's version (`blue-vase-3f9a1c0b7d2e4f68.webp`), which is made of its key, its dimensions, the focus and a digest of its bytes. With the current one the
   answer says "keep for a year, will never change", as the original's does; a new cut is a new address.
   The words (the picture's title in the first of its languages by code, else its file's name) are for people
   and search engines: any others answer the same bytes. `GET /media/{assetId}/{variant}`, without a version or with
   an older one, still answers today's cut, with `public, max-age=0, must-revalidate`. The `ETag` is the
   version, and a repeat with it gets `304` without reading the object. `original` is the file itself
   [src/controllers/media/media.controller.ts `streamAsset`; src/services/media/picture-address.ts].
   The answer names no language and no shop and sets no cookie, so a shared cache keeps one copy, and a
   visitor's address may ask for 1500 a minute.
2. A picture's sizes are WebP whatever the original, unless the policy names another encoding. A size names
   its `format` (`webp`, `avif`, `jpeg` or `png`) in the file's `variants`; a size made before the encoding
   could be chosen names none and is WebP. A size in another encoding is stored under its own extension
   and sent with its own content type (`image/avif`, …). An SVG
   comes locked so that it cannot run. A document is always downloaded, under its own name: a name with
   letters outside ASCII is sent as `filename*=UTF-8''…` beside an ASCII `filename`
   [src/utils/http-encoding.ts `attachmentDisposition`].

**If, and else.**

| What is different                                       | The answer                                                                                  | What the visitor sees                                                                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| No such file, private, waiting, infected                | 404 `media.media_not_found`, one answer                                                     | A broken picture (a page of any origin can read the 404); nothing is told                                                      |
| No such size                                            | 404 `media.media_variant_not_found`                                                         | The same. A size added yesterday, old picture: rebuild it                                                                      |
| A document with a Persian name                          | 200, downloaded                                                                             | Under its Persian name; an old client shows the ASCII fallback                                                                 |
| Seeking in a long film                                  | 200, the whole from the start                                                               | Phones that ask for parts may not play it (_unverified_ in a browser)                                                          |
| Read again, the original                                | nothing is asked: kept a year                                                               | Its key is its content, so it cannot change                                                                                    |
| Read again, a size at its versioned address             | nothing is asked: kept a year                                                               | A new focus or a rebuild gives the page a new address                                                                          |
| Read again, a size without its version                  | 304 while the tag matches                                                                   | A new focus or a rebuild changes the tag: the new cut                                                                          |
| Deleted or infected since                               | 404 for new visitors                                                                        | Who has it keeps it, also proxies                                                                                              |
| The bytes are missing in storage                        | 404 `media.media_not_found`, kept by nobody; with a fallback location set, answered from it | A broken picture, or the file ([storage locations](storage-locations.md)). `quarkino doctor` names the pictures without a file |
| The page is on another origin (the panel, a storefront) | the same 200, marked `Cross-Origin-Resource-Policy: cross-origin`                           | The picture                                                                                                                    |
| Signed out, another language                            | the same                                                                                    | The same: nobody is identified                                                                                                 |

**What else changes.** Nothing; views are not counted. Private files go out elsewhere:
[album downloads](../06-editorial/album-downloads.md), [signed links](private-files.md).

**Order and time.** As the cache says: an original and a versioned size for a year, any other address of a
size until its tag changes. **Can it be
taken back.** An original not from caches.

## Seen as a product

1. Works well: one 404 for every reason; documents and SVG cannot run in the site's name. Checked.
2. **Fixed (F-410):** a size is served `public, max-age=0, must-revalidate` with an `ETag` of its key,
   dimensions and focus, and `304` on a match, so that addresses already printed keep working. The
   addresses answers give out carry the version beside it, and those are kept a year
   (`src/controllers/media/media.controller.ts` `streamAsset`; `cutVersion`).
3. **Fixed (F-411):** the download name goes through `attachmentDisposition`: a name outside ASCII is sent
   as `filename*=UTF-8''…` (RFC 6266) beside an ASCII `filename` (`src/utils/http-encoding.ts`).
4. **Fixed (F-412):** setting the focus refreshes the pages that show the picture and is audited
   (`media.focal_point_set`); so is the poster (`media.poster_set`) (`src/services/media/media.service.ts`
   `setFocalPoint`, `setPoster`).
5. **Fixed (F-413):** a cut is stored under `media/<checksum>/<organisation>/<policy>/<name>`, so the same
   bytes in two organisations or under two policies have their own cuts (`src/lib/storage/keys.ts`
   `variantKey`). Cuts made before this keep the old shared key until the file is rebuilt (_unverified_ for
   how many such rows exist).
6. Missing: parts of a film (Range), sizes of a film, a still taken from it.
7. Missing: AVIF, and a size by request.
8. To decide: nine places of cut, or the exact point.
9. **Fixed (#192):** the panel and a storefront run on origins of their own, and a browser refused them every
   picture: the header said `same-origin`. A public file says `cross-origin` now. A picture whose file is
   lost answered 500 and answers 404; a fresh install no longer makes records without files.

## Operations told here

| Operation                               | Journey | Scenario document                                                                   |
| --------------------------------------- | ------- | ----------------------------------------------------------------------------------- |
| `PUT /admin/media/{id}/focal-point`     | J1      | [scenario](../../endpoints/scenarios/admin-media/PUT_admin_media_id_focal-point.md) |
| `PUT /admin/media/{id}/poster`          | J2      | [scenario](../../endpoints/scenarios/admin-media/PUT_admin_media_id_poster.md)      |
| `GET /media/{assetId}`                  | J3      | [scenario](../../endpoints/scenarios/media/GET_media_assetId.md)                    |
| `GET /media/{assetId}/{variant}`        | J3      | [scenario](../../endpoints/scenarios/media/GET_media_assetId_variant.md)            |
| `GET /media/{assetId}/{variant}/{name}` | J3      | [scenario](../../endpoints/scenarios/media/GET_media_assetId_variant_name.md)       |
