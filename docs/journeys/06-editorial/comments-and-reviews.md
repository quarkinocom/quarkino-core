# Comments and reviews

Readers talk back under an entry: threaded comments, and reviews with a rating. One configuration on
the content type (`config.ugc`) decides who may write, which personal fields are asked for, whether a
person must approve first, and whether anything is shown. This file is the visitor's side on the
entry's page; approving, the author's own list, and reporting one post are in `08-engagement`.

## Who, and what must be true first

- **Visitor or signed-in customer.** Every call accepts both. A customer's name, email and phone come
  from the account and are never asked again; a guest types what the configuration requires.
- **Content type** with `config.ugc.enabled` and `isActive`. Off is 404
  `ugc.this_content_type_does_not_accept`; an unknown or inactive type is 404 `content.type_not_found`.
- **Entry** published, in the locale asked for, and readable by this reader: a members-only entry
  without the entitlement, or another storefront's entry, is the same 404 `entry.not_found` (F-054).
- **Feature switches** `comments` and `reviews`, each separate, each a 404 when off. The form
  description is behind neither switch; the attachment upload is 404 `feature.not_found` only when both
  are off (F-085).
- **Defaults of a newly enabled type** [src/models/content/content-relations.config.ts:454]:
  submissions open, shown, manual moderation, guests allowed, no login needed, replies by readers
  allowed, no private posts, depth 3 (at most 5), rating off with scale 5, name, text and email
  required, everything else off, 15 minutes to edit.
- **Settings:** `ugc_banned_words`, `ugc_max_links` (default 3), `ugc_pow_bits` (0 = off, at most 24);
  for reviews, `reviews_verified_purchase` and `reviews_rating_only`, both off, both instance-wide.

## The map

```mermaid
flowchart TD
  page["Entry page"] --> form["Ask what the form is"]
  form -->|"canPost false"| why["login required, guests not allowed, or closed"]
  why -->|"login required"| login["Sign in, ask again"]
  form -->|"canPost true"| fill["Fill in"]
  fill -->|"file wanted"| up["Upload attachment first"]
  up --> send
  fill --> send["Send"]
  send -->|"428"| pow["Solve a puzzle, send again"]
  pow --> send
  send -->|"422"| fill
  send -->|"201 PENDING"| wait["Seen only by the author and moderators"]
  send -->|"201 APPROVED"| live["Shown to everybody"]
  send -->|"judged spam"| spam["Stored as SPAM, told to the author as an ordinary post"]
  wait -->|"moderator approves"| live
```

## Journeys

### J1. Read what others said

**Where they are.** At the bottom of an entry's page. The composed page
([reading the site](reading-the-site.md)) has already given a count of comments and the average of
reviews, so the section can be drawn before its list arrives.

1. Scroll to the section → `GET /content/{typeKey}/{slug}/comments?locale=fa&page=1&sort=newest` →
   `{items, total, page, pageSize}`. `total` counts root comments only. Every root carries its approved
   replies, oldest first, nested to the type's depth; replies are not paged, so one busy root can be a
   very long answer. `sort` is `newest` or `oldest` and orders roots.
