# Uploading files

Three ways in: through the API with one form, from inside the text editor, and straight from the browser
to storage for what is large. All end as one file of the library, judged by one
[upload policy](upload-policies.md), and none trusts what the file says it is.

## Who, and what must be true first

- **Writer** with `media.create`. The browser, which carries the bytes. The **sweep** and the **scanner**,
  which nobody sees.
- The policy `default` judges the first two ways; the third names any policy by its key.
- Settings: how many direct uploads a day per person (200) and per organisation (1 000)
  (`upload_grant_daily_limit_per_actor`, `…_per_organization`), the hours of grace before an unfinished one
  is swept (24), whether files are scanned (`media_scan_enabled`).
- For direct upload the storage must let the browser post to it; or the API itself takes the bytes when the
  server stores files in process.

## The map

```mermaid
flowchart TD
  pick["A file is dropped"] --> size{"Large?"}
  size -->|"no"| one["POST /admin/media/"]
  size -->|"from the text"| ed["POST /admin/media/editor"]
  size -->|"yes"| grant["POST /admin/media/uploads: a grant for 15 minutes"]
  grant --> put["Browser posts to storage, or to /media/uploads/local"]
  put --> conf["POST .../confirm"]
  one --> judge{"Policy: size, real content, kind"}
  ed --> judge
  conf --> judge
  judge -->|"no"| refuse["422, nothing kept"]
  judge -->|"yes"| same{"Same bytes already here?"}
  same -->|"yes"| old["The earlier file comes back"]
  same -->|"no"| asset["New file, sizes cut"]
  asset --> scan{"Scanning on?"}
  scan -->|"no"| serve["Served"]
  scan -->|"yes"| wait["Held until it is clean"]
  grant -.->|"never confirmed"| sweep["Swept a day later"]
```

## Journeys

### J1. Drop a picture into the library

**Where they are.** Media, drop zone.

1. One form with one field `file` → `POST /admin/media/` → the API reads up to the policy's ceiling, looks
   at the bytes, cleans an SVG, cuts the sizes (`webp`, `thumb`, `card`, `full` unless the policy says otherwise) →
   201 with the file.
2. The screen adds it in front and opens "describe it" ([the library](media-library.md), J2).

**Result.** A file with an address, shown at once unless it is being scanned.

**If, and else.**

| What is different                                     | The answer                                                                                             | What the person sees                                                     | What they can do              |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ----------------------------- |
| No form at all                                        | 415 `media.expected_multipart`                                                                         | A fault of the screen                                                    |                               |
| A form without a file                                 | 400 `media.expected_multipart`                                                                         | "Choose a file"                                                          |                               |
| A broken form, or the connection breaks in the middle | 400 `upload.malformed_multipart`, or nothing                                                           | "Interrupted"                                                            | Again: nothing was kept       |
| Two files, many fields                                | 413 `upload.too_many_files`, `upload.too_many_parts`                                                   | One by one                                                               | The screen sends them in turn |
| Above the ceiling of the policy                       | 413 `upload.over_request_ceiling` (or `_kb`, `_bytes`)                                                 | The size allowed                                                         | Smaller, or J3                |
| Above the limit of its kind                           | 422 `upload.too_large` (or `_kb`, `_bytes`)                                                            | The size allowed for pictures                                            | Smaller                       |
| Too small                                             | 422 `upload.too_small`                                                                                 | An empty file                                                            |                               |
| `.png` with other bytes                               | 422 `upload.content_mismatch`                                                                          | "Not what it says"                                                       | Save it properly              |
| A type, ending or kind not allowed                    | 422 `upload.type_not_allowed`, `upload.extension_not_allowed`, `upload.kind_not_allowed`               | What is allowed                                                          | Another format                |
| A broken picture                                      | 422 `media.image_undecodable`, `media.could_not_read_image_dimensions`, `media.unsupported_image_type` | "The picture is damaged"                                                 | Export it again               |
| More than 8 000 pixels a side, or above the limit     | 422 `media.image_dimensions_too_large`, `media.image_too_large`                                        | The limit                                                                | Scale down                    |
| An SVG above 512 KB, or no SVG                        | 422 `media.svg_too_large`, `media.file_is_not_a_valid_svg`                                             |                                                                          |                               |
| An SVG with a doctype or an entity                    | 400 `media.svg_with_a_doctype_or_entity`                                                               | "Export without it"                                                      | Export as plain SVG           |
| An SVG with a script                                  | 201, the script is gone                                                                                | A picture that may look different                                        |                               |
| A video too large, or of another kind                 | 422 `media.video_too_large`, `media.unsupported_video_type`                                            |                                                                          | MP4 or WebM                   |
| The same file again, or a second click                | 201, the earlier file with **its** name and texts                                                      | "Already here": compare the id                                           | Safe                          |
| A Persian file name                                   | 201, kept                                                                                              | Fine for a picture; see [pictures](pictures-and-video.md) for a document |                               |
| The token runs out during a long upload               | 401 only at the start                                                                                  |                                                                          |                               |
| Scanning is on                                        | 201                                                                                                    | A broken picture until it is clean                                       | Wait; today for ever (below)  |

