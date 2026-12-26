# Roles of a person

Two different things make an operator. The **door**: the account may sign in to the panel, with a
password. The **keys**: the roles it holds, which say what opens behind the door. They are given by
different operations, under different permissions, and taking one does not take the other.

## Who, and what must be true first

- The door: `users.edit`. The keys: `roles.view` to read, `roles.permit` to change. `users:manage` gives
  both halves.
- Roles exist (`03-governance`). Every role has a level; an operator acts only on roles below their own
  highest live one. The install tier is above everybody.
- The floor: somebody must always hold `instance:manage` without an end date.
- Roles inside an organisation are memberships and are not these.
- **Only for an operator who speaks for the instance** (acting in its own organisation, or holding the permission
  for every organisation): an account is not one organisation's. Anyone else is 403 `user.instance_only`, whatever
  their role grants, and finds their customers at [the people of an organisation](people-of-an-organisation.md) ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).
  An organisation manages its own staff through [members and invitations](../03-governance/organization-members-and-invitations.md).

## The map

```mermaid
stateDiagram-v2
  state "Customer, no keys" as C
  state "Operator, no keys" as O
  state "Operator with keys" as K
  state "Customer with sleeping keys" as S
  C --> O: PATCH role ADMIN, password
  O --> K: PUT roles
  K --> K: PATCH roles/{roleId}, end date
  K --> O: PUT roles, empty
  K --> S: PATCH role CUSTOMER
  S --> K: PATCH role ADMIN, every kept key opens again
  S --> C: PUT roles, empty
  O --> C: PATCH role CUSTOMER
```

## Journeys

### J1. An owner makes a colleague an operator

**Where they are.** The colleague's page. They are a customer, or were created a minute ago.

1. "Make operator", and a password typed or generated → `PATCH /admin/users/{id}/role`
   `{ role: "ADMIN", password }` → 200 `{ user, roleKeys }`. `roleKeys` is what they can do at once: for
   a newcomer an empty list, for somebody demoted earlier everything they kept.
2. The password is handed over outside the system. No message carries it.
3. "Roles" → `GET /admin/users/{id}/roles` → the roles with level and end date, expired ones flagged, and
   the capabilities that result.
4. They tick the roles → `PUT /admin/users/{id}/roles` `{ roleIds }` → the new set and the new
   capabilities. The set replaces the old one whole.
5. The colleague signs in. Until they have changed the password they can read themselves and change it,
   and nothing else.

**Result.** An operator with exactly the ticked roles.

**If, and else.**

| What is different                                            | The answer                                                                                                           | What the owner sees                                       | What next                                    |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------- |
| No password                                                  | 400 `user.password_required_promote`                                                                                 | By the field                                              | —                                            |
| A weak, short, or leaked password                            | 400 under eight characters, else the policy's own 422 keys                                                           | By the field                                              | Generate one                                 |
| Already an operator                                          | 200, and the password is **not** set; no audit row                                                                   | The panel shows success; the typed password opens nothing | Offer the reset of `01-access`               |
| A customer who kept a role at or above the owner's           | 403 `role.cannot_act_on_role_at_or_above_your_level`, no password set                                                | Refused                                                   | Somebody above                               |
| An unknown or deleted role in the set                        | 422 `role.unknown_role`, `fields.roleIds`                                                                            | —                                                         | Read the roles again                         |
| A ticked role at or above theirs                             | 403 `role.cannot_act_on_role_at_or_above_your_level`                                                                 | Nothing written                                           | Untick                                       |
| A newly ticked role carries a capability the owner lacks     | 403 `role.cannot_grant_capability_you_lack`; a holder of `instance:manage` may hand out one no role holds by default | Nothing written                                           | Somebody who holds it                        |
| The person **already** holds such a role and it stays ticked | 403 all the same: kept roles are compared as if granted                                                              | A junior cannot add a small role to a senior              | Somebody above both                          |
| Their own account                                            | 403: keeping or dropping their own highest role both fail the rank                                                   | —                                                         | A colleague above                            |
| The last open-ended holder of `instance:manage` loses it     | 409 `role.would_lock_the_instance_out`                                                                               | —                                                         | Grant it to another first                    |
| The person is a customer                                     | 200: keys without a door, asleep                                                                                     | "Holds roles, cannot sign in to the panel"                | Step 1                                       |
| The person was erased                                        | 404 `user.not_found` on `GET` and `PUT`                                                                              | "This account is not there"                               | —                                            |
| Two owners save two sets                                     | The later set stands whole                                                                                           | The first one's tick is gone                              | Read again after saving; there is no version |
| `roles.view` without `roles.permit`                          | 403 on saving                                                                                                        | Show the tab read only                                    | —                                            |

**What else changes.** Audit `user.role_change` with the role, the keys and the keys held before
(`previousRoleKeys`), only when the role changed; `user.roles_change` with the ids; history of every grant given and taken; the capability cache of the person is dropped, so the next
request of theirs has the new set. Navigation, dashboard widgets and search change with it. They are
not told by the system.

**Order and time.** Door before keys or keys before door: both work. The capabilities are read per
request, so a running session changes under the person's hands.

**Can it be taken back.** Step 4 with the old set. End dates already set on kept grants survive a
replace; a grant removed and given again is without one.

### J2. An owner bounds a contractor's role

**Where they are.** The roles tab of the contractor, the role already given.

