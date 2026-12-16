# Roles

A role is a named set of capabilities with a rank. An instance has five that the install makes and
any number an owner adds, and giving a person a role is the only way that person comes to be able to
do anything in the back office. This file is about the role itself; giving one to a person is in
02-people, giving one inside an organisation is in
[members and invitations](organization-members-and-invitations.md).

## Who, and what must be true first

- **Operator** with `users:manage`, which delivers `roles.list`, `roles.view`, `roles.create`,
  `roles.edit`, `roles.destroy` and `roles.permit`. The narrower `users:read` delivers none of them.
- **Rank.** A role has a `level`, 0 to 1000. The actor's own level is the highest among the roles they
  hold and that have not expired. A person may act only on roles **strictly below** their own level
  [src/services/authz/guards.ts]. An actor whose only power is a membership inside an organisation
  ranks zero on this surface and can act on no role.
- **Holding.** Nobody grants what they do not hold. The check reads the actor's own capabilities as they
  stood before the request.
- **The floor.** At least one live account must hold `instance:manage` with no end date, if there was one
  before the change.
- **The five system roles**: `developer` (100), `super_admin` (80), `editor`, `fulfillment`, `support`
  (40 each) [src/services/authz/system-roles.ts].
- **Scopes of a grant.** `orders:manage` reaches the acting organisation's rows, `orders:manage@own` only
  the rows the person owns, `orders:manage@all_orgs` every organisation's. A role holds a capability
  once, in one of the three forms.
- No feature switch and no setting changes this surface. Step-up applies to the writes when the
  instance's second-factor policy is `required`.

## The map

```mermaid
flowchart TD
  L["Roles list: GET /admin/roles"] --> D["One role: GET /admin/roles/{id}"]
  L --> N["New role: POST /admin/roles"]
  N -->|"a capability I lack"| X1["403: nobody grants what they lack"]
  N -->|"level at or above mine"| X2["403: outranked"]
  N -->|"201"| D
  C["Vocabulary: GET /admin/roles/capabilities"] --> N
  C --> G
  D --> E["Name, level, order: PATCH"]
  D --> G["Grants, whole set: PUT capabilities"]
  G -->|"last instance administrator"| X3["409: would lock the instance out"]
  G -->|"200: every holder's next request is judged on it"| D
  D --> DEL{"Delete"}
  DEL -->|"system role"| X4["409: never"]
  DEL -->|"somebody holds it"| RE["409 with the number of holders"]
  RE -->|"choose reassignTo"| DEL
  DEL -->|"204"| L
  SYNC["Reference data sync at deploy"] -->|"puts level, order and grants of the five back"| D
```

## Journeys

### J1. Look at which roles there are and what each may do

**Where they are.** The **People** group of the sidebar, _Roles_. The page opens on a table.

1. The table loads → `GET /admin/roles` with `page`, `pageSize`, `sort` (`sortOrder`, `key`,
   `createdAt`, default `sortOrder` then `key`) and a search on key and name → `{ roles, total, page,
pageSize }`. Each row: key, name, description, level, a system mark, its capabilities with their
   scopes, and `userCount`. The screen can draw everything from this one answer; no second call per row.
2. Beside it, the vocabulary → `GET /admin/roles/capabilities` → `{ capabilities: [{ key, owner,
grantedTo, developerOnly }] }`: what this instance's modules make grantable, which of the five roles
   each is delivered with, and which belong to the install tier. Never paged.
3. They open one → `GET /admin/roles/{id}` → `{ role }`, the same shape as the row.

**Result.** They know each role's rank and reach.

**If, and else.**

| What is different                             | Answer                       | What they see                                                                                                                               | What next                                              |
| --------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| A search that finds nothing                   | 200, `roles: []`, `total: 0` | "No role matches"                                                                                                                           | Clear the search                                       |
| A fresh instance                              | 200, the five                | Five rows with the system mark: never an empty table                                                                                        | Make the first custom role                             |
| `pageSize` over the bound, an undeclared sort | 400                          | A client fault: values are refused, never clamped                                                                                           | Send a declared value                                  |
| The id is gone (a colleague deleted it)       | 404 `role.not_found`         | "Role not found"                                                                                                                            | Back to the list                                       |
| A module is off                               | 200                          | Its capabilities are in neither the role nor the vocabulary                                                                                 | They return, with the grant, when it is on             |
| `userCount` is 0 and the role is in daily use | 200                          | A misleading zero: it counts direct assignments only, not memberships and not open invitations, and it counts assignments that have expired | See the organisations' member lists before trusting it |
| Another language                              | 200                          | Names and descriptions as written once, in one language                                                                                     | Nothing: they are not translatable here                |

**What else changes.** Nothing. Reads write no audit row.

