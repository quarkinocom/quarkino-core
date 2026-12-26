# Publishing, scheduling, pinning and previewing

An entry is written as a draft. Somebody looks at it through a preview link, a publisher puts it online
now or on a date, pins it above the others for a while, and takes it off again. These are the only acts
here that decide whether the public sees a page at all.

## Who, and what must be true first

- **Publisher** with `content.*.publish`: publish, unpublish, schedule, pin, unpin. Bulk versions of
  publish, unpublish, pin and unpin are in `03-governance`.
- **Writer** with `content.*.create`: preview links, making and withdrawing.
- **Anybody with a preview link**: no account.
- **Settings:** `content_preview_secret` (without it no previews), the storefront's address (for a ready
  link), `translation_review_required`, the revalidation address and secret, the opt-in alert for a
  missing default language.
- **Type:** `engagement.pinning` for pins.

## The map

```mermaid
flowchart TD
  draft["Draft"] -->|"preview link, 15 minutes"| look["Somebody looks"]
  draft -->|"publish"| gate{"Refs published? Not a template? Machine text seen by a person? No module objects?"}
  gate -->|"no"| refuse["422, 403 or 400: stays a draft"]
  gate -->|"yes"| live["Published"]
  draft -->|"set a time"| wait["Waiting"]
  wait -->|"every 60 s"| gate2{"The same questions, with nobody to answer for machine text"}
  gate2 -->|"yes"| live
  gate2 -->|"no"| alarm["Operators are mailed once per entry, time and reason"]
  alarm --> wait
  live -->|"pin"| pin["Leads its list until a date"]
  live -->|"unpublish, or its end time"| draft
```

