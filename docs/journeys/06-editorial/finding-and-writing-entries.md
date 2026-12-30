# Finding and writing entries

The first hour of an editor's day: find the piece, open it, change it, save it; or begin a new one,
from nothing, from a template, or from a copy. Everything else in this folder starts from an entry
opened here.

## Who, and what must be true first

- **Writer:** `content.*.list` to find, `content.*.view` to open, `content.*.create` to begin or copy,
  `content.*.edit` to save and to set terms. A grant narrowed to `:own` sees only what they wrote.
- **A content type** (`05-content-model`): its fields make the form.
- **Field permissions:** a field the writer may not read is not in the answer; one they may not write
  is refused.
- **Settings:** `slug_transliteration` (keep, latin or strip). **Locales** enabled in `04-instance`.

## The map

```mermaid
flowchart TD
  list["List with filters"] -->|"open"| edit["Editor"]
  list -->|"new"| form["Empty form of a type"]
  list -->|"copy, or from a template"| dup["Duplicate: 1 to 20 drafts"]
  form -->|"422: complete it"| form
  form -->|"201"| edit
  dup --> edit
  edit -->|"save"| ok{"Valid?"}
  ok -->|"422"| edit
  ok -->|"409: address or code taken"| edit
  ok -->|"409: changed since read"| edit
  ok -->|"200"| saved["Saved, versioned; online at once if published"]
  edit --> terms["Set terms directly"]
  terms -->|"next save of the fields"| kept["Kept, unless a TAXONOMY field names their taxonomy"]
  edit --> eff["See what is inherited"]
```

