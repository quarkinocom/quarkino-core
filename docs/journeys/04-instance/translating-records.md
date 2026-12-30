# Translating records, and fifty entries at once

The panel's own words in a second language: a form's labels, a coupon's name, an order state, the
label of a setting. One screen shape for all kinds, a coverage figure per kind, and for entries (which
are whole pages, not fields) a way to have a selection translated by a provider, with the price said
first.

## Who, and what must be true first

- **Operator**: the capability of the kind itself (settings' labels need `settings:manage`, forms'
  labels their own, …). A kind with no declared capability is refused.
- Two languages at least are enabled ([settings](settings.md), J4).
- For the bulk run: the content module installed (else every address is 404), `content.*.view` to
  price and follow, `content.*.create` to start; the feature `content_automation`; a translation
  provider configured, enabled and healthy; `bulk_translate_max_entries` (50 by default, 200 at most).
- Entries are not translated field by field here: an entry has a **sister** in each language
  (06-editorial); this surface only shows which exist.

## The map

```mermaid
flowchart TD
  COV["GET /admin/i18n/coverage"] -->|"missing ids"| GETT["GET /admin/i18n/translatable/{entityType}/{id}"]
  GETT --> PUTT["PUT the same: values in one language"]
  SEL["Entries list: a selection"] --> EST["POST .../bulk-translate/estimate"]
  EST -->|"nothing to do"| STOP["Say so"]
  EST -->|"price confirmed"| START["POST .../bulk-translate/"]
  START -->|"409 quote expired"| EST
  START -->|"202"| RUN["GET .../bulk-translate/{id}, again and again"]
  RUN --> Q["Worker: memory first, provider for the rest, glossary kept"]
  Q --> DRAFT["Drafts in the other language, marked machine-written"]
  Q --> STUCK["A job that stays RUNNING: failed by the sweep after an hour"]
  DRAFT --> REV["Review"]
```

## Journeys

### J1. An operator names an order state in Persian

**Where they are.** The order state's page, the "Translations" tab.

1. → `GET /admin/i18n/translatable/{entityType}/{id}` (`orderState` and its id) → the enabled
   languages, the default, and per field its kind (`text`, or labels of options), the source and the
   value in each language.
2. They fill the Persian column; empty ones show the source greyed, because that is what the site
   shows.
3. Save → `PUT /admin/i18n/translatable/{entityType}/{id}` `{locale: "fa", values: {…}}` → 200 with the
   whole sheet. All fields or none.

**Result.** Wherever that kind is served in Persian, it is served with these words.

**If, and else.**

| What is different                                                                                                                                                      | Answer                                                                                 | What they see                            | What next                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------- |
| A kind that is not translated here (`division`)                                                                                                                        | 404 `translation.entity_type_not_translatable`                                         | —                                        | A place has its own address ([places](places.md), J5)                 |
| No capability for that kind                                                                                                                                            | 403 `auth.you_do_not_have_permission_to`                                               | —                                        | —                                                                     |
| Gone, or of another organisation                                                                                                                                       | 404 `translation.entity_not_found`                                                     | —                                        | Back to the list                                                      |
| A setting of a group they may not reach                                                                                                                                | 404 `translation.entity_not_found`; left out of coverage                               | —                                        | The group's own right (F-045)                                         |
| Writing a row every organisation shares (content types and fields, vocabularies and terms, spec forms, groups and keys, form questions, settings) from an organisation | 403 `translation.rows_are_the_instances`                                               | Nothing saved                            | Act in the root organisation, or hold the permission with `:all_orgs` |
| A language that is off                                                                                                                                                 | 422 `locale.not_enabled`                                                               | —                                        | J4 of [settings](settings.md)                                         |
| A field that is not translated                                                                                                                                         | 422 `translation.field_not_translatable`                                               | Nothing saved                            | —                                                                     |
| Labels: not an object, or of an option that is not there                                                                                                               | 422 `translation.invalid_labels`, `translation.option_value_unknown`                   | Nothing saved                            | Reload: the options changed                                           |
| Not text, or too long                                                                                                                                                  | 422 `translation.invalid_value`, `translation.value_too_long`                          | On the field                             | —                                                                     |
| `entry`                                                                                                                                                                | Reading: 200 with its sisters; writing: 422 `translation.entity_type_not_translatable` | The list of languages with links         | 06-editorial                                                          |
| They empty a field                                                                                                                                                     | 200; empty means "not translated"                                                      | The source shows through                 | There is no delete: the empty row stays                               |
| Labels of options                                                                                                                                                      | Replaced **whole**                                                                     | A label left out is gone                 | Send all                                                              |
| The default language                                                                                                                                                   | 200                                                                                    | It overrides the source itself           | Two places to edit one word; the sheet shows both                     |
| Two translators, two fields                                                                                                                                            | 200, 200                                                                               | Both stand                               | Two on one field: the last                                            |
| Right to left                                                                                                                                                          | —                                                                                      | Per column: the value's language decides | Keys and placeholders stay left to right                              |
| Session ended while typing                                                                                                                                             | 401                                                                                    | Their text must survive the sign-in      | Keep it in the page                                                   |
| Pressed twice, network lost                                                                                                                                            | 200 again                                                                              | —                                        | Safe                                                                  |

