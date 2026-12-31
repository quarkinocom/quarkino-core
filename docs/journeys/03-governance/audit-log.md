# The audit log

The instance's own record of who did what. Somebody comes here with a question that has a name or a date in it: who
gave this role, what did this operator do on Tuesday, what was done during that support visit. It is read only, and
nobody can edit or delete a row through the API.

## Who, and what must be true first

- **Operator** with `audit:read` (`audit.list`, `audit.view`).
- At root, or with the grant in its `@all_orgs` form, they read everything; inside an organisation, the rows written while
  acting in it. The organisation of a row is the one the **request acted in**, not the one its target belongs to.
- Rows are written best effort: a failed audit write never undoes the act, and an action that no code declared is not
  written at all [src/services/audit/audit.service.ts]. Absence of a row is weak evidence.
- What is **not** audited, met in this folder: labels put on and taken off; remarks written, edited and deleted; saved views; reads.

## The map

```mermaid
flowchart LR
  Q["A question"] --> L["GET /admin/audit-logs/"]
  L -->|"actor, action, target type, dates"| L
  L --> ONE["GET /admin/audit-logs/{id}"]
  ONE -->|"impersonatorId"| V["15-data-support: support visits"]
  ONE -->|"a value is asked for"| H["Change history of the target"]
  L -->|"as a file"| X["15-data-support: export system.audit_logs"]
```

## Journeys

### J1. Find who did it

**Where they are.** _System → Audit_, newest first.

1. → `GET /admin/audit-logs/` with any of `actorId`, `action`, `targetType`, `targetId`, `createdFrom`, `createdTo`
   (half-open; Jalali days with `dateCalendar=persian`), `page`, `pageSize` (100 at most) → rows with actor, action (the code, and `actionLabel`
   its name in their language, #20 D14), target type and id, metadata, time.
2. They narrow: the actor is picked from the operators' list (02-people); the action and the kind of record
   from `GET /admin/audit-logs/actions`, which lists what this instance records, each action with its
   name in their language (`actionLabels`).
3. They open a row → `GET /admin/audit-logs/{id}` → the same, plus `organizationId`. Experimental. An act done in a support visit
   names the operator behind it (`impersonator`), here and in the list.
4. A row says _that_ a setting or a role changed. For _from what to what_ they go to [change history](change-history.md).

**Result.** A name, a time and what the code chose to say about it.

**If, and else.**

| What is different                                    | Answer                                                                   | What they see                                                                                                         | What next                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Nothing matches                                      | 200, empty                                                               | "Nothing recorded", not "nothing happened"                                                                            | Widen the dates                                 |
| `pageSize=500`                                       | 400                                                                      | A client fault                                                                                                        | 100                                             |
| They have the **record** and ask what was done to it | 200, with `targetId` (and `targetType`, since two types may use one key) | Everything done to it, newest first                                                                                   | The record's own history says from what to what |
| They search a word                                   | —                                                                        | No free text                                                                                                          | Export and search the file                      |
| A row of another organisation                        | 404 `audit.log_not_found`                                                | "That audit entry does not exist"                                                                                     | Act at root                                     |
| The organisation was deleted                         | 200 at root                                                              | Its rows have moved to root                                                                                           | —                                               |
| The actor was erased                                 | 200                                                                      | An actor with no name                                                                                                 | Draw "a deleted account"                        |
| The actor is nobody                                  | 200, null                                                                | The system (a sweep, a job)                                                                                           | Draw "system"                                   |
| The actor is a service client                        | 200, the client's name as the actor's (#349)                             | "Warehouse sync"                                                                                                      | [Service clients](service-clients.md)           |
| Metadata of an unknown shape                         | 200                                                                      | JSON                                                                                                                  | Show it as text, left to right                  |
| Many rows arrive while paging                        | 200                                                                      | Rows shift to the next page                                                                                           | Fix `createdTo` when the search begins          |
| Another language                                     | 200                                                                      | Each row's `actionLabel` names its action in their language, with `actionLabelKey` (#20 D14); `action` stays the code | —                                               |

**What else changes.** Nothing; reading the log is not itself logged.

**Order and time.** Rows appear after the act, usually within it. A bulk action writes **one** row naming the records it applied to
and those that failed ([bulk actions](bulk-actions.md)).

**Can it be taken back.** Nothing to take back.

### J2. Hand the record to somebody outside

**Where they are.** An auditor asks for March.

1. The panel offers _Export_, which is the exporter `system.audit_logs` of 15-data-support under `audit.export`. It takes the list's filters, `targetType` with `targetId` for one record's history among them.
2. Without `users.personal.export` the columns actor, impersonator and metadata are left out, which is most of what an auditor wants:
   say so before they press.

**Result.** A file, made by a job. **If, and else.** Told in 15-data-support. **What else changes.** The export is audited there.
**Order and time.** The file is a picture of the moment the job read. **Can it be taken back.** No.

## Seen as a product

1. **Fixed (#222):** `targetId` answers "what was done to this record", in the reader's reach.
2. **Fixed (F-039):** the acts of [organisations](organizations.md) and [members](organization-members-and-invitations.md) are here,
   under `organization.*`; a member's and an invitation's are in the log of the company they concern.
3. **Fixed (#222):** `GET /admin/audit-logs/actions` is the catalogue. It gives the codes, and `actionLabels` each with the name a row of the log has in the reader's language (#368).
4. Retention of this log is not told on this surface: `_unverified_` how long rows live.
5. The row's organisation is where the operator stood. A root operator's change to a company's data is invisible to that company's
   administrator (checked).
6. **Partly fixed (#222):** the list names the acting operator of a visit. The organisation is still only in the by-id answer.

## Operations told here

| Operation                       | Journey | Scenario document                                                                         |
| ------------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `GET /admin/audit-logs/`        | J1      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_audit-logs.md)         |
| `GET /admin/audit-logs/actions` | J1      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_audit-logs_actions.md) |
| `GET /admin/audit-logs/{id}`    | J1      | [scenario](../../endpoints/scenarios/admin-observability/GET_admin_audit-logs_id.md)      |
