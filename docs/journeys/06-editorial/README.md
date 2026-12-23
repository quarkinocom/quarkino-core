# Writing and publishing

An entry is one piece of content: an article, a page, a product, a case type's landing page, a
site-wide header. An editor writes it, arranges it, has it translated, shows a draft to somebody,
puts it online now or on a date, and takes it back if it was wrong. A visitor reads it, reacts to it,
comments on it and downloads from it. This folder follows the entry from the empty list to the
visitor's page and back.

What an entry may hold (its type, fields, taxonomies, spec forms and layout templates) is decided in
`05-content-model`; what carries it around the site (menus, media, redirects, sitemap) is in
`07-site`. Nothing here creates a content type, and almost nothing here works before one exists.

## Who takes part

| Person              | What they bring                                                                                                                                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writer              | `content.*.list`, `view`, `create`, `edit`: finds, writes, duplicates, translates, rolls back. May be narrowed to their own entries (`:own`) or kept out of single fields.                                                                         |
| Publisher           | `content.*.publish`: publish, unpublish, schedule, pin. Nothing else here asks for it.                                                                                                                                                             |
| Keeper of the trash | `content.*.destroy`: delete, restore, see deleted rows, remove a block.                                                                                                                                                                            |
| Page builder        | Rows, columns, templates and prices ask for the entry's own `content.*` grants (`view`, `edit`, `destroy`), as blocks do; they asked for `content_types.*` until F-380 and F-399 were fixed.                                                       |
| Visitor             | Anonymous or signed in. Signing in adds reactions, the memory of their own reaction, entitlements, and a pre-filled comment form.                                                                                                                  |
| The system          | A sweep every 60 seconds (scheduled publish and unpublish, lapsed pins, the stale-translation digest), a translation worker, a visit worker with a 15-minute fold, a daily "related" run, the page cache, the revalidation call to the storefront. |

Every admin call needs an admin session and the acting organisation. An entry of another
organisation, or one restricted to roles the caller does not hold, is 404 `entry.not_found`, the same
answer as an id that never existed [src/repositories/content/entry.repository.ts]. Where the
second-factor policy is `required`, any write may answer 403 `STEP_UP_REQUIRED`; the panel asks for
the factor and sends the same body again. The access cookie expiring is 401 `auth.access_expired`;
the panel refreshes and repeats. None of these writes takes an idempotency key, so after a lost
network the rule is: read first, then decide. See [the panel's foundation](../../admin-panel/foundation.md).

## The map

```mermaid
flowchart TD
  model["Content model decided elsewhere"] --> find["Find and write"]
  find --> compose["Blocks"]
  compose --> rows["Rows, columns, templates"]
  find --> specs["Spec sheet"]
  find --> prices["Prices"]
  find --> tree["Page tree"]
  find --> tr["Translations"]
  tr -->|"a person reviews machine text"| pub
  find --> prev["Preview link"]
  prev --> pub["Publish or schedule"]
  rows --> pub
  pub --> site["The visitor's page"]
  site --> react["React, read to the end, related"]
  site --> talk["Comments and reviews"]
  site --> dl["Album downloads"]
  pub --> ver["Versions"]
  ver -->|"roll back: becomes a draft"| find
  find --> trash["Trash"]
  trash -->|"restore: becomes a draft"| find
```

## The states of an entry

```mermaid
stateDiagram-v2
  [*] --> Draft: "create, duplicate, translate, import"
  Draft --> Published: "publish now"
  Draft --> Waiting: "schedule a publish time"
  Waiting --> Published: "sweep, when nothing refuses"
  Waiting --> Waiting: "sweep refused, tries again every minute, operators mailed once"
  Published --> Draft: "unpublish, scheduled unpublish, rollback"
  Draft --> Trash: "delete"
  Published --> Trash: "delete"
  Trash --> Draft: "restore"
  Archived --> Published: "publish"
```

`Waiting` is not a stored status: it is a draft with `scheduledPublishAt`. `Trash` is not one either:
it is `deletedAt`, and the row underneath keeps the status it had. `ARCHIVED` is a stored status that
no operation of this folder sets; only an import may write it (`15-data-support`)
[src/services/import/definitions/entries.import.ts:83]. It reads like a draft to the public.

A **template** (`isTemplate`) is a draft kept as a starting point; it cannot be published.
A **sister** is the same content in another locale; sisters share a translation group, and share the
values of fields declared shared.

Four things belong to an entry but are not in its version history: blocks and rows, directly set
terms, the spec sheet, and prices. Each of them goes live the moment it is saved on a published entry,
with no draft of its own. This one sentence explains most surprises in this folder.

## Neighbouring folders

- `05-content-model`: types, fields, taxonomies, spec forms, layout templates.
- `07-site`: media, menus, redirects, short links, sitemap.
- `03-governance`: bulk actions on entries, field-level history, remarks, labels, saved views, audit.
- `04-instance`: the locales that are enabled, the glossary, translation memory and review queue,
  settings, feature switches.
- `08-engagement`: collections, saved searches, moderation of comments, the writer's own posts,
  reacting to and reporting a single comment.
- `09-catalogue`: currencies, price lists, units, stock. `13-money`: memberships and entitlements.
- `15-data-support`: imports, exports, and the cases opened from a case type's form.

They are found through [the list of folders](../README.md) and [the manifest](../manifest.json).

## Files

- [Finding and writing entries](finding-and-writing-entries.md)
- [Publishing, scheduling, pinning and previewing](publishing-and-scheduling.md)
- [Versions, trash and restore](versions-trash-and-restore.md)
- [The page tree](page-tree.md)
- [Blocks](blocks.md)
- [Rows, columns and layout templates](rows-and-layout.md)
- [Spec sheets and comparison](specs-and-comparison.md)
- [Prices of an entry](entry-prices.md)
- [Translations](translations.md)
- [Reading the site](reading-the-site.md)
- [Reactions, reading depth and related entries](reactions-and-reading.md)
- [Comments and reviews](comments-and-reviews.md)
- [Album downloads](album-downloads.md)
