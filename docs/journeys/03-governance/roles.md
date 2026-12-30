# Roles

A role is a named set of capabilities with a rank. An instance has five that the install makes and
any number an owner adds, and giving a person a role is the only way that person comes to be able to
do anything in the back office. This file is about the role itself; giving one to a person is in
02-people, giving one inside an organisation is in
[members and invitations](organization-members-and-invitations.md).

## Who, and what must be true first

- **Making, changing or removing a role, and what it holds, is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Operator** with `users:manage`, which delivers `roles.list`, `roles.view`, `roles.create`,
  `roles.edit`, `roles.destroy` and `roles.permit`. The narrower `users:read` delivers none of them.
- **Rank.** A role has a `level`, 0 to 1000. The actor's own level is the highest among the roles they
  hold and that have not expired. A person may act only on roles **strictly below** their own level
  [src/services/authz/guards.ts]. An actor whose only power is a membership inside an organisation
  ranks zero on this surface and can act on no role.
- **Holding.** Nobody grants what they do not hold. The check reads the actor's own capabilities as they
  stood before the request, and judges only what a change adds (a capability the role did not hold, or a
  wider scope of one it held). The one exception: a holder of `instance:manage` may grant a capability of
  `UNASSIGNED_BY_DEFAULT` without holding it [src/services/authz/guards.ts].
- **The floor.** At least one live account must hold `instance:manage` with no end date, if there was one
  before the change.
