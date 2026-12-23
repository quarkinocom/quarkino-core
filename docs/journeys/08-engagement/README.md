# Community, forms, newsletter and collections

What people send to the site, and what the site does with it. A visitor writes under an entry, answers
a form, leaves an address for the newsletter, searches, keeps an article. An operator decides what is
shown, answers, exports, and arranges the rails the site shows back. Writing the comment or review
itself is on the entry's page, in [comments and reviews](../06-editorial/comments-and-reviews.md);
this folder starts the moment after it was sent.

## Who takes part

| Who                   | What they do here                                                                        | What opens it                                                                                                                    |
| --------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Visitor               | Searches, reads a collection, answers a form, subscribes, unsubscribes                   | The switches `search`, `forms`, `newsletter`; collections and the newsletter's way out have none                                 |
| Signed-in person      | All of that, and reacts, reports, edits or withdraws own posts, keeps searches, articles | A live session. Saved articles, own posts and reactions need no switch                                                           |
| Author who is a guest | Writes, and can do nothing afterwards                                                    | No endpoint: a guest's post has no owner                                                                                         |
| Moderator             | Approves, rejects, marks as spam, hides, answers                                         | `ugc.list`, `ugc.view`, `ugc.process`, `ugc.edit`; `ugc:manage` gives all of them                                                |
| Instance moderator    | Decides on public profiles                                                               | The same permissions, and the root organisation or the reach `:all_orgs`                                                         |
| Form builder          | Makes questions and forms                                                                | `forms.list/create/view/edit/destroy`; `forms:manage`                                                                            |
| Lead handler          | Reads, sorts, answers and exports what came in                                           | `submissions.list/view/edit/process/export`; `submissions:manage`. Names and addresses in a file need `personal_data:export` too |
| Newsletter owner      | Reads and exports the list                                                               | `newsletter.list` for the list and one row (`newsletter:view` grants it), `newsletter.export` for the file; `newsletter:manage`  |
| Curator               | Arranges collections                                                                     | `collections.list/create/view/edit/destroy`, which the content capabilities carry                                                |
| The system            | Sends mail, holds reported posts, keeps consent                                          | Queue and settings                                                                                                               |

The shipped role "support" holds the `manage` capability of cases, newsletter, submissions and posts,
and neither forms nor collections [src/modules/engagement/module.ts and the permission catalogue].

## The map of the features

```mermaid
flowchart TD
  W["Comments and reviews (06-editorial)"] --> P["My posts and reactions"]
  W --> M["Moderation desk"]
  P -->|"edited, reported"| M
  PP["Public profile (02-people)"] --> M
  M -->|"approved or answered"| W
  B["Building forms"] --> A["Answering a form"]
  A --> I["Submissions inbox"]
  I -->|"answer by mail"| A
  N["Newsletter"] -->|"consent"| MSG["Messaging (14-messaging)"]
  C["Collections"] --> SITE["The site"]
  S["Searching and keeping"] --> SITE
```

## The states of the records

```mermaid
stateDiagram-v2
  state "A post (comment or review)" as Post {
    [*] --> PENDING: manual moderation
    [*] --> APPROVED: automatic moderation
    [*] --> SPAM: judged on arrival
    PENDING --> APPROVED: moderator
    PENDING --> REJECTED: moderator
    PENDING --> SPAM: moderator
    APPROVED --> PENDING: enough reports
    APPROVED --> REJECTED: moderator
    REJECTED --> APPROVED: moderator
    SPAM --> APPROVED: moderator
  }
  state "A newsletter address" as Address {
    [*] --> Pending: typed by anybody
    [*] --> Subscribed: typed by the signed-in owner
    Pending --> Subscribed: link in the mail
    Subscribed --> Unsubscribed: link in any mail
    Pending --> Unsubscribed: link in the mail
    Unsubscribed --> Subscribed: link mailed after it was typed again
    Unsubscribed --> Subscribed: typed by the signed-in owner
  }
```

A post also carries two flags outside this line: private (shown to nobody but moderators and its
author) and deleted (its author withdrew it; there is no way back). A moderator can set any of the
three decisions from any state, and can never set PENDING.

| Record          | States                             | Moves                                                  |
| --------------- | ---------------------------------- | ------------------------------------------------------ |
| Form            | DRAFT, PUBLISHED, DISABLED         | any to any, by edit. Only PUBLISHED answers the public |
| Submission      | NEW, IN_PROGRESS, CLOSED, ARCHIVED | any to any. "Read" is a separate yes or no             |
| Reply to a lead | queued, delivered, failed          | by the mail worker; never edited                       |
| Public profile  | PENDING, APPROVED, REJECTED, SPAM  | every edit by its owner returns it to PENDING          |
| Collection      | none: it exists or it does not     | always live; members appear and vanish by themselves   |

## Answers that are the same everywhere

These are not repeated in the journeys.

| Answer                       | When                                                                                          | What the person sees, and can do                                            |
| ---------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 401 `UNAUTHORIZED`           | No session, or an ended one, on anything under `/me`, `/ugc` or `/admin`                      | Sign in and repeat. A guest who presses "like" arrives here                 |
| 403 `FORBIDDEN`              | The session lacks the permission of the operation                                             | The panel should not have drawn the button; somebody gives the role         |
| 404                          | The feature is switched off, or the record belongs to another organisation, or does not exist | Deliberately one answer for all of them                                     |
| 400 `REQUEST_VALIDATION`     | A body, query or path the schema does not know. Unknown properties are refused, not ignored   | `details.fields` names the field                                            |
| 400 `storefront.unknown_key` | A public call carries a storefront key that is wrong, revoked, or of a closed organisation    | A fault of the site's configuration, not of the visitor                     |
| 429                          | Too many calls from one address or account                                                    | Wait; the limits that are tighter than the common one are named per journey |

## The files

- [My posts and reactions](my-posts-and-reactions.md): see, edit and withdraw what one wrote; like,
  dislike, report.
- [Moderation desk](moderation-desk.md): the queue, the decision, hiding, the official answer, the
  public profiles that wait.
- [Building forms](building-forms.md): questions shared by the whole instance, and the forms made of
  them.
- [Answering a form](answering-a-form.md): the visitor's side, files included.
- [Submissions inbox](submissions-inbox.md): reading, sorting, answering, exporting.
- [Newsletter](newsletter.md): subscribing, confirming, leaving, and the operator's list.
- [Collections](collections.md): arranging a rail and reading it on the site.
- [Searching and keeping](searching-and-saving.md): the site's search, saved searches, saved articles.

## Neighbours

- [Comments and reviews](../06-editorial/comments-and-reviews.md) and
  [reactions and reading](../06-editorial/reactions-and-reading.md): the entry's page.
- [Public profile](../02-people/public-profile.md): how a profile comes to wait in the queue told here.
- [Bulk actions](../03-governance/bulk-actions.md): approving twenty posts or closing twenty leads at once.
- [Content types](../05-content-model/content-types.md): where comments and reviews are switched on per type.
- [Features](../04-instance/features.md) and [settings](../04-instance/settings.md): the switches and limits.
- [Messaging](../14-messaging/README.md): how every mail named here travels, and what silences it.
- [Browsing the shop](../09-catalogue/browsing-the-shop.md): product search and product collections, which are
  other things under similar names.
- `07-site`, `10-…` and `15-data-support` are written elsewhere; files and exports are told there.