**Order and time.** The list is the database's now, the capability set of each person is cached and
busted on each change here, so the list is never behind what is enforced by more than a moment.

**Can it be taken back.** Nothing to take back.

### J2. Make a role for a new kind of work

**Where they are.** On the list; they press _New role_ and get a form: key, name, description, level,
order, and a tree of capabilities with three radio states each.

1. The tree is drawn from `GET /admin/roles/capabilities` (above). A careful screen disables the
   capabilities the operator lacks, using `capabilities` of `GET /admin/me`.
2. They press _Create_ → `POST /admin/roles` with `key` (`^[a-z][a-z0-9_]*$`, 64 at most), `name`, and
   perhaps `description`, `level`, `sortOrder`, `capabilities` → 201 `{ role }`.
3. The screen goes to the role's page and offers the next step: give it to somebody (02-people) or
   invite with it.

**Result.** A role with `isSystem: false`, held by nobody.

**If, and else.** The checks run in this order, so the first that fails is the only one told.

| What is different                                                                    | Answer                                                                                                                                                           | What they see                                      | What next                                                                                                       |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Key with capitals, dashes or a leading digit; a capability that no core schema lists | 400                                                                                                                                                              | The field marked                                   | Correct it                                                                                                      |
| A capability that the schema knows and no composed module declares                   | 422 `role.unknown_capability` with the names                                                                                                                     | "Unknown capability: …"                            | Reload the vocabulary; a module was switched off                                                                |
| The same capability bare and with a scope                                            | 422 `role.capability_granted_twice`                                                                                                                              | The two lines marked                               | Keep one                                                                                                        |
| One of the capabilities is not the operator's own                                    | 403 `role.cannot_grant_capability_you_lack` with the names                                                                                                       | The named lines marked                             | Drop them, or ask somebody who holds them. For a capability **nobody** holds this is a **dead end** (see below) |
| Level at or above the operator's, or left at the default 0 by an operator of level 0 | 403 `role.cannot_act_on_role_at_or_above_your_level`                                                                                                             | "You may not act on a role at or above your level" | Choose a lower level. At level 0 there is none: **dead end** for that operator                                  |
| The key is in use                                                                    | 409 `role.key_already_exists`                                                                                                                                    | The key marked                                     | Choose another                                                                                                  |
| Two people press _Create_ with one key in the same instant                           | The loser meets the database's unique index: no handler turns it into the 409 [src/services/authz/role-admin.service.ts], so it is a server error `_unverified_` | "Something went wrong"                             | Reload: the winner's role is there                                                                              |
| Second click, or a retry after a lost answer                                         | 409 `role.key_already_exists`                                                                                                                                    | An error over a thing that succeeded               | Reload the list; the role is there. The panel should look before it says "failed"                               |
| Half-filled form                                                                     | Nothing is saved until the press                                                                                                                                 | The form as they left it, if the panel keeps it    | Nothing on the server to recover                                                                                |

**What else changes.** An audit row `role.create` with key and capabilities. No history record is
captured for the grants made at birth, unlike those made by the `PUT` [src/services/authz/role-admin.service.ts].
No notification.

**Order and time.** Nothing is in force until somebody holds the role.

**Can it be taken back.** Yes, by deletion, J5.

### J3. Change what a role may do

**Where they are.** The role's page, the tree, with the current grants ticked.

1. They tick and untick and press _Save_ → `PUT /admin/roles/{id}/capabilities` with the **whole** set →
   200 `{ role }` as it now stands. What is not in the body is revoked.
2. The screen shows the new set and how many people it just changed (`userCount`, with the caution above).

**Result.** Every holder's next request is judged on the new set. No one is signed out.

**If, and else.**

| What is different                                                                          | Answer                                               | What they see                                                        | What next                                                                                                              |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Gone                                                                                       | 404 `role.not_found`                                 | "Role not found"                                                     | Back to the list                                                                                                       |
| Unknown, or twice                                                                          | 422 as in J2                                         | The line marked                                                      | Correct                                                                                                                |
| Their own role, a peer's, or a superior's                                                  | 403 `role.cannot_act_on_role_at_or_above_your_level` | The tree should have been read only                                  | A person of higher rank does it                                                                                        |
| The role **already holds** something the operator lacks, and the operator leaves it ticked | 403 `role.cannot_grant_capability_you_lack`          | An error about a line they did not touch                             | Untick it (which revokes it), or ask somebody who holds it. There is no way to change one line and leave another alone |
| The change would leave no unbounded holder of `instance:manage`                            | 409 `role.would_lock_the_instance_out`               | "This change would leave no account able to administer the instance" | Give the capability to another live account first                                                                      |
| Another change to the administrators is running                                            | 503 `authz.administrators_busy`                      | "Another change is still in progress"                                | Press again in a moment. Waiting lasts up to 15 seconds                                                                |
| A colleague saved a moment ago                                                             | 200                                                  | Their change disappears without a word                               | No version, no `ETag`: the last `PUT` wins whole. Reload before saving                                                 |
| A grant of a module that is off                                                            | 200                                                  | Not shown, and kept                                                  | It is back in force when the module is                                                                                 |
| Second click with the same set                                                             | 200                                                  | The same role                                                        | Harmless; a second audit row with nothing granted and nothing revoked                                                  |

