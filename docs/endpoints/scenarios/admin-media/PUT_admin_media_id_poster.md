---
id: PUT /admin/media/{id}/poster
auth: admin
feature: "—"
test: test/endpoint/admin/media-poster.test.ts
dependsOn:
  - POST /admin/media/
  - POST /admin/media/uploads/{id}/confirm
settings: []
i18n: n/a
notes: "A link between two assets, never a change to either one's bytes. The poster has the video's privacy, and the database holds that in both directions."
---

# PUT /admin/media/{id}/poster — scenarios

- **Auth:** admin · **Permission:** `media.edit`
- **Depends on:** `POST /admin/media/`, `POST /admin/media/uploads/{id}/confirm`
- **Test:** `test/endpoint/admin/media-poster.test.ts`

## The client supplies the poster

A poster is the image a player shows before a video plays. The server does not extract frames or
transcode (#701). The client captures a frame in the browser, or uploads an image, and this endpoint
links that IMAGE asset to the VIDEO asset. Neither asset's bytes, key or renditions change (S1).

The poster travels in the video's asset DTO as `poster: { id, url, variants } | null`, on the admin
reads and on every public page that shows the video (S11). The renditions travel with it, so a player
can be given the size it needs rather than the full image.

## The poster has the video's privacy

The HTML standard describes a poster as a representative frame of the video. A public poster on a
private video would therefore disclose what the video shows. A private poster on a public video would
be a link the public proxy refuses to serve. Both are refused with `media.poster_visibility` (S7). The
image is not quietly made private instead, because that would change what every other page using the
image shows.

No surface changes an asset's privacy today. The rule is still enforced in the database, by the trigger
`assets_poster_matches_video`, in both directions. A later change to the video's privacy or to the
poster's is refused while they are linked, and so is a link written past the service (S8).

## Kinds, and why there is no cycle

Only a VIDEO carries a poster, and only an IMAGE is one. So a chain cannot form, and there is no cycle
to look for. A video named as its own poster is refused as "not an image" (S3). The database holds the
first half with a CHECK constraint and the second with the trigger.

## Deleting the poster

A video's poster is a usage of the image, like a menu icon. `GET /admin/media/{id}/usages` names it, and
the delete is refused while it is in use (S12). A forced delete sets the video's poster to null
(`SET NULL`); the video stays readable. The page cache records the poster as an asset the page shows,
so the forced delete also invalidates every page showing the video. A poster in use is not reported as
an orphan (S13).

## Not applicable

- **feature-gate**, **ratelimit**, **locale** — no flag, no limiter, nothing translatable. Refusals are
  rendered in the request's locale like every other. Setting the same link twice is an idempotent write,
  so the only conflict is the delete's (S12).

## Scenarios

| #   | Given / When                                                                                             | Then                                                                                                                                            | Class                          |
| --- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| S1  | 🔴 A video and an image in one organisation; the image is set as the poster                              | 200 with `poster: { id, url, variants }`; the detail and the list return it; neither asset's bytes or row otherwise moved                       | `happy` · `round-trip`         |
| S2  | `posterAssetId: null` after a poster                                                                     | 200 with `poster: null`; the image is untouched                                                                                                 | `happy`                        |
| S3  | An image as the target; a video, an SVG, or the video itself as the poster                               | 400 `media.poster_not_video` / `media.poster_not_image`; nothing linked                                                                         | `validation`                   |
| S4  | No `posterAssetId`; a number; an empty string; 41 characters; an undeclared property                     | 400 `REQUEST_VALIDATION` naming the field                                                                                                       | `validation`                   |
| S5  | A video id that names nothing; a poster id that names nothing                                            | 404 each; the poster's is `media.poster_not_found`                                                                                              | `notfound`                     |
| S6  | The 200 body; no cookie; a garbage token; an admin holding `content:manage` only                         | no storage key, bucket URL or checksum; 401; 401; 403; nothing linked                                                                           | `pii` · `unauth` · `forbidden` |
| S7  | 🔒 A public image on a private video; a private image on a public video                                  | 400 `media.poster_visibility` both; matching privacy links, both ways                                                                           | `validation`                   |
| S8  | 🔒 A linked video or poster made private underneath the link; a mismatched link written past the service | refused by the database; both rows unchanged; once unlinked, the image's privacy is its own again                                               | `validation`                   |
| S9  | 🔒 Another organisation's image as the poster                                                            | 404, byte-identical to an id that names nothing; our own image links                                                                            | `ownership`                    |
| S10 | 🔒 Another organisation's video                                                                          | 404, to set and to clear; its row unchanged                                                                                                     | `ownership`                    |
| S11 | A published entry showing the video; the poster set, then cleared                                        | the public page carries the poster, then `null`, with no stale page between; the proxy serves the poster                                        | `round-trip`                   |
| S12 | 🔴 The poster image deleted                                                                              | 409 while used, with the video named in its usages; forced, 204, the video readable with `poster: null`, and the public page no longer shows it | `conflict`                     |
| S13 | A poster in use, past the orphan grace period                                                            | not in the orphan report; an unused image is                                                                                                    | `list`                         |
| S14 | A poster uploaded direct-to-bucket, and one uploaded in-process                                          | the same asset shape from both, and the same poster once linked                                                                                 | `round-trip`                   |
