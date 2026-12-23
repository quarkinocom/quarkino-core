# The media library

Every file of an organisation in one place: found by name, sorted into folders, described in every
language for those who cannot see it, traced to the pages that use it, and deleted only when nobody needs
it. How files get in is told in [uploading files](uploading-files.md), what visitors are served in
[pictures and video](pictures-and-video.md).

## Who, and what must be true first

- **Reader** `media.list` and `media.view`; **writer** also `media.create` and `media.edit`; **manager**
  also `media.destroy`. Search across the panel and bulk deletion ask for `media:manage`, the whole.
- The library is the acting organisation's, for everybody, whatever the reach of the grant.
- Languages are those switched on at the instance.
- Private files (receipts, evidence, paid albums) are here too; their bytes are not served by the public
  address.

## The map

```mermaid
flowchart TD
  list["List: kind, words, folder, size"] --> one["One file"]
  one --> text["Alternative text, title, caption per language"]
  one --> folder["A folder: a word on the file"]
  one --> use["Where is it used?"]
  use --> del{"Delete"}
  del -->|"attached, or an icon, avatar, poster"| c1["409, how many"]
  del -->|"its id stands in some text"| c2["409, no word where"]
  del -->|"force"| gone["Row gone, bytes gone, pages refreshed"]
  del -->|"used nowhere"| gone
  orphan["Report: used nowhere for a week"] --> del
```

## Journeys

### J1. Find a picture

**Where they are.** Content, Media; or the picker inside an entry.

1. → `GET /admin/media/` with `kind` (`IMAGE`, `VIDEO`, `RAW`, `SVG`), `q` (name, folder, and the texts in
   the enabled languages), `folder` or `unfiled=true`, `mimeFamily`, dates; newest first, or by name or
   size; 20 a page, at most 100.
2. The folders at the side → `GET /admin/media/folders` → name and count.
3. Open → `GET /admin/media/{id}` → address, sizes, dimensions, texts, folder, focus, poster, and
   `isPrivate`.

**Result.** The file, with an address that can be shown; a private file has none (`url` null).

**If, and else.**