1. Beside the role, "Ends on" → `PATCH /admin/users/{id}/roles/{roleId}` `{ expiresAt }` → the roles and
   capabilities.
2. On that instant the capability is gone at the next request; the row stays, flagged `expired`.
3. "No end" → the same with `null`.

**Result.** A grant with a window. Expired grants protect nobody by rank and count for nothing.

**If, and else.**

| What is different                     | The answer                                                    | What the owner sees                               | What next                                             |
| ------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| A role they do not hold               | 404 `role.assignment_not_found`                               | The row disappears at the next read               | Read again                                            |
| Not a date                            | 400 naming `expiresAt`                                        | By the field                                      | —                                                     |
| A date in the past                    | 200: it ends at once                                          | The role marked expired at once                   | Ask in the panel "this ends it now"                   |
| A role at or above the operator's     | 403 rank                                                      | Refused                                           | —                                                     |
| The last open-ended `instance:manage` | 409 `role.would_lock_the_instance_out`, today, not on the day | "The instance would be locked out"                | Grant it open-ended to another                        |
| A Persian calendar in the panel       | The API takes an ISO instant                                  | The date they chose, shifted if converted wrongly | Convert; midnight of the instance, not of the browser |

**What else changes.** Audit `user.role_grant_expiry`; history with before and after. Nobody is warned
before the day, neither the person nor the owner.

**Order and time.** The grant ends by the clock and not by a job.

**Can it be taken back.** Yes, also after it has ended.

### J3. An owner takes the panel away

**Where they are.** The page of somebody who leaves the team.

1. "Remove from the panel" → `PATCH /admin/users/{id}/role` `{ role: "CUSTOMER" }` → 200 with `roleKeys`,
   which is **what they keep**.
2. The panel says so: "They still hold: …, and will have it again if they are made an operator." It
   offers `PUT …/roles` with an empty set.

**Result.** The password is gone and the panel refuses their next request. Their customer sessions stay
open, their keys sleep.

**If, and else.**

| What is different                                        | The answer                                                               | What the owner sees            | What next                |
| -------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------ | ------------------------ |
| Themselves                                               | 409 `user.no_self_demote`                                                | The button should not be there | A colleague              |
| A peer or a senior                                       | 403 rank                                                                 | Refused                        | —                        |
| The last operator                                        | 409 `user.last_admin` / `user.last_instance_admin`                       | "The last one"                 | Promote another          |
| The last undated administrator of an organisation (#301) | 409 `organization.would_leave_no_administrator`, `details.organizations` | The organisations named        | Make another there first |
| Already a customer                                       | 200, nothing done, no audit row                                          | No change                      | —                        |
| Busy                                                     | 503 `authz.administrators_busy`                                          | "Try again"                    | Again                    |

**What else changes.** Audit `user.role_change` with the keys kept and the keys held before. A running panel request of theirs
is finished; the next is 403 `auth.administrator_access_required`.

**Order and time.** Emptying the roles after the demotion is a second call that may fail by itself.
Empty them first.

**Can it be taken back.** J1: a new password, and the sleeping keys are back.

## Seen as a product

1. **Fixed (F-025):** `changeUserRoleForAdmin` (`src/services/user/admin-user.service.ts`) calls `assertOutranksEveryRoleOf` before a promotion, as it does before a demotion.
2. **Fixed (F-026, #249):** `setUserRoles` (`src/services/authz/role-admin.service.ts`), the reassignment of a deleted role's holders and the expiry edit run `assertMayGrant` over the capabilities of each role newly given, and so now do changing a member's role in an organisation (`membership-admin.service.ts`) and the role an invitation names (`invitation.service.ts:assertRoleGrantable`), through `assertMayHandOutRole`.
3. **Fixed (F-027):** `setUserRoles` and the roles read in `src/services/authz/role-admin.service.ts` answer 404 `user.not_found` for an erased account.
4. **Fixed (F-293):** `patchUserRole` writes `user.role_change` only when `changeUserRoleForAdmin`
   reports a change, and the row carries `previousRoleKeys` beside `roleKeys`
   (`src/controllers/user/admin-user.controller.ts`).
5. A kept senior role makes the whole `PUT` fail, so a junior cannot add a small role to a senior's
   account. Intended or not, the panel needs operations "add one" and "remove one". Checked.
6. Promoting an existing operator silently ignores the typed password. The answer should say so.
7. The `PUT` and `PATCH` answers lack the `user` that the `GET` has; a panel that replaces its state from
   the answer loses the name.
8. Nobody is told of a role given, taken or ending; the person's own activity feed leaves it out too.
9. A rank of one operator is nowhere in the answers: the panel cannot grey out what will be refused.

## Operations told here

| Operation                                | Journey | Scenario document                                                                            |
| ---------------------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `PATCH /admin/users/{id}/role`           | J1, J3  | [scenario](../../endpoints/scenarios/admin-users/PATCH_admin_users_id_role.md)               |
| `GET /admin/users/{id}/roles`            | J1      | [scenario](../../endpoints/scenarios/admin-permissions/GET_admin_users_id_roles.md)          |
| `PUT /admin/users/{id}/roles`            | J1      | [scenario](../../endpoints/scenarios/admin-permissions/PUT_admin_users_id_roles.md)          |
| `PATCH /admin/users/{id}/roles/{roleId}` | J2      | [scenario](../../endpoints/scenarios/admin-permissions/PATCH_admin_users_id_roles_roleId.md) |
