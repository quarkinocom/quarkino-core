# Report annotations

"This spike was the newspaper article." A note on one period of one report, found by whoever reads the same month next year. It belongs to the period, not to a run: it survives a refresh, and it is stored as a remark.

## Who, and what must be true first

- Whoever may run the report may read all its notes and write one. Only the author may change or remove theirs.
- The note is read as part of `GET /admin/reports/{key}` ([reading reports](reading-reports.md)); there is no list of its own.

## The map

```mermaid
flowchart LR
  R["Report on screen, one period"] --> W["Write a note"]
  W --> S["Shown beside that period, pinned first"]
  S --> A["Answer it: same period, parentId"]
  S -->|"author"| E["Correct or pin"]
  S -->|"author"| D["Remove, with every answer under it"]
```

## Journeys

### J1. Say what a number meant

**Where they are.** A report by month, November chosen.

1. `POST /admin/reports/{key}/annotations` with `granularity`, `periodStart`, `periodEnd` (Gregorian ISO days), `body` (1 to 4 000), perhaps `isPinned`, `parentId` → `201` with the note and its author.
2. `GET /admin/reports/{key}` → the note is in `annotations`, for every window that overlaps the period, when grouped the same way.

**If, and else.**

| What is different                                                                    | Answer                                                                          | What the person sees                                                                                        |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Unknown report or no right                                                           | `404 report.unknown_report`                                                     |                                                                                                             |
| A right that gives no scope over it                                                  | `403 auth.you_do_not_have_permission_to`                                        |                                                                                                             |
| A grouping the report lacks                                                          | `404 report_schedule.unsupported_granularity`                                   | A missing-record status for a wrong value                                                                   |
| Empty or too long                                                                    | `400 REQUEST_VALIDATION`                                                        |                                                                                                             |
| A day that does not exist (2026-13-40)                                               | `422 VALIDATION_FAILED`, `report.annotation_period_invalid` on the field        | The field is named (Seen as a product, 1)                                                                   |
| End before start                                                                     | `422 VALIDATION_FAILED`, `report.annotation_period_reversed` on `periodEnd`     |                                                                                                             |
| A start that is not the first day of a period of the grouping (13 to 2 of the month) | `422 VALIDATION_FAILED`, `report.annotation_period_misaligned` on `periodStart` | A start that opens a period in any report calendar is accepted (a Persian month begins on a Gregorian 21st) |
| Grouped by quarter instead of month                                                  | the note is not shown                                                           | Notes belong to one grouping                                                                                |
| The report is read in another calendar                                               | shown by its ISO days                                                           | A Persian month's note overlaps two Gregorian months and shows in both                                      |
| A colleague named with `@`                                                           | `201`, the handle in `mentionsNotDelivered`                                     | Nobody is told; a mention here never notifies                                                               |
| An answer to a note of another period, or a removed one                              | `404 remark.parent_not_found`                                                   |                                                                                                             |
| Second click                                                                         | `201` twice                                                                     | Two notes                                                                                                   |
| A person who sees only their own organization, and one who sees all                  | different shelves                                                               | Neither sees the other's notes, as their figures differ (Seen as a product, 2)                              |
| Session expired, network lost                                                        | `401` / unknown                                                                 | The text is gone unless the client kept it; look at the report first                                        |
| Lists of heavy or queued runs                                                        | no notes                                                                        | `GET /admin/reports/runs/{id}` does not carry them                                                          |

**What else changes.** Nothing: the held figures are untouched, no notice, no audit for writing. **Can it be taken back.** J2.

### J2. Correct it, pin it, remove it

1. `PATCH /admin/reports/annotations/{id}` with `body` and/or `isPinned` → `200`.
2. `DELETE /admin/reports/annotations/{id}` → `204`.

| What is different                  | Answer                      | What happens                                                                                 |
| ---------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------- |
| Somebody else's note               | `403 remark.not_yours`      | Also for the owner of the instance: a wrong note of a colleague who left stays               |
| A remark that is not a report note | `404 remark.not_found`      |                                                                                              |
| They lost the report's right       | `404 report.unknown_report` | They can no longer remove their own words                                                    |
| The report's module is off         | `404 report.unknown_report` |                                                                                              |
| It has answers, and it is removed  | `204`                       | Every answer under it, at any depth and whoever wrote it, is removed in the same transaction |
| Already removed                    | `404 remark.not_found`      |                                                                                              |
| Two tabs                           | last one wins               |                                                                                              |

**What else changes.** A removal is audited as `report_annotation.delete`, with the number of answers removed (`answersDeleted`); a correction is not audited.

**Can it be taken back.** Removal is final: no trash; only the audit row says that it happened.

## Seen as a product

1. **Fixed (F-570):** `assertPeriod` checks that both days exist, that `periodEnd` is not before `periodStart`, and that `periodStart` is the first day of a day, month, quarter or year in one of the report calendars; a failure is a `422` naming the field (`src/services/reports/annotations.ts`).
2. **Deliberate (F-571):** the shelf depends on the reader's reach: `*` for a cross-organization grant, the organization otherwise (src/services/reports/annotations.ts:74, `reportPeriodScope`). The comment over that function records why: a cross-organization total is a different number from one organization's, so a note on one must not appear under the other. What stays open is that nobody is told: a head office and a branch reading the same month see different notes and no hint of the other shelf.
3. Nobody can moderate. An insulting or wrong note by a former colleague can only be removed in the database. Checked.
4. **Fixed (F-572):** `deleteReportAnnotation` walks the answers level by level from the note, within its period, deletes them with the note in one transaction and audits `report_annotation.delete` with `answersDeleted` (`src/services/reports/annotations.ts`). The author of the note thereby removes colleagues' answers too. Checked.

## Operations told here

| Operation                                | Journey | Scenario                                                                                   |
| ---------------------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `POST /admin/reports/{key}/annotations`  | J1      | [scenario](../../endpoints/scenarios/admin-reports/POST_admin_reports_key_annotations.md)  |
| `PATCH /admin/reports/annotations/{id}`  | J2      | [scenario](../../endpoints/scenarios/admin-reports/PATCH_admin_reports_annotations_id.md)  |
| `DELETE /admin/reports/annotations/{id}` | J2      | [scenario](../../endpoints/scenarios/admin-reports/DELETE_admin_reports_annotations_id.md) |
