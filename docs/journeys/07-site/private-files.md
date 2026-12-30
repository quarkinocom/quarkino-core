# Private files

Some files are not for visitors: a claim's photograph, a comment's attachment held for moderation, a
file under an operator's own private rule. Their public address answers 404, and an operator who must
look at one, or hand it to a colleague for a few minutes, asks for a signed link that opens that one
file. The link is the whole credential: whoever holds it may open the file until it expires (ADR
[D-010](../../decisions/D-010-storage-locations.md), part E). This file tells the operator's
route; a person opens a private file they sent themselves through their own route, told in
[my private files](my-private-files.md).

## Who, and what must be true first

- **What makes a file private** is the upload policy it was accepted under (`isPrivate`, said for every
  policy and never defaulted) [src/services/media/define.ts:68]. A private file is written to the target
  its policy names or, with none, to the instance's private storage location; never to a public one: a
  private upload to a public location is refused with 409 `media.private_on_public_location`
  ([uploading files](uploading-files.md)). In the library the file is listed with a `url` all the
  same, and that address answers 404 ([media library](media-library.md), J1).
- **Operator** with `media:private_link` (resource `private_links`, action `create`), held by
  `super_admin` and `developer` per [the API changes](../../api-versioning.md) (_unverified_ in the role
  seed), **and** the permission of the file's content, in the file's
  organisation unless that permission reaches every organisation: a comment's attachment asks for
  `ugc.view`, a claim's evidence for `claims.list`, anything else for `media.view`
  [src/services/media/private-link.service.ts:61-67, 197-207]. The link capability alone opens nothing.
- **Whoever is given the link**: no session, no account. Only the address.
- **Setting** `media_private_link_ttl_seconds`: 120 by default, held between 30 and 600 whatever is
  stored ([settings](../04-instance/settings.md)).
- **Signing key** `media_link_key`: the instance's own, minted in the database on first use and read
  once per process. Never a default.
- Three kinds of private file have a door of their own and never get this link: a case document
  ([case documents](../15-data-support/case-documents.md), one use, the minter only), a form
  submission's file ([submissions inbox](../08-engagement/submissions-inbox.md)) and a payment receipt
  ([payment review](../13-money/payment-review.md)).

## The map

```mermaid
flowchart TD
  file["A private file in the library"] --> mint{"POST /admin/media/{id}/private-link"}
  mint -->|"no link capability"| f403["403"]
  mint -->|"unknown, another organisation's, or content not theirs"| f404["404 media.media_not_found"]
  mint -->|"case document, submission's file, receipt"| f409a["409: opened from its own record"]
  mint -->|"a public file"| f409b["409 media.private_link_public_file"]
  mint -->|"no such cut"| fvar["404 media.media_variant_not_found"]
  mint -->|"201"| link["/media/private/{token}, 30 to 600 s"]
  link --> open{"GET /media/private/{token}"}
  open -->|"forged, altered, expired; file gone, quarantined, made public"| gone["404 media.private_link_invalid"]
  open -->|"storage does not hold the file"| lost["404 media.media_not_found"]
  open -->|"storage does not answer"| f500["500"]
  open -->|"200, private, no-store"| bytes["The bytes; audit row in the minter's name"]
```

## Journeys

### J1. An operator opens a private file

**Where they are.** The library, on a private file: its address draws a broken picture, and a button
"Open" or "Copy link" is the way in.

1. "Open" → `POST /admin/media/{id}/private-link` with `{variant?}`: `original` (the default) or the
   name of one of the file's cuts, such as a thumbnail. A link to a cut opens that cut only.
2. The server reads the file again, checks the content's permission and organisation, refuses a file
   with its own door, refuses a public file, and signs `{asset, variant, expiry, minter}` with
   HMAC-SHA256 under `media_link_key` and a purpose label.
3. 201, `Cache-Control: no-store`: `{url, expiresAt, expiresInSeconds, variant}`. `url` is a path on
   the API (`/media/private/<token>`), not an address on the storage.
4. The screen opens `url` in a new tab, or copies it, and shows the countdown from `expiresInSeconds`.

