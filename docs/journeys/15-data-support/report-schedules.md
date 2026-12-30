# Report schedules

A report sent to people on its own: the week's revenue to three colleagues on Monday at six. It can also watch one figure and write only when it leaves a band. Unlike an [export schedule](export-schedules.md), it needs no destination and no feature switch, and each recipient gets **their own** file, made with their own rights.

## Who, and what must be true first

- Whoever may run the report may schedule it, and may see, change, pause or delete every schedule of that report in the organization, whoever made it.
- Each recipient must be allowed to run the report too, as an active member of the schedule's organization (a right held elsewhere does not count). At most 50.
- Email works, the worker runs, and the panel and the API share `PUBLIC_APP_URL`.

## The map

```mermaid
flowchart TD
  C["Create: report, window length, cadence, recipients, maybe a band"] --> D["Due: sweep every five minutes"]
  D --> G{"Creator still allowed?"}
  G -->|"no"| OFF["Switched off, administrators told"]
  G -->|"yes"| R["For each recipient: allowed? build their file, mail a link"]
  R --> S["SENT, PARTIAL or FAILED"]
  R --> B{"Band set?"}
  B -->|"figure left the band"| AL["Alert, once"]
  B -->|"figure back inside"| RC["Recovered, once"]
```

## Journeys

### J1. Set it up

**Where they are.** A report on screen, "Send this regularly".

1. `POST /admin/report-schedules/` with `name`, `reportKey`, `cadence`, `recipientIds`, and perhaps `filters`, `granularity`, `calendar`, `rangeDays` (1 to 3650), `sendAtMinute` (default 360, six in the morning of `reports_timezone`), `dayOfWeek` (Monday when left out), `dayOfMonth` (1 to 28; 1 when left out), `format` (`CSV`, `XLSX`), `anomalyRule` → `201` with `nextRunAt`.
2. `GET /admin/report-schedules/` and `GET /admin/report-schedules/{id}` → with who made it and who gets it, and `lastRun` (`status`, `finishedAt`, `errorKey`, `reason`, `delivered`, `refused`) of the newest finished firing, `null` before the first: a skipped or failed firing shows there, where `lastRunAt` does not move. `anomalyRule` is the alert it holds, or `null`.

**Result.** The first run is the next matching moment. The window is relative: the last `rangeDays` days **ending yesterday**.

**If, and else.**

| What is different                                                      | Answer                                                                                                                                                            | What the person sees                                                                          | Next          |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------- |
| None yet                                                               | `200`, empty                                                                                                                                                      |                                                                                               |               |
| Unknown report, or not theirs                                          | `404 report.unknown_report`                                                                                                                                       |                                                                                               |               |
| A bad filter                                                           | `400 report.unknown_filter` / `filter_invalid` / `filter_required`                                                                                                |                                                                                               |               |
| A grouping it lacks                                                    | `400 report_schedule.unsupported_granularity`                                                                                                                     |                                                                                               |               |
| No recipient                                                           | `400 REQUEST_VALIDATION` (or `report_schedule.no_recipients`)                                                                                                     |                                                                                               |               |
| A recipient who may not run it in this organization, or does not exist | `400 report_schedule.recipient_not_permitted`, all of them in `details.recipients [{userId, name}]`                                                               | Their names; the id of an account that is no person of the organization                       | Remove them   |
| Same recipient twice                                                   | `201`                                                                                                                                                             | Counted once                                                                                  |               |
| A recipient of another organization who holds the right there          | `400 report_schedule.recipient_not_permitted`                                                                                                                     | The right counts only as held in the schedule's organization (Seen as a product, 4)           | Remove them   |
| The same schedule exists, under any name                               | `409 report_schedule.duplicate`, by its name, with `details.schedule {id, name}` (#358)                                                                           |                                                                                               | Open that one |
| A weekly body with a day of the month                                  | `201`, the day dropped                                                                                                                                            | The answer shows null                                                                         |               |
| Day 29 to 31                                                           | `400 REQUEST_VALIDATION`                                                                                                                                          |                                                                                               | 28            |
| A band on a report with nothing to watch                               | `400 report_schedule.anomaly_not_supported`                                                                                                                       | Three reports have figures to watch: revenue over time, returns by reason, delivery analytics |               |
| A wrong band                                                           | `400 report_schedule.anomaly_unknown_metric`, `…_unknown_comparison`, `…_unknown_re_alert`, `…_unknown_field`, `…_band_invalid`, `…_band_empty`, `…_rule_invalid` | Which part; a wrong figure is told the ones it may be, by name                                |               |
| Second click                                                           | `409`                                                                                                                                                             | The first is there                                                                            |               |
| Session expired                                                        | `401`                                                                                                                                                             |                                                                                               |               |

**What else changes.** Nobody is told they were made a recipient. No audit entry is written. **Can it be taken back.** J3.

### J2. It arrives, or it does not

**Where they are.** A recipient's mailbox; later, the schedule's history.

1. The sweep claims the due moment once and moves `nextRunAt`. The creator's right is asked again, in the schedule's organization: gone, or no longer a member there → the schedule is **switched off** and `report_schedule.disabled` goes to the organization's ops inbox (the instance's where it has none) and to its people who hold the report's permission; at the root, to the ops inbox.
2. For each recipient: their right is asked in the schedule's organization; their own export is built by the firing itself, with the report's impersonal columns only; `report_schedule.delivered` goes to their address in their language, with a download link.
3. They click: the link is the panel's page `<ADMIN_APP_URL>/data/exports/download/<token>` (#349). The panel signs them in, or refreshes their session, and fetches `GET /admin/exports/download/{token}`, for that person only and for the retention days. Without `ADMIN_APP_URL` the link is the API's own, `<PUBLIC_APP_URL>/admin/exports/download/<token>`, and works only in a browser already signed in to the back office.
4. `GET /admin/report-schedules/{id}/runs` → the last 50, paged: `SENT`, `PARTIAL`, `FAILED`, `SKIPPED`, how many delivered and refused, and why: `reason` in the reader's language with its `reasonKey` and `reasonParams` (#349).

