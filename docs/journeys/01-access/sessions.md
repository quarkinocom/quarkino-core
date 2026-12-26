# Sessions

A person stays signed in without noticing it, signs out here or everywhere, sees which devices are in,
and ends one. An operator who acts as a customer leaves that visit here too.

## Who, and what must be true first

- Staying in needs the refresh token, nothing else: no access token is read.
- Signing out needs nothing at all. Signing out everywhere and the device list need a session.
- Leaving a support visit needs the visit's own access token, and the operator's refresh cookie to come
  back.

## The map

```mermaid
flowchart TD
  L["Signed in"] -->|"15 minutes"| E["401 auth.access_expired"]
  E --> R["POST /auth/refresh"]
  R -->|"200: new pair, old row revoked"| L
  R -->|"401 auth.refresh_expired"| O["Sign-in page"]
  R -->|"401 auth.refresh_reused: an exchanged token replayed after its window"| X["This session ended"]
  X --> O
  L -->|"POST /auth/logout"| O
  L -->|"POST /auth/logout-all"| X2["Every session revoked"]
  X2 --> O
  L -->|"DELETE /me/security/sessions/{id}"| K["That device is out at once"]
  V["Support visit (10 minutes)"] -->|"POST /auth/impersonate/stop"| OP["Operator's own session"]
```

## Journeys

### J1. Somebody keeps a page open all day

**Where they are.** Anywhere, signed in.

1. A request answers 401: `auth.access_expired` for a token client. In a browser the cookie usually ends
   with the token, so the answer there is `auth.missing_or_invalid_access_token`, and the client must try
   one refresh for that key too.
2. The client sends **one** `POST /auth/refresh` (cookies, no body; or `{ refreshToken }` with
   `X-Session-Transport: token`), shared by all waiting requests and locked between tabs.
3. 200: new cookies and "refreshed", or the new pair. The waiting requests are sent again.

**Result.** The same session goes on, with a new row. The old access token is refused from now on,
even if it has minutes left, because its row was revoked.

**If, and else.**