**What else changes.** Bytes and sizes in storage; perhaps a scan. **Not audited.** Nobody is told.

**Order and time.** The same bytes twice at once: the second finds the first's row. The answer comes after
the sizes are cut: a large picture takes seconds.

**Can it be taken back.** Delete it.

### J2. Paste a picture into a text

1. In the text editor → `POST /admin/media/editor`, the same form → 200 `{assetId, kind, url}`.
2. The editor puts the address in the text. The file is in the library, without alternative text.

**If, and else.** As J1. The text is not saved: closing it leaves a file nobody uses, reported a week later
([orphans](media-library.md)). A text that keeps only the address, without the id, is not found by "where
is it used" (_unverified_ what the editor keeps).

**Result, side effects, time, undo** as J1.

### J3. Upload a film straight to storage

**Where they are.** The same drop zone; the screen decides by size.

1. Ask → `POST /admin/media/uploads` `{policyKey, originalName, contentType, sizeBytes}` → 201 `grant`: id,
   address, fields, and the end, 15 minutes away. The rule is tried on what the browser **says**.
2. Post the fields in their order, then the file, to the address. It is the storage itself, with a bar; or,
   when the server keeps files in process, `POST /media/uploads/local` → 204 with the key in a header. No
   session there: the signed document among the fields is the right to write.
3. "Done" → `POST /admin/media/uploads/{id}/confirm` → the bytes are read and judged by the rule **as it is
   now** → 200 with the file.

**Result.** As J1.

**If, and else.**

| What is different                            | The answer                                                                          | What the person sees               | What they can do                                                                |
| -------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------- |
| The policy does not exist                    | 404 `upload_policy.unknown_key`                                                     | A fault of the field               | The operator                                                                    |
| Too large, wrong type, by word               | 422 as J1                                                                           | Before a byte was sent             |                                                                                 |
| Daily number reached                         | 429 `upload_grant.quota_exceeded_actor`, `upload_grant.quota_exceeded_organization` | "200 a day"; unfinished ones count | Wait, J1 for small ones, or the operator                                        |
| Other bytes, more bytes, or too late (local) | 403 `upload_grant.condition_refused`, with the condition                            | "The upload was refused"           | Ask for a new grant                                                             |
| Local, but the server stores elsewhere       | 404 `upload_grant.not_found`                                                        | A fault of the setup               | The operator                                                                    |
| Local, no form                               | 400 or 415 `media.expected_multipart`                                               |                                    |                                                                                 |
| The upload breaks in the middle              | nothing                                                                             | The bar stops                      | Post again with the same grant while it lasts; it overwrites                    |
| The browser may not post to the storage      | nothing readable                                                                    | A network error without a word     | The operator of the server: **dead end**                                        |
| Confirmed before the bytes are there         | 409 `upload_grant.object_missing`                                                   | "Not arrived"                      | Finish, confirm again                                                           |
| Confirmed twice                              | 200, the same file                                                                  |                                    | Safe                                                                            |
| Confirmed twice at once                      | 200 for both, or 409 `upload_grant.confirm_in_flight` after 3 seconds               | "Being prepared"                   | Confirm again                                                                   |
| The content is refused                       | 422 as J1; a rival confirm 409 `upload_grant.content_rejected`                      | The reason, once                   | A repeat says 410 `upload_grant.expired`: the screen must keep the first reason |
| Swept, or refused before                     | 410 `upload_grant.expired`                                                          | "Expired"                          | From the start                                                                  |
| Another organisation's grant                 | 404 `upload_grant.not_found`                                                        |                                    |                                                                                 |
| A colleague's grant of the same organisation | 200                                                                                 | The file                           | By design of the lookup                                                         |
| The rule was deleted meanwhile               | 404 `upload_policy.unknown_key`                                                     |                                    | (The database stops that: [policies](upload-policies.md))                       |
| The tab is closed after the post             | nothing                                                                             | No file                            | Nobody can confirm it but a screen that kept the id; swept a day later          |

