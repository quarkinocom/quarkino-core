# Moderation desk

Where an operator decides what visitors' words and faces are shown: the queue of comments and reviews,
one post with its thread and reports, the decision, hiding, the official answer, and the queue of
public profiles. Posts belong to an organisation and are judged by it; a profile is one face on every
organisation's site and is judged by the instance.

## Who, and what must be true first

- **Moderator** with `ugc.list` (queue), `ugc.view` (one post), `ugc.process` (decide, answer),
  `ugc.edit` (hide). `ugc:manage` gives all.
- **Instance moderator** for profiles: `ugc.list` and `ugc.edit`, and acting in the root organisation
  or holding the permission with `:all_orgs`. Others get 403
  `ugc.profiles_are_moderated_by_the_instance`, a rule and not a secret.
- **Reach.** The queue always shows the acting organisation. Opening, deciding, hiding and answering
  by id follow the reach of the permission, so an `:all_orgs` holder can act on a post that their own
  queue never lists.
- **No switch.** With `comments` and `reviews` off the desk still works, which is right for clearing
  what arrived before. Profile mails belong to `public_profiles`; the profile queue has no switch.
- **Where the work comes from.** A post arrives PENDING under manual moderation, SPAM when the screen
  caught it, or comes back PENDING because readers reported it
  ([my posts and reactions](my-posts-and-reactions.md), J4).

## The map

```mermaid
flowchart TD
  N["Menu badge: pending"] --> Q["Queue"]
  RB["Menu badge: reported and still shown"] --> Q
  MAIL["Operators' mail: submitted, reported"] --> Q
  Q --> O["One post: thread and reports"]
  O -->|"approve, reject, spam"| D["Decision"]
  O -->|"hide"| H["Private"]
  O -->|"answer"| R["Official answer"]
  D --> A["Author's mail"]
  R --> A
  D --> C["Page's cache refreshed"]
  H --> C
  R --> C
  PQ["Profile queue"] --> PD["Decision on a profile"] --> PA["Owner's message"]
```

