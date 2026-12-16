# Reviewing machine translations

Machine text lands in drafts and cannot leave them by itself. A reviewer reads it beside its source,
corrects what is wrong, and approves; only then can it be published, and only then does the memory
learn from it. The state is not stored: a draft with machine-written fields **is** "waiting for
review".

## Who, and what must be true first

- **Reader of the queue**: `content.*.view`. **Reviewer**: `translation_review.process`, a permission
  no content grant contains, so whoever pays for a translation need not be who approves it.
- The content module. The setting `translation_review_required` (on unless somebody switched it off)
  [src/services/i18n/review-settings.ts]. Off: a named person may publish unreviewed text; a schedule
  or a script never may, whatever the setting.
- The queue is the organisation's they act in.

## The map

```mermaid
stateDiagram-v2
  [*] --> Marked: a job or an accepted assist suggestion wrote fields
  Marked --> Marked: rejected, nothing is cleared
  Marked --> PartlyMarked: a person edits one field
  PartlyMarked --> Clear: the last marked field is edited or approved
  Marked --> Clear: approved
  Marked --> Refused: publish answers 403 entry.needs_review
  Refused --> Marked
  Clear --> Published: publish, by 06-editorial
  Marked --> Marked: translated again with force
```

## Journeys

### J1. A reviewer takes the next page

**Where they are.** Translation, Review: a list, the oldest change first.