**What else changes.** A grant row; bytes; at the end a file. Not audited. The whole file is read into the
server's memory at the confirm.

**Order and time.** The end of the grant binds the **post**; the confirm works until the sweep. The sweep
takes what is a day past its end, 200 a run; from 100 in one run the operators get a message, for
something is wrong.

**Can it be taken back.** Do not confirm; or delete the file.

### J4. A file is scanned

**Where they are.** Nowhere: no screen shows it.

1. With scanning on, a new file is `PENDING` and withheld. The worker asks the scanner: `CLEAN` is served;
   `INFECTED` is withheld and the operators get a message; a failure is tried five times and stays withheld,
   and from five failures in a row the operators get another message.

**If, and else.** An instance that switches scanning on keeps its older files as they are (`SKIPPED`,
served). One that switches it off leaves the `PENDING` ones withheld. Nothing offers a second scan: **dead
end** for a file whose scanner was down; upload it again and the same bytes give back the same withheld
row.

**Result, time, undo.** By the worker alone.

## Seen as a product

1. Works well: bytes are judged, never names; a refused file leaves nothing behind; a repeat gives back the
   same file. Checked.
2. **Found:** the scan is queued as `scan:<asset>` (src/lib/queue/queues.ts:561). The queue library refuses
   an own id with a colon unless it has three parts (node_modules/bullmq/dist/cjs/classes/job.js:910), and
   the refusal is caught and logged (src/services/media/media.service.ts:184): with scanning on, **every
   upload stays withheld for ever**, while the upload says 201. Checked in code and library, not by a run.
3. **Found:** a crash between claiming a grant and making its file leaves it `CONFIRMED` without a file:
   410 at every later confirm (src/services/media/upload-grant.service.ts:389), and the sweep looks at
   `PENDING` alone (src/repositories/media/upload-grant.repository.ts:126), so the bytes stay. Checked.
4. **Found:** a refused grant says "expired" when asked again
   (src/services/media/upload-grant.service.ts:390). Checked.
5. Missing: progress and a list of unfinished uploads; "unfinished" after a closed tab.
6. Missing: audit of uploads; who uploaded what is on the row only.
7. To decide: whoever holds `media.create` may name any policy, also that of receipts or evidence.
8. To decide: a limit of what one person may fill, in bytes, not in number.
9. To decide: the confirm buffers up to the policy's size in memory; large films need a stream.

## Operations told here

| Operation                                | Journey | Scenario document                                                                        |
| ---------------------------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `POST /admin/media/`                     | J1      | [scenario](../../endpoints/scenarios/admin-media/POST_admin_media.md)                    |
| `POST /admin/media/editor`               | J2      | [scenario](../../endpoints/scenarios/admin-media/POST_admin_media_editor.md)             |
| `POST /admin/media/uploads`              | J3      | [scenario](../../endpoints/scenarios/admin-media/POST_admin_media_uploads.md)            |
| `POST /media/uploads/local`              | J3      | [scenario](../../endpoints/scenarios/media/POST_media_uploads_local.md)                  |
| `POST /admin/media/uploads/{id}/confirm` | J3      | [scenario](../../endpoints/scenarios/admin-media/POST_admin_media_uploads_id_confirm.md) |