**If, and else.**

| What is different                                     | What happens                                                                                           | Who knows                                                               |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| A recipient lost the right, or left the organization  | refused, the others get theirs: `PARTIAL`                                                              | administrators by `report_schedule.failed`; the recipient hears nothing |
| Every one refused                                     | `FAILED`; stays on, tries again at the next moment                                                     | administrators, every time                                              |
| A recipient **may** see the report's personal columns | delivered, without them: a scheduled file never carries personal columns (Seen as a product, 1)        |                                                                         |
| Not signed in when clicking                           | The panel's sign-in, then the file. Without `ADMIN_APP_URL`: `401`, a bare answer                      | They sign in, and click again where the link is the API's               |
| Forwarded to a colleague                              | `403 transfer.download_refused`                                                                        |                                                                         |
| After the retention days                              | `404 transfer.download_expired`                                                                        |                                                                         |
| A recipient with no email, only a phone               | the event is an email event; _unverified_ what is sent                                                 |                                                                         |
| No rows                                               | `SENT`, a file with a header                                                                           |                                                                         |
| A recipient whose right covers only their own records | their own figures, or refused                                                                          | Each file can differ                                                    |
| The report's module is off                            | `SKIPPED`, stays on                                                                                    | nobody                                                                  |
| The worker was down for days                          | each missed moment fires, five minutes apart, **with the window ending yesterday of the day it fires** | the same mail several times                                             |
| Email is down                                         | counted as delivered; the log of [messages](../14-messaging/delivery-log-and-tracking.md) tells        | `SENT`                                                                  |
| The creator's account is deleted                      | its schedules are deleted with it (foreign key, cascade)                                               | nobody, the recipients included                                         |

**The band.** After delivery, the creator's figures for the window are compared with the previous period or year. Outside the band: every recipient who still may run the report in the schedule's organization **and whose own run reaches the creator's figure** gets `report_schedule.anomaly`, **once**; while it stays outside, silence. Back inside: the same people get `report_schedule.recovered`, once, and the alert is armed again. No baseline, or a baseline of zero: nothing. It is evaluated once, with the **creator's** scope: a recipient with an `:own` grant under a creator who sees every row, or one organization under a creator who sees all, gets their own file but no alert (Seen as a product, 3 and 5).

### J3. Change, pause, end

1. `PUT /admin/report-schedules/{id}` → the whole schedule again, recipients replaced → `200`. `nextRunAt` is recalculated; a switched-off one stays off.
2. `PATCH /admin/report-schedules/{id}/enabled` `{ enabled }` → `200`. Off: "switched off by an operator". On: counted from now.
3. `DELETE /admin/report-schedules/{id}` → `204`, with its history.

