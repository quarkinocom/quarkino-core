# Members and invitations

Who is inside an organisation, as what, and until when; how somebody new comes in; and how a person who is in several
says which one they are acting in. Three people meet here: the one who invites, the one who is invited, and
the one who is let go.

## Who, and what must be true first

- **Operator** with `memberships:manage` (`memberships.list`, `.create`, `.edit`, `.destroy`), acting at root or inside the
  organisation in the path; otherwise 404 `organization.not_found`.
- **The invited person**: any signed-in account, customer or operator, whose **email** is the one invited. An account
  with no email can hold no invitation.
- Every account is a member of root: a database trigger enrols it. Root's memberships can be suspended, never removed.
- A membership has a **declared** status (`INVITED`, `ACTIVE`, `SUSPENDED`), an optional end date, an optional role. Its
  **effective** status is worked out on each request from those and the organisation's status, with no cache.
- A membership with no role is a real state: in the company, holding nothing.
- **An invitation with a role opens the back office** (#181, D-011 O2). Accepting one whose role grants at least one
  capability makes a customer's account `ADMIN` in the same transaction, so they can sign in to `/admin`. There they act
  in that organisation only (`X-Organization`), with that role's capabilities; with no header they act at root and
  hold nothing. `organization_members_reach_admin` (on by default) turns this off for the instance or for one
  organisation; an organisation can only narrow the instance. The door closes again when their last membership that
  reaches is removed, suspended, ended or expires, or the setting goes off, and only if an invitation opened it: an
  operator made by hand is never demoted by a membership, and closing changes nothing else on the account.
  Lifting a member's suspension, or the organisation's, opens it again.
- An invitation lives seven days. Its link is `PUBLIC_APP_URL` + `/organizations/invitations/<token>`; only a hash of
  the token is stored, and no answer ever carries it.

## The map

```mermaid
flowchart TD
  INV["Operator: POST invitations"] --> MAIL["Email with a link"]
  INV -->|"409 pending"| REV["DELETE the old one first"]
  REV --> INV
  MAIL --> OPEN["Person opens the link"]
  OPEN -->|"signed out"| SIGN["01-access: sign in or register with that address"]
  SIGN --> ACC["POST accept"]
  OPEN --> ACC
  ACC -->|"other address, or unknown"| X1["404: no way to tell which"]
  ACC -->|"spent, revoked, expired, inactive"| X2["410: says which"]
  ACC -->|"200"| ACTIVE
  ACTIVE["ACTIVE member"] -->|"PATCH status"| SUSP["SUSPENDED member"]
  SUSP -->|"PATCH status"| ACTIVE
  ACTIVE -->|"end date passes"| EXP["Expired: refused at once, row swept later"]
  EXP -->|"PATCH expiresAt, before the sweep"| ACTIVE
  ACTIVE -->|"DELETE, not root"| GONE["Not a member"]
  SUSP -->|"DELETE, not root"| GONE
  ACTIVE --> SW["GET /me/organizations, then X-Organization"]
```

## Journeys

### J1. Bring somebody in

**Where they are.** The organisation's page, _Members_, then _Invitations_.

1. Who is here → `GET /admin/organizations/{id}/members` (`sort` on `createdAt` only, paged) → each with account, role key,
   declared and effective status, end date, `expired`.
2. Who has been asked → `GET /admin/organizations/{id}/invitations` → `PENDING`, `ACCEPTED`, `REVOKED`, `EXPIRED` each worked out
   from dates.
3. _Invite_: an address, perhaps a role → `GET /admin/organizations/{id}/assignable-roles` with the same `X-Organization` →
   the roles this person may give here, and no other (#349); [roles](roles.md) needs `users:manage`, which they may not hold.
4. Press → `POST /admin/organizations/{id}/invitations` `{ email, roleId? }` → 201 `{ invitation }`, without the token.

**Result.** A letter `organization.invitation_sent` goes to that address with the link and the date it dies.

**If, and else.**

| What is different                                                                             | Answer                                                             | What they see                                    | What next                                                                |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------ | ------------------------------------------------------------------------ |
| An address of spaces                                                                          | 400 `organization.invitation_email_required`                       | The field marked                                 | Type one                                                                 |
| Already a member, suspended or expired ones too                                               | 409 `organization.already_a_member`                                | "Already belongs"                                | Find them in the members and reactivate                                  |
| The role is gone                                                                              | 404 `role.not_found`                                               | The choice marked                                | Choose another                                                           |
| The role is at or above the inviter's level (global, or inside this organisation, the higher) | 403 `role.cannot_act_on_role_at_or_above_your_level`               | The choice marked                                | Lower role, or somebody of higher rank                                   |
| The role carries a capability the inviter does not hold where they are acting (F-026, #302)   | 403 `role.cannot_grant_capability_you_lack`, `params.capabilities` | The choice marked, with the capabilities named   | A role within what they hold, or somebody who holds it                   |
| One is pending for that address                                                               | 409 `organization.invitation_already_pending`                      | "Revoke it before sending another"               | J2                                                                       |
| One **expired** for that address, never revoked                                               | 201                                                                | The new one; the expired one now reads _Revoked_ | — (it is closed in the same transaction as the insert)                   |
| The database failed for any other reason                                                      | 500, the fault itself                                              | "Something went wrong"                           | Try again                                                                |
| Second click                                                                                  | 409 pending                                                        | An error over a success                          | Reload the invitations                                                   |
| The mail bounces                                                                              | 201                                                                | A green tick                                     | Nothing here shows the delivery; see the notification log (14-messaging) |
| They never got it                                                                             | —                                                                  | No _send again_                                  | Revoke and invite anew                                                   |
| A person with a phone and no email                                                            | —                                                                  | They cannot be invited: **dead end**             | Give the account an email first (02-people)                              |

**What else changes.** One email, to that address, in the channel configuration of 14-messaging. Audit: `organization.invitation_create`.

**Order and time.** Rank is checked at the moment of inviting, not at accepting: an inviter demoted the next hour has still
given the role.

**Can it be taken back.** Until accepted, J2.

### J2. Withdraw an invitation

**Where they are.** The invitations list, a `PENDING` row.

1. Press → `DELETE /admin/organizations/{id}/invitations/{invitationId}` → 200 with the row, `REVOKED`.

**Result.** The link in the letter answers 410.

**If, and else.**

| What is different                    | Answer                                         | What they see | What next         |
| ------------------------------------ | ---------------------------------------------- | ------------- | ----------------- |
| Not of this organisation, or no such | 404 `organization.invitation_not_found`        | "Not found"   | Reload            |
| Accepted a second ago                | 409 `organization.invitation_already_accepted` | They are in   | Go to members: J4 |
| Revoked already                      | 200                                            | The same row  | —                 |

**What else changes.** The invited person is not told.

**Order and time.** Accepting and revoking claim the same row; exactly one wins.

**Can it be taken back.** No; invite again.

### J3. Accept an invitation

**Where they are.** Their inbox, then the project's own page at the link. They may have no account yet.

1. The page reads the token from the address. Nothing in the API lets it show **which organisation** before accepting (no read
   by token), so the page can say only "you have been invited".
2. Signed out: they sign in, or register, with **that** address (01-access) and come back with the token kept.
3. Press _Accept_ → `POST /me/organizations/invitations/{token}/accept` → 200 `{ organizationId, organizationKey, organizationName }`.
4. The page greets them by the organisation's name and, if they are an operator, offers to switch to it.

**Result.** An `ACTIVE` membership with the invited role. Used once.

**If, and else.**

| What is different                                                  | Answer                                                                           | What they see                                | What next                                                                                 |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Signed out, or the session lapsed                                  | 401                                                                              | The sign-in page                             | Sign in and return; keep the token through it                                             |
| Signed in with another address                                     | 404 `organization.invitation_not_found`                                          | "Not found", the same as for a wrong link    | Sign out, sign in with the invited address. The page must suggest it: the server will not |
| A wrong or cut link                                                | 404, the same                                                                    | the same                                     | Open the whole link                                                                       |
| Signed in by phone, no email on the account                        | 404, the same                                                                    | the same                                     | Add and verify the email; **dead end** until they guess it                                |
| Accepted before (second click, retry after a lost answer)          | 410 `organization.invitation_already_accepted`                                   | An error over a success                      | Check `GET /me/organizations`: if it is there, greet them                                 |
| Withdrawn / older than seven days / the organisation is suspended  | 410 `…_revoked` / `…_expired` / `organization.invitation_organization_inactive`  | Which of the three                           | Ask for another                                                                           |
| They were a suspended member (added between)                       | 410 `organization.invitation_membership_suspended`; the invitation stays unspent | "Your membership is suspended"               | An administrator lifts the suspension (J4)                                                |
| Already an active member (added between)                           | 200                                                                              | In, with the role they already had           | —                                                                                         |
| A customer account, the role grants something                      | 200                                                                              | Success; `/admin` opens on that organisation | Sign in to the back office and choose the organisation (J6)                               |
| A customer account, the role grants nothing, or the setting is off | 200                                                                              | Success, and `/admin` still refuses          | An administrator must give a role, or make the account an operator (02-people)            |
| Two tabs                                                           | One 200, one 410                                                                 | —                                            | —                                                                                         |
| Another language                                                   | Same keys                                                                        | Sentences in theirs                          | —                                                                                         |

**What else changes.** The inviter, if they have an email, gets `organization.invitation_accepted`. The person's cached
rights are dropped. Audit: `organization.invitation_accept`, and `account.admin_reach_granted` with the invitation id
when the acceptance opened the back office.

**Order and time.** The invitation is claimed, the membership written and the back office opened in one transaction:
if a later part fails or is refused, the invitation is not spent, the account is as it was, and the same link can be used
again. Two acceptances racing on one account open the door once.

**Can it be taken back.** They cannot leave by themselves (no operation); an administrator removes them.

### J4. Change somebody's place: role, end date, suspension

**Where they are.** Members, one row.

1. _Change role_ → `PATCH /admin/organizations/{id}/members/{userId}` `{ roleId }` (null for none) → 200 `{ member }`.
2. _Until_ → `{ expiresAt }` (null to remove the date).
3. _Suspend_ / _Reactivate_ → `{ status }`.

**Result.** In force on the person's next request. A suspension keeps the role and the date, so reactivating restores them.

**If, and else.**

| What is different                                                                             | Answer                                                             | What they see                                             | What next                                              |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------ |
| Not a member                                                                                  | 404 `organization.member_not_found`                                | Reload                                                    | —                                                      |
| The role is gone                                                                              | 404 `role.not_found`                                               | The choice marked                                         | —                                                      |
| The new role, **or the one they have**, is at or above the actor                              | 403 `role.cannot_act_on_role_at_or_above_your_level`               | Read only                                                 | Somebody of higher rank                                |
| The new role carries a capability the actor does not hold where they are acting (F-026, #302) | 403 `role.cannot_grant_capability_you_lack`, `params.capabilities` | The capabilities named                                    | A role within what they hold, or somebody who holds it |
| The last person who administers it: demoting, suspending, dating                              | 409 `organization.would_leave_no_administrator`                    | "This would leave the organization with no administrator" | Make another first                                     |
| The last **undated** administrator, while another holds it until a date (#250)                | 409 `organization.would_leave_no_administrator`                    | The same                                                  | Make another undated first                             |
| It has no administrator at all                                                                | 200                                                                | —                                                         | The rule protects what exists                          |
| Several fields in one body, one of them refused                                               | 403, 404 or 409, **nothing written**, no audit row                 | An error; the member as before                            | Correct the refused field and send again               |
| Their own end date                                                                            | 403 `role.cannot_act_on_role_at_or_above_your_level`               | Read only                                                 | Somebody of higher rank                                |
| `status: INVITED` sent                                                                        | 200                                                                | A member put back to a state no invitation made           | Do not offer it                                        |
| Themselves                                                                                    | 200, if not the last                                               | Locked out at the next click                              | Ask before                                             |
| A superior, suspended, dated or removed by a junior                                           | 403 `role.cannot_act_on_role_at_or_above_your_level`               | Read only                                                 | Somebody of higher rank (Fixed 1)                      |
| Already past date                                                                             | 200                                                                | Expired at once                                           | Extend it before the sweep takes the row               |

**What else changes.** Letters: `organization.role_changed` (carries the role's **key**, "—" for none) and
`organization.membership_suspended`. None for reactivating, none for a date. Any change of the three states `kernel.membership.changed` with the write, and the helpdesk gives back what the member may no longer work ([routing](../15-data-support/helpdesk-routing.md), #182 C8). Audit: `membership.expiry` for a date,
`organization.member_status_change` and `organization.member_role_change` for the other two. Caches dropped. The back
office: a suspension, a date or a role taken away closes a door an invitation opened when nothing else reaches
(`account.admin_reach_revoked`, with the cause); lifting a suspension or giving a role opens it
(`account.admin_reach_granted`).

**Order and time.** An end date is judged at each read; the sweep deletes expired rows later and writes `authz.grant_expired` with no
actor. A date extended between the sweep's read and its delete is lost
[src/services/authz/grant-sweep.service.ts]. Two administrators demoting each other at once can both pass the last-administrator
check, which is not under a lock (checked by reading).

**Can it be taken back.** Yes, all three, while the row exists.

### J5. Let somebody go

**Where they are.** Members, one row, _Remove_.

1. `DELETE /admin/organizations/{id}/members/{userId}` → 200 `{ removed: true }`.

**Result.** The row is gone, with its role and its date.

**If, and else.**

| What is different                                                       | Answer                                               | What they see          | What next               |
| ----------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------- | ----------------------- |
| Root                                                                    | 409 `organization.cannot_leave_root`                 | "Suspend them instead" | J4                      |
| A member whose role here (in root, any role) is at or above the actor's | 403 `role.cannot_act_on_role_at_or_above_your_level` | Read only              | Somebody of higher rank |
| The last administrator, counting only undated memberships (#250)        | 409 `organization.would_leave_no_administrator`      | —                      | Make another first      |
| Not a member, or second click                                           | 404 `organization.member_not_found`                  | Gone already           | Reload                  |

**What else changes.** Letter `organization.membership_removed`. Their work stays under their name. Audit: `organization.member_remove`. Their places on the organisation's teams go in the same transaction ([departments](departments.md)); the removal states `kernel.membership.changed`, and the helpdesk gives what they owned back to its teams' queues ([routing](../15-data-support/helpdesk-routing.md), #182 C8); the grant sweep does the same for a membership that expires. A back-office door an invitation opened closes when no other membership reaches (`account.admin_reach_revoked`); the sweep closes it for an expired one, with no actor.

**Order and time.** A request of theirs already past the gate finishes.

**Can it be taken back.** By inviting them again; their former role is remembered nowhere.

### J6. Choose which organisation I act in

**Where they are.** The user menu of the panel, or an account page on the site.

1. `GET /me/organizations` → each with id, key, name, `isRoot`, `roleId`, `status`.
2. They pick → the client sends `X-Organization: <key>` from now on, drops every cache and reads
   [GET /admin/me](permissions-and-denials.md).

**Result.** They act there, with that membership's rights in place of their own.

**If, and else.**

| What is different                      | Answer                         | What they see                         | What next                                                      |
| -------------------------------------- | ------------------------------ | ------------------------------------- | -------------------------------------------------------------- |
| One membership                         | 200, one row                   | No switcher needed                    | —                                                              |
| A suspended or expired one             | 200, with its effective status | Draw it grey                          | Picking it is 403 `authz.organization_unknown_or_not_a_member` |
| The organisation's key moved meanwhile | 403                            | The remembered choice stopped working | Re-read this list; choose again                                |
| Signed out                             | 401                            | Sign in                               | —                                                              |

**What else changes.** Nothing on the server: the choice lives in the client.

**Order and time.** No cache. **Can it be taken back.** Pick another.

## Seen as a product

1. **Fixed (F-028):** suspending, dating and removing a member run `assertMayActOnMember` (`src/services/organization/membership-admin.service.ts`), which asks the rank, and in root every role the person holds.
2. **Fixed (F-029, #250):** `countOrganizationAdmins` (`src/services/organization/last-administrator.ts`) counts only an
   undated membership (`UNBOUNDED_GRANT`), as the instance's own lock-out floor does: one with an end date still to come is not
   an administrator the organisation can rely on, so removing, suspending, demoting or dating the last undated one is 409 even
   while another holds the role until Friday. The count and the write are one transaction under the organisation's own lock, so
   two requests each taking one of the last two away cannot both pass.
   **And from outside this page (#301):** an administrator is also lost by an act on the role or on the account, and those are
   refused with the same 409, naming the organisations in `details.organizations`: taking `memberships:manage` out of the role or
   deleting it into one without it ([roles](roles.md)), and closing, erasing or demoting the account
   ([close, reopen, erase](../02-people/close-reopen-and-erase-an-account.md), [roles of a person](../02-people/roles-of-a-person.md)).
   The rule is in `src/services/organization/last-administrator.ts`; a root membership and an archived organisation are not under it there.
3. **Fixed (F-026, #249):** changing a member's role (`updateMember`) and the role an invitation names (`assertRoleGrantable`) ask `assertMayHandOutRole` beside the rank: the actor must hold every capability the role carries, as they are acting (#302). Acting in this organisation (`X-Organization`) that is what their membership role here carries, and what they hold globally does not count; acting for the instance it is what they hold globally, and their role here does not. It is the same set the request itself is judged by.
4. **Fixed (F-299):** `updateMember` (`src/services/organization/membership-admin.service.ts`) decides every refusal of status, date
   and role first and writes the three in one statement, so a refusal of any leaves none written and no audit row.
5. **Fixed (F-300):** `inviteToOrganization` (`src/services/organization/invitation.service.ts`) answers
   `invitation_already_pending` only for a unique violation and lets any other failure through; an expired pending invitation for
   the address is closed (`revokedAt`) in the same transaction as the insert, so it no longer blocks a new one.
6. **Fixed (F-030):** `acceptInvitation` (`src/services/organization/invitation.service.ts`) claims the invitation and writes the membership in one transaction, refuses a suspended membership and leaves an existing role alone.
7. **Fixed (F-039):** invitations (sent, revoked, accepted), role changes (from which role to which), suspensions and removals each
   write a row under `organization.*`. An invitation is named by its id, never by the address it went to.
8. **Fixed (F-590):** the description of `GET /me/organizations` says `status` is the effective one, narrowed by the end date and
   the organisation's status, which is what it returns (`src/routes/account/me-organizations.routes.ts`).
9. An invited person cannot see who invited them, to what, or as what, before accepting (checked: no read by token).
10. **Fixed (#181):** a customer who accepts a role that grants something reaches the back office, in that organisation
    only. One whose role grants nothing is in and can do nothing, as before.
11. Members cannot be searched or filtered by role or status (checked).
12. The letter about a role gives its key, not its name, and is not in the recipient's language for that word (checked).
13. Nobody can leave an organisation, or decline an invitation, by themselves (checked).

14. **Fixed (#349):** an organisation administrator reads the roles they may give (`GET /admin/organizations/{id}/assignable-roles`,
    `listAssignableRoles`, `src/services/organization/membership-admin.service.ts`).

Open question: should an expired invitation be renewed in place?

## Operations told here

| Operation                                                     | Journey | Scenario document                                                                                                 |
| ------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------- |
| `GET /admin/organizations/{id}/members`                       | J1      | [scenario](../../endpoints/scenarios/admin-memberships/GET_admin_organizations_id_members.md)                     |
| `GET /admin/organizations/{id}/invitations`                   | J1      | [scenario](../../endpoints/scenarios/admin-memberships/GET_admin_organizations_id_invitations.md)                 |
| `GET /admin/organizations/{id}/assignable-roles`              | J1, J4  | [scenario](../../endpoints/scenarios/admin-memberships/GET_admin_organizations_id_assignable_roles.md)            |
| `POST /admin/organizations/{id}/invitations`                  | J1      | [scenario](../../endpoints/scenarios/admin-memberships/POST_admin_organizations_id_invitations.md)                |
| `DELETE /admin/organizations/{id}/invitations/{invitationId}` | J2      | [scenario](../../endpoints/scenarios/admin-memberships/DELETE_admin_organizations_id_invitations_invitationId.md) |
| `POST /me/organizations/invitations/{token}/accept`           | J3      | [scenario](../../endpoints/scenarios/admin-memberships/POST_me_organizations_invitations_token_accept.md)         |
| `PATCH /admin/organizations/{id}/members/{userId}`            | J4      | [scenario](../../endpoints/scenarios/admin-memberships/PATCH_admin_organizations_id_members_userId.md)            |
| `DELETE /admin/organizations/{id}/members/{userId}`           | J5      | [scenario](../../endpoints/scenarios/admin-memberships/DELETE_admin_organizations_id_members_userId.md)           |
| `GET /me/organizations`                                       | J6      | [scenario](../../endpoints/scenarios/admin-memberships/GET_me_organizations.md)                                   |