2. For reviews → `GET /content/{typeKey}/{slug}/reviews?sort=recent` (or `top`, `helpful`) → the list
   plus `summary {average, count, breakdown}`. The summary is over the whole entry, not the page. A
   review with approved, public answers (the operator's official reply is one) carries them as
   `replies`, nested as a comment's are (F-220). Each review carries `verifiedPurchase`: where the shop
   turns on `reviews_verified_purchase`, true when its author has an order that was paid and stands
   (not cancelled or refunded; one edited since until it owes again counts) holding this product
   (in any of its languages), and the page draws "bought this item". It says nothing else about the
   order. Off, and for a guest's review, it is false.
3. Each item shows name, company, country, website if given, the rendered body, rating, like and
   dislike counts, and whether it is official. For a signed-in reader `myReaction` is theirs. Email,
   phone and address never leave the server.

**Result.** The reader sees approved, non-private posts and nothing else.

**If, and else.**

| What is different                                                     | The answer                                                                                   | What the person sees                            | What they can do                                                                                              |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| The author's account is deactivated or erased (#251)                  | 200, without their posts in the list, `total`, `average` or breakdown; back when reactivated | As if they never posted                         |
| Nothing yet                                                           | 200, empty, `average` null                                                                   | "Be the first", with the form                   | Write                                                                                                         |
| `displayActive` off                                                   | 200, empty, empty summary                                                                    | Looks the same as nothing yet                   | Nothing. The composed page omits its `ugc` section at the same time; that is how a screen tells the two apart |
| Feature off                                                           | 404                                                                                          | Hide the section                                | Nothing                                                                                                       |
| Type without this, draft, unknown slug                                | 404                                                                                          | Hide the section                                | Nothing                                                                                                       |
| No `locale` sent for an entry in another language than the instance's | 404 `entry.not_found`                                                                        | A broken section under a page that reads fine   | Send `locale`: it defaults to the instance's language and is not negotiated from the browser                  |
| `page=0`, `pageSize=101`, a wrong `sort`                              | 400 `REQUEST_VALIDATION` naming it                                                           | A bug in the page, not something a person meets | Fix the call                                                                                                  |
| Unchanged since last time                                             | 304                                                                                          | The list they already had                       |                                                                                                               |
| Right to left                                                         | Bodies are stored without a direction                                                        | Mixed Persian and English inside one list       | Give every item its own automatic direction                                                                   |

**What else changes.** Nothing. No view is counted.

**Order and time.** For a guest the answer is cacheable for 30 seconds (`public, max-age=30`), so a post
approved now may appear half a minute later. A signed-in reader's answer carries their own reactions and
is sent `private, max-age=0, no-store` with `Vary: Cookie, Authorization` (F-057), so their own like
does not look undone on reload. Pages are offset-based:
a comment approved between page 1 and page 2 repeats one item.

**Can it be taken back.** Not a write.

### J2. Find out what I will be asked before writing

**Where they are.** The same section, about to write.

1. Open the form → `GET /content/{typeKey}/{slug}/ugc-form?locale=…` → `displayActive` and a `plan`:
   the fields with `required` or `optional`, which are `prefilled` from the account (with the value),
   the rating's scale, `maxDepth`, `allowPrivate`, `canPost`, `canReply`, and `denyReason`.
2. `canPost` true → draw exactly these fields; show a prefilled field as "commenting as …" and not as
   an input. Draw a private tick box only for `allowPrivate`.
3. `canPost` false → draw the reason instead of the form: `login_required` gets a sign-in button that
   returns here; `guests_not_allowed` the same, because an account would lift it; `submit_closed` a
   plain sentence.

**Result.** The screen and the write agree, because both are computed by the same function
[src/services/ugc/ugc-config.service.ts].

**If, and else.**

| What is different                      | The answer                                   | What the person sees                | What they can do                                             |
| -------------------------------------- | -------------------------------------------- | ----------------------------------- | ------------------------------------------------------------ |
| Session expired                        | 200 as a guest: blank fields, `prefilled` no | Suddenly asked for a name and email | Sign in and ask again; typed text should be kept by the page |
| Account has no name or email           | Field not prefilled, still required          | An ordinary input                   | Type it; it is stored on the post, not on the account        |
| A staff member who is an administrator | `canReply` true whatever the type says       | The reply button                    | Reply, if `canPost` allows                                   |
| Comments and reviews both off          | 200 still                                    | A form whose send answers 404       | **Dead end** unless the page also read the feature list      |
| Unchanged                              | 304                                          |                                     |                                                              |

**What else changes.** Nothing.

**Order and time.** The plan is of the moment. Between reading and sending, an operator may close the
surface or start asking for a company name; the send then answers 403 or 422 and the page should ask
for the plan again.

**Can it be taken back.** Not a write.

### J3. Comment on an entry, or answer somebody

**Where they are.** The form of J2, filled in.

1. Type and send → `POST /content/{typeKey}/{slug}/comments` with `bodySource` (1 to 20 000
   characters), `bodyFormat` `plain`, `markdown` or `html`, the matrix fields, optional `isPrivate`,
   and `parentId` when answering.
2. If the puzzle is on → 428 `{error: "POW_REQUIRED", challengeRequired, powChallenge}`; the page
   computes a solution in the background, shows "checking", and sends the same body with `powPrefix`
   and `powSolution`. A challenge lives 5 minutes and is tied to the network address.
3. 201 with the author's own view of the post: status, the source text, the rendered text.
4. `PENDING` → "Your comment is waiting for approval", and the page shows it to this person from the
   answer alone, because the public list will not have it. `APPROVED` → insert it in the list.

**Result.** One post in the entry's organisation, attached to the account or to the typed identity.

**If, and else.** Refusals come in this order [src/services/ugc/ugc-post.service.ts]:

| What is different                                           | The answer                                                                                                 | What the person sees                            | What they can do                                                                                                   |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Eleventh post in 10 minutes from one address                | 429                                                                                                        | "Too many, try in a few minutes"                | Wait; an office behind one address shares the budget                                                               |
| Feature off                                                 | 404                                                                                                        | The form should vanish                          | Nothing                                                                                                            |
| Body missing, too long, unknown property                    | 400 `REQUEST_VALIDATION`                                                                                   | Error at the field                              | Correct                                                                                                            |
| Puzzle missing, stale, or solved on another network         | 428 with a fresh challenge                                                                                 | "Checking" a little longer                      | Automatic. A phone that changes from wireless to mobile data solves twice                                          |
| Type not taking comments                                    | 404 `ugc.this_content_type_does_not_accept`                                                                |                                                 | Nothing                                                                                                            |
| Login required                                              | 401 `ugc.you_must_be_signed_in_to`                                                                         | Sign-in, keeping the text                       | Sign in, send again                                                                                                |
| Guests not allowed                                          | 403 `ugc.posting_requires_account`                                                                         | The same, though the status differs             | Sign in                                                                                                            |
| Closed                                                      | 403 `ugc.posting_closed`                                                                                   | A sentence                                      | **Dead end**                                                                                                       |
| Entry not published, or not in the instance's language      | 404 `entry.not_found`                                                                                      | "Could not send" on a page that reads fine      | **Dead end** on an entry that exists only in a language other than the default: the call has no locale             |
| Only spaces                                                 | 422 `validation.failed`, field `text`                                                                      | Error at the text                               | Write                                                                                                              |
| A required matrix field is empty, or the email is not one   | 422 `validation.failed`, the field named with a message key (`validation.required`, `ugc.email_malformed`) | The page words the key in the reader's language | Correct. Company, phone and website have no format check                                                           |
| A `rating` sent on a comment                                | 422 `validation.failed`, field `rating` = `ugc.rating_not_accepted`                                        | A bug in the page                               | Send without it (F-377)                                                                                            |
| Parent removed, or of another entry                         | 404 `ugc.the_comment_you_re_replying_to`                                                                   | "That comment is gone"                          | Send without `parentId` as a new comment                                                                           |
| Readers may not reply                                       | 403 `ugc.replies_are_disabled_here`                                                                        |                                                 | Send as a root                                                                                                     |
| Too deep                                                    | 400 `ugc.reply_too_deep` with `maxDepth`                                                                   | The reply button should not have been there     | Answer one level up                                                                                                |
| Attachment wanted and missing                               | 422 `ugc.attachment_required`                                                                              |                                                 | J5                                                                                                                 |
| Banned word, more links than allowed, same text within 24 h | 201, stored as SPAM, shown to the author as what a clean post would be                                     | "Waiting for approval", or "published"          | Nothing to do: they are not told, on purpose. Under automatic approval the page says published and it is not there |
| Private ticked, and allowed                                 | 201                                                                                                        | "Only the site will read this"                  | It never appears in public, even approved                                                                          |
| Private ticked, not allowed                                 | 201, and the tick is ignored                                                                               | Their private remark may become public          | Do not draw the box unless `allowPrivate`                                                                          |
| Second click                                                | Two posts; the second is a duplicate and becomes SPAM                                                      | "Sent" twice                                    | Disable the button. The moderator sees one of the two in the spam list                                             |
| Network lost after sending                                  | Unknown                                                                                                    | Retry                                           | A retry within 24 h lands in SPAM, which hides the double but also counts as a spam mark in the queue              |

**What else changes.** One audit row (`UgcCreated`, with the true status); one message to the
operators' addresses (`ugc.submitted.ops`, once per post); the attachment's one-time right is spent.
The entry's composed pages are refreshed, as moderation refreshes them, so their counts follow the list
(F-375).

**Order and time.** The body is rendered to safe HTML when it is written: later changes to what is
allowed do not reach old posts. Links are forced to open apart and to carry no endorsement. A reply
to a pending comment is accepted if its id is known; it appears only when both are approved, because
replies hang from a shown parent. The depth of an already stored reply is cut at reading time by the
type's present limit, so lowering the limit hides replies and raising it brings them back.

**Can it be taken back.** By the author, from their account, within the edit window while pending, or
deleted at any time (`08-engagement`). A guest cannot: nothing ties the post to them afterwards. A
moderator can reject or remove it.

### J4. Review something, with a rating

**Where they are.** A product page with stars.

1. Pick a rating, write, send → `POST /content/{typeKey}/{slug}/reviews` → 201. Where the shop turns on
   `reviews_rating_only` (public in `GET /settings`, so the form knows), a signed-in customer may send
   the stars alone, with no text and no title. It is moderated as a review with text is: where reviews
   wait for approval it waits too, since it moves the average all the same, and where they are
   published as they come it is shown at once. Only the text checks have nothing to read on it.
2. Pending or shown, as in J3, as the type's moderation says, whichever setting is on.

**Result.** One review; once approved and public it counts in the average and the breakdown.

**If, and else.** As J3, and also:

| What is different                                                                       | The answer                                                          | What the person sees      | What they can do                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Already reviewed by this account                                                        | 409 `ugc.you_have_already_reviewed_this`                            | Show their review instead | Edit it if still pending; otherwise delete and write again. A rejected or spam review also blocks (any review not deleted), and the author sees no reason                                                                               |
| Rating outside 1 to the scale                                                           | 422 `ugc.rating_out_of_range` with `max`                            | Error at the stars        | Correct                                                                                                                                                                                                                                 |
| Rating needed, missing                                                                  | 422 `ugc.rating_required`                                           | Error at the stars        | Pick                                                                                                                                                                                                                                    |
| Stars and no text, and the shop does not take that, or a guest, or a title with no text | 422 `validation.failed`, field `bodySource`                         | Error at the text box     | Write something, or sign in where `reviews_rating_only` is on                                                                                                                                                                           |
| Neither text nor stars                                                                  | 400 `REQUEST_VALIDATION`, as before                                 | A bug in the page         |                                                                                                                                                                                                                                         |
| `parentId` sent                                                                         | 400 `REQUEST_VALIDATION`                                            | A bug in the page         |                                                                                                                                                                                                                                         |
| A guest                                                                                 | 201, each time                                                      |                           | By decision ([D-015](../../decisions/D-015-guest-reviews-are-not-counted-by-person.md)): nothing a guest types proves who they are. Moderation, 10 per 10 minutes and the same-text rule hold them; `requireLogin` gives one per person |
| Rating not enabled on the type, a `rating` sent                                         | 422 `validation.failed`, field `rating` = `ugc.rating_not_accepted` | Error at the stars        | Do not draw stars (F-377)                                                                                                                                                                                                               |
| Double send at the same moment, by an account                                           | One 201, one 409 `ugc.you_have_already_reviewed_this`               | One review                | The partial unique index `ugc_posts_one_review_per_user` settles the race (F-376)                                                                                                                                                       |
| Has not bought it                                                                       | 201                                                                 |                           | Reviews are not tied to a purchase here                                                                                                                                                                                                 |

**What else changes.** As J3. The average is computed at reading time from approved, public reviews;
nothing is stored on the entry.

**Order and time.** The scale may be changed later on the type; old ratings keep their number, so a 9
on a scale of 10 then counts as 9 on a scale of 5.

**Can it be taken back.** As J3. Deleting one's own review frees the account to write again.

### J5. Attach a file to what I am about to say

**Where they are.** The form, where the plan lists `attachment`.

1. Choose a file → `POST /content/{typeKey}/{slug}/ugc-attachment` (one file, multipart) →
   201 `{assetId, mimeType, originalName}`. The page shows a chip with the name and a remove cross.
2. Send the comment or review with `attachmentAssetId`.

**Result.** A private file, good for one post, on this entry, by this person.

**If, and else.**

| What is different                                     | The answer                                                                 | What the person sees             | What they can do                                                                                      |
| ----------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| No file in the form                                   | 400 `media.file_required`                                                  |                                  | Choose one                                                                                            |
| Comments and reviews both off                         | 404 `feature.not_found`                                                    |                                  | Nothing (F-085)                                                                                       |
| Login required / not allowed / closed                 | 401 `ugc.you_must_be_signed_in_to` / 403 `ugc.posting_is_not_allowed_here` |                                  | Sign in                                                                                               |
| More than 20 uploads in 10 minutes from one address   | 429                                                                        | "Too many, try in a few minutes" | Wait (F-085)                                                                                          |
| The form takes no files                               | 400 `ugc.attachments_aren_t_accepted_here`                                 |                                  | Send without                                                                                          |
| Kind not allowed on the type, or by the upload policy | 422 `ugc.attachment_type_not_allowed` or the policy's own 422              | "This kind is not accepted"      | Another file                                                                                          |
| The bytes are not what the name says                  | 422                                                                        | The same                         | Another file                                                                                          |
| Too large                                             | 413 at the server's limit, 422 at the policy's                             | "Too large"                      | Make it smaller                                                                                       |
| Entry not in the instance's language                  | 404 `entry.not_found`                                                      |                                  | **Dead end**, as in J3                                                                                |
| Reference: not this person's, other entry, or used    | 403 `ugc.that_attachment_isn_t_yours` on the post                          | "Attach the file again"          | Upload again. A guest who signs in between upload and send meets this: their upload belongs to nobody |
| Reference: not a private file at all                  | 400 `ugc.invalid_attachment`                                               |                                  | Upload again                                                                                          |
| Uploaded and then never posted                        | Nothing                                                                    |                                  | The file stays until the orphan clean-up of `07-site`                                                 |

**What else changes.** An audit row (`UgcAttachmentUploaded`); a scan where the instance scans files.

**Order and time.** The order of checks matters for a guest: the file has been received in full before
any of these refusals. Uploading the same bytes for the same entry again answers the same file; if it
was already spent, that file can never be used again by this person on this entry, and the person
cannot tell why.

**Can it be taken back.** Removing the chip forgets the id in the page and leaves the file.

## Seen as a product

1. **Fixed (F-257):** writing a comment or review, attaching a file and reading the form assume the
   instance's default language when no `locale` is sent, no longer `en`; so on an instance without English
   people can comment, review and attach. An entry that exists only in a language other than the default
   still needs a `locale` the write calls cannot carry. [src/services/ugc/ugc-post.service.ts;
   src/services/ugc/ugc-attachment.service.ts; src/services/ugc/ugc-config.service.ts;
   src/services/ugc/ugc-read.service.ts]
2. **Fixed (F-057):** the thread read answers `Cache-Control: private` to a signed-in reader and carries `Vary: Cookie, Authorization`. `sendCached` in src/controllers/ugc/ugc.controller.ts goes through `setReaderCacheControl`.
3. **Fixed (F-375):** `createPost` and `deleteOwnPost` refresh the entry's composed pages
   (`bustContentPagesForEntry`), as moderation does, so the page's `ugc` counts are no longer up to an
   hour stale (`src/services/ugc/ugc-post.service.ts`).
4. **Fixed (F-376):** the partial unique index `ugc_posts_one_review_per_user` (one live review
   per account and entry) closes the race; a lost race is 409 `ugc.you_have_already_reviewed_this`
   (`src/services/ugc/ugc-post.service.ts`, migration `20270108100000_ugc_one_review_per_account`). A guest
   is outside the rule by decision (#262,
   [D-015](../../decisions/D-015-guest-reviews-are-not-counted-by-person.md)): a shop whose average must
   count people asks for sign-in on the type.
5. **Fixed (F-224):** `perEntryOverride` is removed from the type's UGC configuration, with the overlay
   that nothing called: an entry has nowhere to store an override, so the switch could not have worked.
   A configuration that still carries the key is read as before and the key is dropped. A per-entry
   level would start from where the override is stored.
6. **Fixed (F-614):** the field map of the own-post writes holds message keys (`validation.required`, `ugc.email_malformed`, `ugc.rating_required`), not English sentences. See src/services/ugc/ugc-post.service.ts.
7. **Fixed (F-085):** the upload route has its own limit (20 per 10 minutes), and `uploadAttachment` in src/services/ugc/ugc-attachment.service.ts answers 404 `feature.not_found` when comments and reviews are both off.
8. **Fixed (F-054):** reading and writing a thread resolve the entry through `findReadableEntry` with the reader and the storefront (`resolveEntry` in src/services/ugc/ugc-read.service.ts), so a members-only entry or another shop's is the same 404 as a missing one.
9. **Fixed (F-377):** a `rating` on a comment, or on a review while `rating.enabled` is off, is 422
   with `ugc.rating_not_accepted` on `rating` (`createPost` in `src/services/ugc/ugc-post.service.ts`).
10. **Fixed (F-378):** a banned word matches on Unicode letter and digit boundaries (`\p{L}\p{N}`), so a
    word of the list inside a longer Persian word no longer matches (`screenBody` in
    `src/services/ugc/ugc-spam.ts`).
11. An impatient second click leaves a twin in the spam queue; the moderation screen
    (`08-engagement`) should mark "same text as …" so that the moderator does not judge it twice.
12. To decide: should a SPAM verdict under automatic approval show the author a list without their
    post? Today "published" is claimed and nothing appears.
13. To decide: replies without paging. A root with 2 000 replies is one answer.

## Operations told here

| Operation                                       | Journey | Scenario document                                                                     |
| ----------------------------------------------- | ------- | ------------------------------------------------------------------------------------- |
| `GET /content/{typeKey}/{slug}/comments`        | J1      | [scenario](../../endpoints/scenarios/ugc/GET_content_typeKey_slug_comments.md)        |
| `GET /content/{typeKey}/{slug}/reviews`         | J1      | [scenario](../../endpoints/scenarios/ugc/GET_content_typeKey_slug_reviews.md)         |
| `GET /content/{typeKey}/{slug}/ugc-form`        | J2      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_slug_ugc-form.md)    |
| `POST /content/{typeKey}/{slug}/comments`       | J3      | [scenario](../../endpoints/scenarios/ugc/POST_content_typeKey_slug_comments.md)       |
| `POST /content/{typeKey}/{slug}/reviews`        | J4      | [scenario](../../endpoints/scenarios/ugc/POST_content_typeKey_slug_reviews.md)        |
| `POST /content/{typeKey}/{slug}/ugc-attachment` | J5      | [scenario](../../endpoints/scenarios/ugc/POST_content_typeKey_slug_ugc-attachment.md) |