| What is different                                                           | Answer                                                                  | What happens                                                                                                |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Another organization's, and they read its report in every organization      | `403 report_schedule.of_another_organization` (#79)                     | The list says whose it is (`organization {id, name}`): act in that organization to change it                |
| Another organization's that they may not read, or a report they may not run | `404 report_schedule.not_found`                                         |                                                                                                             |
| A field left out of the PUT                                                 | `200`, back to its default                                              | A partial edit loses the rest: six in the morning, CSV. The band stays: only `anomalyRule: null` removes it |
| A recipient lost the right meanwhile                                        | `400 report_schedule.recipient_not_permitted`                           | Nothing else can be edited until they are removed                                                           |
| It becomes equal to another                                                 | `409 report_schedule.duplicate`                                         |                                                                                                             |
| The report is no longer installed                                           | its creator may read, pause and delete; others `404`; enabling is `404` |                                                                                                             |
| Two people edit                                                             | the last wins                                                           | No warning; the creator's rights still carry it                                                             |
| A run is in progress                                                        | that run sends to the old list                                          |                                                                                                             |
| Enabled while its creator lacks the right                                   | `409 report_schedule.creator_lacks_right` (#349)                        | It stays off: somebody who holds the right makes a new one                                                  |

**Can it be taken back.** Pausing, yes. Deleting, no. What was mailed stays mailed; the links die with the files.

## Seen as a product

1. **Fixed (F-256):** a firing asks for the impersonal columns only (`impersonalColumnKeys(def)`) with no reason, so a recipient holding the personal-column right gets the file (`src/services/reports/schedule.service.ts`).
2. **Fixed (F-248):** the firing builds the file itself with `enqueue: false`, so a queue worker cannot claim the job first (`src/services/reports/schedule.service.ts`).
3. **Fixed (F-573):** on `RECOVERED`, `evaluateAndAlert` sends the new event `report_schedule.recovered` once, deduplicated per run and recipient, to the audience the alert reached (`src/services/reports/schedule.service.ts`, `src/services/notifications/events/report.events.ts`).
4. **Fixed (F-081):** recipients are checked through `grantsInOrganization`, at save and at every firing, which is empty for anyone who is not an active member of the schedule's organization (`src/services/reports/schedule.service.ts`).
5. **Fixed (F-082):** the alert goes only to recipients for whom `reachesCreatorsFigure` holds, so a narrower scope is not sent the creator's figure (`src/services/reports/schedule.service.ts`, `evaluateAndAlert`).
6. **Fixed (#349):** the link goes to the panel where `ADMIN_APP_URL` says where it is (`src/services/reports/schedule.service.ts` `collectLink`); without it, to the API itself, where a person not signed in gets an error body.
7. No audit for creating, changing or deleting a standing disclosure, while export schedules write it. Checked: no `recordAudit` in the service or controller.
8. **Fixed in part (#349):** why a schedule stopped and why a run was skipped are keys with params and a text in the reader's language. What went wrong per recipient is still one English sentence with their addresses (`transfer.schedule.reason.other`, `detail`).
9. Nobody learns they were added, and a recipient cannot unsubscribe: they must ask someone with the report's right. Checked: no such operation.
10. **Fixed (#356):** the list, the open and the runs read one reach, the schedule's own report's: a schedule of another organization is shown and opens where this operator reads that report over every organization, and neither where they do not (the list showed it by the widest reach any report gave). Changing, switching and deleting stay inside the operator's own organization, and say so with a 403 (`requireOwnSchedule`, `listSchedulesFor`, src/services/reports/schedule.service.ts).

## Operations told here

| Operation                                    | Journey | Scenario                                                                                                |
| -------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------- |
| `GET /admin/report-schedules/`               | J1      | [scenario](../../endpoints/scenarios/admin-report-schedules/GET_admin_report-schedules.md)              |
| `POST /admin/report-schedules/`              | J1      | [scenario](../../endpoints/scenarios/admin-report-schedules/POST_admin_report-schedules.md)             |
| `GET /admin/report-schedules/{id}`           | J1      | [scenario](../../endpoints/scenarios/admin-report-schedules/GET_admin_report-schedules_id.md)           |
| `GET /admin/report-schedules/{id}/runs`      | J2      | [scenario](../../endpoints/scenarios/admin-report-schedules/GET_admin_report-schedules_id_runs.md)      |
| `PUT /admin/report-schedules/{id}`           | J3      | [scenario](../../endpoints/scenarios/admin-report-schedules/PUT_admin_report-schedules_id.md)           |
| `PATCH /admin/report-schedules/{id}/enabled` | J3      | [scenario](../../endpoints/scenarios/admin-report-schedules/PATCH_admin_report-schedules_id_enabled.md) |
| `DELETE /admin/report-schedules/{id}`        | J3      | [scenario](../../endpoints/scenarios/admin-report-schedules/DELETE_admin_report-schedules_id.md)        |
