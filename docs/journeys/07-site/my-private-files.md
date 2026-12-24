# My private files

A person who sent a private file through an upload door can open it again later: an identity card sent
to complete a profile, a picture attached to their own post. Private files have no public address
(`url` is null, #178), so the person asks for a short-lived link, the same kind an operator gets from
the media library. The operator's side is in [the media library](media-library.md).

## Who, and what must be true first

- **A signed-in person.** No permission is needed: the session names the owner, and the asset's id is
  the only input.
- **The file is theirs** (`ownsPrivateFile`, [D-010](../../decisions/D-010-storage-locations.md),
  section E). All three must hold:
  1. they uploaded it (`createdById` is the caller);
  2. it came through an upload door, with an intent (`uploadIntent` is not empty), not through the
     library, whose files are the organisation's;
  3. every record that uses it is theirs: their own UGC post or their own public profile. A file
     attached to anybody else's record, or to a record of a kind the kernel cannot name a person for,
     is no longer theirs.
- **The file is private.** A public file has an address already.
- The setting `media_private_link_ttl_seconds` (default 120, held between 30 and 600) decides how long a
  link lives.

## The map

```mermaid
flowchart TD
  ask["POST /me/media/{id}/private-link"] --> own{"Theirs? uploader, upload door, every record theirs"}
  own -->|no, or no such file| nf["404 media.media_not_found"]
  own -->|yes| door{"Opened from its own record? form file, receipt, case document"}
  door -->|yes| elsewhere["409 media.private_link_opened_elsewhere"]
  door -->|no| priv{"Private?"}
  priv -->|no| pub["409 media.private_link_public_file"]
  priv -->|yes| cut{"Size asked for exists?"}
  cut -->|no| nv["404 media.media_variant_not_found"]
  cut -->|yes| link["201: a link good for a few minutes"]
  link --> open["GET /media/private/{token}"]
  open --> again{"Still theirs, still in time?"}
  again -->|yes| bytes["200: the bytes, nothing audited"]
  again -->|no| gone["404 media.private_link_invalid"]
```

## Journeys

### J1. Open a file I sent earlier

**Where they are.** Their profile, or one of their posts, in the product's own app. The file shows as an
icon or a placeholder: its `url` is null and `isPrivate` true.

1. They press "open" → `POST /me/media/{id}/private-link`, optionally with `{variant}` for one size of a
   picture → 201 `{url, expiresAt, expiresInSeconds, variant}`, with `Cache-Control: no-store`.
2. The app opens `url` straight away, in a new tab or an image element, without the session cookie →
   `GET /media/private/{token}` → the bytes. That operation is told with the operator's link.
3. The link is used at once and not stored: it stops opening at `expiresAt`.

**Result.** The person sees their file. Nothing is recorded about the reading.

**If, and else.**

| What is different                                                             | The answer                                             | What the person sees                                   | What they can do                                          |
| ----------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------ | --------------------------------------------------------- |
| Not signed in                                                                 | 401                                                    | The sign-in page                                       | Sign in, then ask again                                   |
| Somebody else's file, a guest's upload, or no such id                         | 404 `media.media_not_found`, one body for all          | "Not found"                                            | Nothing: the answer says no more than an unknown id would |
| A file they put in the library rather than through an upload door             | 404 `media.media_not_found`                            | "Not found"                                            | Ask an operator: library files are the organisation's     |
| Their file, now attached to somebody else's record or to an operator's record | 404 `media.media_not_found`                            | "Not found"                                            | Ask the owner of that record                              |
| A form's file, a payment receipt or a case document of theirs                 | 409 `media.private_link_opened_elsewhere`              | "Open it from the submission, the payment or the case" | Use that record's own door                                |
| A public file of theirs                                                       | 409 `media.private_link_public_file`                   | The app should never ask: it has `url`                 | Use `url`                                                 |
| A size that does not exist                                                    | 404 `media.media_variant_not_found`, to the owner only | No link                                                | Ask without `variant`, for the original                   |
| Too many links in an hour                                                     | 429                                                    | "Try again later"                                      | Wait. The route is metered, 30 an hour per person         |
| The link opened after `expiresAt`                                             | 404 `media.private_link_invalid`                       | A broken file                                          | Ask for a new link (J1 again)                             |

**What else changes.** Nothing. Neither the mint nor the download writes an audit row (#178, decision 3):
a person reading their own file is not an event worth recording. An operator's link to the same file is
still audited at both ends.

**Order and time.**

- A link lives `media_private_link_ttl_seconds` from the mint, two minutes by default.
- Ownership is read again when the link is opened. If the file is attached to somebody else's record
  between the mint and the download, the link answers 404 `media.private_link_invalid`.
- Two mints give two independent links; neither cancels the other.
- A link is not tied to the session: whoever holds it can open it until it expires. That is why it is
  short and `no-store`.

**Can it be taken back.** There is nothing to take back: a link cannot be revoked before it expires, and
it changes no record.

## Seen as a product

1. A file an operator uploaded on a person's behalf is not the person's: the uploader rule makes it the
   operator's. A product that wants that needs a record that names the person. Checked in the code
   (`src/services/media/private-link.service.ts`, `ownsPrivateFile`).
2. When two people upload the same bytes for the same purpose, the second can be handed the first one's
   row, and then the second person's link is refused. Checked in the code
   (`findAssetForPolicy` in `src/services/media/media.service.ts`).
3. Files a person sent through a form, a payment receipt or a case open from those records, not from
   here, so an app showing "all my files" must send each kind to its own door.
4. Several places name an asset by its id alone (an avatar's address, a menu icon, a term's image, the
   logos). A private file there meets the proxy's 404; the app must not offer those addresses for a
   private file.

## Operations told here

| Operation                          | Journey | Scenario document                                                              |
| ---------------------------------- | ------- | ------------------------------------------------------------------------------ |
| `POST /me/media/{id}/private-link` | J1      | [scenario](../../endpoints/scenarios/profile/POST_me_media_id_private-link.md) |