| What is different                  | The answer                                                                      | What the person sees                                   | What they can do                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Empty library                      | 200, empty                                                                      | "Drop a file here"                                     | Upload                                                                                             |
| Folder and unfiled together        | 400 `media.folder_and_unfiled`                                                  | The screen offers one of the two                       |                                                                                                    |
| Another organisation's id, or none | 404 `media.asset_not_found`                                                     | The same for both                                      |                                                                                                    |
| Being scanned, infected, or failed | 200                                                                             | A broken picture: the state is **not in the answer**   | Nothing on screen explains it: **dead end**                                                        |
| A private file                     | 200, `isPrivate: true`, `url` null, and every size's and the cover's too (#178) | No address to show                                     | Open it through a short-lived link, `POST /admin/media/{id}/private-link`, or draw an icon by kind |
| The same picture twice             | 200                                                                             | One row: identical bytes under one policy are one file |                                                                                                    |
| Folder names `Team` and `team`     | 200                                                                             | Two folders                                            | J2 one by one                                                                                      |

**What else changes.** Nothing. **Order and time.** A fresh upload is first at once. **Can it be taken
back.** Reading only.

### J2. Describe it, and put it away

1. In the panel of the file: alternative text in Persian and English, a title, a caption, a folder →
   `PATCH /admin/media/{id}` `{altText?, title?, caption?, folder?}` → 200.
2. Each map is replaced **whole**: the screen sends all languages it knows, not only the changed one. An
   empty text removes that language. `folder: null` takes it out.
3. For many pictures without a text, see [the assistant](../04-instance/assist.md).

**Result.** Pages read the text of their language.

**If, and else.**

| What is different                   | The answer                                               | What the person sees                  | What they can do                                                                                 |
| ----------------------------------- | -------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A language not switched on          | 422, `media.metadata_locale_not_enabled` on `altText.xx` | That field                            | Leave it out. If it was stored earlier and is sent back, the save is refused until it is dropped |
| Too long                            | 400                                                      | The field                             |                                                                                                  |
| Nothing really different            | 200                                                      | Saved; nothing was written            |                                                                                                  |
| Empty body                          | 400, field `_`                                           |                                       |                                                                                                  |
| Two editors, two languages, at once | 200, 200                                                 | The second overwrites the first's map | Reload before editing; nothing warns                                                             |
| Gone                                | 404 `media.asset_not_found`                              |                                       |                                                                                                  |
| Right to left                       | 200                                                      | Set the direction per language field  |                                                                                                  |
| A folder for forty files            | forty calls                                              | Slow                                  | No bulk                                                                                          |

**What else changes.** Audit: which fields, never the words. Pages showing it are refreshed.

**Order and time.** Last writer wins per map. **Can it be taken back.** By hand.

### J3. Where is it used?

1. → `GET /admin/media/{id}/usages` → kind of owner, its id, and the place (gallery, cover, icon …); all at
   once: attachments of entries, menu icons, term images, avatars, case documents, visitors' posts, posters.

**If, and else.**

| What is different               | The answer             | What the person sees                             |
| ------------------------------- | ---------------------- | ------------------------------------------------ |
| Nowhere                         | 200, empty             | "Not used", and yet deletion may be refused (J4) |
| In a text or block only         | 200, may not be listed | The same                                         |
| In three hundred places         | 200, all               | A long list of ids: each title is another call   |
| A place the reader may not open | 200                    | The id all the same                              |

**Result.** Somewhere to look. **What else changes.** Nothing. **Order and time.** As of now. **Can it be
taken back.** Reading only.

### J4. Delete it

1. `DELETE /admin/media/{id}` → 204.
2. Refused: show the usages, let them be emptied, or "delete anyway" → the same with `?force=true` → 204.

**Result.** The row goes first, then the bytes and all sizes, unless another file has the same bytes.

**If, and else.**

| What is different                          | The answer                                             | What the person sees                         | What they can do                                                                                |
| ------------------------------------------ | ------------------------------------------------------ | -------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Attached somewhere                         | 409 `attachment.asset_still_attached`, with the number | "Used in 4 places": J3                       | Empty them, or force                                                                            |
| Its id stands in some entry or block       | 409 `media.this_media_is_in_use_by`                    | "In use", no word where; J3 may be empty     | Force, blindly: **dead end** otherwise. A trashed entry, or one of another organisation, counts |
| Forced while on the home page              | 204                                                    | Pages show a hole, refreshed at once         | None                                                                                            |
| Second click                               | 404 `media.asset_not_found`                            | Treat as done                                |                                                                                                 |
| Storage does not answer after the row went | 500 (_unverified_)                                     | An error, and the file is gone from the list | The bytes stay behind, unseen                                                                   |
| Writer without destroy                     | 403                                                    | No button                                    |                                                                                                 |
| Forty at once                              | [bulk actions](../03-governance/bulk-actions.md)       | Never forces; refuses one by one             | Needs `media:manage`                                                                            |

**What else changes.** Pages and menus with it are dropped from the cache, at once. **Audit only when it was
forced over an attachment.** A video whose poster it was loses the poster.

**Order and time.** Attaching it at the same moment may slip through between the check and the deletion
(_unverified_). Browsers keep the bytes up to a year.

**Can it be taken back.** No. There is no trash for files.

### J5. Clean up

**Where they are.** Media, "not used".

1. → `GET /admin/media/orphans` → what nothing points at and is older than a week: a sentence that says
   what is meant, in the reader's language; how many, how large, by kind, whether the search of texts was
   complete, and the files by page.
2. Delete one by one (J4), or tick and use bulk deletion.

**If, and else.**

| What is different                      | The answer                        | What the person sees                           | What they can do                |
| -------------------------------------- | --------------------------------- | ---------------------------------------------- | ------------------------------- |
| None                                   | 200, zeroes                       | "Nothing to clean"                             |                                 |
| More than 2 000 to look through        | 200, `contentScanComplete: false` | The list may name a file that **is** in a text | Deletion asks again and refuses |
| Uploaded yesterday for tomorrow's page | not listed                        |                                                | The week protects it            |
| Bytes without a row                    | not listed                        | The sentence says so                           | The sweep of uploads            |

**Result.** A shorter bill. **What else changes.** Nothing by reading. **Order and time.** The week is read
from `orphan_asset_grace_days`. **Can it be taken back.** Reading yes; deletion no.

## Seen as a product

1. Works well: deletion asks the same relations as the report, the report says how sure it is. Checked.
2. **Found:** an ordinary deletion, and a forced one over a text, leave no audit row; only a forced one over
   an attachment does (src/services/media/media.service.ts:631). "Who deleted our logo" has no answer.
   Checked.
3. **Found:** the second refusal names nothing (src/services/media/media.service.ts:598), searches the raw
   text of all organisations and of trashed entries, and the usages may be empty beside it. Checked.
4. **Fixed (F-217):** `orphan_asset_grace_days` (7 days, at least 1) is declared among the settings (group `media`, src/services/settings/read-setting-specs.ts), so the screen offers it and the save holds the minimum.
5. **Found:** the search of the panel and bulk deletion ask for `media:manage`
   (src/services/admin-search/media.search.ts:12, src/services/admin-bulk/media.bulk.ts:17); a writer who
   may delete one by one, and a reader who may list, are refused there. Checked.
6. Missing: the state of the scan in the answer, and "scan again".
7. Missing: titles of the places of use; a page of them.
8. Missing: rename, join and nest folders; put many into one; who uploaded it, as a filter.
9. Missing: replace the bytes and keep the file and all its places.
10. To decide: a trash for files; audit of every deletion.

## Operations told here

| Operation                      | Journey | Scenario document                                                              |
| ------------------------------ | ------- | ------------------------------------------------------------------------------ |
| `GET /admin/media/`            | J1      | [scenario](../../endpoints/scenarios/admin-media/GET_admin_media.md)           |
| `GET /admin/media/folders`     | J1      | [scenario](../../endpoints/scenarios/admin-media/GET_admin_media_folders.md)   |
| `GET /admin/media/{id}`        | J1      | [scenario](../../endpoints/scenarios/admin-media/GET_admin_media_id.md)        |
| `PATCH /admin/media/{id}`      | J2      | [scenario](../../endpoints/scenarios/admin-media/PATCH_admin_media_id.md)      |
| `GET /admin/media/{id}/usages` | J3      | [scenario](../../endpoints/scenarios/admin-media/GET_admin_media_id_usages.md) |
| `DELETE /admin/media/{id}`     | J4      | [scenario](../../endpoints/scenarios/admin-media/DELETE_admin_media_id.md)     |
| `GET /admin/media/orphans`     | J5      | [scenario](../../endpoints/scenarios/admin-media/GET_admin_media_orphans.md)   |
