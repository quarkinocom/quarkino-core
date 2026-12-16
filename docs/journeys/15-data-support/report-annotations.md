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
  S -->|"author"| D["Remove"]
```

## Journeys

### J1. Say what a number meant

**Where they are.** A report by month, November chosen.

1. `POST /admin/reports/{key}/annotations` with `granularity`, `periodStart`, `periodEnd` (Gregorian ISO days), `body` (1 to 4 000), perhaps `isPinned`, `parentId` → `201` with the note and its author.
2. `GET /admin/reports/{key}` → the note is in `annotations`, for every window that overlaps the period, when grouped the same way.

**If, and else.**

| What is different                                                          | Answer                                        | What the person sees                                                   |
| -------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| Unknown report or no right                                                 | `404 report.unknown_report`                   |                                                                        |
| A right that gives no scope over it                                        | `403 auth.you_do_not_have_permission_to`      |                                                                        |
| A grouping the report lacks                                                | `404 report_schedule.unsupported_granularity` | A missing-record status for a wrong value                              |
| Empty or too long                                                          | `400 REQUEST_VALIDATION`                      |                                                                        |
| A period that is none (13 to 2 of the month, end before start, 2026-13-40) | `201`                                         | Accepted; it may never be shown again (Seen as a product, 1)           |
| Grouped by quarter instead of month                                        | the note is not shown                         | Notes belong to one grouping                                           |
| The report is read in another calendar                                     | shown by its ISO days                         | A Persian month's note overlaps two Gregorian months and shows in both |
| A colleague named with `@`                                                 | `201`, the handle in `mentionsNotDelivered`   | Nobody is told; a mention here never notifies                          |
| An answer to a note of another period, or a removed one                    | `404 remark.parent_not_found`                 |                                                                        |
| Second click                                                               | `201` twice                                   | Two notes                                                              |
| A person who sees only their own organization, and one who sees all        | different shelves                             | Neither sees the other's notes (Seen as a product, 2)                  |
| Session expired, network lost                                              | `401` / unknown                               | The text is gone unless the client kept it; look at the report first   |
| Lists of heavy or queued runs                                              | no notes                                      | `GET /admin/reports/runs/{id}` does not carry them                     |

**What else changes.** Nothing: the held figures are untouched, no notice, no audit. **Can it be taken back.** J2.

### J2. Correct it, pin it, remove it

1. `PATCH /admin/reports/annotations/{id}` with `body` and/or `isPinned` → `200`.
2. `DELETE /admin/reports/annotations/{id}` → `204`.

| What is different                  | Answer                      | What happens                                                                   |
| ---------------------------------- | --------------------------- | ------------------------------------------------------------------------------ |
| Somebody else's note               | `403 remark.not_yours`      | Also for the owner of the instance: a wrong note of a colleague who left stays |
| A remark that is not a report note | `404 remark.not_found`      |                                                                                |
| They lost the report's right       | `404 report.unknown_report` | They can no longer remove their own words                                      |
| The report's module is off         | `404 report.unknown_report` |                                                                                |
| It has answers, and it is removed  | `204`                       | The answers stay, pointing at a note that is gone                              |
| Already removed                    | `404 remark.not_found`      |                                                                                |
| Two tabs                           | last one wins               |                                                                                |

**Can it be taken back.** Removal is final: no trash and no trace.

## Seen as a product

1. **Found:** the period is not checked: shape only (src/models/reports/report.schemas.ts:315), no order, no real date, no alignment with the grouping. `periodEnd` before `periodStart` is stored and no window overlaps it. Checked.
2. **Found:** the shelf depends on the reader's reach: `*` for a cross-organization grant, the organization otherwise (src/services/reports/annotations.ts, `reportPeriodScope`). A head office and a branch reading the same report of the same month see different notes. The figures differ too, so this may be meant; nobody is told. An open question.
3. Nobody can moderate. An insulting or wrong note by a former colleague can only be removed in the database. Checked.
4. **Found:** deleting a note leaves its answers with a parent that is gone: `Remark.parentId` is a plain column (prisma/schema/kernel/history.prisma:230) and the delete does not look for children (src/services/reports/annotations.ts, `deleteReportAnnotation`). Checked.

## Operations told here

| Operation                                | Journey | Scenario                                                                                   |
| ---------------------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `POST /admin/reports/{key}/annotations`  | J1      | [scenario](../../endpoints/scenarios/admin-reports/POST_admin_reports_key_annotations.md)  |
| `PATCH /admin/reports/annotations/{id}`  | J2      | [scenario](../../endpoints/scenarios/admin-reports/PATCH_admin_reports_annotations_id.md)  |
| `DELETE /admin/reports/annotations/{id}` | J2      | [scenario](../../endpoints/scenarios/admin-reports/DELETE_admin_reports_annotations_id.md) |