**What else changes.** Caches of what is shown; audit `TranslationWrite` with the language and the
field **names**. **Order and time.** At once here; composed pages as they are rebuilt. **Can it be
taken back.** Write the old words; audit does not keep them.

### J2. A translator finds what is missing

**Where they are.** Content, Translation: a table, kinds down, languages across.

0. Which kinds → `GET /admin/i18n/translatable` → the kinds this operator may translate, with their
   fields, and `locales`, the languages that are on: the columns. A kind translated as `rows` (an entry) has no coverage here.
1. For each cell → `GET /admin/i18n/coverage?entityType=form&locale=fa` → `total`, `translated`,
   `missing: [{id, name, missingFields}]` up to 1000. `name` is what the record is called in the language it
   was written in.
2. They open the first missing one (J1), save, go on to the next.

**Result.** A list that gets shorter.

**If, and else.**

| What is different             | Answer                                         | What they see       | What next                                           |
| ----------------------------- | ---------------------------------------------- | ------------------- | --------------------------------------------------- |
| `entityType` is `entry`       | 404 `translation.entity_type_not_translatable` | No figure for pages | The entries list filters by language (06-editorial) |
| A language that is off        | 422 `locale.not_enabled`                       | —                   | —                                                   |
| The default language          | 200, everything "missing"                      | 0 %                 | Leave that column out                               |
| A kind with ten thousand rows | 200, slow: all rows are read                   | A spinner           | Ask on demand, not for the whole table at once      |
| No capability for one kind    | 403 for that cell                              | A dash              | —                                                   |
| Settings of a group they lack | 200, those rows left out                       | A smaller total     | (F-045)                                             |

Only text with a source counts; labels of options do not. **What else changes.** Nothing. **Order and
time.** Fresh. **Can it be taken back.** Not applicable.

### J3. An editor has twelve pages translated: the price first

**Where they are.** The entries list, twelve ticked, "Translate".

