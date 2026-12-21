# Album downloads

An album field holds files a visitor may take: a brochure, a price list, a set of photos, the thing
somebody bought. The field says who may take them: everybody (`public`), members (`members`), or
whoever leaves an email address (`lead`). A purchase opens the file whatever the album says.

## Who, and what must be true first

- **Visitor, signed-in customer, buyer.** No permission; an optional session.
- **Feature switch** `albums`; off is 404 on both calls.
- **A content type with an ALBUM field**, its `access` in the field's configuration, and a published
  entry whose field holds at least one file. The public entry lists the items without a raw file
  address; the download is addressed by entry, field and position, never by file id.
- **Settings:** how long a mailed link lives (24 hours by default) and whether it is tied to the
  network address that asked for it (on by default) [src/services/settings/media-settings.ts].
- **For `members`:** the `album.download` entitlement (`13-money`). **For a purchase:** a link made when
  the order was paid (`12-buying`).

## The map

```mermaid
flowchart TD
  press["Click on a file"] --> tok{"Does the link carry this file's purchase grant?"}
  tok -->|"yes"| use["Not expired, not used, right network"]
  tok -->|"no"| acc{"Album access"}
  acc -->|"public"| serve["Serve the file"]
  acc -->|"members"| who{"Signed in and entitled?"}
  who -->|"guest: 401"| signin["Sign in"]
  who -->|"not a member: 404"| dead["Dead end: nothing says what to buy"]
  who -->|"member"| serve
  acc -->|"lead"| has{"Valid mailed link?"}
  has -->|"no token: 401"| form["Leave an email"]
  form --> mail["Link by email"]
  mail --> press
  has -->|"yes"| use
  use --> scan{"Was the file cleared by the scan?"}
  serve --> scan
  scan -->|"no: 404"| dead2["Dead end for now, the link is not spent"]
  scan -->|"yes"| bytes["The bytes, then the link is spent"]
```

## Journeys

### J1. Take a file from a page

**Where they are.** On an entry's page with a list of files and a download button on each.

1. Click → `GET /content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download?locale=…`, a plain
   browser download and not a scripted call. `index` counts from 0.
2. The answer is the file itself, as an attachment under its own name, never opened in the page
   (`private, no-store`, no sniffing, sandboxed) [src/controllers/content/album.controller.ts].

**Result.** The file is on their device.

**If, and else.**

| What is different                                                  | The answer                     | What the person sees                                               | What they can do                                                        |
| ------------------------------------------------------------------ | ------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `members`, not signed in                                           | 401 `album.signin_required`    | A raw error body, because the browser went there                   | The page should know the access level and send a guest to sign in first |
| `members`, signed in without the entitlement                       | 404 `album.not_found`          | "Not found"                                                        | **Dead end.** Deliberate: the refusal does not say what to buy          |
| Member in the grace period, entry newer than the end of membership | 404 `album.not_found`          | The same                                                           | Renew                                                                   |
| `lead`, no link                                                    | 401 `album.link_required`      |                                                                    | J2                                                                      |
| Forged link, or a link of another file                             | 403 `album.link_invalid`       |                                                                    | Ask for a new one                                                       |
| Link too old                                                       | 403 `album.link_expired`       | "This link is too old", with the form                              | J2 again                                                                |
| Link used                                                          | 410 `album.link_used`          | "Already used"                                                     | J2 again                                                                |
| Link withdrawn (a refunded order)                                  | 410 `album.link_used`          | "Already used", which is not true                                  | Ask support                                                             |
| Asked on one network, opened on another                            | 403 `album.link_network_bound` | The commonest failure: asked on a desk computer, opened on a phone | Open it on the first network. The link is not spent                     |
| File removed, entry unpublished, position beyond the end           | 404 `album.not_found`          |                                                                    | Nothing                                                                 |
| File not cleared by the scan, or quarantined                       | 404 `media.media_not_found`    | "Not found"                                                        | Try later; the link is not spent                                        |
| Entry only in another locale, no `locale` in the address           | 404 `album.not_found`          |                                                                    | The page must add `locale`; it defaults to the instance's language      |
| Position not a number                                              | 400 `REQUEST_VALIDATION`       |                                                                    |                                                                         |
| More than 60 in a minute                                           | 429                            |                                                                    | Wait                                                                    |

**What else changes.** For a link: its use is counted with the network address, and at the last use it
is closed. For `public` and `members`: nothing is recorded, no download is counted.

**Order and time.** Everything that may refuse happens before the file is fetched; the link is spent
after the file has been obtained and just before the bytes go out. Two opens at the same instant race
on one conditional update: one gets the file, the other 410. A connection that breaks while the bytes
are travelling has spent the link. A link is bound to the file it was minted for: the grant keeps the
asset, so an editor who reorders the album between the mail and the click does not change what the
link opens, and a file that has left the album answers 404 and leaves the link unspent. A grant minted
before the asset was recorded is still bound to its position.