**What else changes.** An audit row `role.capabilities_change` with before, after, granted and revoked.
A history record per capability added, removed or changed (see [change history](change-history.md)).
The cached capabilities of every holder are dropped. The sidebar, the dashboard widgets and the buttons
of those people change on their next load; whatever they have open keeps its old buttons and starts to
answer 403.

**Order and time.** Two changes to administrators queue behind one lock
(`instance:administrators`), so two people removing the last two grants cannot both succeed.
A change saved while a holder is in the middle of a long form is met at their _Save_.

**For a system role** the panel answers 200, and the next reference-data sync puts the grants back to the
role's specification [src/services/authz/reference-data.ts]. Nothing in the answer says so.

**Can it be taken back.** By another `PUT`. The history shows what stood before; history refuses to
restore grants (409 `history.not_restorable`), on purpose: a restore would walk around the four guards.

### J4. Rename a role, or move it in the ranking

**Where they are.** The role's page, its head.

1. They edit → `PATCH /admin/roles/{id}` with any of `name`, `description`, `level`, `sortOrder` (at least
   one) → 200 `{ role }`.

**Result.** New name, new rank. The key never changes: the body does not accept it (400).

**If, and else.**

| What is different                            | Answer                                               | What they see                        | What next                          |
| -------------------------------------------- | ---------------------------------------------------- | ------------------------------------ | ---------------------------------- |
| Empty body                                   | 400                                                  | The save button should have been off | Change something                   |
| The role is at or above the operator's level | 403 `role.cannot_act_on_role_at_or_above_your_level` | Read only                            | A superior does it                 |
| The **new** level is at or above it          | same 403                                             | The level marked                     | Choose lower                       |
| A system role's level or order               | 200, and back at the next sync                       | It seems to work                     | Only its name and description stay |

**What else changes.** An audit row naming the fields, not the values. Holders' caches are dropped,
because the level decides who may act on whom: promoting a role lets its holders act on roles they
could not touch a minute ago.

**Order and time.** Last writer wins per field.

**Can it be taken back.** By another `PATCH`; the old values are not recorded anywhere.

### J5. Retire a role and hand its people over

**Where they are.** The role's page, _Delete_. The panel does not know yet whether anybody holds it.

1. Press → `DELETE /admin/roles/{id}` → if nobody holds it, 204 and the row leaves the list.
2. Somebody does → 409 `role.still_assigned` with `count`. The panel opens "_n_ people hold this role.
   Move them to:" with the other roles from `GET /admin/roles`.
3. They choose → `DELETE /admin/roles/{id}?reassignTo=<role id>` → 204.

**Result.** The people hold the target role. Entries that were restricted to the old role's holders are
restricted to the target's instead. The old role is gone.

**If, and else.**

| What is different                                                 | Answer                                                                                | What they see                                       | What next                                                                                             |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Deleted by somebody else                                          | 404 `role.not_found`                                                                  | Gone already                                        | Back to the list                                                                                      |
| One of the five                                                   | 409 `role.system_role_cannot_be_deleted`                                              | The button should not be there                      | **Dead end**, by design                                                                               |
| Outranked                                                         | 403 `role.cannot_act_on_role_at_or_above_your_level`                                  | Read only                                           | A superior does it                                                                                    |
| Target gone / is the role itself / outranks them                  | 404 `role.reassignment_target_not_found` / 409 `role.cannot_reassign_to_itself` / 403 | The choice marked                                   | Choose another                                                                                        |
| It holds the last `instance:manage`                               | 409 `role.would_lock_the_instance_out`                                                | Refused, **and the people have already been moved** | The reassignment is written before the guarded transaction: the old role stands, the people hold both |
| Another administrators' change is running                         | 503 `authz.administrators_busy`                                                       | Same: people moved, role still there                | Press again                                                                                           |
| It is held only inside organisations, or only in open invitations | 204                                                                                   | No warning, no count                                | Those members keep their membership with **no role**: they lose the back office there at once         |
| Retry after a lost answer                                         | 404 `role.not_found`                                                                  | "Not found" over a success                          | Reload the list                                                                                       |