**What else it tells.** A decision that moves a review's status, one by one or in bulk, and the
community's reports putting an approved review back on hold, state `engagement.review.moderated`
(the post, its entry, its organisation, the new status, and while the entry is published its `typeKey`,
`slug` and `entryLocale`) in the same transaction. A decision that
leaves the status as it was, or one on a comment, states nothing
([webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. Clear the morning's queue

**Where they are.** The panel's menu shows a number beside "Comments and reviews": the pending posts of
this organisation.

1. Press it → `GET /admin/ugc/?status=PENDING&page=1&pageSize=20` → `{items, total, page, pageSize}`,
   newest first: kind, text as rendered and as typed, rating, counts, reports, the author as an account
   reference or as the name and email a guest typed, the entry's id.
2. Narrow when there are many: `kind=REVIEW`, `entryId=…` from an entry's page, `userId=…` from a
   person's page ([find and open a person](../02-people/find-and-open-a-person.md)).
3. Unsure about one → `GET /admin/ugc/{id}` → the post, the whole thread it hangs in **whatever each
   post's state**, read in the post's own organisation, and every report with reason, time and
   `resolvedAt` (null while open).
4. Decide → `PATCH /admin/ugc/{id}/moderate` with `{status: "APPROVED"}`, or `REJECTED` or `SPAM`, and
   a `note` (up to 500 characters) → 200, the post in its new state.
5. The next row. For a page of obvious spam, select and use the bulk action instead
   ([bulk actions](../03-governance/bulk-actions.md)): `approve`, `reject`, `spam`, without a mail per
   author.

**Result.** The post is shown, or not; the page's count and average follow at once; the author is
mailed if there is an address and the decision changed the status. An approval settles the post's open
reports: they stay as history with `resolvedAt`, and `reportCount` goes back to zero.

**If, and else.**

| What is different                                 | Answer                   | What the operator sees                                                                                | What they can do next                        |
| ------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Sends PENDING ("decide later")                    | 400 `REQUEST_VALIDATION` | Not a decision                                                                                        | Leave it alone                               |
| Another organisation's id, or withdrawn meanwhile | 404 `ugc.post_not_found` | The row is stale                                                                                      | Reload                                       |
| A colleague decided first                         | 200                      | Their decision is overwritten; the last one wins                                                      | The audit log holds both                     |
| The same decision twice                           | 200                      | Nothing visible; a second audit row, no second mail                                                   | —                                            |
| An `:all_orgs` operator opens another's post      | 200                      | The thread of the post's organisation                                                                 | —                                            |
| The author edited while it was open               | 200                      | A text nobody read is approved                                                                        | Read `editedAt` after deciding               |
| A REJECTED comment has answers                    | 200                      | The answers stop showing with it                                                                      | —                                            |
| The post has a file                               | 200                      | An asset id. `POST /admin/media/{id}/private-link` opens it, with `media:private_link` and `ugc.view` | Open it, then decide                         |
| Looks for one text or one name                    | —                        | There is no search in the queue; the panel's global search finds posts                                | [Panel shell](../04-instance/panel-shell.md) |

**What else changes.** Audit `UgcModerated` with from and to. `note` replaces the earlier note, and
leaving it out erases it. The mails: `ugc.approved`, or `ugc.rejected` with the note for a rejection. A spam
verdict sends none (#349): the author's own list shows the post as waiting. Each decision that changes the status is told once: the key carries the
moment it was recorded, so approve, reject, approve is three mails; a repeat of the status already held
sends none. The preference "replies to me" of the person silences all of
them ([my home](../02-people/my-home.md)). An author without an email is told nothing.

**Order and time.** Decision, settling of reports (on an approval), cache, audit, mail, one after
another and not in one transaction: a failure after the first leaves the decision standing.

**Can it be taken back.** Yes, by another decision, as often as wanted; mails already sent are not.

### J2. Look into what readers reported

**Where they are.** The menu's second number counts posts that have reports **and are still shown**.

1. Press it → `GET /admin/ugc/?reportedOnly=true` → every post with an open report, whatever its state.
2. Open the worst → `GET /admin/ugc/{id}` → the reasons, each with the reporter's account id and
   whether an approval settled it.
3. Judge: take it down with J1's decision, hide it with J4, or approve it again when the reports are
   a quarrel.

**Result.** A taken-down post leaves the badge. An approved one leaves it too: the approval settles its
open reports, and the count and the threshold start again from the next report.

**If, and else.**

| What is different                          | Answer | What the operator sees                                                                      | What they can do next                                                               |
| ------------------------------------------ | ------ | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| The post was already held by the threshold | 200    | It is in the PENDING badge and not in this one                                              | Filter PENDING; the note says "Auto-held" in the database and nowhere on the screen |
| Who reported it                            | 200    | A bare id                                                                                   | Open the person by id                                                               |
| Approve a post at or above the threshold   | 200    | It is shown, with no open report; it is held again only when the threshold is reached again | Raise the setting, or hide the quarrel                                              |

**What else changes.** Nothing beyond J1.

**Order and time.** The operators' mail about a held post is sent once per post while its delivery row
lives (90 days [src/services/retention/policy.ts:208]).

**Can it be taken back.** Reports cannot be dismissed one by one; an approval settles all the open ones,
and they stay as history.

### J3. Answer as the house

**Where they are.** In one post, with an explanation the public should read.

1. Write, send → `POST /admin/ugc/{id}/reply` with `bodySource` (1 to 20 000 characters) and
   `bodyFormat` → 201, the reply: a comment, approved at once, marked official, without a personal name.

**Result.** Under a **comment** that is shown, the answer is on the page. The parent's author gets
`ugc.replied`.

**If, and else.**

| What is different                        | Answer                                | What the operator sees                                         | What they can do next                                 |
| ---------------------------------------- | ------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| The parent is a **review**               | 201                                   | Success, and a mail to the author; **nobody can ever read it** | Nothing (**dead end**)                                |
| The parent waits, is rejected or private | 201                                   | Success, and a mail about an answer the author cannot open     | Approve the parent: an answer does not do it          |
| The thread is at its depth               | 400 `ugc.reply_too_deep` `{maxDepth}` | Refused before anything is written                             | Answer one level up                                   |
| Only spaces                              | 400 `ugc.a_reply_body_is_required`    | Type something                                                 | Type                                                  |
| Pressed twice                            | 201 twice                             | Two answers on the page, two mails                             | Reject one through J1                                 |
| A mistake in the answer                  | —                                     | No edit for an operator                                        | Reject it and write again; the author is mailed again |

**What else changes.** Audit `UgcAdminReplied`; the page's cache is refreshed; the reply belongs to the
parent's organisation, not to the operator's.

**Order and time.** The depth is read, then the reply written.

**Can it be taken back.** Reject it, or make it private. It cannot be edited or deleted.

### J4. Keep a post out of sight without a verdict

**Where they are.** A post with a phone number in it: not spam, not to be shown.

1. Press "private" → `PATCH /admin/ugc/{id}/private` with `{isPrivate: true}` → 200.
2. Later, `{isPrivate: false}` → shown again if it is APPROVED.

**Result.** Off the page and out of the average; its state is unchanged. The author sees `isPrivate`
in the own list.

**If, and else.**

| What is different                       | Answer                        | What the operator sees                                         | What they can do next |
| --------------------------------------- | ----------------------------- | -------------------------------------------------------------- | --------------------- |
| The author asked for privacy on sending | 409 `ugc.author_kept_private` | It stays closed: the author's choice is not the desk's to undo | Answer the author     |
| Already so                              | 200                           | Nothing; a second audit row                                    | —                     |
| Withdrawn or foreign                    | 404 `ugc.post_not_found`      | Stale                                                          | Reload                |

**What else changes.** Audit `UgcPrivacyChanged`; the cache; no mail to the author.

**Order and time.** At once.

**Can it be taken back.** Yes.

### J5. Let a person's public face through

**Where they are.** An instance moderator. No menu item and no badge leads here; a mail or a habit does.

1. `GET /admin/ugc/profiles?status=PENDING&page=1` → handle, display name, biography, avatar's asset
   id, whether it is meant to be public, state, newest first.
2. Decide → `PATCH /admin/ugc/profiles/{userId}/moderate` with `{status, note}` → 200.

**Result.** With APPROVED and `isPublic`, the profile answers on every organisation's site and the
author's name links to it ([public profile](../02-people/public-profile.md)).

**If, and else.**

| What is different          | Answer                                           | What the operator sees                               | What they can do next   |
| -------------------------- | ------------------------------------------------ | ---------------------------------------------------- | ----------------------- |
| A tenant's moderator       | 403 `ugc.profiles_are_moderated_by_the_instance` | Not theirs                                           | Ask the instance's team |
| No profile for that person | 404 `ugc.profile_not_found`                      | Gone, or merged away                                 | Reload                  |
| The owner keeps it private | 200                                              | It still waits in the list and is judged for nothing | Skip it                 |
| Looks for one handle       | —                                                | No search, no person's name or email                 | Page through            |
| The owner edits just after | 200                                              | It is PENDING again                                  | Judge again             |
| The feature is off         | 200                                              | A queue nobody's site shows                          | —                       |

**What else changes.** Audit `UgcProfileModerated` with the new state only. The owner is told by email
or phone, `profile.approved` or `profile.rejected` with the note, once per decision that changes the
status: a second approval after an edit is told again; a repeat of the status already held is not.

**Order and time.** The decision is written over whatever is there, so an edit arriving between the look
and the press is approved unread.

**Can it be taken back.** By another decision.

## Seen as a product

1. **Fixed (F-220):** the public reviews list returns the approved, public answers under each review in
   `replies`, nested to the type's depth like a comment's thread, so an official answer to a review is
   shown. Private, waiting and spam answers stay out. An answer is still stored as a comment, and is not in
   the page's comment total, which counts from comments that have no parent (F-442,
   `countApprovedComments` in src/repositories/ugc/ugc-post.repository.ts). A visitor cannot thread under a
   review (`ugc.only_comments_can_be_threaded`), so the only answers are the operator's.
   [src/services/ugc/ugc-read.service.ts `getPublicReviews`]
2. **Fixed (F-436):** a post's and a profile's notice keys carry the moment the decision was recorded
   (`moderatedAt`), and a decision that repeats the status held sends none, so each change of status is
   told once (`moderateUgc`, `moderateProfile` in src/services/ugc/ugc-admin.service.ts).
3. **Fixed (F-437):** an approval calls `resolveReportsForPost`, which stamps the open reports
   `resolvedAt` and sets `reportCount` to 0; the count and the badge count open reports only
   (src/repositories/ugc/ugc-report.repository.ts, src/services/ugc/ugc-admin.service.ts).
4. **Fixed (F-074):** `setUgcPrivate` in src/services/ugc/ugc-admin.service.ts refuses to publish a post its author kept private (409 `ugc.author_kept_private`, from the separate `authorPrivate` flag).
5. **Fixed (F-438):** `getUgcForAdmin` reads the thread in the post's own organisation, so an `:all_orgs`
   operator sees it (src/services/ugc/ugc-admin.service.ts).
6. **Fixed (F-221):** the report threshold and the spam screen (banned words, link limit) are read with the
   organisation of the post or entry, so an organisation's own override applies to its own posts and to
   nobody else's. [src/services/ugc/ugc-engagement.service.ts; src/services/ugc/ugc-post.service.ts] The
   operators' mail about a new post is still sent without the organisation
   [src/services/ugc/ugc-post.service.ts, `ugc.submitted.ops`].
7. The screen does not get what it needs to judge: no note, no "who decided and when", no reason of the
   spam screen, no guest phone, company, website or address, no title or link of the entry.
8. **Fixed (#349):** a spam verdict writes no mail (`src/services/ugc/ugc-admin.service.ts` `moderateUgc`).
9. The catalogue has `ugc.block`, `ugc.trash`, `ugc.destroy`, and there is no such operation. A moderator
   cannot delete an illegal post, only hide it.
10. Nobody can open an attached file, and the visitor's page never shows one: what is it for?
11. The profile queue needs a menu item, a badge, a filter "meant to be public", and the owner's name.

## Operations told here

| Operation                                     | Journey | Scenario document                                                                           |
| --------------------------------------------- | ------- | ------------------------------------------------------------------------------------------- |
| `GET /admin/ugc/`                             | J1, J2  | [scenario](../../endpoints/scenarios/admin-ugc/GET_admin_ugc.md)                            |
| `GET /admin/ugc/{id}`                         | J1, J2  | [scenario](../../endpoints/scenarios/admin-ugc/GET_admin_ugc_id.md)                         |
| `PATCH /admin/ugc/{id}/moderate`              | J1, J2  | [scenario](../../endpoints/scenarios/admin-ugc/PATCH_admin_ugc_id_moderate.md)              |
| `POST /admin/ugc/{id}/reply`                  | J3      | [scenario](../../endpoints/scenarios/admin-ugc/POST_admin_ugc_id_reply.md)                  |
| `PATCH /admin/ugc/{id}/private`               | J4      | [scenario](../../endpoints/scenarios/admin-ugc/PATCH_admin_ugc_id_private.md)               |
| `GET /admin/ugc/profiles`                     | J5      | [scenario](../../endpoints/scenarios/admin-ugc/GET_admin_ugc_profiles.md)                   |
| `PATCH /admin/ugc/profiles/{userId}/moderate` | J5      | [scenario](../../endpoints/scenarios/admin-ugc/PATCH_admin_ugc_profiles_userId_moderate.md) |
