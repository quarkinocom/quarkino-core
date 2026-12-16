# Translations

Each language of a piece is an entry of its own, a sister, tied to the others by a translation group.
An editor makes a sister empty or as a copy, ties together two entries written apart, unties them, and
may ask for a machine translation, which a person then reads before it goes online.

## Who, and what must be true first

- **Writer** with `content.*.view` to see the group and the coverage; `content.*.create` to make a
  sister or ask for machine translation; `content.*.edit` to link and unlink.
- **Locales** enabled in `04-instance`. A locale that is not → 422 `locale.not_enabled`.
- **Machine translation:** the feature `content_automation` (off by default), a provider set up, and
  the worker running. The glossary and the translation memory are in `04-instance`, with the review
  screen.
- **Setting** `translation_review_required`: machine text cannot be published until reviewed.
- **Shared fields**: one value for all sisters (a code, a weight). Writing one in any sister writes
  it in all.

## The map

```mermaid
stateDiagram-v2
  [*] --> Missing
  Missing --> Draft: "make a sister, as a copy or blank"
  Missing --> Machine: "machine translation"
  Draft --> Covered: "publish"
  Machine --> Draft: "a person edits or reviews every marked field"
  Machine --> Covered: "a named person publishes, when review is not required"
  Covered --> Stale: "the source changes"
  Stale --> Covered: "a person updates it"
  Stale --> Machine: "translate again, with force"
```

```mermaid
stateDiagram-v2
  [*] --> QUEUED
  QUEUED --> RUNNING: "a worker claims it"
  RUNNING --> COMPLETED: "every language written"
  RUNNING --> PARTIAL: "some"
  RUNNING --> FAILED: "none"
  RUNNING --> RUNNING: "an unexpected error leaves it here for ever"
```

## Journeys

### J1. See what languages exist and what is missing

**Where they are.** The editor, language switcher and tab "Translations".

1. Open → `GET /admin/entries/{id}/translations` → `{groupId, entries, missingLocales}`.
2. Look closer → `GET /admin/entries/{id}/translation-coverage` → per other enabled locale: covered,
   stale or missing, whether a person wrote it, how many fields wait for review, which fields are
   stale.

**Result.** A row per language: "Persian, published, 2 fields out of date", "French, missing".

**If, and else.** Only one language enabled → no rows: hide the tab. A sister in a locale since
disabled → listed in the first call, absent from the second. A sister the writer may not open (restricted
to other roles, or written in another organisation after a link) → it is listed with title and status,
and opening it is 404. Out of reach → 404 `entry.not_found`.

**What else changes.** Nothing. **Order and time.** Stale is compared by what the source said when the
translation was made, field by field, so a change made and undone is not stale (_unverified_ by a run).
**Can it be taken back.** Not a write.

### J2. Begin a translation by hand

1. "Add Persian", choose copy or blank, perhaps a slug → `POST /admin/entries/{id}/translations`
   `{locale, slug?, mode}` → 201 with the sister, a draft. The screen opens it.

**Where they are.** As J1. **Result.** A draft in the group. A copy has the source's title, text,
blocks, rows, terms, specs and prices; a blank has the title and the shared fields only.

**If, and else.**

| What is different                         | The answer                                                                               | What the person sees                                     | What they can do |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------- |
| Locale not enabled                        | 422 `locale.not_enabled`                                                                 | Not offered                                              |                  |
| Already there                             | 409 `entry.translation_locale_exists`                                                    | Open that one                                            | Open             |
| Slug taken in that language               | 409: `entry.slug_exists` for blank, `entry.duplicate_name_taken_concurrently` for a copy | The second sentence speaks of a race that did not happen | Give a slug      |
| Slug without letters, or reserved         | 422                                                                                      | Error at the slug                                        | Correct          |
| Two editors, same moment, same slug       | One 201, one 409                                                                         | Open the other's                                         |                  |
| Two editors, same moment, different slugs | Two 201: two Persian entries in one group                                                | Two rows for one language                                | Unlink one       |
| A required field in a blank sister        | Created anyway; the first save asks for it                                               | Surprise at saving                                       | Fill in          |

**What else changes.** Audit `ContentTranslationCreated`; version `SAVE`; pages of the new entry
refreshed. The source's public page now lists nothing new until the sister is published. A blank sister's
references (shared reference fields) are not put on record until its first save.

**Order and time.** The sister's slug is made of the source's slug, so a Persian page has an English
address unless one is typed. Pins, parent in the tree and schedule are not copied.

**Can it be taken back.** Delete the sister.

### J3. Tie two entries together, or untie one

1. "Link to an existing entry", search, choose → `POST /admin/entries/{id}/translations/link`
   `{targetEntryId}` → 200 with the merged group.
2. "Unlink", confirm → `DELETE /admin/entries/{id}/translations/link` → 200; the entry is alone.

**Where they are.** As J1. **Result.** All of the target's group joins this group; or this entry gets a
group of its own.

**If, and else.** Other type → 422 `entry.translation_type_mismatch`. Both groups have a language in
common → 409 `entry.translation_locale_exists` with which. Already together → 200, nothing. Either gone
or out of reach → 404. Unlinking one that is alone → 200, nothing to see. Second click → harmless.

**What else changes.** Audits `ContentTranslationLinked` and `…Unlinked`. Pages of all sisters refreshed,
so the language switcher on the site changes. Shared values are **not** made equal by linking, and the
claims on unique values stay with the old group.

**Order and time.** Linking compares and writes without a lock; two links at once may bring two entries
of one language together (_unverified_ by a run). Variants, stock and reviews that hang from the group
(`09-catalogue`) follow the group they were made for.

**Can it be taken back.** Link again; of a merge of two large groups, one by one only.

### J4. Have it translated by machine

