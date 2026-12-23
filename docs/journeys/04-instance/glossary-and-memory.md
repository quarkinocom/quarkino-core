# The glossary and the translation memory

Two things a shop teaches its machine translations. The **glossary** is written by hand: words that
must stay as they are (a brand, a material, a model) or have one fixed translation. The **memory**
writes itself: a translation a person approved is served again, free, instead of being bought.

## Who, and what must be true first

- **Reader**: `content.*.view`. **Editor of the glossary**: `content.*.edit`. Nobody writes the memory.
- The content module is installed (else 404). No feature switch: both can be read and prepared while
  automatic translation is off.
- Each organisation has its own glossary, its own revision number of it and its own memory.

## The map

```mermaid
flowchart TD
  ED["Editor"] --> TERM["Glossary term"]
  FILE["A spreadsheet, read by the panel"] --> IMP["POST .../glossary/import"]
  IMP --> TERM
  TERM -->|"every change"| REV["Glossary revision plus 1"]
  REV --> OLD["Memory units of an older revision are not served any more"]
  JOB["Translation job"] --> LOOK["Memory: same text, same languages, same field kind"]
  LOOK -->|"found"| FREE["Served, ledger row with what it saved"]
  LOOK -->|"not found"| BUY["Bought, with the glossary applied"]
  BUY --> CHECK{"Every protected word came back"}
  CHECK -->|"no"| FAILF["glossary_violation: that language is not written"]
  CHECK -->|"yes"| DRAFT["Draft"]
  DRAFT -->|"a person edits or approves"| UNIT["Memory unit"]
  UNIT --> LOOK
```

## Journeys

### J1. An editor protects the brand's name

**Where they are.** Content, Translation, Glossary: an alphabetical list, empty at first.

1. → `GET /admin/i18n/glossary/?page=1` → terms with their fixed targets.
2. "Add": the term "Nordlicht", no targets → `POST /admin/i18n/glossary/` → 201. It will stay as it is
   in every language.
3. "Add": "merino" with Persian "مرینوس" → 201. In Persian exactly that; elsewhere unchanged.

**Result.** From the next job on, both survive. Matching is exact in upper and lower case, on whole
words, the longest first; "Nordlichter" is not "Nordlicht"
[src/services/content/glossary.service.ts].

**If, and else.**

| What is different                             | Answer                                                            | What they see                              | What next                                                    |
| --------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------ |
| Only spaces, over 200                         | 400 `glossary.term_invalid` (or `REQUEST_VALIDATION`)             | —                                          | —                                                            |
| The same term                                 | 409 `glossary.term_exists`                                        | —                                          | Open it. "nordlicht" is another term                         |
| A language the instance has not enabled       | 422 naming `targets.<code>`, `glossary.target_locale_not_enabled` | Nothing stored; the revision does not move | Enable the language first, or drop the target (Fixed, F-320) |
| A very common word ("in")                     | 201                                                               | Every sentence carries it                  | Translations read badly: nothing warns                       |
| A plural or a declined form                   | Not matched                                                       | It is translated                           | Add each form                                                |
| A reader only                                 | 403 on writing                                                    | —                                          | —                                                            |
| Two editors add at once                       | 201, 201                                                          | Revision up by two                         | —                                                            |
| Pressed twice                                 | 201, 409                                                          | It was added                               | —                                                            |
| Right-to-left target in a left-to-right table | —                                                                 | —                                          | Show each target in its language's direction                 |

**What else changes.** The organisation's revision: **every memory unit approved before is no longer
served** until approved again. An audit row `glossary_term.create` with the revision before and after
and how many approved units stopped serving (F-319). **Order and time.** In one transaction; a job
already running keeps the glossary it started with. **Can it be taken back.** Deleting the term raises
the revision once more: the memory does not come back.

### J2. An editor corrects and removes terms

**Where they are.** The list; a row opened.

1. → `PATCH /admin/i18n/glossary/{id}` with the term or **all** its targets (they are replaced whole)
   → 200.
2. → `DELETE /admin/i18n/glossary/{id}` → 204.

**If, and else.**

| What is different                  | Answer                     | What next                                                  |
| ---------------------------------- | -------------------------- | ---------------------------------------------------------- |
| Nothing really changed             | 200                        | The revision stays: saving an untouched form costs nothing |
| Renamed to one that exists         | 409 `glossary.term_exists` | —                                                          |
| Another organisation's, or gone    | 404 `glossary.not_found`   | Reload                                                     |
| An empty body                      | 400                        | —                                                          |
| Two editors                        | The last stands, whole     | —                                                          |
| Deleted between reading and saving | 500 is possible            | Read, not reproduced: the second step does not ask again   |

**Result, side effects, time.** As J1, audited as `glossary_term.update` and `glossary_term.delete`; a
save that changes nothing records nothing. **Can it be taken back.** By typing it again.

### J3. An editor brings a list of four hundred terms

**Where they are.** "Import": the panel reads a file in the browser and shows the rows.

1. → `POST /admin/i18n/glossary/import` `{rows: [{term, targets}]}` (1 to 500) →
   200 `{created: 380, updated: 20}`.

**Result.** Upserted by term; of two rows with one term the last wins. The revision rises **once**, and
not at all when nothing differs, so importing the same file again is free.

**If, and else.**

