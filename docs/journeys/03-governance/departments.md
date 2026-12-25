# Departments

A department is a team inside an organisation: sales, support, accounts. It is a **scope**, not a
role: a role says what a person may do, and a department says where they do it. The helpdesk routes
its conversations to departments (D-011), and other parts of the back office may later do the same.
The kernel keeps the record small: a key, a name in each language, whether it is open, its order, and
who is on it. What a module needs to know about a team (hours, an offline address) lives in that
module's own table.

## Who, and what must be true first

- **Operator** acting in the organisation (`X-Organization`, or root with no header) whose role grants
  `departments:manage`. The permissions are `departments.list`, `.view`, `.create`, `.edit` and
  `.destroy`. Out of the box only `super_admin` and `developer` hold it; an organisation's own lead
  needs a role that grants it.
- Every read and write is narrowed to the acting organisation
  [src/repositories/department/department.repository.ts]. Another organisation's team is the same
  404 `department.not_found` as a missing one.
- **A member must already belong to the organisation**: an active membership, in force (not
  suspended, not past its end date). A team does not make anybody a member.
- No feature switch: departments are in the kernel. The demo instance has two teams in root, sales
  and support.

## The map

```mermaid
stateDiagram-v2
  [*] --> Open: POST /admin/departments/
  Open --> Closed: PATCH isActive false
  Closed --> Open: PATCH isActive true
  Open --> [*]: DELETE (no row refers to it)
  Closed --> [*]: DELETE (no row refers to it)
  Open --> Open: members added, a lead named, members removed
```

## Journeys

### J1. An operator sets up the organisation's teams

**Where they are.** The organisation's screen, on its Teams tab. The list is empty on a new
organisation.

1. The list loads → `GET /admin/departments/` → `departments` by `sortOrder` then `key`, each with
   `memberCount`, and the page meta. `isActive=true` or `false` narrows it.
2. They add a team → `POST /admin/departments/` with `key` (lower snake case, `^[a-z][a-z0-9_]{0,63}$`),
   `name` in at least one language, and optionally `description`, `isActive` and `sortOrder` → 201
   with the team.
3. They open it → `GET /admin/departments/{id}` → the team as stored.
4. They rename it, close it or move it → `PATCH /admin/departments/{id}` with only the fields that
   change → 200 with the team.

**Result.** The team exists in this organisation only, with no members yet.

**If, and else.**

| What is different                                            | Answer                                          | What they see                       | Next                             |
| ------------------------------------------------------------ | ----------------------------------------------- | ----------------------------------- | -------------------------------- |
| The key is taken in this organisation                        | 409 `department.key_taken`                      | The key field marked, with the key  | Another key                      |
| The same key in another organisation                         | 201                                             | Nothing: keys are per organisation  |                                  |
| A key with capitals or a space                               | 400 on `key`                                    | The field marked                    | Fix it                           |
| No name in any language                                      | 400 on `name`                                   | The field marked                    | Give one                         |
| A team of another organisation, by its id                    | 404 `department.not_found`                      | Not found                           | Back to the list                 |
| No `departments:manage`                                      | 403                                             | The tab is not offered              | Ask for the permission           |
| A second click on create                                     | 409 `department.key_taken`                      | The team made by the first is there | Open it                          |
| Closing a team that holds open helpdesk conversations        | 409 `department.has_open_work`, naming how many | "N open conversations"              | Name `reassignTo`, or close them |
| Closing it with `reassignTo` another active team             | 200; the conversations moved there              | The team closed                     | —                                |
| `reassignTo` an inactive or foreign team, or without closing | 422 `department.reassign_target_invalid`        | The field marked                    | Another team                     |