**What else it tells.** A publish, by an editor or the schedule, states `content.entry.published`,
which now also carries the page's address: the type key, slug and locale. Unpublishing a live entry,
by an editor or the schedule, states `content.entry.unpublished` with the same address; unpublishing
a draft states nothing ([webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. Show a draft to somebody

**Where they are.** The editor of a draft.

1. "Preview" → `POST /admin/entries/{id}/preview-token` → 201 `{token, expiresInSeconds: 900, url}`.
   With a storefront address, `url` opens the storefront's preview door; without, it is null and only
   the token is given.
2. The colleague opens the link; the storefront calls
   `GET /content/{typeKey}/{slug}/preview?token=…&locale=fa` and draws the composed page as it would be:
   read with every entitlement, so members-only blocks are in it, and with `at=` (a moment) as of that
   time, so a block scheduled for later can be checked.
3. Sent it to the wrong person → "withdraw all links" → `POST /admin/entries/{id}/preview-token/revoke`
   → 200 `{generation}`: every link of this entry is dead.

**Result.** The draft was seen, by whoever had the link, for a quarter of an hour.

**If, and else.**

| What is different                                | The answer                                                                             | What the person sees              | What they can do                                                                 |
| ------------------------------------------------ | -------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------- |
| No secret set                                    | 400 `content.preview_not_configured` making; 401 `content.preview_unavailable` opening | "Previews are not set up"         | Ask whoever keeps the settings                                                   |
| Older than 15 minutes, changed, or missing       | 401 `content.preview_token_invalid`                                                    | "This link is too old"            | Ask for another                                                                  |
| The slug was changed after                       | 401 `content.preview_token_invalid`                                                    | The same, without the true reason | Ask for another                                                                  |
| Withdrawn                                        | 401 `content.preview_token_revoked`                                                    | "Withdrawn"                       | Ask                                                                              |
| Link of another entry on this address            | 401 `content.preview_token_mismatch`                                                   |                                   |                                                                                  |
| A draft not in the default language, no `locale` | 404 `content.not_found`                                                                | Not found, for a page that exists | The storefront must add `locale`; the link carries neither type, slug nor locale |
| Scheduled or members-only blocks                 | 200 with the members-only ones; a scheduled one is in when `at` is inside its period   | The page as it will be            | Send `at` to see a later moment (F-389)                                          |
| It refers to other drafts                        | 200 without those                                                                      | A missing card                    | Publish those first                                                              |
| It is in the trash                               | 201 making; 404 `content.not_found` opening                                            |                                   |                                                                                  |
| Saved again after the link was made              | 200, the new text                                                                      | The link follows the draft        |                                                                                  |

**What else changes.** Audits `PreviewTokenMinted` (never the token) and `PreviewTokensRevoked`. The
answer is never stored and tells search engines to keep away.

**Order and time.** Any number of links at once. Withdrawing is by counting up: links made after it
work. **Can it be taken back.** Withdrawn links cannot be revived; make new ones.

### J2. Put it online, and take it off

1. "Publish" → `POST /admin/entries/{id}/publish` → 200 with the entry.
2. "Take offline", confirm → `POST /admin/entries/{id}/unpublish` → 200, a draft.

**Where they are.** The editor or the list. **Result.** Online, with a first-publication date that
later saves do not move; or a draft with no such date, so that publishing again is a new publication.

**If, and else.**

| What is different                                  | The answer                                          | What the person sees                                              | What they can do                                          |
| -------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------- |
| It shows an entry that is not published            | 422 `reference.publish_unpublished_refs`, per field | "Not published yet: …" with the titles                            | Open and publish that one, or remove it                   |
| Two drafts that refer to each other                | 422 for each                                        | Neither can go first                                              | **Dead end** unless one reference is removed for a moment |
| Machine text, review required                      | 403 `entry.needs_review`                            | "Read these fields first"                                         | The review screen, or edit each marked field              |
| A template                                         | 400 `entry.template_cannot_publish`                 | Hide the button                                                   | Duplicate it, publish the copy                            |
| A module objects (a product without what it needs) | 422 with that module's own key                      | Its sentence                                                      | Complete it                                               |
| Lacks `content.*.publish`                          | 403                                                 | Hide the button; offer "ask for publication" if the panel has one | Ask                                                       |
| Out of reach, or in the trash                      | 404 `entry.not_found`                               |                                                                   |                                                           |
| Already online, second click                       | 200, one more version                               | Nothing                                                           | Harmless                                                  |
| Offline: others refer to it                        | 200; nobody asks                                    | Cards vanish from other pages                                     | Look at the incoming references first                     |
| Offline while a publish time is set                | 200; the time stays                                 | It comes back at that time                                        | Clear the schedule                                        |
| Lost network                                       | Unknown                                             |                                                                   | Read it, or press again: both are safe                    |

**What else changes.** Publish: the fact `ENTRY_PUBLISHED` for whoever listens (`08-engagement`,
`14-messaging`), a version, a change record, the page and every page that shows it refreshed, the
storefront told, the sitemap, and the opt-in mail when a routable entry goes online without its
default-language sister (once per group). Unpublish: a version, a change record, the same refresh. The
page vanishes from search and lists at once. No audit row for either: the change record and the version
say who.

**Order and time.** Required fields are checked at saving, not here: a type that gained a required field
after the save publishes incomplete entries. Two publishers at once: both 200.

**Can it be taken back.** Unpublish; those who saw it saw it, and the first-publication date is lost.

### J3. Choose when it goes online and off

1. "Schedule", pick a date and time in the person's own zone → `PATCH /admin/entries/{id}/schedule`
   `{publishAt, unpublishAt}` as exact moments → 200. A key left out stays; null clears.
2. At the time the sweep publishes, or takes off, within about a minute.

**Where they are.** The editor; the list shows a clock. **Result.** A draft that will go online by itself.

**If, and else.**

| What is different                        | The answer                                                                         | What the person sees | What they can do                                            |
| ---------------------------------------- | ---------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------- |
| Unreadable date                          | 400 `entry.schedule_invalid_datetime`                                              | Error at the date    | Correct                                                     |
| In the past                              | 400 `entry.schedule_must_be_future`                                                | The same             | Publish now                                                 |
| Off before on                            | 400 `entry.unpublish_after_publish`                                                | The same             | Correct                                                     |
| Nothing sent                             | 400 `REQUEST_VALIDATION`                                                           |                      |                                                             |
| Already published, a publish time is set | 409 `entry.schedule_already_published`                                             | "Already online"     | Unpublish first, or set only `unpublishAt` (F-390)          |
| It is a template, a publish time is set  | 422 `entry.template_cannot_publish`, field `publishAt` = `entry.schedule_template` | Error at the date    | Duplicate it, schedule the copy (F-390)                     |
| At the time it refers to a draft         | Stays a draft; one mail to the operators for this entry, time and reason           | Mail, once           | Publish the other; then it goes by itself at the next sweep |
| Machine text                             | The same, even when review is not required                                         | The same             | A person must publish by hand, or read all marked fields    |
| The person left the company              | Nothing changes                                                                    |                      |                                                             |
| Worker down at the time                  | Late: at the first sweep after                                                     |                      |                                                             |

**What else changes.** Audit `EntrySchedule` without the dates; no version, no change record at setting.
At the time: versions `SCHEDULED_PUBLISH` or `SCHEDULED_UNPUBLISH` without a person, the same refresh
and facts as J2.

**Order and time.** Due entries are taken 100 at a time, oldest first, up to 50 batches a sweep; one
that is refused is passed over for the rest of the sweep, so stuck ones no longer stop later ones (F-388).
A refused entry is tried again at every sweep, and mailed only once for the same time and reason (F-386).
An unknown error is logged and mailed once as well (F-387). Publishing by hand clears the publish time;
unpublishing clears the end. A delete stops both; a restore clears both; a rollback keeps both. Setting
only one date is compared with the stored other.

**Can it be taken back.** Send null before the time.

### J4. Keep it at the top for a while

1. "Pin", a position and perhaps an end → `POST /admin/entries/{id}/pin` `{order, until}` → 200
   `{affected, pinnedAt, pinnedOrder, pinnedUntil}`.
2. "Unpin" → `DELETE /admin/entries/{id}/pin` → 200.

**Where they are.** The list of one type. **Result.** All languages of the piece lead their lists, by
order 0 upward.

**If, and else.** Type without pinning → 400 `entry.pinning_not_enabled`. Position not whole → 400
`entry.pin_order_not_integer`. End in the past or further than five years → 400
`entry.pin_until_in_the_past`, `entry.pin_until_too_far`. Two with one position → both stand; the order
between them is the list's own. A draft → pinned, and leads only when published. Unpin what is not
pinned → 200. Second click → the pin's date moves, nothing else. A sister made later → not pinned.
A sister the person may not see → pinned as well.

**What else changes.** A change record for each sister; pages of each refreshed. No audit, no version.

**Order and time.** The end is kept by the sweep, so up to a minute late, or as late as the worker.
A visitor who sorts does not see pins; one who searches does. **Can it be taken back.** Unpin; what the
order was is lost.

## Seen as a product

1. **Fixed (F-386):** a refused scheduled publish is mailed with a delivery key of the entry, its
   publish time and the reason, so one unrepaired entry is one mail, not 1 440 a day
   (`alertScheduleFailed` in `src/services/content/content-schedule.service.ts`).
2. **Fixed (F-387):** an error that is not a known refusal is logged and mailed once, as "failed
   unexpectedly"; a template can no longer be scheduled (F-390), and one scheduled before is refused by
   the publish and mailed once (`publishDue` in `src/services/content/content-schedule.service.ts`).
3. **Fixed (F-388):** the sweep passes over the entries it has met (`findDuePublish(now, 100, met)` in
   `src/repositories/content/entry.repository.ts`), for up to 50 batches, so 100 refused entries no
   longer block the rest.
4. **Fixed (F-389):** the preview is read with every entitlement and, with `?at=`, at that moment
   (`src/services/content/content-read.service.ts`), so scheduled and members-only blocks can be checked.
5. **Fixed (F-257):** the preview's locale defaults to the instance's default language, no longer `en`
   (src/services/content/content-read.service.ts).
   **Found:** the preview link holds no type, slug or locale (the token claims only entry and slug,
   src/services/content/content-preview.service.ts:62), so a storefront cannot open a draft in a language
   other than the default from the link alone. Checked.
6. **Fixed (F-615, #96):** the publish route declares the 400 it answers for a template (`entry.template_cannot_publish`).
7. **Fixed (F-616, #96):** references that are not published, and terms that do not exist or are of another taxonomy, are refused by key.
   A reference is named by its title too.
8. **Fixed (F-390):** scheduling a publish time on a published entry is 409
   `entry.schedule_already_published`, and on a template 422 (`entry.schedule_template` on `publishAt`)
   (`setEntryScheduleForAdmin` in `src/services/content/entry-admin.service.ts`).
9. **Fixed (#341):** the scheduled unpublish took the 100 oldest due and no more, so 100 failing entries
   held the rest on the site. It passes over the ones it has tried, as publishing does (F-388), in the
   same sweep (`runDueContentSchedules` in src/services/content/content-schedule.service.ts). **Found:** a
   failure is still only logged; nobody is told that a page is up past its time.
10. **Found:** docs/api-versioning.md (section "entries, blocks, layouts, albums, user posts, prices and
    reads, round 2") names `PUT /admin/entries/{id}/schedule`; the route is `PATCH`
    (src/routes/admin/content-entries.routes.ts:736). Checked.
11. To decide: asking before taking off something others show.
12. To decide: a way to publish two pages that refer to each other together.
13. Missing: the audit of a schedule without its dates does not say what was planned.

## Operations told here

| Operation                                       | Journey | Scenario document                                                                                 |
| ----------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `POST /admin/entries/{id}/preview-token`        | J1      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_preview_token.md)        |
| `POST /admin/entries/{id}/preview-token/revoke` | J1      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_preview_token_revoke.md) |
| `GET /content/{typeKey}/{slug}/preview`         | J1      | [scenario](../../endpoints/scenarios/content/GET_content_typeKey_slug_preview.md)                 |
| `POST /admin/entries/{id}/publish`              | J2      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_publish.md)              |
| `POST /admin/entries/{id}/unpublish`            | J2      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_unpublish.md)            |
| `PATCH /admin/entries/{id}/schedule`            | J3      | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_entries_id_schedule.md)            |
| `POST /admin/entries/{id}/pin`                  | J4      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_pin.md)                  |
| `DELETE /admin/entries/{id}/pin`                | J4      | [scenario](../../endpoints/scenarios/admin-content/DELETE_admin_entries_id_pin.md)                |