| What is different                              | Answer                                                                     | What they see     | What next                              |
| ---------------------------------------------- | -------------------------------------------------------------------------- | ----------------- | -------------------------------------- |
| Over 500, or none                              | 400 (`REQUEST_VALIDATION`, `glossary.import_too_large`)                    | —                 | Split: each part raises the revision   |
| One bad row                                    | 400 `glossary.term_invalid`, no row number                                 | Nothing imported  | The panel must check before sending    |
| A target in a language that is off             | 422 naming `rows.<n>.targets.<code>`, `glossary.target_locale_not_enabled` | Nothing imported  | Correct that row (F-320)               |
| Terms not in the file                          | Untouched                                                                  | —                 | An import never deletes                |
| A row without targets for a term that has some | 200, its targets are emptied                                               | "updated"         | Send the targets, or leave the row out |
| Two imports at once                            | 200, 200                                                                   | Counts may be off | Upserts: the rows are right            |

**What else changes.** As J1: one audit row `glossary_term.import`; an identical file writes nothing and
records nothing. **Order and time.** One transaction. **Can it be taken
back.** No export exists to go back to: keep the file.

### J4. An editor looks at what the memory holds, and an owner at what it saved

**Where they are.** Translation, Memory: a list, and a figure at the top.

1. → `GET /admin/i18n/translation-memory/?page=1` → pairs, newest first: languages, context
   (`<type>:<field>`), source, target, how approved (`human_edit` or `review`), when.
2. They see a wrong one. There is nothing to press: they open an entry with that field, correct it, and
   the correction replaces the pair, **if** that field still carries its machine mark.
3. → `GET /admin/i18n/translation-memory/savings?days=30` → how many versions had a field from the
   memory, how many characters, and the money not spent per currency, frozen at each day's price.

**Result.** They know whether it pays.

**If, and else.**

| What is different                  | Answer             | What they see                                           | What next                       |
| ---------------------------------- | ------------------ | ------------------------------------------------------- | ------------------------------- |
| Nothing approved yet               | 200, empty; zeros  | "The memory fills as you review"                        | [Review](translation-review.md) |
| After a glossary change            | 200, the same list | Units that are not served any more look like the others | "Seen as a product" 3           |
| `days=400`                         | 400                | —                                                       | 1 to 365                        |
| Two currencies in the window       | Two rows           | —                                                       | Never add them                  |
| They want to find "cotton"         | —                  | No search, no language filter                           | Page through                    |
| The wrong pair's field has no mark | —                  | Nothing they do changes it                              | **Dead end**: see 4             |

**What else changes.** Nothing. **Order and time.** Fresh. **Can it be taken back.** Not applicable.

## Seen as a product

1. **Fixed (F-319):** every glossary write records an audit row (`glossary_term.create`, `.update`, `.delete`, `.import`) whose metadata holds the revision it moved from and to and how many approved memory units stopped serving; a write that changes nothing records nothing (`auditWrite`, `src/services/content/glossary.service.ts`).
2. **Fixed (F-320):** a target's language must be an enabled locale, else 422 `glossary.target_locale_not_enabled` naming the field, and nothing is stored (`assertTargetLocales`, `src/services/content/glossary.service.ts`).
3. One small glossary change makes **every** unit stale, also those without the term in them; the list
   does not show which are stale and the panel does not warn (checked). Adding terms in ten steps
   before a big run buys everything again.
4. A wrong memory unit can be corrected only by editing a field that is still marked; after approval no
   mark exists, so the wrong pair is served to every later page until the glossary changes (checked:
   no write surface, and the capture needs an origin row).
5. No export, no search, no count of how often a unit served.
6. A protected word that the provider drops fails the whole language of a page after the call is paid.
7. **Fixed (F-595):** the scenario document of the savings now says the figure is the caller's own organisation's, and its S9 asserts it (`docs/endpoints/scenarios/admin-translation-memory/GET_admin_i18n_translation-memory_savings.md`).
8. **Fixed (F-596):** the scenario document of the import now says an identical file writes nothing, does not move the revision and records no audit row (`docs/endpoints/scenarios/admin-glossary/POST_admin_i18n_glossary_import.md`).

## Operations told here

| Operation                                    | Journey | Scenario document                                                                                           |
| -------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /admin/i18n/glossary/`                  | J1      | [scenario](../../endpoints/scenarios/admin-glossary/GET_admin_i18n_glossary.md)                             |
| `POST /admin/i18n/glossary/`                 | J1      | [scenario](../../endpoints/scenarios/admin-glossary/POST_admin_i18n_glossary.md)                            |
| `PATCH /admin/i18n/glossary/{id}`            | J2      | [scenario](../../endpoints/scenarios/admin-glossary/PATCH_admin_i18n_glossary_id.md)                        |
| `DELETE /admin/i18n/glossary/{id}`           | J2      | [scenario](../../endpoints/scenarios/admin-glossary/DELETE_admin_i18n_glossary_id.md)                       |
| `POST /admin/i18n/glossary/import`           | J3      | [scenario](../../endpoints/scenarios/admin-glossary/POST_admin_i18n_glossary_import.md)                     |
| `GET /admin/i18n/translation-memory/`        | J4      | [scenario](../../endpoints/scenarios/admin-translation-memory/GET_admin_i18n_translation-memory.md)         |
| `GET /admin/i18n/translation-memory/savings` | J4      | [scenario](../../endpoints/scenarios/admin-translation-memory/GET_admin_i18n_translation-memory_savings.md) |