**Can it be taken back.** No.

### J2. Leave my email and get the file

**Where they are.** On an album marked `lead`: a small form with email, name, perhaps more questions,
and a consent box that must be ticked.

1. Fill and send → `POST /content/{typeKey}/{slug}/albums/{fieldKey}/lead` with `email`,
   `consent: true`, optional `name`, `itemIndex` (default 0) and a free `formData` → 200 `{ok: true}`.
   The page says "look in your inbox".
2. Open the mail → its link is J1 with a token.

**Result.** A lead on record (the grant row is the lead: email, name, answers, network address) and a
one-time link in the mail.

**If, and else.**

| What is different                         | The answer                                | What the person sees                    | What they can do                                                                                        |
| ----------------------------------------- | ----------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| No consent, no or malformed email         | 400 `REQUEST_VALIDATION` naming the field | Error at the field                      | Correct                                                                                                 |
| Album `public` or `members`               | 400 `album.not_lead_gated`                | The form should not have been there     | J1                                                                                                      |
| Unknown type, field or position, draft    | 404 `album.not_found`                     |                                         | Nothing                                                                                                 |
| Entry published only in another locale    | 404 `album.not_found`                     | A form that can never be sent           | **Dead end** for an entry that exists only in a language other than the instance's: the call takes none |
| Eleventh in 10 minutes from one address   | 429                                       |                                         | Wait                                                                                                    |
| Mail does not arrive, or a typing mistake | 200 all the same                          | Waits                                   | Send again. There is no "send again" and no way to see it was bounced                                   |
| Second click                              | Two leads, two mails, both links good     |                                         | Disable the button                                                                                      |
| The file itself is gone or not cleared    | 200 and a mail; the link then answers 404 | Disappointment, after giving an address | **Dead end**                                                                                            |

**What else changes.** `content.gated_download` goes to the visitor with the link;
`content.gated_download_ops` goes to the operators' addresses with the email and the entry's title
and without the link, so that nobody spends it by opening it. No audit row. The address is **not**
added to the newsletter.

**Order and time.** The link lives from the moment of sending. The answers in `formData` are stored as
sent: they are not compared with any form.

**Can it be taken back.** The lead stays; the link dies of age. No operation of this API lists the
leads (_unverified_ beyond this folder).

## Seen as a product

1. **Fixed (F-257):** the lead request and the download look the entry up in the instance's default
   language when no `locale` is sent, no longer in `en`, so an instance without English has working lead
   albums. The mailed address still carries no `locale`; an entry that exists only in a language other than
   the default needs `locale` on the download link. [src/services/content/album-lead.service.ts;
   src/controllers/content/album.controller.ts]
2. **Found:** only the `members` branch of src/services/content/album-download.service.ts looks at the
   entry's entitlement; a `public` or `lead` album on a members-only or early-access entry is
   downloadable by anybody who knows the slug, and the storefront's organisation is not looked at
   either. Checked.
3. **Found:** src/routes/content/album.routes.ts declares 200, 400, 401, 404 and 410 for the download,
   while three 403s and a 429 are answered. Checked.
4. **Found:** a withdrawn grant passes `assertUsable` (src/services/content/album-lead.service.ts) and
   is refused only by the spend, as 410 `album.link_used`, after the file was fetched. A refunded
   buyer is told "already used". Checked.
5. **Fixed (F-186):** a grant records the asset it was minted for (`download_grants.asset_id`, filled
   for existing grants from the album as it stands), and the download is matched on it, wherever the
   album holds the file now. Reordering no longer redirects a link mailed or sold. When the file
   itself is replaced, a bought link opens the new one, and a mailed link answers 404.
6. To decide: the network binding is on by default and breaks the most ordinary path (form on a
   computer, mail on a phone). A short-lived link used once is arguably enough.
7. Missing: a screen of leads with export, and a count of downloads.
8. Missing: the refusal page. A browser download that is refused shows a machine body; the storefront
   needs a page of its own in front of J1.

## Operations told here

| Operation                                                          | Journey | Scenario document                                                                                        |
| ------------------------------------------------------------------ | ------- | -------------------------------------------------------------------------------------------------------- |
| `GET /content/{typeKey}/{slug}/albums/{fieldKey}/{index}/download` | J1      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_slug_albums_fieldKey_index_download.md) |
| `POST /content/{typeKey}/{slug}/albums/{fieldKey}/lead`            | J2      | [scenario](../../endpoints/scenarios/content/POST_content_typeKey_slug_albums_fieldKey_lead.md)          |
