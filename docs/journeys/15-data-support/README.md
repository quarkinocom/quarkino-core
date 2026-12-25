# Data in and out, reports, and cases

Three pieces of back-office work that share little but their place in the menu. **Cases** are applications and requests people make against a published entry, with their documents, and the desk that works them. **Transfers** take lists out as files and bring files back in. **Reports** answer prepared questions with figures, notes and standing deliveries. Transfers and reports share one machine: every file, whichever way it goes, is a row in one job table.

## Who takes part

| Who                             | What they do here                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Visitor                         | Follows a case with its code and an email, when the content type allows it                              |
| Signed-in customer              | Applies, answers, hands in documents, reads the outcome                                                 |
| Case officer                    | `cases.list`, `cases.view`, `cases.process`, `cases.edit`: the queue, the decision, the documents       |
| Operator who takes data out     | The export permission **and** the list scope of the list, and a second one for columns that name people |
| Operator who brings data in     | The write permission of the importer                                                                    |
| Operator with `settings:manage` | Export destinations                                                                                     |
| Report reader                   | The permission of each report; another to open the records behind a figure                              |
| Report recipient                | Somebody who may run the report; gets their own file by email                                           |
| Supervisor                      | `supervision.list`: another operator's cases and export quota                                           |
| The worker                      | Builds export files and heavy reports; every five minutes fires schedules; hourly removes old files     |

## The map

```mermaid
flowchart TD
  OC["Own cases"] --> CD["Case documents"]
  OC --> DESK["Case desk"]
  CD --> DESK
  LIST["Any back-office list"] --> EX["Exporting a list"]
  PRE["Export presets"] --> EX
  EX -->|"edit the file"| IM["Imports"]
  IM --> LIST
  DEST["Export destinations"] --> SCH["Export schedules"]
  SCH -->|"makes a job each night"| EX
  REP["Reading reports"] --> AN["Report annotations"]
  REP -->|"takes the table away"| EX
  RS["Report schedules"] -->|"one file per recipient"| EX
  REP --> RS
```

## The states its records move through

| Record               | States                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Case                 | Whatever the content type lists: an initial one, those that wait for the customer, those with an officer, terminal ones. Only listed moves are allowed |
| Case document        | Pending → approved or rejected, and again; a new upload is a new document                                                                              |
| Transfer job, export | `QUEUED` → `RUNNING` → `READY`, `FAILED` or `CANCELLED`. A ready file is later purged; the row stays                                                   |
| Transfer job, import | `QUEUED` → `PREVIEWED` → `RUNNING` → `READY` or `FAILED`; back to `PREVIEWED` by a new preview                                                         |
| Export schedule      | Enabled, disabled (by a person, or because its creator lost a right)                                                                                   |
| Export schedule run  | `PENDING` → `DELIVERED`, `SKIPPED`, `FAILED`                                                                                                           |
| Report run, heavy    | `queued` → `running` → `ready` or `failed`; forgotten after six hours                                                                                  |
| Report schedule      | Enabled, disabled                                                                                                                                      |
| Report schedule run  | `PENDING` → `SENT`, `PARTIAL`, `FAILED`, `SKIPPED`                                                                                                     |

## Rules that hold everywhere here

- **A thing one may not run does not exist.** A forbidden exporter, importer or report answers the same 404 as a misspelt one, and is missing from the catalogue and the menu by the same function.
- **A job belongs to one person.** Nobody else reads its state, cancels it or collects its file; not even an administrator.
- **Rights are asked when it runs, not only when it is asked for**, for exports, report files and both kinds of schedule. Imports are the exception: their write right is asked at upload only.
- **A column that names a person needs a second right and a written reason**, recorded on its own in the [audit log](../03-governance/audit-log.md).
- **Amounts are whole minor units with a currency beside them**; nothing is converted or added across currencies.
- **Headers are English labels** in every language.
- **Days** of schedules and reports begin in `reports_timezone`; months follow `instance_calendar`.
- **Switches.** `cases` (on; needs `forms`) hides everything about cases. `scheduled_exports` (off) stops creating and firing export schedules, not reading or deleting them. Exports, imports and reports have no switch. [Features](../04-instance/features.md).
- **Metering.** 30 an hour for each operator, counted together over list exports and report exports; 6 uploads and 12 applies a minute for imports.

## What to look at first

The journeys end in "Seen as a product". Four of those findings stop a whole job, and each was read in the code and not tried on a running instance:

1. A file exported from the panel has no link to collect it ([exporting a list](exporting-a-list.md)).
2. Any mistake in an import file is an unexplained `500` ([imports](imports.md)).
3. An import can do what its operator may not do in the panel: publish an entry, disable an account ([imports](imports.md)).
4. A scheduled report never reaches the people with the widest rights ([report schedules](report-schedules.md)).

## Neighbours

- [Form answers and their export](../08-engagement/README.md), [entries](../06-editorial/README.md), [catalogue](../09-catalogue/README.md), [orders](../11-order-desk/README.md): the lists that are exported and imported.
- [Saved views](../03-governance/saved-views.md), [bulk actions](../03-governance/bulk-actions.md), [change history](../03-governance/change-history.md), [remarks](../03-governance/remarks.md).
- [A person's own data](../02-people/privacy-and-retention.md): the copy a person asks for about themselves is told there, not here.
- [Messages](../14-messaging/README.md): the notices named here. [Dashboard](../04-instance/dashboard.md): the widgets.
- Money and plans behind the figures: [13-money](../13-money/README.md). [The folder list](../README.md).

## Files

| File                                                     | What it tells                                           | Operations |
| -------------------------------------------------------- | ------------------------------------------------------- | ---------- |
| [own-cases.md](own-cases.md)                             | A person applies, answers and follows                   | 6          |
| [case-documents.md](case-documents.md)                   | Papers: handed in, opened once, approved or rejected    | 8          |
| [case-desk.md](case-desk.md)                             | Officers find, take, decide and explain                 | 4          |
| [exporting-a-list.md](exporting-a-list.md)               | A list becomes a file; jobs, downloads, the quota       | 7          |
| [export-presets.md](export-presets.md)                   | A personal choice of columns                            | 5          |
| [export-destinations.md](export-destinations.md)         | A bucket outside, and its key                           | 5          |
| [export-schedules.md](export-schedules.md)               | A file every night                                      | 6          |
| [imports.md](imports.md)                                 | Upload, preview, apply                                  | 6          |
| [reading-reports.md](reading-reports.md)                 | Figures, the records behind them, the table as a file   | 5          |
| [report-annotations.md](report-annotations.md)           | Notes on a period                                       | 3          |
| [report-schedules.md](report-schedules.md)               | Reports by email, and a band to watch                   | 7          |
| [helpdesk-own-tickets.md](helpdesk-own-tickets.md)       | A signed-in requester asks, follows, replies and solves | 9          |
| [helpdesk-guest-tickets.md](helpdesk-guest-tickets.md)   | A guest asks, and answers through an emailed link       | 7          |
| [helpdesk-canned-replies.md](helpdesk-canned-replies.md) | The answers a team keeps and sends again                | 4          |
| [helpdesk-widgets.md](helpdesk-widgets.md)               | A chat widget: its sites, its visitors, its secret      | 6          |
| [helpdesk-widget-chat.md](helpdesk-widget-chat.md)       | A visitor chats through a widget, ends and rates it     | 15         |
| [helpdesk-bans.md](helpdesk-bans.md)                     | A moderator bans a visitor, its address or its /64      | 3          |
