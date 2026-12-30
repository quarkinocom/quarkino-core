# Case desk

Where officers work: find the cases that wait, take one, read it, move it on, and explain why. The machine behind it is the content type's own list of statuses and permitted moves; the desk only offers what that list allows.

## Who, and what must be true first

- **Officer**: `cases.list`, `cases.view`, `cases.process` (move and assign). `cases:manage` and the shipped role **support** hold all; `cases:author` reads but does not process.
- **Supervisor**: `supervision.list`, to filter the list by somebody else's `ownerId`.
- **Organisation**: the list shows the cases of the organisation acted in. The detail and the writes follow the reach of the permission, so an officer holding `cases.view:all_orgs` can open by address what the list does not show [src/repositories/case/case.repository.ts, src/controllers/case/admin-case.controller.ts]. A case is in the organisation of the entry it is about; cases opened before that change stay in the root organisation ([own cases](own-cases.md), Seen as a product 3).
- **Switch** `cases`. Screens: `/engagement/cases`, `/engagement/cases/{id}`; widgets "Open cases", "Documents to review", "Recent cases".

## The map

```mermaid
flowchart TD
  B["Badge: open cases (submitted, not terminal)"] --> L["GET /admin/cases/"]
  S["Panel search by code or email"] --> D
  L --> D["GET /admin/cases/{id}"]
  D --> A["Assign"]
  D --> P["Documents: open, approve, reject"]
  D --> ST{"Move to a status"}
  ST -->|"unknown word"| E1["400 case.invalid_status"]
  ST -->|"not from here"| E2["409 case.invalid_transition"]
  ST -->|"the same"| E3["400 already in that status"]
  ST -->|"allowed"| OK["Timeline, notice, audit"]
  OK -->|"awaits the customer"| C["The applicant edits and submits again"]
  C --> L
  OK -->|"terminal"| END["Leaves the badge"]
```

## Journeys

### J1. An officer takes the next case and asks for more

**Where they are.** The panel, badge "Cases 4".