1. → `GET /admin/i18n/review/?page=1` → drafts with at least one machine field: title, language, how
   many fields, who wrote them (a provider's key, `memory`, `assist`).
2. They open the first → `GET /admin/i18n/review/{id}` → per field: where it is, the source's text as it
   is **now**, the text in the draft as it is now, and `sourceChanged` when the source was edited since.
3. A wrong word: they correct it in the entry editor (06-editorial). That field loses its mark and, if it
   is a plain top-level text, the pair goes to the [memory](glossary-and-memory.md).

**Result.** They have read both sides.

**If, and else.**

| What is different                                | Answer                                   | What they see                 | What next                                                           |
| ------------------------------------------------ | ---------------------------------------- | ----------------------------- | ------------------------------------------------------------------- |
| Nothing waits                                    | 200, empty                               | "All reviewed"                | —                                                                   |
| The entry has no machine fields (any more)       | 200, `fields: []`                        | "Nothing to review"           | Back to the list                                                    |
| Deleted, or another organisation's               | 404 `entry.not_found`                    | —                             | Next                                                                |
| The source page was deleted, or its type changed | `sourceText: null`                       | Only the draft's side         | Judge it alone, or delete the draft                                 |
| The source changed                               | `sourceChanged: true`                    | A mark on the field           | Translate the stale fields again (06-editorial), or correct by hand |
| A long text                                      | Many paths, `body#0`, `items[2].caption` | Pieces of one text            | Group them by field                                                 |
| Persian                                          | —                                        | Left: English; right: Persian | Each column in its own direction                                    |
| An assist suggestion (same language)             | Source: the same language's own text     | The same words twice          | Approve or edit: there is no translation to compare                 |
| Two reviewers open one                           | Both 200                                 | —                             | Nobody is told (product 5)                                          |

**What else changes.** Nothing. **Order and time.** Fresh. **Can it be taken back.** Not applicable.

### J2. The reviewer approves

**Where they are.** The review sheet, all read.

1. → `POST /admin/i18n/review/{id}/approve` (no body) → 200 `{approved: 7, learned: 5}`.
2. Publish is a further act (06-editorial), allowed now.

**Result.** In this order [src/services/content/translation-review.service.ts]: the call that was paid
for gets a verdict (kept as it was: accepted; some replaced: edited); every field whose source still
matches becomes a memory unit approved by review; the marks go; an audit row
`TranslationReviewApproved` with counts.

**If, and else.**

| What is different                          | Answer                                     | What they see                | What next                                                          |
| ------------------------------------------ | ------------------------------------------ | ---------------------------- | ------------------------------------------------------------------ |
| Pressed twice, or somebody else was faster | 400 `translation_review.nothing_to_review` | —                            | It is approved                                                     |
| No `translation_review.process`            | 403                                        | No button                    | —                                                                  |
| Some sources changed                       | 200, fewer learned                         | "5 of 7 remembered"          | Stale pairs are approved but not taught                            |
| The draft was translated again meanwhile   | 200                                        | Approved text they never saw | Found 2                                                            |
| Network lost                               | none                                       | Unknown                      | Open it: `fields: []` means done                                   |
| Step-up                                    | 403 `STEP_UP_REQUIRED`                     | Confirm                      | —                                                                  |
| The entry is published                     | 200                                        | —                            | It can be approved by its address, though the queue never lists it |

**What else changes.** The memory, the ledger row's verdict, the audit. No e-mail. **Order and time.**
Not one transaction: a crash after the lesson and before the release leaves the marks; approving again
is harmless. **Can it be taken back.** No: marks do not come back, units stay. Unpublish and edit.

### J3. The reviewer rejects

**Where they are.** The sheet; the text is nonsense.

1. → `POST /admin/i18n/review/{id}/reject` (no body, no reason) → 200 `{rejected: 7}`.

**Result.** The paid call's verdict is "discarded", an audit row `TranslationReviewRejected` is
written. **Nothing else**: the draft, its marks and its place in the queue stay.

**If, and else.**

| What is different   | Answer                                     | What they see                     | What next                                                               |
| ------------------- | ------------------------------------------ | --------------------------------- | ----------------------------------------------------------------------- |
| Nothing marked      | 400 `translation_review.nothing_to_review` | —                                 | —                                                                       |
| No permission       | 403                                        | —                                 | —                                                                       |
| Rejected again      | 200                                        | A second audit row                | —                                                                       |
| The next reviewer   | —                                          | The same page at the top, no sign | Found 3: rewrite it by hand, translate again with `force`, or delete it |
| Approved afterwards | 200                                        | —                                 | The last verdict counts                                                 |

**What else changes.** As above; the person who asked for the translation is not told. **Order and
time.** At once. **Can it be taken back.** Approve.

### J4. An editor tries to publish without a review

**Where they are.** The draft's page, "Publish" (06-editorial).

1. The publish answers 403 `entry.needs_review` while a mark stands and the setting is on; with nobody
   named behind it (a schedule), 403 `entry.machine_output_needs_human`.
2. The panel offers "Open in review". Without `translation_review.process` they can still edit every
   marked field by hand: that clears the marks and is a review of a kind.

**Result.** The text stays in draft. **If, and else.**

| What is different                   | Answer                                      | What they see                               | What next                                                          |
| ----------------------------------- | ------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------ |
| The last mark was just cleared      | The publish goes on                         | —                                           | —                                                                  |
| A mark on `seo` or `terms` (assist) | 403 `entry.needs_review` whatever they edit | Nothing left to correct                     | **Dead end** for an editor alone: only an approval helps (Found 4) |
| The setting is off                  | A named person may publish                  | —                                           | A schedule still may not                                           |
| A schedule was set before the mark  | Refused at its hour                         | The page is simply not there in the morning | Review it, publish by hand                                         |
| A title only was changed            | —                                           | No mark on a title                          | Titles are never translated here                                   |

**What else changes.** Nothing. **Order and time.** A scheduled publish is refused at its hour.
**Can it be taken back.** Not applicable.

## Seen as a product

1. **Found:** machine text on a **published** page never reaches this queue: it lists drafts
   (`src/services/content/translation-review.service.ts:71`), while a forced translation and an accepted
   assist suggestion write to published entries ([translating records](translating-records.md), Found 1;
   [assist](assist.md), Found 3). The page is public, unreviewed and unlisted, and can be neither
   published again after an unpublish nor found here until then.
2. **Found (race):** approve carries no version. It reads the draft as it is then and deletes the marks
   by path (`translation-review.service.ts:286`); a job that rewrote the draft after the reviewer opened
   it is approved unseen (read, not reproduced).
3. **Found:** a rejection leaves no state: the queue has no field for it, the page returns to the same
   place, and no reason can be given (`translation-review.service.ts:306`).
4. **Found:** marks named `seo` and `terms` are not cleared by a person's edit:
   it is called only when `data` is in the body (`src/services/content/entry-admin.service.ts:537`) and compares the fields of `data` (`src/services/content/machine-origin.service.ts:219`); search strings and terms live elsewhere.
5. **Found:** the queue and the sheet ask for the organisation but not for who may see a restricted
   entry (`translation-review.service.ts:73` and `:116` use `whereForOrg` alone): an operator with
   `content.*.view` reads the title and text of an entry restricted to other roles.
6. No filter by language, type or who wrote it; no "mine"; no claim, so two reviewers read one page.
7. The refusal's words speak of translation also when the mark is an assist suggestion's.

## Operations told here

| Operation                              | Journey | Scenario document                                                                                   |
| -------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `GET /admin/i18n/review/`              | J1      | [scenario](../../endpoints/scenarios/admin-translation-review/GET_admin_i18n_review.md)             |
| `GET /admin/i18n/review/{id}`          | J1      | [scenario](../../endpoints/scenarios/admin-translation-review/GET_admin_i18n_review_id.md)          |
| `POST /admin/i18n/review/{id}/approve` | J2      | [scenario](../../endpoints/scenarios/admin-translation-review/POST_admin_i18n_review_id_approve.md) |
| `POST /admin/i18n/review/{id}/reject`  | J3      | [scenario](../../endpoints/scenarios/admin-translation-review/POST_admin_i18n_review_id_reject.md)  |