**What else it tells.** Saving an entry that is published, or was until that save, states
`content.entry.updated` with its page's address and, when the save changed the slug, the slug it
had (`previousSlug`); a draft's saves state nothing
([webhooks](../../webhooks.md#the-events-a-storefront-rebuilds-on)).

## Journeys

### J1. Find the piece I was working on

**Where they are.** Panel, "Content", with the types at the side.

1. Open a type → `GET /admin/entries/filters?type=article` → the filters of this list and the list's own
   parameters, each with its value's shape; the screen builds the filter bar from it. Surface defaults
   to `admin_entries`.
2. → `GET /admin/entries/?contentTypeId=…&status=DRAFT&page=1` → rows with title, status, locale, author, the entry each hangs
   from (`parentId`), its address on the site (`path`; a draft's is the one it will have; null for a type with no pages and for a template),
   dates, the pin (`pinnedAt`, `pinnedOrder`, `pinnedUntil`), who copied it from what, marks of machine text. Templates stand among the others unless
   `isTemplate=false` is asked for. `schedule=publish` keeps those with a date to go live, `schedule=unpublish`
   those with a date to be taken down.
3. Type in the search box → `q`. Sort by a column → `sort`. Dates with the chosen calendar.

**Result.** The row, and a click to open it.

**If, and else.**

| What is different                             | The answer                                                                   | What the person sees                                                              | What they can do                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------- |
| Nothing yet                                   | 200, empty                                                                   | "Write the first", with the button if they may                                    | J2                                                  |
| Narrowed to their own, all by others          | 200, empty                                                                   | Must not say "nothing exists"                                                     | Say "nothing of yours"                              |
| Asking for another person's without the grant | 403                                                                          | Hide the author filter                                                            |                                                     |
| `q` with `sort`                               | 400 `content.sort_with_search`                                               | Switch off column sorting while searching                                         |                                                     |
| `q` with the template filter                  | 200, templates filtered                                                      | The search among templates, or without them                                       | (F-382)                                             |
| `q` for a word of another language            | 200, every language searched, each by its own rules; with `locale`, that one | The entry, in whatever language it is written; translations are rows of their own | Set the language filter to narrow                   |
| `q` names a word only in a restricted field   | 200, not found                                                               | The entry is missing, whatever the operator holds                                 | Filter, or open the entry: the field is not indexed |
| Trash without `content.*.destroy`             | 403 `entry.deleted_filter_forbidden`                                         | Hide the trash                                                                    |                                                     |
| Pinned                                        | Lead, with a type chosen, no sort, no search                                 | Rows out of date order                                                            | Say "pinned"                                        |
| Unknown surface                               | 400 `content.surface_unknown`                                                |                                                                                   |                                                     |
| Session expired                               | 401 `auth.access_expired`                                                    | Nothing: refreshed and asked again                                                |                                                     |

**What else changes.** Nothing. **Order and time.** Offset pages: a new entry shifts them. The default
order is the manual one, then age, so the newest is last. `q` searches the same index as the public
list, which holds only the fields the public may read: a field whose assignment names a
`readPermission`, and a computed field that reads one, is matched for no operator, whatever they hold
(F-654). Setting or lifting a field's read permission or computation rebuilds the type's index in the
same transaction, so the box follows the change at once. **Can it be taken back.** Not a write.

### J2. Write something new

1. "New", choose the type, fill title, address, fields → save → `POST /admin/entries/` with
   `contentTypeId`, `title`, `slug`, `data`, and where wanted `locale`, `seo`, `sortOrder`,
   `translationOf`, `isTemplate`, `visibleToRoleIds` → 201 with the entry.
2. The screen moves to its editor.

**Where they are.** An empty form. **Result.** A draft by this author in the acting organisation, with a
frozen public key made from its title.

**If, and else.** In this order:

| What is different                       | The answer                                                                                                             | What the person sees                             | What they can do                                                                              |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Missing title, slug, type or data       | 400 `REQUEST_VALIDATION`                                                                                               | Error at the field                               | Fill in                                                                                       |
| Type removed                            | 404 `content.type_not_found`                                                                                           | Leave                                            |                                                                                               |
| Half-filled: a required field is empty  | 422 `validation.failed`, by field                                                                                      | Nothing was saved                                | Finish it. **A draft cannot be saved half-done**                                              |
| Unknown, computed, or forbidden field   | 422 `field.unknown_key`, `field.computed_not_writable`, or refused                                                     | Reload: the type changed                         |                                                                                               |
| Terms that do not apply                 | 422 `term.invalid_terms`                                                                                               | Error at the field                               | Choose others                                                                                 |
| Tax class gone, price wrong             | 422 `tax.class_not_found`, the price keys                                                                              | Error at the field                               | Correct                                                                                       |
| Address without letters, or reserved    | 422 `entry.slug_needs_alnum`, `entry.slug_reserved`                                                                    | Error at the address                             | Another. `filters` and `by-url` are reserved                                                  |
| Persian address                         | 201; letters kept, unless the setting turns them to Latin or removes them; ZWNJ becomes a dash                         | The address under the title changes after saving | Show the answer's, not the typed                                                              |
| Source of the translation               | 404 `entry.translation_source_not_found`, 422 `entry.translation_type_mismatch`, 409 `entry.translation_locale_exists` |                                                  | [Translations](translations.md)                                                               |
| SEO not valid                           | 422 `entry.seo_fields_invalid`                                                                                         | Error in the SEO tab                             |                                                                                               |
| A unique code another product holds     | 409 `entry.shared_field_value_taken`                                                                                   | Error at the code                                | Another. A code held only by a group whose entries are all in the trash is free again (F-403) |
| Address taken in this type and language | 409 `entry.slug_exists`                                                                                                | Error at the address                             | Another                                                                                       |
| No `locale` sent                        | 201 in the instance's default language                                                                                 | A draft in the default language                  | The screen should send it all the same                                                        |
| A `locale` the instance has not enabled | 422 `locale.not_enabled` on `locale`                                                                                   | Error at the language                            | Choose an enabled one (F-383)                                                                 |
| Lost network, second click              | The second is 409 `entry.slug_exists`                                                                                  | "Taken", by their own                            | Find it in the list and open it                                                               |

**What else changes.** Version `SAVE`, change record, short link made behind (`07-site`), sitemap asked
to rebuild, shared values written to sisters, references and files put on record.

**Order and time.** The steps after the row itself are not in one transaction with it: a failure after
may leave an entry without its references (a save repairs that). **Can it be taken back.** Delete.

### J3. Open it and change it

1. Open → `GET /admin/entries/{id}` → everything: fields, blocks, terms, SEO, sisters' marks.
2. Where the type inherits from a parent entry, "what comes from above" → `GET
/admin/entries/{id}/effective` → `own`, `inherited`, `effective`; the form shows inherited values
   greyed, with "override".
3. Change, save → `PATCH /admin/entries/{id}` with what changed; `data`, when sent, is the whole of it
   → 200.

**Where they are.** The editor. **Result.** Saved, and online at once if it is published.

**If, and else.** The 422 and 409 of J2, and:

| What is different                                | The answer                                                                       | What the person sees                                           | What they can do                                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Somebody else saved meanwhile, `version` sent    | 409 `common.changed_since_read`                                                  | "Changed since you opened it"; their text is still in the form | Read again and merge (F-384)                                                              |
| Somebody else saved meanwhile, no `version` sent | 200: the later save wins whole                                                   | The other's work is gone, unless the history is looked at      | The screen must send the `version` it read                                                |
| Out of reach, deleted                            | 404 `entry.not_found`                                                            | Their text is still in the form                                | Copy it                                                                                   |
| Published, made a template                       | 400 `entry.template_needs_unpublish`                                             |                                                                | Unpublish                                                                                 |
| A parent that inherits from it                   | 400 `content.inherit_cycle`                                                      | Error at the parent                                            | Another                                                                                   |
| Changed the address of a published page          | 200; the old address is redirected                                               | "The old address leads here"                                   | An operator's own redirect for it wins                                                    |
| Restricted it to roles they do not hold          | 422 `entry.restriction_excludes_you` on `visibleToRoleIds`, nothing saved (#349) | On the roles: "include a role you hold"                        | Add one of theirs. Whoever holds `instance:manage` sees every entry and may name any role |
| Fields they may not see                          | Kept as they are                                                                 | Nothing                                                        |                                                                                           |
| An override emptied                              | An empty text overrides; null inherits                                           | "Use the parent's" must send null                              |                                                                                           |
| Language or type                                 | Cannot be changed                                                                |                                                                | Copy                                                                                      |
| Step-up, expired session                         | 403 `STEP_UP_REQUIRED`, 401                                                      | The factor; the text must stay                                 |                                                                                           |
| Lost network                                     | Unknown; saving again is safe if nobody else saved                               |                                                                | Read first                                                                                |

**What else changes.** Version `SAVE`, change record, shared values in all sisters, machine marks removed
on the fields that changed (and the `seo` mark when the search strings change) (and, for a declared human edit, the translation memory fed), references,
files and terms recomputed, pages of this entry and of whatever shows it refreshed, the storefront told,
the redirect written with the save. Sisters become stale.

**Order and time.** A schedule may publish between opening and saving; the save is then live. Autosaving
this call would fill the 50 versions in minutes. **Can it be taken back.** By the versions, as a draft.

### J4. Sort it under terms

1. What it is under now → `GET /admin/entries/{id}/terms` → its terms by name, each with its vocabulary.
2. For a type without a taxonomy field: tick terms → `PUT /admin/entries/{id}/terms` `{termIds}` → 200
   with what is set. The set replaces the old.

**Where they are.** The editor's side panel. **Result.** The entry is under them, at once.

**If, and else.** Unknown term → 400 `term.unknown`; a taxonomy that does not apply to the type → 400
`term.taxonomy_not_applicable`; entry out of reach → 404. An empty set clears. A term of a taxonomy that
a TAXONOMY field of the type names → accepted, and replaced by that field's value at the next save.

A vocabulary whose field the operator may not read → its terms are left out and `hasWithheld` is true: a
save of the list shown removes them.

**What else changes.** Facets and taxonomy pages refreshed. A change of the assignment clears the entry's
`terms` machine mark. The entry's own page is not refreshed; no version, no audit, no change record.

**Order and time.** A later save of the entry's fields, a rollback or a restore keeps these terms; only
terms of a taxonomy a TAXONOMY field names follow that field (F-180). **Can it be taken back.** Set the old ones.

### J5. Start from a copy or a template

1. "Duplicate" → choose how many and what comes along → `POST /admin/entries/{id}/duplicate` `{title?,
slug?, count, scope}` → 201 `{entries, children, scope}`. The screen opens the one copy, or the list.

**Where they are.** The list or the editor; for a template "use". **Result.** 1 to 20 drafts by this
person, titled "… (copy)", their own group, with a note of where they came from.

**If, and else.** More than 20 → 400. Out of reach → 404. Children more than five levels deep → 400
`entry.duplicate_too_deep`. The name race → 409 `entry.duplicate_name_taken_concurrently`; press again.
`slug` with a count above one → ignored. Codes that must be unique → left out; a required one makes the
first save ask for it. A copy takes longer than 30 seconds → nothing is made. Second click → more copies.

**What else changes.** Audit `EntryDuplicated`; versions; no pages. The scope may leave out fields,
blocks, terms, specs, attachments, references, prices, children. Not copied: the tree's parent, pin,
schedule, versions, opinions, stock.

**Order and time.** All in one transaction, shared values after it. **Can it be taken back.** Delete them,
one by one or in bulk.

## Seen as a product

1. **Fixed (F-257, and again since 1.0.0-rc.7):** the panel's list searches `q` in every language the
   instance knows, each with its own text configuration, best match first. It first assumed `en`, then the
   instance's default language, so a Persian entry on an English site was still not found by the box.
   With `locale` it searches that language alone. [src/services/content/entry-admin.service.ts;
   `entrySearchSql` in src/repositories/content/search-sql.ts]
2. **Fixed (F-382):** the raw search branch maps `isTemplate` to the `is_template` column
   (`SEARCHABLE_COLUMNS` in `src/repositories/content/entry.repository.ts`), so `q` with `isTemplate`
   filters templates instead of answering 500.
3. **Fixed (F-180):** `syncEntryTerms` (and the importer's reconcile) now touch only the terms of the
   taxonomies a TAXONOMY field of the type names. A term set through `PUT …/terms` survives every data
   save, rollback and restore. A detached field's terms also stay, since nothing can tell them from
   hand-set ones; `PUT …/terms` removes them.
4. **Fixed (F-047):** `getEntryEffectiveForAdmin` in src/services/content/entry-admin.service.ts walks parents as the caller (`findEntryInOrganization`) and redacts fields the caller may not read from own, inherited and effective data.
5. **Fixed (F-383):** a new entry's `locale` defaults to the instance's default language (F-257) and is
   checked with `assertEnabledLocale`: a language not enabled is 422 `locale.not_enabled`, as adding a
   translation is (`createEntryForAdmin` in `src/services/content/entry-admin.service.ts`).
6. **Fixed (F-049):** `planSubtree` in src/services/content/entry-duplicate.service.ts skips, with everything under it, any child the caller cannot open (`findEntryInOrganization`), so such children are not copied.
7. **Fixed (F-384):** `PATCH` takes the `version` the read returned and answers 409
   `common.changed_since_read` when the entry moved since (`src/services/content/entry-admin.service.ts`,
   `versionRead`). Without `version` the last save still wins: the screen must send it.
8. A half-done draft cannot be kept. Writers will type "x" in required fields. To decide: lenient
   drafts, strict publishing.
9. **Fixed:** the list has a language filter, `locale` (`ADMIN_ENTRY_FILTER_PROPERTIES`, src/models/content/content-entry.schemas.ts).
10. To decide: templates beside entries by default.

## Operations told here

| Operation                            | Journey | Scenario document                                                                      |
| ------------------------------------ | ------- | -------------------------------------------------------------------------------------- |
| `GET /admin/entries/filters`         | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_filters.md)       |
| `GET /admin/entries/`                | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries.md)               |
| `POST /admin/entries/`               | J2      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries.md)              |
| `GET /admin/entries/{id}`            | J3      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id.md)            |
| `GET /admin/entries/{id}/effective`  | J3      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_effective.md)  |
| `PATCH /admin/entries/{id}`          | J3      | [scenario](../../endpoints/scenarios/admin-content/PATCH_admin_entries_id.md)          |
| `GET /admin/entries/{id}/terms`      | J4      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_terms.md)      |
| `PUT /admin/entries/{id}/terms`      | J4      | [scenario](../../endpoints/scenarios/admin-content/PUT_admin_entries_id_terms.md)      |
| `POST /admin/entries/{id}/duplicate` | J5      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_duplicate.md) |