1. "Translate", choose languages → `POST /admin/entries/{id}/translate` `{targetLocales?, only?, force?,
staleOnly?}` → 202 with the job's id. Without languages, all enabled ones.
2. The screen asks every few seconds → `GET /admin/entries/{id}/translate/{jobId}` → status, per
   language and field whether it went well and why not, how much was used.
3. Done → the sisters are drafts with fields marked as machine. Title and address are the source's.
   Open one, read, correct; each corrected field loses its mark.

**Where they are.** As J1. **Result.** A sister per language, written whole or not at all.

**If, and else.**

| What is different                                  | The answer                                                                 | What the person sees                                    | What they can do                                              |
| -------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------- |
| All languages exist                                | 400 `translation_job.no_targets`                                           | "Nothing to translate"                                  | `force`, after a warning                                      |
| `staleOnly`, nothing translated yet                | 400 `translation_job.nothing_translated_yet`                               |                                                         | Translate first                                               |
| `staleOnly`, nothing stale                         | 400 `translation_job.nothing_stale`                                        | "Everything is up to date"                              |                                                               |
| `staleOnly` without `force`                        | 202, then FAILED, every language `sister_exists`                           | A job that could never work                             | Send `force` too                                              |
| Locale not enabled                                 | 422 `locale.not_enabled`                                                   |                                                         |                                                               |
| Feature off, no provider                           | 202, then FAILED with the class of error per field                         | A failed job a moment later                             | Switch on; hide the button while off                          |
| Provider slow or limiting                          | Tried 3 times, then the language fails                                     | PARTIAL                                                 | Ask again for that language                                   |
| A glossary term not kept                           | That language fails, `glossary_violation`                                  | Which field                                             | Translate by hand                                             |
| The sister's slug is taken, or a value is too long | The job stays RUNNING for ever; a copy in the source's language may remain | A spinner without end                                   | **Dead end**: no cancel, no retry. Delete the copy, ask again |
| Worker not running                                 | QUEUED for ever                                                            | The same                                                | Tell the operator of the instance                             |
| Job of another entry                               | 404 `translation_job.not_found`                                            |                                                         |                                                               |
| Second click                                       | Two jobs: the second finds sisters or races                                | Two rows                                                | Disable the button                                            |
| `force` on a **published** sister                  | 202; the machine's text is online when the job ends                        | No question was asked, whatever the review setting says | Unpublish first; see "Seen as a product"                      |

**What else changes.** Use is written in the ledger, with the actor. A version `SAVE` on each sister;
audit of its creation. `automation.translation_completed` or `automation.translation_failed` to the
operators. A daily digest `automation.sisters_stale` at most once a day.

**Order and time.** The source is read when the job runs, not when it was asked. The memory is asked
before the provider. One job is one worker's. `staleOnly` gathers the stale fields of all languages into
one list, so a field stale only in French is rewritten in German too.

**Can it be taken back.** A new sister: delete it. A forced rewrite: roll the sister back
([versions](versions-trash-and-restore.md)), which takes it offline.

## Seen as a product

1. **Found:** src/services/content/translate-job.service.ts:663 writes into an existing sister whatever
   its status. With `force`, machine text goes online on a published sister; `assertHumanPublish`
   (src/services/content/machine-origin.service.ts:181) is asked only at publishing, so neither the
   named person nor `translation_review_required` stands in the way. Checked by reading; not run.
2. **Found:** src/services/content/translate-job.service.ts:465 and the test before it
   (`existing && !args.force`): `staleOnly` alone is accepted as 202 and can only fail with
   `sister_exists`, though the comment at :113 says the flag inverts that rule. Checked.
3. **Found:** src/services/content/translate-job.service.ts:645 and :663 are outside any catch; a
   refusal there (409 slug, 422 length, a claimed unique value) leaves the job RUNNING for ever, with no
   message, and possibly an untranslated copy marked as a translation. Checked.
4. **Found:** src/services/content/entry-translation.service.ts:211 and :268 move entries between groups
   without moving the claims on shared unique values, and without making shared values equal: a later
   save is refused as 409 `entry.shared_field_value_taken`, by the entry's own code. Checked.
5. **Found:** src/services/content/entry-admin.service.ts:122: creating an entry with `translationOf`
   finds the source without organisation or visibility, so an id of another organisation joins its group
   and its existence is told by the answer. Checked.
6. **Found:** no rule in the database keeps one entry per group and locale; J2's race makes two. Checked
   in src/services/content/entry-translation.service.ts:103 (read, then write).
7. **Found:** the group view and the coverage are not narrowed by the caller's visibility
   (src/services/content/entry-translation.service.ts, `findSisters`). Checked.
8. Titles and addresses are never translated by the machine. A Persian page with an English title looks
   finished in the list.
9. Missing: cancel, and retry one language.

## Operations told here

| Operation                                      | Journey | Scenario document                                                                                |
| ---------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `GET /admin/entries/{id}/translations`         | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_translations.md)         |
| `GET /admin/entries/{id}/translation-coverage` | J1      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_translation-coverage.md) |
| `POST /admin/entries/{id}/translations`        | J2      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_translations.md)        |
| `POST /admin/entries/{id}/translations/link`   | J3      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_translations_link.md)   |
| `DELETE /admin/entries/{id}/translations/link` | J3      | [scenario](../../endpoints/scenarios/admin-content/DELETE_admin_entries_id_translations_link.md) |
| `POST /admin/entries/{id}/translate`           | J4      | [scenario](../../endpoints/scenarios/admin-content/POST_admin_entries_id_translate.md)           |
| `GET /admin/entries/{id}/translate/{jobId}`    | J4      | [scenario](../../endpoints/scenarios/admin-content/GET_admin_entries_id_translate_jobId.md)      |
