# Support visits

"It does not work on my page." An operator looks at the site as that person, for ten minutes at most,
either only reading or able to act. Everything the visit does is written down with both names, and a
supervisor reads it afterwards.

## Who, and what must be true first

- Acting: `impersonation.create`. Looking: `impersonation.readonly.create`. `impersonation:manage` gives
  both, `impersonation_readonly:manage` the second alone. Both starts need a **fresh** step-up, whatever
  the instance's policy.
- The target is ranked below the operator, is not the operator, and is not of the install tier.
- The setting `impersonation_notify_customer` decides whether the person is told.
- The cache store is up: whether a visit was stopped is read from it, and without it a visit is refused.
- Reading the record: `audit.list` for the list and `audit.view` for one. `supervision:read` is not enough.

## The map

```mermaid
stateDiagram-v2
  state "Panel session" as P
  state "Visit, reading" as R
  state "Visit, acting" as W
  state "Record" as A
  P --> R: POST impersonate/readonly, fresh step-up
  P --> W: POST impersonate, fresh step-up
  R --> P: stop, ten minutes, right lost, newer visit
  W --> P: stop, ten minutes, right lost, newer visit
  R --> R: every change refused and logged
  W --> W: identity and security refused and logged
  P --> A: GET /admin/support-visits/
```

## Journeys

### J1. An operator looks at somebody's order page

**Where they are.** The person's page. Two buttons: "View as", and, for who may, "Act as".

1. "View as" → `POST /admin/users/{id}/impersonate/readonly` → perhaps 403 `STEP_UP_REQUIRED`: the
   panel asks for the proof (`01-access`), then repeats.
2. → 200 `{ subject, expiresAt }`, and the **access cookie is replaced** by the visit's. The refresh cookie
   stays the operator's.
3. The panel opens the storefront with a bar that does not go away: whose account, reading only, the
   minutes left, "End visit". The panel itself is closed to this browser for now.
4. They read what the person reads. A press on any button that changes something is refused.
5. "End visit" → [`POST /auth/impersonate/stop`](../../endpoints/scenarios/auth/POST_auth_impersonate_stop.md) (`01-access`) → the operator's own cookies are back.

**Result.** The operator saw the page; nothing of the person changed; the visit is on record.

**If, and else.**

| What is different                              | The answer                                                                                  | What the operator sees                           | What next                                                                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Themselves, a peer, a senior, the install tier | 403 `impersonation.not_permitted_against_this_account`                                      | One message for all                              | —                                                                                                              |
| Erased, absorbed, unknown                      | 404 `user.not_found`                                                                        | —                                                | —                                                                                                              |
| The account is disabled                        | 200 at the start; then every request is 401, since the visit resolves as a disabled account | A visit that opens on an error                   | Stop is refused too, since it authenticates as the person: wait, or sign in again. The panel must not offer it |
| A change while only reading                    | 403 `auth.a_support_session_may_not_do_this`, written as `impersonation.denied`             | "You are only looking"                           | End, and act as                                                                                                |
| The panel in another tab of the same browser   | 403 `auth.support_session_cannot_use_the_admin_area`                                        | Every panel call fails                           | End the visit. Open visits in another window profile                                                           |
| A second visit started elsewhere               | The first is dead at its next request: 401 `auth.support_session_has_ended`                 | —                                                | One visit at a time                                                                                            |
| The operator's right is taken away             | 401 `auth.support_session_has_ended` at the next request                                    | —                                                | —                                                                                                              |
| The cache store is down                        | 401, the visit is treated as ended                                                          | —                                                | Later                                                                                                          |
| Ten minutes are over                           | The cookie is gone. A storefront that refreshes gets a session **of the operator**          | The site changes from the person to the operator | The bar must watch `expiresAt` and leave before                                                                |
| The stop cannot be written                     | 409 `auth.the_support_session_could_not_be_ended`                                           | Still inside                                     | Again                                                                                                          |
| A client that keeps its own tokens             | The token travels in a cookie only                                                          | A native panel cannot start a visit              | —                                                                                                              |

**What else changes.** `account.support_access` to the person if the setting says so; audit
`impersonation.start` with the visit, its kind, its end and whether the person was told; from then on
every record read inside the visit is counted, and for tables about persons listed
(`SupportVisitRead`, purged by its own window; the counters stay). The visit is in the person's session
list while it runs and in their activity.

**Order and time.** The token is signed, the cookie set, the person told, and then the start is written.
The end is written by the stop and only by the stop: a visit that ran out leaves no end.

**Can it be taken back.** The visit can be ended. That somebody looked cannot.

### J2. An operator does it for the person

**Where they are.** The person's page, on the phone with them: they cannot do it themselves.

1. "Act as" → `POST /admin/users/{id}/impersonate` → as J1, with a bar that says "You are acting as".
2. They do what was asked: an address, a cart, a preference, a return.
3. They end the visit and write to the person.

**Result.** The act stands as the person's, with the operator beside it in the audit and the history.

**If, and else.** As J1, and:

| What is different: they try                                                             | The answer                                           | What the operator sees                | What next                                                                                    |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------- |
| Anything that changes under `/me/security`: password, second factor, passkeys, sessions | 403 `auth.a_support_session_may_not_do_this`, logged | A refusal that names the visit        | The person does it themselves                                                                |
| `PATCH /me/profile`, `POST` and `DELETE /me/profile/email`, `PUT /me/profile/public`    | The same                                             | The same                              | [Correct the account](create-and-correct-an-account.md) from the panel, under their own name |
| `POST /me/data-export`                                                                  | The same. Its status may be read                     | The state of the last copy, no button | The person asks for it                                                                       |
| Signing out, signing out everywhere, starting a visit inside the visit                  | The same                                             | The same                              | End the visit with its own button                                                            |
| `POST /me/profile/phone/confirm`, `DELETE /me/profile/phone`                            | **Open.** See Found                                  | The change goes through               | They should not; only the person holds the code                                              |
| Addresses, preferences, tax data, the tour, orders, wallet, reviews                     | Open: that is what acting is for                     | The change goes through               | Write to the person                                                                          |
| Anything behind the person's own fresh step-up                                          | 403 `STEP_UP_REQUIRED`, which a visit cannot give    | A proof dialog that nobody can fill   | **Dead end** inside a visit                                                                  |

**What else changes.** Whatever the act changes, in the person's name; the person's notifications go to
the person as if they had done it.

**Order and time.** The person may be on the site at the same moment; both write the same record.

**Can it be taken back.** Act by act.

### J3. A supervisor reads what support did this week

**Where they are.** `system.audit`, "Support visits".

1. → `GET /admin/support-visits/?sort=-recordsRead` → a visit per row: operator, person, kind, from, to,
   `live`, how many acts, how much was read. Filters by operator, person and date. A visit with nothing
   counted has `volume: null` and sorts last in both directions.
2. One of them → `GET /admin/support-visits/{visitId}` → the acts, oldest first, paged, without the
   start and the end themselves.

**Result.** The week is read. Nothing is written.

**If, and else.**

| What is different            | The answer                                          | What the supervisor sees                                 | What next                          |
| ---------------------------- | --------------------------------------------------- | -------------------------------------------------------- | ---------------------------------- |
| Nobody started such a visit  | 404 `security.support_visit_not_found`              | —                                                        | —                                  |
| A visit ended by the clock   | `endedAt: null`, `live: true`, for ever             | Visits of last month "running"                           | Work it out: start and ten minutes |
| An erased person or operator | `subject` or `operator` without a name              | —                                                        | —                                  |
| No acts                      | An empty list and the note that reads are not in it | "Nothing was done", beside a count of forty records read | Show `volume` as "looked at"       |
| A sort that does not exist   | 400 naming those that do                            | —                                                        | —                                  |
| `supervision:read` only      | 403                                                 | —                                                        | Grant `audit:read`                 |
| A denied attempt             | It is an act of the visit, `impersonation.denied`   | Worth a mark                                             | —                                  |

**What else changes.** Nothing; reading the record is not itself recorded.

**Order and time.** Acts appear as they are written; the counters after each request of the visit.

**Can it be taken back.** Nothing to take back.

## Seen as a product

1. **Found:** an acting visit may confirm and cancel the person's phone change
   (`src/plugins/impersonation-denylist.ts:69`: the list names `PATCH /me/profile` because it moves the
   phone, and not the two routes that finish and drop the move).
2. **Found:** a visit ended by expiry is `live: true` for ever
   (`src/services/security/support-visit.service.ts:224`), although the start row holds its end.
3. **Found:** `recording.reads` is `false` with a note that reads are not recorded
   (`src/services/security/support-visit.service.ts:126`), in an answer that counts the records read.
   The note is also English in every language.
4. **Found:** a visit can be started on a disabled account and is then useless
   (`src/services/auth/impersonation.service.ts:154` looks at the erasure only).
5. The start is written after the cookie is out, by a writer that swallows its failure
   (`src/controllers/admin/admin-impersonation.controller.ts:77`): a visit may exist that no list shows.
6. After ten minutes a refreshing storefront silently becomes the operator's own session on the
   customer's site. The token for a visit and the cookie pair of the panel share one browser jar; a
   visit on its own host or window profile would end that.
7. No reason or ticket is asked for at the start. A supervisor sees who and whom, and never why.
8. The person sees the visit among their sessions and cannot end it (`01-access`). The refusal should
   at least say who can.
9. Whether the person is told is one setting for the instance. A visit that acts deserves telling always.

## Operations told here

| Operation                                     | Journey | Scenario document                                                                             |
| --------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `POST /admin/users/{id}/impersonate/readonly` | J1      | [scenario](../../endpoints/scenarios/admin-users/POST_admin_users_id_impersonate_readonly.md) |
| `POST /admin/users/{id}/impersonate`          | J2      | [scenario](../../endpoints/scenarios/admin-users/POST_admin_users_id_impersonate.md)          |
| `GET /admin/support-visits/`                  | J3      | [scenario](../../endpoints/scenarios/admin-audit/GET_admin_support_visits.md)                 |
| `GET /admin/support-visits/{visitId}`         | J3      | [scenario](../../endpoints/scenarios/admin-audit/GET_admin_support_visits_visitId.md)         |
