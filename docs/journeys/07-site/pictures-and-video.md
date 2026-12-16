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
  recut --> addr["The same address, other bytes"]
  addr --> cache["Browsers and proxies keep the old for a year"]
  film["A film"] --> poster["Poster: a picture of the library"]
  ask["GET /media/{assetId}"] --> ok{"Public, and clean or never scanned?"}
  ok -->|"no, or no such file"| none["404, one answer"]
  ok -->|"yes"| bytes["Bytes; a document is downloaded"]
```

## Journeys

### J1. Keep the face in the picture

**Where they are.** The panel of a picture, with its cuts beside it.

1. Click on the face → `PUT /admin/media/{id}/focal-point` `{focalPoint: {x, y}}`, 0 to 1 from the top left, or null for
   the middle → the sizes with a height are cut anew → 200 with the file.

**Result.** The point is kept exactly; the cut follows the nearest of nine places (corner, edge, middle).

**If, and else.**

| What is different                  | The answer                           | What the person sees                                   | What they can do                                 |
| ---------------------------------- | ------------------------------------ | ------------------------------------------------------ | ------------------------------------------------ |
| A film, an SVG, a document         | 400 `media.focal_point_not_an_image` | No focus tool                                          |                                                  |
| Outside 0 to 1, half a point       | 400 `REQUEST_VALIDATION`             |                                                        |                                                  |
| Gone, or another organisation's    | 404 `media.asset_not_found`          |                                                        |                                                  |
| No size has a height (the default) | 200                                  | Nothing changes; a storefront may use the point itself | Sizes with a height in the policy                |
| A large picture                    | 200 after seconds                    | Disable the button                                     |                                                  |
| The old crop still shows           | 200                                  | The browser kept it, up to a year                      | Nothing helps the visitors: **dead end** (below) |
| Right to left                      | 200                                  | The point is of the picture, never mirrored            |                                                  |
| A second click, a retry            | 200                                  | The same                                               | Safe                                             |

**What else changes.** New bytes under old keys. No audit, no refresh of pages.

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

**Result.** Players show it before the film. **What else changes.** Pages with the film are refreshed. No
audit. **Order and time.** Last writer wins. **Can it be taken back.** Null.

### J3. The visitor sees it

1. The page names `GET /media/{assetId}` or, for a size, `GET /media/{assetId}/{variant}`; `original` is
   the file itself → the bytes, with "keep for a year, will never change" and "do not guess the type".
2. A picture's sizes are WebP whatever the original. An SVG comes locked so that it cannot run. A document
   is always downloaded, under its own name.

**If, and else.**

| What is different                        | The answer                              | What the visitor sees                                                 |
| ---------------------------------------- | --------------------------------------- | --------------------------------------------------------------------- |
| No such file, private, waiting, infected | 404 `media.media_not_found`, one answer | A broken picture; nothing is told                                     |
| No such size                             | 404 `media.media_variant_not_found`     | The same. A size added yesterday, old picture: rebuild it             |
| A document with a Persian name           | an error (below)                        | No download: **dead end**                                             |
| Seeking in a long film                   | 200, the whole from the start           | Phones that ask for parts may not play it (_unverified_ in a browser) |
| Read again                               | nothing is asked: kept a year           | There is no tag to ask with, either                                   |
| Deleted or infected since                | 404 for new visitors                    | Who has it keeps it, also proxies                                     |
| The bytes are missing in storage         | 500 (_unverified_)                      | A broken picture                                                      |
| Signed out, another language             | the same                                | The same: nobody is identified                                        |

**What else changes.** Nothing; views are not counted. Private files go out elsewhere:
[album downloads](../06-editorial/album-downloads.md).

**Order and time.** As the cache says. **Can it be taken back.** Not from caches.

## Seen as a product

1. Works well: one 404 for every reason; documents and SVG cannot run in the site's name. Checked.
2. **Found:** the address promises a year without change (src/controllers/media/media.controller.ts:50),
   and the focus, a rebuild and another file with the same fingerprint change the bytes behind it
   (src/services/media/image-pipeline.ts:330). Visitors keep the old crop; the editor sees "it does not
   work". Checked. A version in the address would end it.
3. **Found:** a document's name goes into the header as it is (src/controllers/media/media.controller.ts:65;
   the cleaning at :73 leaves letters outside Latin-1). Node refuses such a header (`ERR_INVALID_CHAR`):
   every Persian-named PDF fails. Checked, including Node's refusal; the status of 500 is _unverified_ by a
   run.
4. **Found:** setting the focus refreshes no page (src/services/media/media.service.ts:702), and neither it
   nor the poster is audited. Checked.
5. **Found:** the same picture in two organisations, or under two policies, shares its cut files: the focus
   of one moves the crop of the other (src/lib/storage/keys.ts:103,
   src/services/media/image-pipeline.ts:330). Checked.
6. Missing: parts of a film (Range), sizes of a film, a still taken from it.
7. Missing: AVIF, and a size by request.
8. To decide: nine places of cut, or the exact point.

## Operations told here

| Operation                           | Journey | Scenario document                                                                   |
| ----------------------------------- | ------- | ----------------------------------------------------------------------------------- |
| `PUT /admin/media/{id}/focal-point` | J1      | [scenario](../../endpoints/scenarios/admin-media/PUT_admin_media_id_focal-point.md) |
| `PUT /admin/media/{id}/poster`      | J2      | [scenario](../../endpoints/scenarios/admin-media/PUT_admin_media_id_poster.md)      |
| `GET /media/{assetId}`              | J3      | [scenario](../../endpoints/scenarios/media/GET_media_assetId.md)                    |
| `GET /media/{assetId}/{variant}`    | J3      | [scenario](../../endpoints/scenarios/media/GET_media_assetId_variant.md)            |
