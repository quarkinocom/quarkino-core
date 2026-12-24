# Versions, trash and restore

Every save of an entry leaves a version; any of them can be brought back. A deleted entry waits in the
trash and can be restored. Both are safety nets with holes a person should know: a version holds the
entry's own fields and not its blocks, and what is brought back is always a draft.

## Who, and what must be true first

- **Writer** with `content.*.view` to read versions and references, `content.*.edit` to roll back.
- **Keeper of the trash** with `content.*.destroy` to delete, see and restore.
- **Setting** `content_version_keep` (50): older versions are thrown away as new ones are made.

## The map

```mermaid
flowchart TD
  live["Draft or published"] -->|"every save, publish, unpublish, rollback, restore"| v["Version"]
  v -->|"roll back"| check{"Still valid for the type?"}
  check -->|"no: 422"| stop["Dead end for this version"]
  check -->|"yes"| draft["Draft with the old fields, offline"]
  live -->|"delete"| ref{"Does anything refer to it?"}
  ref -->|"yes: 409"| who["See who refers"]
  who --> fix["Change those, try again"]
  ref -->|"no"| trash["Trash; children move up"]
  trash -->|"restore"| back["Draft, perhaps renamed, moved or apart from its sisters"]
```

**What else it tells.** Moving a published entry to the trash states `content.entry.deleted` with its
page's address (type key, slug, locale); trashing a draft states nothing, and neither does a restore,
which brings the entry back as a draft
([webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. Look at what it was, and bring it back

**Where they are.** The editor, tab "History".

1. Open → `GET /admin/entries/{id}/versions` → newest first: event, title, slug, status, who, when.
   Events: `SAVE`, `PUBLISH`, `UNPUBLISH`, `ROLLBACK`, `RESTORE`, `SCHEDULED_PUBLISH`,
   `SCHEDULED_UNPUBLISH`; a scheduled one has no person.
2. Pick one → `GET /admin/entries/{id}/versions/{versionId}` → also locale, order, `data`, `seo`; fields
   the caller may not read are left out of `data`, as in the entry read (F-048). The screen compares it
   with the present, field by field.
3. "Bring this back", with the warning "the page goes offline until published" →
   `POST /admin/entries/{id}/versions/{versionId}/rollback` → 200 with the entry.

**Result.** Title, slug, locale, data, SEO and order as they were; status `DRAFT`, no publication date.
Blocks, rows, directly set terms, specs, prices: as they are now.

**If, and else.**

| What is different                                                         | The answer                           | What the person sees          | What they can do                                                    |
| ------------------------------------------------------------------------- | ------------------------------------ | ----------------------------- | ------------------------------------------------------------------- |
| No versions (imported, very old)                                          | 200, empty                           | "No history"                  |                                                                     |
| Version thrown away, or of another entry                                  | 404 `entry.version_not_found`        | Reload                        |                                                                     |
| The type has changed: a field removed or now required                     | 422, by field                        | "This version no longer fits" | **Dead end** for the button; copy the values by hand                |
| A term of it was removed                                                  | 422 `term.invalid_terms`             | The same                      | The same                                                            |
| Its slug is used by another now                                           | 409 `entry.slug_exists`              |                               | **Dead end** until the other moves                                  |
| A unique code of it is held by another product now                        | 409 `entry.shared_field_value_taken` | Error at the code             | Change the other product's code, or copy the values by hand (F-183) |
| A file of the root organisation only, on an entry of another organisation | 422                                  | "File not found"              | Pick a file of the entry's own organisation (F-051)                 |
| It was published                                                          | 200                                  | The page is offline           | Publish                                                             |
| It has a pending publish or end time                                      | 200; both times are cleared          | It stays a draft              | Schedule it again if wanted (F-184)                                 |
| Second click                                                              | 200, one more `ROLLBACK` version     |                               | Harmless                                                            |

**What else changes.** Audit `EntryRollback`; a version; references, files and terms recomputed; the
page taken off the cache and the storefront told. The snapshot's shared unique codes are claimed for the
group and the shared values mirrored onto every sister, as a save does. If the slug changed on a
published entry, a redirect is written to a page that is now a draft. Marks of machine text stay as they
were.

**Order and time.** Somebody saving at the same moment: an edit that sends the `version` it read is refused with 409 `common.changed_since_read` when the other saved first (#95); without it the last write wins. Both are in the history.
**Can it be taken back.** Yes: the state before has a version of its own if it was saved; then publish.

### J2. Delete something nobody needs

1. Bin, confirm → `DELETE /admin/entries/{id}` → 204; or 200 `{reparented: n}` when pages below moved up.
2. Refused with 409 `reference.has_incoming` and a number → "who?" → `GET
/admin/entries/{id}/references/incoming` → title, slug, status and field of each. The screen links
   to them; change those, try again.

**Where they are.** The list or the editor. **Result.** Gone from every list and from the site.

**If, and else.**

| What is different                               | The answer                         | What the person sees                                                                     | What they can do                       |
| ----------------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------- |
| Referred to                                     | 409 `reference.has_incoming`       | The list of those                                                                        | Change them. There is no forced delete |
| Referred to only from something they cannot see | 409, with titles they may not open | A name and nothing to do                                                                 | **Dead end**: ask somebody who may     |
| Already deleted, second click                   | 404 `entry.not_found`              | Treat as done                                                                            |                                        |
| It has pages below                              | 200 with the number                | "3 pages moved up". Their composed addresses changed, and redirects are written for them | Nothing (F-385)                        |
| A published product in carts or orders          | 204                                | Nothing                                                                                  | Carts are told in `12-buying`          |
| Scheduled                                       | 204                                | It does not publish while in the trash                                                   |                                        |

**What else changes.** The page is taken out of the cache and the storefront told, before the delete and
once more after it (F-185); the pages that were below it are refreshed. Collections that held it show a
sister instead where there is one; its own references and file links are dropped. A change record; no
audit row from this call. When no live sister is left in its group, the group's claims on unique codes
are released, so a new product may use the code (F-403). A preview link can still be made for it and
answers 404 when opened.

**Order and time.** A reference made between the check and the deletion is not seen.
**Can it be taken back.** J3. For good: the API has no such call, by intent.

### J3. Take it back out of the trash

1. List with the trash filter (`deleted=only`, [finding](finding-and-writing-entries.md)) → "Restore" →
   `POST /admin/entries/{id}/restore` → 200 with the entry and what had to change: `renamed`,
   `reparented`, `translationDetached`.

**Where they are.** The trash. **Result.** A draft with no schedule.

**If, and else.** Not deleted → 409 `entry.not_deleted`. Its address was taken meanwhile → `-2`, `-3`; the
screen says so. Its parent is gone → under the nearest living one. A sister took its language → it stands
alone, and the person links by hand. A unique code it wore is held by another product now → 409
`entry.shared_field_value_taken`, and nothing is restored (F-403). Two restores race for one name, three times → 409
`entry.slug_exists`; press again. Out of reach → 404.

**What else changes.** Audit `EntryRestore`; version `RESTORE`; its shared unique codes claimed again for
the group it comes back in; references, files and terms rebuilt; no
redirect from the new address to the old. Collections keep the sister; pages that were lifted stay
lifted; a preview link dies if the slug changed.

**Order and time.** Any time; nothing empties the trash by itself. **Can it be taken back.** Delete again.

## Seen as a product

1. **Fixed (F-048):** `getEntryVersionForAdmin` redacts from `data` the fields the caller may not read
   (`withheldFieldsForViewer`, `redactEntryData`), as the entry read does
   (src/services/content/entry-version.service.ts).
2. **Fixed (F-051):** a rollback validates the snapshot's files against the entry's own organisation
   (`validateData(type, snapshotData, existing.organizationId)` in
   src/services/content/entry-admin.service.ts).
3. **Fixed (F-183):** a rollback claims its shared, unique codes for the translation group before the
   write (409 `entry.shared_field_value_taken` when another product holds one now), releases the stale
   claims and mirrors the values onto every sister, as a save does.
4. **Fixed (F-184):** a rollback clears `scheduledPublishAt` and `scheduledUnpublishAt`; a page brought
   back to be looked at no longer goes online by itself.
5. **Fixed (F-403):** a delete releases the group's claims on unique values when no live sister is left
   (`releaseGroupClaims` in src/services/content/entry-admin.service.ts), and a restore claims them again
   in its transaction, 409 `entry.shared_field_value_taken` when another product holds one now
   (src/services/content/entry-restore.service.ts).
6. **Fixed (F-185):** `deleteEntryForAdmin` refreshes the pages before it deletes, for the edges it is
   about to remove, and once more right after the row is soft-deleted, so a page stored by a read in
   between does not outlive the delete.
7. **Found (F-618):** the comment above `DeleteEntryResult` (src/services/content/entry-admin.service.ts:888)
   says a second delete is idempotent; it is 404. `checkDeleteEntry` finds the trashed row
   (`includeDeleted: true`), but `reparentChildrenToGrandparent` then loads the node with
   `deletedAt: null` and throws 404 `entry.not_found` (`loadNode`,
   src/services/content/entry-hierarchy.service.ts:72-84). Checked by reading.
8. Missing: blocks and rows in versions. The name "version" promises the page.
9. Missing: rolling back without going offline. An editor who restores yesterday's text on the home page
   takes the home page down.

## Operations told here

| Operation                                                | Journey | Scenario document                                                                                        |
| -------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `GET /admin/entries/{id}/versions`                       | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_versions.md)                     |
| `GET /admin/entries/{id}/versions/{versionId}`           | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_versions_versionId.md)           |
| `POST /admin/entries/{id}/versions/{versionId}/rollback` | J1      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_versions_versionId_rollback.md) |
| `DELETE /admin/entries/{id}`                             | J2      | [scenario](../../endpoints/scenarios/admin-content/DELETE_admin_entries_id.md)                           |
| `GET /admin/entries/{id}/references/incoming`            | J2      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_references_incoming.md)          |
| `POST /admin/entries/{id}/restore`                       | J3      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_restore.md)                     |