**Result.** A link that opens one cut of one file for a few minutes. Nothing about the file changed.

**If, and else.**

| What is different                                       | The answer                                                                   | What the person sees                  | What they can do                                  |
| ------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------- |
| No session                                              | 401 `auth.missing_or_invalid_access_token`                                   | Sign in                               | Sign in                                           |
| No `media:private_link`                                 | 403 `auth.you_do_not_have_permission_to`                                     | No button, or a refusal               | Ask an instance operator                          |
| The capability, but not the content's permission        | 404 `media.media_not_found`                                                  | "Not found", for a file they can list | Ask for `ugc.view`, `claims.list` or `media.view` |
| Another organisation's file, by a one-organisation role | 404 `media.media_not_found`, the body of an unknown id                       | The same                              |                                                   |
| A case document                                         | 409 `media.private_link_case_document`                                       | "Open it from its case"               | The case's own document link                      |
| A submission's file or a payment receipt                | 409 `media.private_link_opened_elsewhere`                                    | "Open it from its record"             | The submission, or the payment                    |
| A public file                                           | 409 `media.private_link_public_file`                                         | "This file is public"                 | Its ordinary address                              |
| A cut the file does not have                            | 404 `media.media_variant_not_found`                                          | That choice                           | `original`                                        |
| `variant` over 64 characters, or another field          | 400                                                                          |                                       |                                                   |
| The file is still being scanned                         | 409 `media.private_link_being_checked` (#341)                                | "Still being checked"                 | Try again in a moment                             |
| It did not pass its scan, or could not be scanned       | 409 `media.private_link_withheld` (#341)                                     | "Not given out"                       | Look at the file's verdict                        |
| Pressed twice                                           | 201 twice, two links, two audit rows                                         | Both work                             |                                                   |
| Another language                                        | The error texts in the request's language; the answer has no text of its own |                                       |                                                   |

**What else changes.** An audit row `media.private_link_minted` on the asset, in the operator's name,
with the variant and the expiry. Nothing else.

**Order and time.** Each press mints a new link; none replaces another. The lifetime is read at the
mint: a setting changed afterwards does not move the expiry of a link already given.

**Can it be taken back.** No. There is no list of links and no revocation; the link dies at its expiry.
Deleting the file, or a scan verdict against it, closes every link to it at once (J2).

### J2. Someone opens the link

**Where they are.** A browser tab, a chat message with the address in it, or a colleague's screen.
They have no session here, or one that does not matter.

1. → `GET /media/private/{token}`. No cookie or token is read.
2. The server checks the signature in constant time, then the expiry, then reads the file again: it
   must still exist, still be private, still have no door of its own, have a scan verdict that allows
   its bytes (`CLEAN` or `SKIPPED`), and still have the cut the link names
   [src/services/media/private-link.service.ts:247-258].
3. The bytes are read from the storage location the file's row records, then an audit row is written,
   then 200 with the file under its own type, `Cache-Control: private, no-store`,
   `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`. A document (`RAW`) is sent as an
   attachment with a locked policy; an SVG under a policy that runs no script.

**Result.** The person has the file. Its row and its bytes are unchanged.

**If, and else.**

| What is different                                                 | The answer                                      | What the person sees               | What they can do                    |
| ----------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------- | ----------------------------------- |
| Expired                                                           | 404 `media.private_link_invalid`                | "This link is not valid"           | Ask the operator for a new one      |
| Altered: another file, another cut, a later expiry, a changed MAC | 404 `media.private_link_invalid`, the same body | The same                           |                                     |
| Malformed, or not a token at all                                  | 404 `media.private_link_invalid`                | The same                           |                                     |
| A segment over 512 characters                                     | 414 `URI_TOO_LONG`, from the router             | An error page                      |                                     |
| The file deleted since                                            | 404 `media.private_link_invalid`                | The same                           |                                     |
| Quarantined, or its scan failed, since                            | 404 `media.private_link_invalid`                | The same                           |                                     |
| Made public since, or now a case document                         | 404 `media.private_link_invalid`                | The same                           | Its public address, or its own door |
| The object is missing at its location                             | 404 `media.media_not_found`; no audit row       | "Not found"                        | Tell an operator: the file is lost  |
| The audit row cannot be written, for a file a person sent         | 503 `media.private_link_not_recorded`; no byte  | "Could not be recorded, try again" | Try again                           |
| The location is down                                              | 500 `INTERNAL_SERVER_ERROR`; no audit row       | "Something went wrong"             | Try again; tell an operator         |
| A fallback location is set and holds the object                   | 200, served from the fallback, the read counted | The file                           |                                     |
| Opened again within its lifetime, by anybody                      | 200 again, another audit row                    | The file                           |                                     |
| The minter lost their permission, or left, since the mint         | 200 until the expiry                            | The file                           |                                     |

A browser that asks for `text/html` gets each of these as a small page in the reader's language: the same status and
sentence, "Try again" where a moment can change the answer (429, 5xx), never stored, and with nothing of the token or the file
in it. Any other caller gets the envelope.

**What else changes.** An audit row `media.private_link_downloaded` on the asset, **in the minter's
name** (not the opener's, who is unknown), with the variant. The request log writes the path as
`/media/private/[redacted]` [src/config/log-redact.ts:64-69]. No shared cache keeps the bytes, and the
address does not leave in a `Referer` header.

**Order and time.** The expiry is checked when the request arrives: a download that began one second
before it runs to its end. The file is read again on every use, so a deletion or a verdict wins over a
link minted before it. Every failure is the same 404, so the route cannot be asked which one it was.

**Can it be taken back.** A download cannot. The audit rows stay for the audit log's retention
([audit log](../03-governance/audit-log.md)).

## Seen as a product

1. **Fixed (#341):** the mint reads the scan verdict, as the open does. A file still being checked is 409
   `media.private_link_being_checked`, one that did not pass or could not be checked 409
   `media.private_link_withheld` (`assertScanned` in src/services/media/private-link.service.ts); each used
   to get a 201 link that always answered 404.
2. **Fixed (#356):** a download whose audit row cannot be written is refused, 503
   `media.private_link_not_recorded` and no byte sent, when a person sent the file (through an upload door:
   a claim's evidence, a comment's attachment, a module's own). A private file of the library is still
   opened and the lost row is logged. A link opened again writes its own row.
3. **Fixed (#192), in part:** "every failure is the same 404" was not exact. An object storage does not hold
   answered 500, and is 404 `media.media_not_found` on every driver now. **Found:** a location that does not
   answer is still a 500, which is what it is, and a token over 512 characters is the router's 414, so
   the service's own `> 1024` check [src/services/media/private-link.service.ts:249] is never reached.
   Neither tells whether a file exists, so nothing leaks.
4. Nothing revokes a link. A leaked address works until its expiry, at most ten minutes, for anybody.
   That is the design (bounded by lifetime, not by use); a screen should say so beside "Copy link".
5. The audit names the minter for every download: two opens of one link look like two downloads by the
   operator. Who actually opened it is not recorded (no address, no client), by design of a link that
   carries no identity.
6. A comment's attachment asks for `ugc.view` and a claim's evidence for `claims.list`, but the
   scenario document's table [docs/endpoints/scenarios/admin-media/POST_admin_media_id_private_link.md]
   leaves out that a form file and a receipt map to `submissions.view` and `payments.list` before they
   are refused with 409: a reader without those meets 404, not 409. Checked in the code.
7. A person's own link to a private file they sent (a claim photograph, for example) is told in
   [my private files](my-private-files.md): `POST /me/media/{id}/private-link`.
8. **Fixed (#178):** the library's answer for a file carries `isPrivate`, and a private file's `url`
   is null, with every size's and the cover's [src/models/media/media-view.ts]: a screen knows which
   files need a link without trying.

## Operations told here

| Operation                             | Journey | Scenario document                                                                     |
| ------------------------------------- | ------- | ------------------------------------------------------------------------------------- |
| `POST /admin/media/{id}/private-link` | J1      | [scenario](../../endpoints/scenarios/admin-media/POST_admin_media_id_private_link.md) |
| `GET /media/private/{token}`          | J2      | [scenario](../../endpoints/scenarios/media/GET_media_private_token.md)                |