**What else changes.** Audit row `role.delete` with `reassignTo`. Holders' caches dropped. No history
record for the assignments that were moved. Nobody is told by email.

**Order and time.** A person given the role between the 409 and the second press is moved too, if their
assignment is committed before the read; one given it between the read and the delete loses it to
the cascade without a word [src/services/authz/role-admin.service.ts].

**Can it be taken back.** No. The role can be made again under its key, but who held it, until when, and
which entries were restricted to it is not kept as a list. The audit row says only where they went.

## Seen as a product

1. **Found (checked):** src/services/authz/role-admin.service.ts:465 — reassignment copies the person and
   drops the end date, and includes people whose assignment has already expired (line 438 reads all of
   them). A temporary or lapsed grant becomes permanent.
2. **Found (checked):** src/services/authz/role-admin.service.ts:465 — the reassignment is committed outside
   the floor transaction at line 486; a 409 or 503 that follows leaves everybody holding both roles.
   Nothing captures the moved assignments in history, and the actor is not asked whether they hold what
   the target role grants.
3. **Found (checked):** src/services/authz/guards.ts:125 with src/services/authz/capabilities.ts:472 —
   the capabilities of `UNASSIGNED_BY_DEFAULT` are delivered to no role, not even `developer`, and `assertMayGrant` refuses
   a capability the actor does not hold. No operator can ever give them through the API. [docs/authorization.md]
   says the opposite ("any role may be given one of these"). Among them `history:search`,
   `supervision:read`, `users:merge`, `impersonation_readonly:manage`, `wallet_deposits:view` and the
   whole `*:author` and `*:report` family. The comment there says what that is: a gate nobody can pass.
4. **Found (checked):** src/services/authz/role-admin.service.ts:438 and the foreign keys of `Membership.roleId`
   and `OrganizationInvitation.roleId` (set null) — `role.still_assigned` counts direct assignments only, so
   deleting a role used inside organisations silently takes their people's access.
5. **Found (checked):** src/services/authz/reference-data.ts:147 — `grants`, `level` and `sortOrder` of the five
   roles converge on the next sync, while `PUT` and `PATCH` answer 200. The panel should say "this change
   lasts until the next deploy", or the API should refuse.
6. **Found (checked):** src/models/admin/role.schemas.ts:44 — the accepted list is the core's capabilities. A
   capability a module declares at composition is listed by `GET /admin/roles/capabilities` and refused by
   the body schema (400), so a role holding one cannot be saved from the panel.
7. **Found (checked):** src/services/authz/guards.ts:125 as called at role-admin.service.ts:322 — the whole
   requested set is judged, not what is being added. An operator cannot edit a role that holds one thing
   they lack without revoking that thing. Judge the difference.
8. **Found (checked):** src/services/history/registry.ts:187 — the history of a grant tracks `roleId` and
   `capability`. `setRoleCapabilities` says a scope change is captured, and no scope is a tracked field, so
   the most important widening (`@own` to all) leaves no value in history. The audit row has it.
9. `userCount` answers "how many assignment rows", and a person reads it as "how many people will this
   affect". Offer three numbers: live, expired, through organisations (checked).
10. No way to see **who** holds a role from the role's page (checked: no operation lists holders).
11. Grants are one blob with no version. Two people tidying one role overwrite each other (checked).
12. No copy of a role, which is how most roles are really made (checked).

Open questions: may an operator of equal rank ever act on a peer's role? Should a system role be editable
at all? Which of the unassigned capabilities should the developer hold?

## Operations told here

| Operation                            | Journey | Scenario document                                                                    |
| ------------------------------------ | ------- | ------------------------------------------------------------------------------------ |
| `GET /admin/roles`                   | J1      | [scenario](../../endpoints/scenarios/admin-roles/GET_admin_roles.md)                 |
| `GET /admin/roles/capabilities`      | J1      | [scenario](../../endpoints/scenarios/admin-roles/GET_admin_roles_capabilities.md)    |
| `GET /admin/roles/{id}`              | J1      | [scenario](../../endpoints/scenarios/admin-roles/GET_admin_roles_id.md)              |
| `POST /admin/roles`                  | J2      | [scenario](../../endpoints/scenarios/admin-roles/POST_admin_roles.md)                |
| `PUT /admin/roles/{id}/capabilities` | J3      | [scenario](../../endpoints/scenarios/admin-roles/PUT_admin_roles_id_capabilities.md) |
| `PATCH /admin/roles/{id}`            | J4      | [scenario](../../endpoints/scenarios/admin-roles/PATCH_admin_roles_id.md)            |
| `DELETE /admin/roles/{id}`           | J5      | [scenario](../../endpoints/scenarios/admin-roles/DELETE_admin_roles_id.md)           |