1. They choose languages (or none: every enabled language without a version yet) → `POST
/admin/i18n/bulk-translate/estimate` `{entryIds, targetLocales?, force}` → how many would be
   translated, which are skipped and why (`already_translated`, `nothing_translatable`, `published_needs_publish`: a version is on the
   site and they may not take it down, #258), the
   characters to buy, the characters the memory serves for nothing, the price and its currency, what
   the memory saves.
2. The dialog says: "9 pages, 41 200 characters, about 0.82 EUR; 3 left out". Nothing is bought: no
   row, no audit, no queue.
3. "Start" → `POST /admin/i18n/bulk-translate/` with the same body plus `quotedCostMinor` and
   `quotedUnits` → 202 `{id, jobs, estimate}`.

**Result.** A run row with the figures frozen as the operator was told them, one job per entry on the
queue, one audit row (`BulkEntriesTranslate`: figures, no text).

**If, and else.**

| What is different                                                    | Answer                                                                                                                                                                                                          | What they see                                                         | What next                                                                               |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Nothing ticked, over 200                                             | 400 `REQUEST_VALIDATION`                                                                                                                                                                                        | —                                                                     | —                                                                                       |
| Over the instance's number                                           | 400 `translation_bulk.too_many` with it                                                                                                                                                                         | "At most 50"                                                          | Split                                                                                   |
| One entry was deleted, or they may not see it                        | 404 `entry.not_found` for the whole                                                                                                                                                                             | —                                                                     | Reload the list: a partial price would be too low                                       |
| A language that is off                                               | 422 `locale.not_enabled`                                                                                                                                                                                        | —                                                                     | —                                                                                       |
| No provider                                                          | Estimate 200 with `providerConfigured: false` and zeros; start 400 `automation.not_configured`                                                                                                                  | "Not priced", never "free"                                            | An operator of the instance configures one ([assist](assist.md), J5)                    |
| Every provider cooling down after failures                           | Estimate 200; start 400 `translation_bulk.providers_unavailable`                                                                                                                                                | "Later"                                                               | Minutes: the breaker's own time                                                         |
| Everything skipped                                                   | Start 400 `translation_bulk.nothing_to_do`                                                                                                                                                                      | —                                                                     | `force`, or choose others                                                               |
| Everything skipped, and a page only for want of the right to publish | Start 403 `translation_bulk.published_needs_publish`, no run (#349)                                                                                                                                             | "Ask somebody who may publish"                                        | Ask, or choose others                                                                   |
| The price or the text moved since                                    | 409 `translation_bulk.quote_expired` with both figures                                                                                                                                                          | "It is now 0.95"                                                      | Confirm again. Without the two figures nothing is compared                              |
| More than 30 starts in an hour                                       | 429                                                                                                                                                                                                             | —                                                                     | The estimate still answers                                                              |
| The feature `content_automation` is off                              | Estimate 200, start 400 `automation.disabled`; no run, no job                                                                                                                                                   | "Switched off"                                                        | An owner decides ([features](features.md)) (Fixed, F-333)                               |
| More calls than the hour has left                                    | Start 422 `automation.run_exceeds_hourly_limit`, `details.needed` and `details.remaining`; nothing made                                                                                                         | "Needs 62 calls, 40 left"                                             | Fewer pages or languages, or later (Fixed, F-334). The estimate's `calls` says the need |
| Pressed twice                                                        | 202, then 409 `translation_bulk.already_running` while the first run's jobs are open; no second run (#349). Where only some of the entries are being translated, 202 and those are skipped as `already_running` | One bill                                                              | Fixed (F-189)                                                                           |
| Network lost after "Start"                                           | 202 unseen                                                                                                                                                                                                      | No id                                                                 | **Dead end**: runs are not listed anywhere; the id is in the audit log only             |
| `force` with versions people wrote                                   | 202                                                                                                                                                                                                             | Their text is replaced; a published page goes back to a draft (F-187) | Seen as a product 1. Versions of an entry are kept (06-editorial)                       |

**What else changes.** Below, as the jobs run. **Order and time.** Jobs are created one by one, then
queued one by one; a crash between leaves jobs QUEUED that nobody will run, until the content sweep
fails them after a day (`job_stalled`, F-188).
**Can it be taken back.** No: a run cannot be stopped. Switching the feature off makes the jobs that
have not started fail.

### J4. The editor watches the run

**Where they are.** The run's panel, or a toast with a bar.

1. Every few seconds → `GET /admin/i18n/bulk-translate/{id}` → `RUNNING`, counts of pending, done,
   partly, failed; the estimate and the characters really bought, side by side; the jobs with their
   entry and status.
2. `COMPLETED`, `PARTIAL` or `FAILED` → stop asking; link to the drafts.

**Result.** They know which pages to review.

**If, and else.**

| What is different                   | Answer                           | What they see                   | What next                                                                     |
| ----------------------------------- | -------------------------------- | ------------------------------- | ----------------------------------------------------------------------------- |
| Another organisation's run, or none | 404 `translation_bulk.not_found` | —                               | —                                                                             |
| Just started                        | `RUNNING`, never `QUEUED`        | 0 of 9                          | —                                                                             |
| One failed                          | `PARTIAL`                        | The entry and "failed", not why | The entry's own job record (06-editorial) says why per field                  |
| A job never ends                    | `FAILED` after an hour (F-188)   | A bar at 8 of 9, then the end   | The sweep fails it and the failure notice is sent; translate that entry again |
| They closed the page                | —                                | —                               | An e-mail says when each entry's job is done; keep the id in the browser      |

**What else changes.** Nothing: the status is worked out from the jobs at each reading. **Order and
time.** Two jobs at a time for the instance. **Can it be taken back.** Not applicable.

### J5. The worker translates one page

**Where they are.** No one is looking. The queue hands a job to a worker.

1. It claims the job (QUEUED becomes RUNNING: a second delivery does nothing).
2. It collects what may leave the house: text fields declared translatable, never those marked
   `never_send`, never the title [src/services/content/translatable-entry.ts].
3. Per language: if a version exists and `force` is off, skip. The memory answers what it can; the
   rest goes to the provider in one batch, with the [glossary](glossary-and-memory.md) applied;
   temporary failures are tried three times, and another provider is asked when the first is
   unavailable.
4. If **every** field came back, the version is made as a draft (a copy of the source with the texts
   replaced), through the same validation as typing, and each field is marked machine-written with
   the digest of what it was made from. If one field failed, that language is not written at all.
5. The job ends COMPLETED, PARTIAL or FAILED with a result per field; the ledger has a row for the
   call, or for what the memory served.

**Result.** A draft nobody has approved ([translation review](translation-review.md)).

**If, and else.**

| What is different                                                                                                                         | What happens                                                                         | Who learns it                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Feature off, hourly limit (60 a person, 600 the instance), no provider, reached after the start (the start refuses the first two at once) | Every language fails with a class; FAILED                                            | E-mail `automation.translation_failed` to the admin audience |
| The provider dropped a protected word                                                                                                     | That field fails `glossary_violation`; the language is not written, the call is paid | The same                                                     |
| The translated text breaks a rule of the field                                                                                            | The save is refused after the call was paid                                          | The job ends FAILED and the operator is told (F-188)         |
| Another job made the version meanwhile                                                                                                    | The creation is refused after the call was paid                                      | Nobody: the same                                             |
| The entry was deleted meanwhile                                                                                                           | FAILED                                                                               | No e-mail (checked: thrown before the announcement)          |
| The worker is stopped in the middle                                                                                                       | The queue runs it again, finds it RUNNING and does nothing                           | Nobody                                                       |

**What else changes.** E-mails (one per entry: `automation.translation_completed` or `_failed`), the
ledger, spend alerts (a visibility alert, no ceiling by design), memory hits, entry history. **Order
and time.** As J4. **Can it be taken back.** Delete the draft.

## Seen as a product

1. **Fixed (F-187):** a forced run that rewrites a **published** sister takes it back to a draft after the
   write (the unpublish is audited as a version), so the machine text is in the review queue, which lists
   drafts with a machine field, and a person publishes it. The page is offline from then until they do.
   Both are one write (#258), so the text is on no live page in between, and it asks for `content.*.publish`. A new sister is a draft. An
   accepted assist answer does the same (#258, [assist](assist.md), 3).
2. **Fixed (F-188):** everything after the claim runs under one guard: a throw ends the job FAILED with a
   `job_error` row, and the error still reaches the queue. A sweep on the content schedule fails jobs
   RUNNING for over an hour or QUEUED for over a day (`job_stalled`) and sends the failure notice. The
   units spent by the sister that threw are not on the job's record (the usage ledger has them).
3. **Fixed (F-189):** `createTranslationJob` checks, under a lock per entry, for a QUEUED or RUNNING job
   that names one of the requested languages, and refuses with 409 `translation_job.already_active`. A
   bulk run skips such an entry as `already_running`.
4. **Fixed (F-333):** both starts ask whether `content_automation` is on before anything else and answer 400 `automation.disabled` with no job or run (`assertAutomationEnabled`, `src/services/automation/start-guard.ts`, called from `createTranslationJob` and `startBulkTranslation`).
5. **Fixed (F-045):** the `setting` translatable asks the group of each row (`allows: canAccessGroup(...)` in `src/services/i18n/kernel.translatables.ts`), so the labels of the developer's groups are not read, listed or rewritten by an operator without that group.
6. **Fixed (F-334):** a start needing more provider calls (one per entry per target language) than the operator, or the instance, has left in the hour is refused 422 `automation.run_exceeds_hourly_limit` with `needed` and `remaining`, and creates nothing; the estimate carries `calls` (`assertCallsWithinAllowance`, `src/services/automation/start-guard.ts`). It is a check on the ledger as it stands: calls made by others meanwhile are still counted per call, so a run can still stop part way. The need counts every target language of every translatable entry, also one the memory may serve whole (`estimateBulkTranslation`, `src/services/content/bulk-translate.service.ts`).
7. The title of a page is not translated (checked: only the type's fields are collected): every draft
   carries the source's title and slug.
8. Coverage answers ids without names and has no figure for entries.
9. Runs cannot be listed, stopped or retried.
10. The price and the start have two permissions, but no capability grants the first without the second today (the start's scenario document, S14); only a hand-made role shows the difference.

## Operations told here

| Operation                                        | Journey | Scenario document                                                                                     |
| ------------------------------------------------ | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /admin/i18n/translatable/{entityType}/{id}` | J1      | [scenario](../../endpoints/scenarios/admin-platform/GET_admin_i18n_translatable_entityType_id.md)     |
| `PUT /admin/i18n/translatable/{entityType}/{id}` | J1      | [scenario](../../endpoints/scenarios/admin-platform/PUT_admin_i18n_translatable_entityType_id.md)     |
| `GET /admin/i18n/translatable`                   | J2      | [scenario](../../endpoints/scenarios/admin-platform/GET_admin_i18n_translatable.md)                   |
| `GET /admin/i18n/coverage`                       | J2      | [scenario](../../endpoints/scenarios/admin-platform/GET_admin_i18n_coverage.md)                       |
| `POST /admin/i18n/bulk-translate/estimate`       | J3      | [scenario](../../endpoints/scenarios/admin-bulk-translate/POST_admin_i18n_bulk-translate_estimate.md) |
| `POST /admin/i18n/bulk-translate/`               | J3      | [scenario](../../endpoints/scenarios/admin-bulk-translate/POST_admin_i18n_bulk-translate.md)          |
| `GET /admin/i18n/bulk-translate/{id}`            | J4      | [scenario](../../endpoints/scenarios/admin-bulk-translate/GET_admin_i18n_bulk-translate_id.md)        |
