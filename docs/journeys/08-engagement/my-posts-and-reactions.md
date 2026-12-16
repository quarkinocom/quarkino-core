# My posts and reactions

What a signed-in person can do after writing: see the posts and their fate, repair one for a few
minutes, take one back, and react to or report what others wrote. A post written as a guest is outside
all of this, for ever, even when the guest later opens an account with the same address.

## Who, and what must be true first

- **A signed-in person.** No permission, and no feature switch: with comments and reviews both off,
  the list, the edit, the withdrawal, the reactions and the reports keep working
  [src/modules/engagement/module.ts:32].
- **Own posts only** for the list, the edit and the withdrawal. Somebody else's id answers as an id
  that never existed.
- **The content type** of the entry must still accept posts for an edit; not for a withdrawal.
- **Settings:** `ugc_report_threshold` (default 3) decides how many reports hold a post. The type's
  `editWindowMinutes` (default 15; 0 means never) decides how long a post can be repaired.

## The map

```mermaid
flowchart TD
  S["Post sent (06-editorial)"] --> L["My posts"]
  L -->|"PENDING, inside the window"| E["Edit"]
  L -->|"any state"| D["Withdraw"]
  E --> L
  D --> G["Gone from my list and from the page"]
  R["Somebody else's post on the page"] --> K["Like, dislike, take back"]
  R --> X["Report"]
  X -->|"below the threshold"| Q["Counted; moderators can filter on it"]
  X -->|"threshold reached, post APPROVED"| H["Held as PENDING"]
  H --> MD["Moderation desk"]
```

## Journeys

### J1. See what I wrote, and repair a sentence before anybody has judged it

**Where they are.** On "my comments" in the account, or still on the entry's page where the post just
sent shows as waiting.

1. Open the page → `GET /me/ugc/?page=1&pageSize=20` (also `sort=createdAt`, `createdFrom`,
   `createdTo`, `updatedFrom`, `updatedTo`) → the posts, newest first, each with
   `id, kind, entryId, status, rating, title, bodySource, bodyHtml, bodyFormat, isPrivate, parentId`,
   the counts, `createdAt`, `editedAt`.
2. Press edit on a waiting one. The screen fills the box from `bodySource`, the text as it was typed.
3. Save → `PATCH /me/ugc/{id}` with `bodySource` (1 to 20 000 characters), and `bodyFormat` and
   `title` when they apply → 200, the post with its new text and `editedAt`, still PENDING.

**Result.** The moderator who opens the queue now reads the new text. Nothing tells the moderator that
it was edited except `editedAt`.

**If, and else.**

| What is different                        | Answer                                      | What the person sees                                         | What they can do next                    |
| ---------------------------------------- | ------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------- |
| Already approved or rejected             | 409 `ugc.this_post_can_no_longer_be`        | The text is closed                                           | Withdraw and write again                 |
| The window has passed                    | 409 `ugc.the_edit_window_for_this_post`     | The text is closed, though nobody has judged it              | Withdraw and write again                 |
| The type's window is 0                   | 409 `ugc.the_edit_window_for_this_post`     | An edit button that never works: no response says the window | Withdraw and write again                 |
| The entry was deleted                    | 404 `entry.not_found`                       | The post is in the list and cannot be opened                 | Withdraw                                 |
| The type stopped accepting posts         | 404 `ugc.this_content_type_does_not_accept` | The same                                                     | Withdraw                                 |
| Only spaces                              | 422 `validation.failed`, field `text`       | The field is required                                        | Type                                     |
| Somebody else's id, or already withdrawn | 404 `ugc.post_not_found`                    | Not there                                                    | Reload the list                          |
| The post was judged spam                 | Whatever a clean post would answer          | Nothing different: the mask and the refusal read one value   | Edits are stored and the post stays spam |

**What else changes.** Audit row `UgcEdited` without the old text: there is no history of what a post
said. The text is cleaned again, and is **not** screened for spam again. Sending no `bodyFormat`
renders the text as plain, so a client that omits it on a rich post flattens it. The rating, the
attachment and the private flag cannot be changed.

**Order and time.** The state is read, then the text is written. A moderator who approves between the
two approves one text and publishes another. The window counts from creation, not from the last edit.

**Can it be taken back.** Only by another edit inside the window; the earlier text is not kept.

### J2. Take back something I wrote

**Where they are.** In the same list, months later.

1. Press delete, confirm → `DELETE /me/ugc/{id}` → 204.
2. The list without it → `GET /me/ugc/`.

**Result.** The post is soft-deleted whatever its state: gone from the list and the thread.

**If, and else.**

| What is different       | Answer                   | What the person sees                               | What they can do next |
| ----------------------- | ------------------------ | -------------------------------------------------- | --------------------- |
| Pressed twice           | 404 `ugc.post_not_found` | The same end; treat as done                        | Nothing               |
| Others answered it      | 204                      | The answers disappear from the page with it        | Nothing               |
| The page was in a cache | 204                      | The composed page still counts it until it expires | Wait                  |

**What else changes.** Audit `UgcDeleted`. Reactions and reports on it stay as rows. The moderators'
queue no longer lists it. A later erasure of the account deletes the row itself
([close, reopen and erase](../02-people/close-reopen-and-erase-an-account.md)).

**Order and time.** Immediate for the lists; the composed page is not told
[src/services/ugc/ugc-post.service.ts:509].

**Can it be taken back.** No, by nobody: neither the author nor a moderator has a restore. It is a soft
delete without a trash to look into.

### J3. Say whether a post helped