**What else changes.** Audit rows `department.create` and `department.update` (with the fields that
changed, and on a close with `reassignTo` where the open work went and how much), in the
organisation. No notification. Taking somebody off a team states `kernel.membership.changed`, so the
helpdesk gives back what they may no longer work (#182 C8, [routing](../15-data-support/helpdesk-routing.md)).

**Order and time.** Two operators renaming one team: the last write wins, and both are audited.

**Can it be taken back.** A rename or a close is undone by another PATCH. A key change is also a
PATCH, and anything that stored the old key (an integration, a saved filter) must follow it.

### J2. An operator puts people on a team and names its lead

**Where they are.** A team's page, with its member list.

1. The list loads → `GET /admin/departments/{id}/members` → leads first, each member with their
   name, `isLead`, `membershipStatus` and `inForce`, so a member whose membership has lapsed shows as
   such without a second call.
2. They add a person → `POST /admin/departments/{id}/members` with `userId` and optionally `isLead`
   → 201 with the member.
3. They name or unname the lead → `PATCH /admin/departments/{id}/members/{userId}` with `isLead` → 200.
4. They take a person off → `DELETE /admin/departments/{id}/members/{userId}` → 204.

**Result.** The person is on the team; their membership of the organisation is unchanged.

**If, and else.**

| What is different                                | Answer                                                   | What they see         | Next                    |
| ------------------------------------------------ | -------------------------------------------------------- | --------------------- | ----------------------- |
| The person is not an active member in force here | 422 on `userId`, `department.member_not_in_organization` | The picker marks them | Invite them first       |
| Already on the team                              | 409 `department.already_a_member`                        | They are in the list  | Change their lead flag  |
| Not on the team (PATCH or DELETE)                | 404 `department.member_not_found`                        | Not found             | Refresh the list        |
| A team of another organisation                   | 404 `department.not_found`                               | Not found             | Back to the list        |
| Two leads                                        | 200                                                      | Both marked lead      | A team may have several |

**What else changes.** Audit rows `department.member_add`, `department.member_update` and
`department.member_remove`. The person is told nothing.

**Order and time.** A person's place on a team stands on their membership. Removing the membership
(`DELETE /admin/organizations/{id}/members/{userId}`, [the members journey](organization-members-and-invitations.md))
takes their places on that organisation's teams in the same transaction, and so does the grant sweep
when a membership expires. A suspended membership keeps its places; the list shows `inForce: false`.

**Can it be taken back.** Adding them again; nothing else is kept.

### J3. An operator deletes a team

**Where they are.** A team's page.

1. They delete it → `DELETE /admin/departments/{id}` → 204. Its members go with it; their
   memberships stay.

**If, and else.**

| What is different                 | Answer                                 | What they see                      | Next                          |
| --------------------------------- | -------------------------------------- | ---------------------------------- | ----------------------------- |
| A record still refers to the team | 409 `department.in_use` with the count | How many records still point at it | Close it instead (`isActive`) |
| Already deleted, or another org's | 404 `department.not_found`             | Not found                          | Back to the list              |

**What else changes.** Audit row `department.delete`.

**Order and time.** The delete locks the team's row and counts what refers to it in the same
transaction, so a record pointed at it while the delete runs is either counted or waits.

**Can it be taken back.** No. Closing the team is the reversible choice.

## Seen as a product

1. A team is offered nowhere a customer sees; it is a back-office scope.
2. There is no bulk add: putting twenty people on a team is twenty calls.
3. A person is not told they were put on a team. The helpdesk will tell them through its own work
   queue.
4. A person's teams are in their data export (`organizations.departments`), by key and name, never
   the other members.

## Operations told here

| Operation                                         | Journey | Scenario document                                                                                     |
| ------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /admin/departments/`                         | J1      | [scenario](../../endpoints/scenarios/admin-departments/GET_admin_departments.md)                      |
| `POST /admin/departments/`                        | J1      | [scenario](../../endpoints/scenarios/admin-departments/POST_admin_departments.md)                     |
| `GET /admin/departments/{id}`                     | J1      | [scenario](../../endpoints/scenarios/admin-departments/GET_admin_departments_id.md)                   |
| `PATCH /admin/departments/{id}`                   | J1      | [scenario](../../endpoints/scenarios/admin-departments/PATCH_admin_departments_id.md)                 |
| `DELETE /admin/departments/{id}`                  | J3      | [scenario](../../endpoints/scenarios/admin-departments/DELETE_admin_departments_id.md)                |
| `GET /admin/departments/{id}/members`             | J2      | [scenario](../../endpoints/scenarios/admin-departments/GET_admin_departments_id_members.md)           |
| `POST /admin/departments/{id}/members`            | J2      | [scenario](../../endpoints/scenarios/admin-departments/POST_admin_departments_id_members.md)          |
| `PATCH /admin/departments/{id}/members/{userId}`  | J2      | [scenario](../../endpoints/scenarios/admin-departments/PATCH_admin_departments_id_members_userId.md)  |
| `DELETE /admin/departments/{id}/members/{userId}` | J2      | [scenario](../../endpoints/scenarios/admin-departments/DELETE_admin_departments_id_members_userId.md) |