- **The system roles**: `developer` (100), `super_admin` (80), `editor`, `fulfillment`, `support`,
  `support_agent`, `support_lead` [src/services/authz/system-roles.ts].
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
pageSize }`. Each row: key, name, description, both in the
   reader's language beside them (`label`, `localizedDescription`; a name an operator wrote stays as
   written, with a null `labelKey`), level, a system mark, its capabilities with their
   scopes, and `userCount`. The screen can draw everything from this one answer; no second call per row.
2. Beside it, the vocabulary → `GET /admin/roles/capabilities` → `{ capabilities: [{ key, label,
labelKey, owner, grantedTo, developerOnly }] }`: what this instance's modules make grantable, by
   name in the operator's language (#20 D14; the key where a module names none), which of the five
   roles each is delivered with, and which belong to the install tier. Never paged.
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

| What is different                                                                      | Answer                                                                                                                                                           | What they see                                      | What next                                                                                                                 |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Key with capitals, dashes or a leading digit; a capability no registered unit declares | 400                                                                                                                                                              | The field marked                                   | Correct it                                                                                                                |
| A declared capability of a module that is off here                                     | 422 `role.unknown_capability` with the names                                                                                                                     | "Unknown capability: …"                            | Reload the vocabulary; a module was switched off                                                                          |
| The same capability bare and with a scope                                              | 422 `role.capability_granted_twice`                                                                                                                              | The two lines marked                               | Keep one                                                                                                                  |
| One of the capabilities is not the operator's own                                      | 403 `role.cannot_grant_capability_you_lack` with the names                                                                                                       | The named lines marked                             | Drop them, or ask somebody who holds them. For a capability of `UNASSIGNED_BY_DEFAULT`, ask a holder of `instance:manage` |
| Level at or above the operator's, or left at the default 0 by an operator of level 0   | 403 `role.cannot_act_on_role_at_or_above_your_level`                                                                                                             | "You may not act on a role at or above your level" | Choose a lower level. At level 0 there is none: **dead end** for that operator                                            |
| The key is in use                                                                      | 409 `role.key_already_exists`                                                                                                                                    | The key marked                                     | Choose another                                                                                                            |
| Two people press _Create_ with one key in the same instant                             | The loser meets the database's unique index: no handler turns it into the 409 [src/services/authz/role-admin.service.ts], so it is a server error `_unverified_` | "Something went wrong"                             | Reload: the winner's role is there                                                                                        |
| Second click, or a retry after a lost answer                                           | 409 `role.key_already_exists`                                                                                                                                    | An error over a thing that succeeded               | Reload the list; the role is there. The panel should look before it says "failed"                                         |
| Half-filled form                                                                       | Nothing is saved until the press                                                                                                                                 | The form as they left it, if the panel keeps it    | Nothing on the server to recover                                                                                          |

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

| What is different                                                                                          | Answer                                                                   | What they see                                                        | What next                                                                                      |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Gone                                                                                                       | 404 `role.not_found`                                                     | "Role not found"                                                     | Back to the list                                                                               |
| Unknown, or twice                                                                                          | 422 as in J2                                                             | The line marked                                                      | Correct                                                                                        |
| Their own role, a peer's, or a superior's                                                                  | 403 `role.cannot_act_on_role_at_or_above_your_level`                     | The tree should have been read only                                  | A person of higher rank does it                                                                |
| A line **added**, or a scope **widened**, that the operator lacks                                          | 403 `role.cannot_grant_capability_you_lack`                              | The named lines marked                                               | Drop them, or ask somebody who holds them. What the role already holds and keeps is not judged |
| The change would leave no unbounded holder of `instance:manage`                                            | 409 `role.would_lock_the_instance_out`                                   | "This change would leave no account able to administer the instance" | Give the capability to another live account first                                              |
| It takes `memberships:manage` out, and an organisation's only undated administrators hold this role (#301) | 409 `organization.would_leave_no_administrator`, `details.organizations` | The organisations named; nothing saved                               | Make somebody there an administrator through another role first, or keep the capability        |
| Another change to the administrators is running                                                            | 503 `authz.administrators_busy`                                          | "Another change is still in progress"                                | Press again in a moment. Waiting lasts up to 15 seconds                                        |
| A colleague saved a moment ago, and the body carries the `version` read                                    | 409 `common.changed_since_read`                                          | "Changed since you read it"                                          | Reload and redo the change. Without `version` the last `PUT` still wins whole                  |
| A grant of a module that is off                                                                            | 200                                                                      | Not shown, and kept                                                  | It is back in force when the module is                                                         |
| Second click with the same set                                                                             | 200                                                                      | The same role                                                        | Harmless; a second audit row with nothing granted and nothing revoked                          |

**What else changes.** An audit row `role.capabilities_change` with before, after, granted and revoked.
A history record per capability added, removed or changed, a change of scope with both values (see [change history](change-history.md)).
The cached capabilities of every holder are dropped. The sidebar, the dashboard widgets and the buttons
of those people change on their next load; whatever they have open keeps its old buttons and starts to
answer 403.

**Order and time.** Two changes to administrators queue behind one lock
(`instance:administrators`), so two people removing the last two grants cannot both succeed.
A change saved while a holder is in the middle of a long form is met at their _Save_.

**For a system role** a set other than the one it has is refused, 409 `role.system_role_edit_would_be_undone`
(F-303): the next reference-data sync would put the grants back to the role's specification
[src/services/authz/reference-data.ts]. The set it already has is accepted and changes nothing.

**Can it be taken back.** By another `PUT`. The history shows what stood before; history refuses to
restore grants (409 `history.not_restorable`), on purpose: a restore would walk around the four guards.

### J4. Rename a role, or move it in the ranking

**Where they are.** The role's page, its head.

1. They edit → `PATCH /admin/roles/{id}` with any of `name`, `description`, `level`, `sortOrder` (at least
   one) → 200 `{ role }`.

**Result.** New name, new rank. The key never changes: the body does not accept it (400).

**If, and else.**

| What is different                                   | Answer                                               | What they see                        | What next                          |
| --------------------------------------------------- | ---------------------------------------------------- | ------------------------------------ | ---------------------------------- |
| Empty body                                          | 400                                                  | The save button should have been off | Change something                   |
| The role is at or above the operator's level        | 403 `role.cannot_act_on_role_at_or_above_your_level` | Read only                            | A superior does it                 |
| The **new** level is at or above it                 | same 403                                             | The level marked                     | Choose lower                       |
| A system role's level or order, changed             | 409 `role.system_role_edit_would_be_undone`          | "Set by the instance"                | Only its name and description stay |
| A colleague saved since it was read, with `version` | 409 `common.changed_since_read`                      | "Changed since you read it"          | Reload and edit again              |

**What else changes.** An audit row naming the fields, not the values. Holders' caches are dropped,
because the level decides who may act on whom: promoting a role lets its holders act on roles they
could not touch a minute ago.

**Order and time.** With the `version` read, a stale save is refused; without it, last writer wins per field.

**Can it be taken back.** By another `PATCH`; the old values are not recorded anywhere.

### J5. Retire a role and hand its people over

**Where they are.** The role's page, _Delete_. The panel does not know yet whether anybody holds it.

1. Press → `DELETE /admin/roles/{id}` → if nobody holds it, 204 and the row leaves the list.
2. Somebody does → 409 `role.still_assigned` with `details.count`, which adds the direct assignments, the organisation memberships and the open invitations. The panel opens "_n_ people hold this role.
   Move them to:" with the other roles from `GET /admin/roles`.
3. They choose → `DELETE /admin/roles/{id}?reassignTo=<role id>` → 204.

**Result.** The people hold the target role: each live direct grant keeps its end date, a lapsed one is not moved, and
members of organisations who held it hold the target there. An open invitation to the old role is now one to the target. Entries that were restricted to the old role's holders are
restricted to the target's instead. The old role is gone.

**If, and else.**

| What is different                                                                                             | Answer                                                                                | What they see                  | What next                                                                                        |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------ |
| Deleted by somebody else                                                                                      | 404 `role.not_found`                                                                  | Gone already                   | Back to the list                                                                                 |
| One of the five                                                                                               | 409 `role.system_role_cannot_be_deleted`                                              | The button should not be there | **Dead end**, by design                                                                          |
| Outranked                                                                                                     | 403 `role.cannot_act_on_role_at_or_above_your_level`                                  | Read only                      | A superior does it                                                                               |
| Target gone / is the role itself / outranks them                                                              | 404 `role.reassignment_target_not_found` / 409 `role.cannot_reassign_to_itself` / 403 | The choice marked              | Choose another                                                                                   |
| The target carries a capability the operator lacks                                                            | 403 `role.cannot_grant_capability_you_lack`                                           | The choice marked              | Choose another, or ask somebody who holds it                                                     |
| It holds the last `instance:manage`                                                                           | 409 `role.would_lock_the_instance_out`                                                | Refused; nobody moved          | The move and the deletion are one transaction: give the capability to another live account first |
| The target lacks `memberships:manage`, and an organisation would be left with no undated administrator (#301) | 409 `organization.would_leave_no_administrator`, `details.organizations`              | Refused; nobody moved          | Choose a target that carries it, or make another administrator there first                       |
| Another administrators' change is running                                                                     | 503 `authz.administrators_busy`                                                       | Refused; nobody moved          | Press again                                                                                      |
| It is held inside organisations                                                                               | 409 `role.still_assigned`, counting them                                              | "_n_ people hold this role"    | Choose `reassignTo`: the members move to the target                                              |
| It is named only by open invitations                                                                          | 409 `role.still_assigned`, counting them                                              | "_n_ people hold this role"    | Choose `reassignTo`: whoever accepts one comes in with the target. Or revoke the invitations     |
| It is named by an invitation that was revoked, was accepted or has expired                                    | 204                                                                                   | Nothing                        | It gives nobody anything, so it is not counted                                                   |
| Retry after a lost answer                                                                                     | 404 `role.not_found`                                                                  | "Not found" over a success     | Reload the list                                                                                  |

**What else changes.** Audit row `role.delete` with `reassignTo`. Holders' caches dropped. No history
record for the assignments that were moved. Nobody is told by email.

**Order and time.** Memberships and open invitations are moved inside the transaction, so none is lost.
Without `reassignTo` the holders are counted again once the role is locked: a grant or an invitation made while
the deletion waited is a 409, not a silent loss [src/services/authz/role-admin.service.ts]. With it, a direct
grant committed between the read and the delete still goes with the role. An invitation accepted at the same
moment gives the role it carries when its acceptance is written.

**Can it be taken back.** No. The role can be made again under its key, but who held it, until when, and
which entries were restricted to it is not kept as a list. The audit row says only where they went.

## Seen as a product

1. **Fixed (F-033):** `deleteRoleForAdmin` (`src/services/authz/role-admin.service.ts`) moves only live grants, keeps their end date, and does it in the administrator floor's transaction.
2. **Found:** src/services/authz/role-admin.service.ts:579-583 — the assignments a reassignment moves are not captured in
   history (no `captureChanges` on `role_assignment`), while `setUserRoles` captures its own (:723); the audit row's
   `reassignTo` is the only trace.
3. **Fixed (F-232):** `assertMayGrant` (`src/services/authz/guards.ts`) lets the holder of `instance:manage` grant a capability of `UNASSIGNED_BY_DEFAULT` without holding it; everybody else passes it on once given.
4. **Fixed (F-302, #260):** `deleteRoleForAdmin` counts organisation memberships and open invitations with the direct
   assignments in `role.still_assigned`, and with `reassignTo` moves both to the target in the same transaction
   (`src/services/authz/role-admin.service.ts`).
5. **Fixed (F-303):** `grants`, `level` and `sortOrder` of the system roles converge on the next sync
   (src/services/authz/reference-data.ts:147), so `PUT` and `PATCH` refuse a change of them with 409
   `role.system_role_edit_would_be_undone`. The name and the description stay editable.
6. **Fixed (F-233):** `grantableCapabilities` in `src/models/admin/role.schemas.ts` reads every capability a registered unit declares, so a module's capability is accepted by the body schema.
7. **Fixed (F-304):** `assertMayChangeGrants` (`src/services/authz/guards.ts`) judges only the capabilities a change
   adds and the scopes it widens; what the role keeps is not judged, so an operator can edit a role that holds
   something they lack.
8. **Fixed (F-305):** `scope` is a tracked field of `role_capability` (`src/services/history/registry.ts`), so a
   change of scope leaves both values in history.
9. `userCount` answers "how many assignment rows", and a person reads it as "how many people will this
   affect". Offer three numbers: live, expired, through organisations (checked).
10. No way to see **who** holds a role from the role's page (checked: no operation lists holders).
11. Grants are one set, replaced whole. With the `version` the role was read at, a stale `PUT` or `PATCH` is
    refused 409 `common.changed_since_read`; a client that sends none still overwrites (checked).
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