**Where they are.** Under a comment or review on the page, signed in.

1. Press the thumb → `POST /ugc/{id}/react` with `{value: 1}` → 200 with the counts and one's own
   value. `-1` dislikes, `0` takes it back.

**Result.** One reaction per person and post. The counts are recounted under a lock on the post, so
two people pressing together cannot lose one.

**If, and else.**

| What is different                       | Answer                   | What the person sees                    | What they can do next |
| --------------------------------------- | ------------------------ | --------------------------------------- | --------------------- |
| Not signed in                           | 401                      | A sign-in prompt; the press is not kept | Sign in, press again  |
| Waiting, rejected, private or withdrawn | 404 `ugc.post_not_found` | The button does nothing                 | Reload                |
| One's own post                          | 200                      | One may like oneself                    | —                     |
| More than 60 a minute                   | 429                      | Slow down                               | Wait                  |

**What else changes.** Nothing is audited and nobody is told. When two accounts are merged, a reaction
moves where the kept account has none ([merge](../02-people/merge-two-accounts.md)).

**Order and time.** Last press wins.

**Can it be taken back.** Yes, with `{value: 0}`.

### J4. Report a post

**Where they are.** Under somebody's post on the page.

1. Press report, perhaps type why → `POST /ugc/{id}/report` with `{reason}` (up to 500 characters;
   empty is kept as "unspecified") → 201 `{reported: true}`.

**Result.** The reports of the post go up by one. Below the threshold nothing else happens; moderators
see it only with the "reported" filter. At the threshold, if the post is APPROVED, it goes back to
PENDING with a note and the operators get a mail.

**If, and else.**

| What is different                  | Answer                                        | What the person sees           | What they can do next |
| ---------------------------------- | --------------------------------------------- | ------------------------------ | --------------------- |
| Own post                           | 400 `ugc.you_can_t_report_your_own`           | Cannot                         | Withdraw it instead   |
| Reported before                    | 409 `ugc.you_have_already_reported_this_post` | Already done; treat as success | Nothing               |
| A post that is waiting or rejected | 201                                           | Accepted, counted, no effect   | —                     |
| More than 20 in 10 minutes         | 429                                           | Slow down                      | Wait                  |
| Not signed in                      | 401                                           | A guest cannot report anything | Sign in               |

**What else changes.** Audit `UgcReported` with the reason and the reporter. The operators' mail
`ugc.reported.ops` is sent once per post. The author is told nothing, then or later.

**Order and time.** The report is stored, then the state is compared, then the post is held: three
steps. Two reports crossing the line together hold it twice, harmlessly.

**Can it be taken back.** The report, never. The hold, by a moderator's approval; the reports stay
counted (see below).

## Seen as a product

1. **Found:** reports are never cleared. After a moderator approves a held post, its count is still at
   or past the threshold, so the **next single report** takes it down again, and that time no mail is
   sent because the mail's key is the post. One person with one account can silence a post the
   moderators already judged. [src/services/ugc/ugc-engagement.service.ts:81 and :86] Checked.
2. **Found:** holding a reported post does not refresh the composed page, where the moderators' own
   decisions do. A post taken down for abuse keeps its place in the counted page until the cache
   expires. [src/services/ugc/ugc-engagement.service.ts:82 against ugc-admin.service.ts:175] Checked.
3. **Found:** withdrawing one's own post does not refresh it either.
   [src/services/ugc/ugc-post.service.ts:509] Checked; the same line is noted from the page's side in
   [comments and reviews](../06-editorial/comments-and-reviews.md).
4. **Found:** an edit is never screened for spam: a clean first text can become links within the
   window, in a post that already passed the screen. Under automatic moderation a clean post is
   APPROVED at once and cannot be edited, so it is the waiting posts this reaches.
   [src/services/ugc/ugc-post.service.ts:491] Checked.
5. **Found:** an edit checks the state and then writes without repeating the condition, so it can land
   on a post approved in between. [src/services/ugc/ugc-post.service.ts:480 and :493] Read, not run.
6. **Found:** answers to a withdrawn root vanish from the thread and stay in the page's comment count,
   which counts every approved comment. [src/repositories/ugc/ugc-post.repository.ts:204] Checked.
7. The list does not say **where**: `entryId` only, without title, slug, type or address. "My comments"
   cannot link to the page without one more call per row, and no public read takes an entry id.
8. The list does not say **why**: a rejection's note goes by mail only, and a person whose account has
   no email is never told. The data copy does contain it.
9. The list does not say **how long**: neither the window nor an "editable until". The client learns by
   being refused.
10. A guest's posts cannot be claimed after signing up with the same email. Is that a decision?

## Operations told here

| Operation               | Journey | Scenario document                                               |
| ----------------------- | ------- | --------------------------------------------------------------- |
| `GET /me/ugc/`          | J1      | [scenario](../../endpoints/scenarios/ugc/GET_me_ugc.md)         |
| `PATCH /me/ugc/{id}`    | J1      | [scenario](../../endpoints/scenarios/ugc/PATCH_me_ugc_id.md)    |
| `DELETE /me/ugc/{id}`   | J2      | [scenario](../../endpoints/scenarios/ugc/DELETE_me_ugc_id.md)   |
| `POST /ugc/{id}/react`  | J3      | [scenario](../../endpoints/scenarios/ugc/POST_ugc_id_react.md)  |
| `POST /ugc/{id}/report` | J4      | [scenario](../../endpoints/scenarios/ugc/POST_ugc_id_report.md) |
