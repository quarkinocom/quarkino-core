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

| What is different                                               | Answer                                      | What the person sees                                         | What they can do next                    |
| --------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------- |
| Already approved or rejected                                    | 409 `ugc.this_post_can_no_longer_be`        | The text is closed                                           | Withdraw and write again                 |
| Approved, or the window closed, between the check and the write | 409 `ugc.this_post_can_no_longer_be`        | The text is closed                                           | Withdraw and write again                 |
| The new text trips the spam screen                              | 200, shown as PENDING                       | Nothing different; the post is now SPAM                      | —                                        |
| The window has passed                                           | 409 `ugc.the_edit_window_for_this_post`     | The text is closed, though nobody has judged it              | Withdraw and write again                 |
| The type's window is 0                                          | 409 `ugc.the_edit_window_for_this_post`     | An edit button that never works: no response says the window | Withdraw and write again                 |
| The entry was deleted                                           | 404 `entry.not_found`                       | The post is in the list and cannot be opened                 | Withdraw                                 |
| The type stopped accepting posts                                | 404 `ugc.this_content_type_does_not_accept` | The same                                                     | Withdraw                                 |
| Only spaces                                                     | 422 `validation.failed`, field `text`       | The field is required                                        | Type                                     |
| Somebody else's id, or already withdrawn                        | 404 `ugc.post_not_found`                    | Not there                                                    | Reload the list                          |
| The post was judged spam                                        | Whatever a clean post would answer          | Nothing different: the mask and the refusal read one value   | Edits are stored and the post stays spam |

**What else changes.** Audit row `UgcEdited` without the old text: there is no history of what a post
said. The text is cleaned again and screened for spam with the limits of the post's organisation, as a
new post is (no duplicate check); a hit makes it SPAM, which the author is not told. Sending no `bodyFormat`
renders the text as plain, so a client that omits it on a rich post flattens it. The rating, the
attachment and the private flag cannot be changed.

**Order and time.** The state is read, then the text is written under the same condition (the status
read, the window, the row not withdrawn): a moderator who decides in between wins, and the edit is 409. The window counts from creation, not from the last edit.

**Can it be taken back.** Only by another edit inside the window; the earlier text is not kept.

### J2. Take back something I wrote

**Where they are.** In the same list, months later.

1. Press delete, confirm → `DELETE /me/ugc/{id}` → 204.
2. The list without it → `GET /me/ugc/`.

**Result.** The post is soft-deleted whatever its state: gone from the list and the thread.

**If, and else.**

| What is different       | Answer                   | What the person sees                        | What they can do next |
| ----------------------- | ------------------------ | ------------------------------------------- | --------------------- |
| Pressed twice           | 404 `ugc.post_not_found` | The same end; treat as done                 | Nothing               |
| Others answered it      | 204                      | The answers disappear from the page with it | Nothing               |
| The page was in a cache | 204                      | The composed page is refreshed at once      | —                     |

**What else changes.** Audit `UgcDeleted`. Reactions and reports on it stay as rows. The moderators'
queue no longer lists it. A later erasure of the account deletes the row itself
([close, reopen and erase](../02-people/close-reopen-and-erase-an-account.md)).

**Order and time.** Immediate for the lists and for the composed page, which is refreshed after the
soft delete. Answers under the withdrawn post leave the page's comment count with it.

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

**Result.** The open reports of the post go up by one. Below the threshold nothing else happens;
moderators see it only with the "reported" filter. At the threshold of the post's organisation, if the
post is APPROVED, it goes back to PENDING with a note, the entry's composed pages are refreshed and the
operators get a mail.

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

**Can it be taken back.** The report, never. The hold, by a moderator's approval, which settles the open
reports: they stay as history and the count starts again from zero.

## Seen as a product

1. **Fixed (F-437):** an approval settles the open reports (`resolveReportsForPost`), so a held and
   approved post needs the whole threshold again before it is held again
   (src/repositories/ugc/ugc-report.repository.ts). **Fixed (#341):** each hold
   has a mail of its own: the key `ugc.reported.ops` is sent under counts the reports an approval settled,
   so a second hold of the post is told too (src/services/ugc/ugc-engagement.service.ts).
2. **Fixed (F-439):** a hold at the threshold goes through `holdReportedPost`, which refreshes the entry's
   composed pages (src/services/ugc/ugc-admin.service.ts, src/services/ugc/ugc-engagement.service.ts).
3. **Fixed (F-375):** `deleteOwnPost` refreshes the entry's composed pages after the soft delete
   (src/services/ugc/ugc-post.service.ts).
4. **Fixed (F-440):** `editOwnPost` screens the new title and text with the post's organisation's limits;
   a hit writes SPAM, masked to the author as PENDING (src/services/ugc/ugc-post.service.ts).
5. **Fixed (F-441):** `updateUgcPostBody` writes only where the status read, the window and the undeleted
   row still hold; otherwise 409 `ugc.this_post_can_no_longer_be` (src/services/ugc/ugc-post.service.ts).
6. **Fixed (F-442):** `countApprovedComments` counts level by level from shown roots, to the type's depth,
   so answers under a withdrawn comment, and below the depth, are not counted
   (src/repositories/ugc/ugc-post.repository.ts:215).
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
