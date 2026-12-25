# Sessions and activity of a person

"Was that me?" and "sign me out everywhere". An operator sees where somebody is signed in, what
happened around their account, and ends sessions for them. The person has the same two screens for
themselves in `01-access`.

## Who, and what must be true first

- `users.view` to read, `users.edit` to end. Rank to end an operator's session, unless it is one's own.
- The activity reaches as far back as the security log is kept (a setting; a purge takes the rest, see
  [privacy-and-retention.md](privacy-and-retention.md)).
- **Only for an operator who speaks for the instance** (acting in its own organisation, or holding the permission
  for every organisation): an account is not one organisation's. Anyone else is 403 `user.instance_only`, whatever
  their role grants, and finds their customers at [the people of an organisation](people-of-an-organisation.md) ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  P["The person's page"] --> S["GET /admin/users/{id}/sessions"]
  P --> A["GET /admin/users/{id}/activity"]
  S -->|"a device"| D["DELETE /admin/users/{id}/sessions/{sessionId}"]
  S -->|"all"| R["POST /admin/users/{id}/sessions/revoke-all"]
  S -->|"a support visit"| X["404: it cannot be ended here"]
  D --> N["The person is told"]
  R -->|"at least one ended"| N
  R -->|"none"| Q["200, revoked 0, nobody told"]
```

## Journeys

### J1. A person writes that somebody else is in their account

**Where they are.** The person's page, "Security".

1. → `GET /admin/users/{id}/sessions` → a page of sessions: device rows (address, user agent, transport
   `cookie` or `token`, `deviceId`, since when), and before them, on the first page, the support visits
   running now (`kind: "support"`, which operator, until when). No credential is in any row.
2. → `GET /admin/users/{id}/activity` → sign-ins that worked and that failed, and the security acts
   around the account, each with a label in the operator's language, address, user agent and who did it
   if it was not the person. Filters by date.
3. The operator compares the two and asks the person.
4. One stranger's device → `DELETE /admin/users/{id}/sessions/{sessionId}` → 200 naming the person. A
   session is a chain of refreshed tokens; the whole chain ends.
5. Or everything → `POST /admin/users/{id}/sessions/revoke-all` → 200 `{ user, revoked }`.
6. The list is read again. The password, the second factor and the passkeys are the person's own to
   change (`01-access`), but a second factor the person lost may be removed for them by an operator with
   `second_factor_reset:manage`
   ([`DELETE /admin/users/{id}/second-factor`](../../endpoints/scenarios/admin-users/DELETE_admin_users_id_second_factor.md),
   `01-access`); the email and the phone are in
   [create-and-correct-an-account.md](create-and-correct-an-account.md).

**Result.** The ended sessions fail at their next request, not when their token runs out: every request
looks its session up [src/plugins/auth.plugin.ts].

**If, and else.**

| What is different                            | The answer                                                                      | What the operator sees                     | What next                                                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| No session                                   | 200, empty                                                                      | "Not signed in anywhere"                   | —                                                                                                                       |
| An unknown id                                | 404 `user.not_found`                                                            | —                                          | —                                                                                                                       |
| An erased account                            | 200: the row is there, the sessions are not                                     | A tombstone's empty security page          | —                                                                                                                       |
| Another person's session id                  | 404 `security.session_not_found`, theirs lives                                  | —                                          | —                                                                                                                       |
| The id of a support visit                    | 404 `security.session_not_found`: it is the id of a log entry                   | "End" fails on a row that is on the screen | Hide the button on `kind: "support"`                                                                                    |
| "Sign out everywhere" during a support visit | 200, the visit runs on                                                          | The visit still listed                     | Deactivate, or take the operator's right away: both end it at once                                                      |
| A peer or a senior                           | 403 rank, sessions alive, nobody told                                           | —                                          | Somebody above                                                                                                          |
| The operator's own                           | 200, and the panel's own next call is 401                                       | Signed out of the panel                    | Warn before                                                                                                             |
| A second click                               | 200 again: the session is found and ended already; the notice is not sent twice | —                                          | —                                                                                                                       |
| A second "everywhere"                        | 200 `revoked: 0`, nobody told                                                   | "There was nothing to end"                 | —                                                                                                                       |
| The person signs in again in between         | That new session is not ended by the earlier call                               | A new row                                  | Close the account, if it is the stranger ([close-reopen-and-erase-an-account.md](close-reopen-and-erase-an-account.md)) |
| More rows than a page                        | Support rows on page one only, counted in the total                             | The last page may be short                 | —                                                                                                                       |

**What else changes.** Both reads leave a trace: `user.sessions_read`, `user.activity_read`. An ended
session: `user.session_revoke` or `user.sessions_revoke_all`, and `account.session_revoked` to the
person's contact address, which says when and not why. Both are in their activity feed as done by support.

**Order and time.** The notice is queued after the sessions ended. A device that refreshes at the same
instant: the chain is followed to its newest token; one minted after the walk is a new link that the
walk may miss (_unverified_ under load).

**Can it be taken back.** No; the person signs in again.

## Seen as a product

1. **Fixed (F-267):** `listSecurityActivity` takes the actor branch only for the person's own
   `account.*` acts; an operator's act on somebody (`user.*`, `impersonation.*`) is in the feed of the
   person it was done to, not in the operator's own (`src/services/security/activity-feed.service.ts`).
2. The feed leaves out a role given or taken, a changed phone, an unlinked identity, a merge and a
   copy of the data collected. The phone is a way in and belongs there. Checked in the allow-list.
3. A support visit is listed among the sessions and cannot be ended by anybody but its operator. Give
   the row an end, or say why not.
4. Rank is checked against the account for ending, and not for reading: a junior reads where an owner
   is signed in, from which address. Checked.
5. `revoke-all` ends device sessions; trusted devices that skip the second factor remain
   (_unverified_ for this path). The label "everywhere" promises more.

## Operations told here

| Operation                                       | Journey | Scenario document                                                                             |
| ----------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `GET /admin/users/{id}/sessions`                | J1      | [scenario](../../endpoints/scenarios/admin-users/GET_admin_users_id_sessions.md)              |
| `GET /admin/users/{id}/activity`                | J1      | [scenario](../../endpoints/scenarios/admin-users/GET_admin_users_id_activity.md)              |
| `DELETE /admin/users/{id}/sessions/{sessionId}` | J1      | [scenario](../../endpoints/scenarios/admin-users/DELETE_admin_users_id_sessions_sessionId.md) |
| `POST /admin/users/{id}/sessions/revoke-all`    | J1      | [scenario](../../endpoints/scenarios/admin-users/POST_admin_users_id_sessions_revoke-all.md)  |
