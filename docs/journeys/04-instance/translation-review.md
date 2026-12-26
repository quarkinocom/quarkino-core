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
  Marked --> Marked: rejected, marks kept and dated with a reason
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

**Where they are.** Translation, Review: a list: what nobody has rejected, then what was, each the oldest change first.

1. → `GET /admin/i18n/review/?page=1` → drafts with at least one machine field that the reviewer may
   see (an entry restricted to other roles is not listed): title, language, how many fields, who wrote
   them (a provider's key, `memory`, `assist`), and `rejectedAt` / `rejectionReason` of the latest
   refusal.
2. They open the first → `GET /admin/i18n/review/{id}` → per field: where it is, the source's text as it
   is **now**, the text in the draft as it is now, and `sourceChanged` when the source was edited since;
   beside them the draft's `version`, `rejectedAt` and `rejectionReason`.
3. A wrong word: they correct it in the entry editor (06-editorial). That field loses its mark and, if it
   is a plain top-level text, the pair goes to the [memory](glossary-and-memory.md).

**Result.** They have read both sides.

**If, and else.**

| What is different                                             | Answer                                   | What they see                 | What next                                                           |
| ------------------------------------------------------------- | ---------------------------------------- | ----------------------------- | ------------------------------------------------------------------- |
| Nothing waits                                                 | 200, empty                               | "All reviewed"                | —                                                                   |
| The entry has no machine fields (any more)                    | 200, `fields: []`                        | "Nothing to review"           | Back to the list                                                    |
| Deleted, another organisation's, or restricted to other roles | 404 `entry.not_found`                    | —                             | Next (F-046)                                                        |
| The source page was deleted, or its type changed              | `sourceText: null`                       | Only the draft's side         | Judge it alone, or delete the draft                                 |
| The source changed                                            | `sourceChanged: true`                    | A mark on the field           | Translate the stale fields again (06-editorial), or correct by hand |
| A long text                                                   | Many paths, `body#0`, `items[2].caption` | Pieces of one text            | Group them by field                                                 |
| Persian                                                       | —                                        | Left: English; right: Persian | Each column in its own direction                                    |
| An assist suggestion (same language)                          | Source: the same language's own text     | The same words twice          | Approve or edit: there is no translation to compare                 |
| Two reviewers open one                                        | Both 200                                 | —                             | Nobody is told (product 5)                                          |

**What else changes.** Nothing. **Order and time.** Fresh. **Can it be taken back.** Not applicable.

### J2. The reviewer approves

**Where they are.** The review sheet, all read.

1. → `POST /admin/i18n/review/{id}/approve` `{version}` (the sheet's; the body is optional) → 200
   `{approved: 7, learned: 5}`.
2. Publish is a further act (06-editorial), allowed now.

**Result.** In this order [src/services/content/translation-review.service.ts]: the call that was paid
for gets a verdict (kept as it was: accepted; some replaced: edited); every field whose source still
matches becomes a memory unit approved by review; the marks go; an audit row
`TranslationReviewApproved` with counts.

**If, and else.**

| What is different                               | Answer                                            | What they see                 | What next                                                          |
| ----------------------------------------------- | ------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------ |
| Pressed twice, or somebody else was faster      | 400 `translation_review.nothing_to_review`        | —                             | It is approved                                                     |
| No `translation_review.process`                 | 403                                               | No button                     | —                                                                  |
| Some sources changed                            | 200, fewer learned                                | "5 of 7 remembered"           | Stale pairs are approved but not taught                            |
| The draft was changed meanwhile, `version` sent | 409 `common.changed_since_read`, nothing released | "Changed since you opened it" | Open the sheet again (Fixed, F-335)                                |
| The same, without `version`                     | 200                                               | Approved text they never saw  | The last approval wins                                             |
| Network lost                                    | none                                              | Unknown                       | Open it: `fields: []` means done                                   |
| Step-up                                         | 403 `STEP_UP_REQUIRED`                            | Confirm                       | —                                                                  |
| The entry is published                          | 200                                               | —                             | It can be approved by its address, though the queue never lists it |

**What else changes.** The memory, the ledger row's verdict, the audit. No e-mail. **Order and time.**
Not one transaction: a crash after the lesson and before the release leaves the marks; approving again
is harmless. **Can it be taken back.** No: marks do not come back, units stay. Unpublish and edit.

### J3. The reviewer rejects

**Where they are.** The sheet; the text is nonsense.

1. → `POST /admin/i18n/review/{id}/reject` `{reason}` (optional, up to 500 characters) → 200
   `{rejected: 7}`.

**Result.** The paid call's verdict is "discarded", an audit row `TranslationReviewRejected` is
written with the reason, and the machine marks carry who rejected, when and why. The draft and its marks
stay; it goes behind every page nobody has rejected (#261), and the queue row and the sheet show
`rejectedAt` and `rejectionReason`, until a fresh machine write clears them.

**If, and else.**

| What is different             | Answer                                     | What they see                                                                           | What next                                        |
| ----------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Nothing marked                | 400 `translation_review.nothing_to_review` | —                                                                                       | —                                                |
| No permission                 | 403                                        | —                                                                                       | —                                                |
| Rejected again                | 200                                        | A second audit row; the latest date and reason                                          | —                                                |
| Over 500 characters of reason | 400 `REQUEST_VALIDATION`                   | —                                                                                       | Shorten it                                       |
| The next reviewer             | —                                          | The pages nobody has rejected first; this one after them, marked with the reason (#261) | Rewrite it by hand, translate again, or leave it |
| Approved afterwards           | 200                                        | —                                                                                       | The last verdict counts                          |

**What else changes.** As above; the person who asked for the translation is not told. **Order and
time.** At once. **Can it be taken back.** Approve.

### J4. An editor tries to publish without a review

**Where they are.** The draft's page, "Publish" (06-editorial).

1. The publish answers 403 `entry.needs_review` while a mark stands and the setting is on; with nobody
   named behind it (a schedule), 403 `entry.machine_output_needs_human`.
2. The panel offers "Open in review". Without `translation_review.process` they can still edit every
   marked field by hand: that clears the marks and is a review of a kind.

**Result.** The text stays in draft. **If, and else.**

| What is different                   | Answer                                                             | What they see                               | What next                                                 |
| ----------------------------------- | ------------------------------------------------------------------ | ------------------------------------------- | --------------------------------------------------------- |
| The last mark was just cleared      | The publish goes on                                                | —                                           | —                                                         |
| A mark on `seo` or `terms` (assist) | Cleared when they change the search strings or the term assignment | The publish goes on after the change        | Fixed (F-337); a save that changes nothing keeps the mark |
| The setting is off                  | A named person may publish                                         | —                                           | A schedule still may not                                  |
| A schedule was set before the mark  | Refused at its hour                                                | The page is simply not there in the morning | Review it, publish by hand                                |
| A title only was changed            | —                                                                  | No mark on a title                          | Titles are never translated here                          |

**What else changes.** Nothing. **Order and time.** A scheduled publish is refused at its hour.
**Can it be taken back.** Not applicable.

## Seen as a product

1. **Partly fixed (F-187):** a forced translation of a published sister now takes it back to a
   draft, so it reaches this queue. An accepted assist suggestion still writes to a published entry
   ([assist](assist.md), Found 3).
2. **Fixed (F-335):** the sheet carries `version` (the draft's `updatedAt`), and an approval that sends it is claimed in one conditional write: a draft changed since answers 409 `common.changed_since_read` and releases nothing (`approveTranslation`, `src/services/content/translation-review.service.ts`). Without `version` the last approval wins.
3. **Fixed (F-336, #261):** a rejection takes an optional `reason` and is recorded on the machine marks (`rejected_at`, `rejected_by_id`, `rejection_reason`), shown as `rejectedAt` and `rejectionReason` on the queue and the sheet; the queue puts rejected pages after the others, each group oldest first (`src/services/content/translation-review.service.ts` `reviewQueue`).
4. **Fixed (F-337):** a person's change of the search strings clears the `seo` mark (`src/services/content/entry-admin.service.ts`), and a change of the term assignment clears the `terms` mark (`src/services/taxonomy/entry-term.service.ts`); a write that changes nothing leaves the mark.
5. **Fixed (F-046):** the queue and the sheet narrow by the viewer as well as the organisation (`whereFor(viewer)` in `reviewQueue` and `reviewableEntry`, `src/services/content/translation-review.service.ts`), so an entry restricted to other roles is not listed or opened.
6. No filter by language, type or who wrote it; no "mine"; no claim, so two reviewers read one page.
7. The refusal's words speak of translation also when the mark is an assist suggestion's.

## Operations told here

| Operation                              | Journey | Scenario document                                                                                   |
| -------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `GET /admin/i18n/review/`              | J1      | [scenario](../../endpoints/scenarios/admin-translation-review/GET_admin_i18n_review.md)             |
| `GET /admin/i18n/review/{id}`          | J1      | [scenario](../../endpoints/scenarios/admin-translation-review/GET_admin_i18n_review_id.md)          |
| `POST /admin/i18n/review/{id}/approve` | J2      | [scenario](../../endpoints/scenarios/admin-translation-review/POST_admin_i18n_review_id_approve.md) |
| `POST /admin/i18n/review/{id}/reject`  | J3      | [scenario](../../endpoints/scenarios/admin-translation-review/POST_admin_i18n_review_id_reject.md)  |