| What is different                                                                                                                                                  | Answer                                                                                                                     | What the person sees                                         | Next                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------- |
| No token                                                                                                                                                           | 401 `auth.refresh_missing`                                                                                                 | Sign-in page, with the way back remembered                   | Sign in                                        |
| Unknown token, or a cookie token sent in a body (or the reverse)                                                                                                   | 401 `auth.refresh_invalid`; nothing is spent                                                                               | The same                                                     | Sign in                                        |
| Unused longer than the idle lifetime, or past the maximum                                                                                                          | 401 `auth.refresh_expired`                                                                                                 | "You were signed out for safety"                             | Sign in                                        |
| The token was already exchanged, more than `auth_refresh_reuse_seconds` ago (30 by default), or it is an older token of the chain, or its successor was signed out | 401 `auth.refresh_reused`; **this** session is over, on whichever device holds it; the others go on (#205)                 | "Signed out as a precaution: a sign-in token was used twice" | Sign in; look at [history](account-history.md) |
| This session was ended that way, by somebody else's replay                                                                                                         | 401 `auth.refresh_reused`, on its next refresh                                                                             | The same words, so they know why                             | The same                                       |
| The token was ended (signed out, or ended in J4)                                                                                                                   | 401 `auth.refresh_invalid`; nothing else is touched                                                                        | Sign-in page on this device only                             | Sign in                                        |
| The answer was lost and the client repeats it within the window                                                                                                    | 200 with the same successor refresh token the exchange issued, and a fresh access token for that session; no new row       | Nothing                                                      | —                                              |
| The same with the window set to 0                                                                                                                                  | 401 `auth.refresh_reused`; this session is over                                                                            | Out on this device, with no theft                            | Sign in                                        |
| Two tabs at once, no lock                                                                                                                                          | both 200, with one and the same refresh token; with the window at 0 one is 401 `auth.refresh_invalid` and nothing is ended | Nothing                                                      | The lock still saves a request                 |
| During a support visit                                                                                                                                             | 401 `auth.impersonated_session_cannot_be_refreshed`                                                                        | "The visit is over"                                          | J6                                             |
| Account disabled or erased since                                                                                                                                   | 401 `auth.refresh_invalid`, and every chain of the account is revoked                                                      | Sign-in page                                                 | **Dead end** by design                         |
| More than sixty in ten minutes from one address                                                                                                                    | 429 `RATE_LIMITED`                                                                                                         | Wait; a whole office shares it                               | Wait                                           |
| Offline                                                                                                                                                            | none                                                                                                                       | Must **not** be signed out: keep the page                    | Refresh when back                              |
| Under a proxy prefix                                                                                                                                               | 401 `auth.refresh_missing`: the cookie's path is `/auth`                                                                   | Out every fifteen minutes                                    | Serve the API at its host's root               |

**What else changes.** One more row in the chain, with address, browser and device id; the old one
points to it.

A replay of an exchanged token is in the audit log: `account.session.reuse_ended` when it ended the session
(also in the person's activity), `account.session.reuse_answered` when it was answered inside the window. Both name
the session, the address and the browser, never a token.

**Order and time.** The presented row is claimed (revoked), its successor written and the two linked in one
transaction. Two refreshes at one moment leave one living chain, and a session ended while it is being
refreshed does not go on under the new token.

**Can it be taken back.** No.

### J2. Somebody signs out of this device

**Where they are.** Menu, sign out.

1. `POST /auth/logout`. Always 200, with or without a session; it clears `access_token` and
   `refresh_token`, and ends the session of the presented refresh token, whatever it was refreshed into
   since: a refresh at the same moment does not keep it alive (#349). A token client sends the token in the body.
2. The screen drops everything it holds and opens the sign-in page, also when the call failed.

**Result.** This session is over at once. An operator's own support visits end too.

**If, and else.**

| What is different                      | Answer                                       | What the person sees                            | Next                                                          |
| -------------------------------------- | -------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------- |
| No session, unknown or revoked token   | 200                                          | Signed out                                      | Nothing                                                       |
| Offline                                | none                                         | Looks signed out, cookies are still there       | The screen should say so and repeat                           |
| During a support visit                 | 403 `auth.a_support_session_may_not_do_this` | "Leave the visit instead"                       | J6                                                            |
| From a foreign page                    | 403 `auth.origin_not_allowed`                | Nothing                                         | Nothing                                                       |
| Somebody else signs in on this browser | 200                                          | `trusted_device` and `step_up` cookies are left | They are bound to the person, so do not serve another account |

**What else changes.** The push registrations of that session are removed, so the next person on this
browser is sent nothing of the first one's. Nothing is sent or audited.

**Order and time.** At once; a page already open fails on its next request.

**Can it be taken back.** Sign in again.

### J3. Somebody signs out everywhere

**Where they are.** Security page, after losing a phone.

1. `POST /auth/logout-all`, with a session. 200; all refresh tokens of the account are revoked, the
   present one too, and cookies are cleared. A session being refreshed at that moment ends too (#349).

**Result.** Out on every device at once.

**If, and else.**

| What is different             | Answer                                       | What the person sees           | Next                                                                                                    |
| ----------------------------- | -------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------- |
| No live session               | 401 `auth.missing_or_invalid_access_token`   | Sign-in page                   | Sign in first; somebody who cannot, cannot do this: **dead end**, support ends the sessions (02-people) |
| Second click                  | 401                                          | Treated as done                | Nothing                                                                                                 |
| Support visit                 | 403 `auth.a_support_session_may_not_do_this` | "Not during a visit"           | Leave                                                                                                   |
| Remembered browsers, passkeys | stay                                         | The second step may be skipped | Forget the browsers in [second-step.md](second-step.md)                                                 |
| A step-up                     | stays until its time                         | Nothing                        | Nothing                                                                                                 |

**What else changes.** Every push registration of the account is removed. No notice, no audit line.

**Order and time.** A sign-in that finishes a moment later is not covered.

**Can it be taken back.** No.

### J4. Somebody looks at who is in, and ends one device

**Where they are.** Security page, devices.

1. `GET /me/security/sessions` (paged): device or browser, address, start, last use, `current`, `kind`
   (`device` or `support`). Support visits that are open now stand first on page one.
2. "End" on one: `DELETE /me/security/sessions/{id}`. 200. If the device refreshed since the list was
   read, the chain is followed to its living row.
3. "End all others": `POST /me/security/sessions/revoke-others`. 200 `{ revoked }`. This one is kept.

**Result.** The ended device is refused on its next request.

**If, and else.**

| What is different                         | Answer                                                              | What the person sees                    | Next                                    |
| ----------------------------------------- | ------------------------------------------------------------------- | --------------------------------------- | --------------------------------------- |
| Ended already, or somebody else's         | 404 `security.session_not_found`                                    | The row goes away                       | Read again                              |
| The row is a support visit                | 404 `security.session_not_found`                                    | A button that cannot work: **dead end** | The screen hides it for `kind: support` |
| Their own current session                 | 200, they are out                                                   | Sign-in page                            | The screen should confirm               |
| Old session without an id in its token    | `current: false` on every row                                       | No "this device"                        | It goes away at the next refresh        |
| Only this one is in                       | 200 `{ revoked: 0 }`                                                | "No other device"                       | Nothing                                 |
| The ended device comes back and refreshes | 401 `auth.refresh_invalid`                                          | That device is out; the owner stays in  | Nothing                                 |
| In a support visit                        | 403 for both writes                                                 | "Not during a visit"                    | Leave                                   |
| Session ran out                           | 401 `auth.access_expired` or `auth.missing_or_invalid_access_token` | One refresh; the list's ids still work  | Nothing                                 |

**What else changes.** Nothing is sent or audited when the owner does it. An operator who ends a
customer's session (02-people) does send a notice.

**Order and time.** Immediate, because the row is read on every request. A request already running
finishes.

**Can it be taken back.** That device signs in again.

### J5. An app keeps its session without cookies

**Where they are.** A phone app.

1. At sign-in it sent `X-Session-Transport: token` and `X-Device-Id` (8 to 128 of letters, digits,
   `.`, `_`, `:`, `-`; anything else is ignored). It stores the refresh token in the phone's safe store.
2. It sends `Authorization: Bearer`, and refreshes as in J1 with `{ refreshToken }`.
3. It signs out with `{ refreshToken }` in the body of `POST /auth/logout`.

**Result.** The same sessions, visible in the same list under the device's name.

**If, and else.**

| What is different                                 | Answer                                                                                                                     | What the person sees           | Next                      |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------- |
| A web view that also carries the access cookie    | 400 `auth.two_transports`                                                                                                  | An error on every page         | The app clears the cookie |
| Two processes of the app refresh at once          | both 200 with the same refresh token, within the window; later than it, 401 `auth.refresh_reused` and this session is over | Nothing, or out on this device | One process refreshes     |
| A refresh token got as a cookie is sent in a body | 401 `auth.refresh_invalid`; nothing spent                                                                                  | Sign-in page                   | Sign in on this transport |
| A device id outside the rule                      | accepted, ignored                                                                                                          | No device name in the list     | Fix the app               |
| Reinstalled                                       | nothing is sent                                                                                                            | An orphan row until it expires | End it in J4              |

**What else changes.** As J1: the device id is kept with the chain.

**Order and time.** As J1 and J2. Answers with tokens are never cached.

**Can it be taken back.** As J2.

### J6. An operator leaves a support visit

**Where they are.** The storefront, as the customer, with a banner (`GET /auth/me` said
`impersonated: true`). The visit's start is told in 02-people.

1. "Leave": `POST /auth/impersonate/stop`. It is allowed in a read-only visit too.
2. The server ends **all** open visits of this operator, records `impersonation.stop`, then refreshes
   the operator's own session from their refresh cookie. 200 "Support session ended." and the
   operator's cookies.
3. The screen goes back to the panel and reads `GET /admin/auth/me`.

**Result.** The operator is themselves again; the visit's token is dead.

**If, and else.**

| What is different                                                | Answer                                                                      | What the person sees                                                          | Next                                                         |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Not in a visit                                                   | 409 `auth.this_is_not_a_support_session`                                    | Nothing to leave                                                              | Back to the panel                                            |
| The mark cannot be written (shared store away)                   | 409 `auth.the_support_session_could_not_be_ended`                           | "Try again": the visit goes on                                                | Again, or wait for its ten minutes                           |
| Ten minutes passed                                               | 401 `auth.missing_or_invalid_access_token`: the cookie ended with the visit | The client refreshes, and the storefront is now signed in as the **operator** | The page must read `GET /auth/me` after a refresh and say so |
| The right to impersonate was taken away, or ended in another tab | 401 `auth.support_session_has_ended`                                        | The same                                                                      | The same                                                     |
| The operator's own session ended meanwhile                       | the visit is ended, then 401 `auth.refresh_missing` or another refresh key  | Sign-in page                                                                  | Sign in                                                      |
| Second click                                                     | 401 or 409                                                                  | Ignore once the first succeeded                                               | Nothing                                                      |
| A new visit within the same second as the stop                   | refused as ended                                                            | "Ended"                                                                       | Wait a second                                                |
| Any security write during the visit                              | 403 `auth.a_support_session_may_not_do_this`, recorded                      | "Not during a visit"                                                          | Leave, or ask the customer                                   |
| Panel request during the visit                                   | 403 `auth.support_session_cannot_use_the_admin_area`                        | The panel fails                                                               | Leave                                                        |

**What else changes.** Audit lines; the customer's list no longer shows the visit; the notice
`account.support_access` was sent at the start.

**Order and time.** The visit ends before the operator's session is renewed, so a failure there never
leaves the visit open.

**Can it be taken back.** A new visit.

## Seen as a product

1. **Fixed (F-011):** the visit's token is read the way the guards read it, from the `Authorization` header or the cookie, so the deny list and the read-only rule bind a visit that sends `Bearer` too (`src/plugins/impersonation-denylist.ts`, the `jwtVerify` in the hook).
2. **Fixed (F-013):** a token that was ended, not exchanged (`replacedByTokenId` empty), is only refused as invalid; only a rotated token that is replayed ends a session, its own (#205) (`rotateRefreshToken` in `src/services/auth/token.service.ts`).
3. **Fixed (#205):** a client that repeats a refresh after a timeout is answered with the same successor for
   thirty seconds, and a replay after that ends its own session and no other
   ([D-014](../../decisions/D-014-refresh-token-reuse.md)).
4. **Fixed (F-014):** `rotateRefreshToken` claims the presented token and writes its successor in one transaction (`rotateRefreshTokenRow`), so of two refreshes at one moment one rotates, the other is given the same successor, and only one chain lives.
5. **Fixed (F-015):** in `authenticateOptional` (`src/plugins/auth.plugin.ts`) only `jwtVerify` is forgiven, the live-session check (`sessionIsLive`) is asked, and the refusal of an ended visit (`assertImpersonationStillLive`) is outside any `catch`.
6. **Fixed (F-016):** `rotateRefreshToken` reads the account and, when it is missing, deleted or not `ACTIVE`, revokes the chain and refuses the refresh (`src/services/auth/token.service.ts`).
7. The denylist names `/me/security`, `/me/identities` and `/me/profile` (F-010), and leaves
   [contact numbers](contact-numbers.md) open to an ordinary visit on purpose: a contact number is not a
   sign-in identifier. (checked in code: `DENIED_PREFIXES` in src/plugins/impersonation-denylist.ts)
8. Ending a device, all devices, or signing out everywhere leaves no line in the
   [activity](account-history.md), so a thief who throws the owner out leaves no trace there. (checked in code)
9. Open question: a visit that runs out by itself turns, on the next refresh, into the operator's own
   session on the same storefront page. A cart or a form begun for the customer is then sent as the
   operator. Should the client be told that the identity changed? (checked in code: the visit replaces the
   access cookie only, src/controllers/admin/admin-impersonation.controller.ts:72)

10. **Fixed (F-578):** the session scenario documents say that revocation ends the session on its next
    request (#864): the guard asks whether the session is live on every request
    (src/plugins/auth.plugin.ts:422), so a revoked device cannot call revoke-others either.

## Operations told here

| Operation                                  | Journey | Scenario document                                                                                 |
| ------------------------------------------ | ------- | ------------------------------------------------------------------------------------------------- |
| `POST /auth/refresh`                       | J1, J5  | [scenario](../../endpoints/scenarios/auth/POST_auth_refresh.md)                                   |
| `POST /auth/logout`                        | J2, J5  | [scenario](../../endpoints/scenarios/auth/POST_auth_logout.md)                                    |
| `POST /auth/logout-all`                    | J3      | [scenario](../../endpoints/scenarios/auth/POST_auth_logout_all.md)                                |
| `GET /me/security/sessions`                | J4      | [scenario](../../endpoints/scenarios/account-security/GET_me_security_sessions.md)                |
| `DELETE /me/security/sessions/{id}`        | J4      | [scenario](../../endpoints/scenarios/account-security/DELETE_me_security_sessions_id.md)          |
| `POST /me/security/sessions/revoke-others` | J4      | [scenario](../../endpoints/scenarios/account-security/POST_me_security_sessions_revoke-others.md) |
| `POST /auth/impersonate/stop`              | J6      | [scenario](../../endpoints/scenarios/auth/POST_auth_impersonate_stop.md)                          |