1. `GET /admin/cases/?status=submitted&assignedToId=…&sort=createdAt` → rows with code, status, `ownerEmail`, `entryTitle`, `typeKey`, `form` (`id`, `slug`, `title`), `assignee`. Newest first when nothing is asked. Other filters: `contentTypeId`, `q` (part of the code), `ids`, `label` (only the cases carrying that label), dates of creation, change and submission in the calendar the operator reads (`dateCalendar`). Drafts the applicant never submitted are in the list too; the badge does not count them.
2. They open one: `GET /admin/cases/{id}` → the applicant (`ownerEmail`, and `ownerUserId` to open their account), the answers (`data`, as keys of the form; the labels are in the form, which `form` names by `id`, `slug` and `title`: the one the type names today, since a case keeps none of its own; null where it names none, or another organisation's), the papers, the timeline with who did what, `statuses` (all of the type, in order), `editableByCustomer`, and `labels` beside the case (key, name, colour, when) for the labels the officer may use.
3. "Take it": `POST /admin/cases/{id}/assign` `{assigneeId: <me>}` → 200. "Give it to…": `GET /admin/cases/{id}/assignees` → the people the assignment accepts for this case, by name (#349); it asks `cases.process` like the assignment.
4. They read the papers ([case documents](case-documents.md) J2).
5. Something is missing: `PATCH /admin/cases/{id}/status` `{status: "needs_info", note: "Your address abroad, please"}` → 200. `editableByCustomer` becomes true when the type lists that status; the panel should say so before the click.

**Result.** The case is with the applicant, with a reason.

**If, and else.**

| What is different                                                   | Answer                                                                                                                  | What the officer sees                                                         | What next                                                      |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------- |
| No cases                                                            | 200, empty                                                                                                              | "Nothing waits"                                                               | —                                                              |
| `ownerId` of another person, without supervision                    | 403 `authz.supervision_required`                                                                                        | Told which right is missing                                                   | Use the panel search by email instead                          |
| `q` with an email                                                   | 200, empty                                                                                                              | Looks like "no case"                                                          | `q` reads only the code; the panel-wide search reads the email |
| A status word that does not exist in any type                       | 200, empty                                                                                                              | —                                                                             | There is no list of all statuses; each type has its own        |
| Case of another organisation, or deleted                            | 404 `case.case_not_found`                                                                                               | —                                                                             | —                                                              |
| Assign to somebody who cannot manage cases, is disabled, or no such | 400 `case.the_assignee_must_be_an_admin`                                                                                | —                                                                             | Choose from `…/assignees`; an author does not count            |
| Assign to somebody whose rights are in another organisation         | 400 `case.the_assignee_must_be_an_admin`: the right is asked in the case's organisation, or held for every organisation | —                                                                             | They could not open the case                                   |
| Assign what is already mine, or twice                               | 200, a second `assigned` row each time                                                                                  | —                                                                             | —                                                              |
| Assign `null`                                                       | 200, unassigned                                                                                                         | —                                                                             | —                                                              |
| Move: unknown status                                                | 400 `case.invalid_status`                                                                                               | —                                                                             | Panel bug: offer only `statuses`                               |
| Move not allowed from here                                          | 409 `case.invalid_transition` with `from` and `to`                                                                      | The panel offered it: the detail gives all statuses, **not** the map of moves | Try another; see "Seen" 3                                      |
| Already there (also: a colleague was faster)                        | 400 `case.the_case_is_already_in_that`                                                                                  | —                                                                             | Read again                                                     |
| The type is no longer a case type                                   | 400 `case.this_case_s_type_is_no`; detail 200 with `statuses: []`                                                       | No buttons                                                                    | **Dead end** until the type is set right                       |
| No grant · not signed in                                            | 403 · 401                                                                                                               | —                                                                             | —                                                              |

**What else changes.**

- Move: timeline `status_changed` (both statuses, note, officer); audit `case.status_changed` (from, to; without the note); `case.status_changed` to the owner by email and inbox: label, code, the bare status word and the officer's `note` (empty when none was written). One message per move: a second request for information is told again.
- Assign: timeline `assigned`, audit `case.assigned`. The new assignee is told nothing, and the timeline row does not show to whom (the id is in metadata the answer does not carry).
- The badge and the widgets follow within a minute.

**Order and time.** No claim and no version. Two officers moving one case at once: both pass the check on the old status, the last write stands, the timeline has both, the applicant gets both messages. Assigning does not lock: anybody may move anybody's case. A move and the applicant's submit at once: the same, the last write stands.

**Can it be taken back.** A move: only by another move the map allows; the message is out. A remark for colleagues is another thing ([remarks](../03-governance/remarks.md)); the `note` here is read by the applicant.

### J2. A supervisor closes forty cases

**Where they are.** The list, filtered to `status=approved`.

1. They select forty and run the bulk action `set_status` ([bulk actions](../03-governance/bulk-actions.md)) → per case: done, or the reason it was not.
2. Each owner gets an **inbox** message only; no email.
3. They label the rest ([labels](../03-governance/labels.md)) and save the filter ([saved views](../03-governance/saved-views.md)).

**Result.** The badge falls. **If, and else.** Cases of different types have different maps: some fail with 409, the others are done. **What else changes.** As one move each, with one audit row each. **Order and time.** A case moved by a colleague in between fails alone. **Can it be taken back.** No bulk undo.

### J3. A colleague leaves; their cases are handed on

1. `GET /admin/cases/?assignedToId=<leaver>` → their cases.
2. One by one: `POST /admin/cases/{id}/assign`. There is no bulk assign.
3. If the account is deleted before that, the cases become unassigned by themselves (the column is emptied by the database); if it is only blocked, they stay with it. No filter finds "unassigned": `assignedToId` takes an id.

**Result.** Every case has a person. **If, and else.** See J1. **What else changes.** Nobody is told. **Order and time.** — **Can it be taken back.** Assign back.

## Seen as a product

1. **Fixed (F-254):** the owner's notice is deduplicated by the timeline event of the move (`case-status-<event.id>`, src/services/case/case-admin.service.ts), so a second request for information, or a second decision, is told again.
2. **Fixed (F-561):** `note` is a variable of `case.status_changed`, its email and inbox copy print it, and the move passes what the officer wrote (`src/services/notifications/events/case.events.ts`, `src/services/case/case-admin.service.ts`).
3. The detail answers the list of statuses without the permitted moves and without which are terminal or with the customer (checked: src/models/case/case.schemas.ts). A screen offers moves that are refused, or must read the content type, which needs another permission.
4. The assignee is not told, and cannot be seen in the timeline (checked).
5. No filter for unassigned, for "answered by the customer", or for the oldest waiting (`submittedAt` can be bounded, not sorted by). After an answer the row only has a new `updatedAt`.
6. Two cases of one person are not shown beside each other; the list has no search by email.
7. Officers cannot correct an answer, open a case for somebody, or add a paper (checked: no such operations).
8. No time limits: nothing measures how long a case waits.
9. The list is always of one organisation, the detail follows the grant (checked); decide for one.

## Operations told here

| Operation                         | Journey | Scenario document                                                                 |
| --------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `GET /admin/cases/`               | J1, J3  | [scenario](../../endpoints/scenarios/admin-cases/GET_admin_cases.md)              |
| `GET /admin/cases/{id}`           | J1      | [scenario](../../endpoints/scenarios/admin-cases/GET_admin_cases_id.md)           |
| `GET /admin/cases/{id}/assignees` | J1, J3  | [scenario](../../endpoints/scenarios/admin-cases/GET_admin_cases_id_assignees.md) |
| `POST /admin/cases/{id}/assign`   | J1, J3  | [scenario](../../endpoints/scenarios/admin-cases/POST_admin_cases_id_assign.md)   |
| `PATCH /admin/cases/{id}/status`  | J1, J2  | [scenario](../../endpoints/scenarios/admin-cases/PATCH_admin_cases_id_status.md)  |
