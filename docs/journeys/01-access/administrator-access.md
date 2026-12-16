# Administrator access

An administrator gets into the back office with email and password, keeps their own email, password and
panel language, signs out, and finds the way back after losing the password.

## Who, and what must be true first

- An active account with role `ADMIN` and a password. Every other account is refused exactly as an
  unknown one.
- A browser on an origin of `CORS_ORIGIN`. The back office uses cookies only, whatever transport header
  is sent.
- For the reset: an email address on the account and a mail channel. The link leads to
  `{PUBLIC_APP_URL}/admin/reset-password/<token>`, so the panel must be there.
- Nobody signs up here. An administrator is made by another one or at installation (02-people).

## The map

```mermaid
flowchart TD
  L["POST /admin/auth/login"] -->|"admin"| M["GET /admin/auth/me"]
  L -->|"twoFactorRequired"| T["Second step"]
  L -->|"challengeRequired"| W["Solve, send again"]
  W --> L
  T --> M
  M -->|"passwordChangeRequired"| P["PATCH /admin/auth/me"]
  M -->|"policy required, not enrolled"| E["Enrol a second step"]
  M --> H["The panel"]
  P --> H
  L -->|"forgotten"| R["POST /admin/auth/password-reset"]
  R --> K["Link in the mail, 30 minutes"]
  K --> C["POST /admin/auth/password-reset/complete"]
  C --> L
  H --> O["POST /admin/auth/logout"]
```

## Journeys

### J1. An administrator signs in for the day

**Where they are.** The panel's sign-in page, branded from `GET /config/`.

1. `POST /admin/auth/login` with `{ email, password }`. 200, one of three:
   `admin` (signed in, cookies and a step-up window), `twoFactorRequired` with `challengeToken`, or
   `challengeRequired` with a puzzle or captcha. The field tells which, never the status.
2. After a second step ([second-step.md](second-step.md)) there is no profile in the answer:
   `GET /admin/auth/me`.
3. The panel reads `admin.panelLocale`, `effectiveLocale`, `direction`, `roles`, `capabilities`,
   `twoFactor`, `passwordChangeRequired`, then `GET /admin/me` and `GET /admin/navigation` (03, 04).

**Result.** In the panel, in their own language and direction.

**If, and else.**

| What is different                                  | Answer                                                                                           | What the person sees                                              | Next                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | --------------------------------------------------------------- |
| Unknown, wrong, customer, disabled                 | 401 `auth.invalid_credentials`, one text                                                         | "Not right"                                                       | Again, or J4                                                    |
| Five failures in fifteen minutes from this address | the same 401 for the right password too; notice `auth.login.locked` to operations, once a window | "Not right"                                                       | Wait **without trying**, or another network; J4 does not unlock |
| Three failures                                     | 200 `challengeRequired`                                                                          | A short wait or a captcha                                         | Screen solves and repeats                                       |
| Password expired                                   | 401 `auth.password_has_expired`                                                                  | "Expired"                                                         | J4                                                              |
| Password given by somebody else                    | 200, `passwordChangeRequired: true`                                                              | The change form, nothing else                                     | J2                                                              |
| Any other panel request meanwhile                  | 403 `auth.password_change_required`, code `PASSWORD_CHANGE_REQUIRED`                             | The form again                                                    | J2                                                              |
| An odd sign-in                                     | 200 `twoFactorRequired` and a mailed code                                                        | "We sent you a code"                                              | [second-step.md](second-step.md)                                |
| The role was taken away while signed in            | 403 `auth.administrator_access_required`                                                         | Sign-in page with the reason                                      | Another administrator                                           |
| In a support visit                                 | 403 `auth.support_session_cannot_use_the_admin_area`                                             | "Leave the visit first"                                           | [sessions.md](sessions.md)                                      |
| A customer's session in the same browser           | 200, the cookies are replaced                                                                    | The shop tab is now the administrator                             | Use two browsers or two domains                                 |
| Panel origin not listed                            | the browser blocks the answer, or 403 `auth.origin_not_allowed` when it holds a cookie           | A network error                                                   | Owner's setting                                                 |
| More than ten in ten minutes from one address      | 429 `RATE_LIMITED`                                                                               | Wait                                                              | The whole office shares it                                      |
| Session ran out later                              | 401                                                                                              | One refresh ([sessions.md](sessions.md)), then the page as it was | Nothing is lost if the form keeps its values                    |

**What else changes.** Attempt row (context `admin`), last login, notice `admin.login.succeeded` or
`admin.login.failed` to the operations mailbox, `auth.new_device` to the person. The reactions modules
hang on a customer's sign-in do not run.

**Order and time.** As [the password door](signing-in.md#j4-somebody-signs-in-with-a-password): they are
the same function.

**Can it be taken back.** J3.

### J2. An administrator changes their own email, password or panel language

**Where they are.** My account, in the panel.

1. `GET /admin/auth/me` fills the form.
2. `PATCH /admin/auth/me` with what changed: `panelLocale` alone needs nothing; `newPassword` needs
   `currentPassword`; `email` needs `currentPassword` or a recent
   [step-up](password-and-step-up.md#j1-somebody-is-asked-for-recent-proof-and-gives-it).
3. 200 `{ admin }`, already in the new language. After a new password, every other session is out.

**Result.** The new value, and `passwordChangeRequired: false` after a password change.

**If, and else.**

| What is different                                         | Answer                                                           | What the person sees                                       | Next                                    |
| --------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------- |
| Empty body, unknown field, `newPassword` alone            | 400 `REQUEST_VALIDATION`                                         | Box marked                                                 | Fill                                    |
| `newPassword` under the instance's smallest length        | 400 by the shape, or 422 `auth.password_too_short` by the policy | The rule                                                   | Another                                 |
| Any other rule of the policy                              | 422, the keys of [J2 there](password-and-step-up.md)             | The rule                                                   | Another                                 |
| Wrong current password                                    | 400 `auth.current_password_incorrect`                            | "Not right"                                                | Again; not counted or limited (Found 2) |
| Email without proof                                       | 403 `STEP_UP_REQUIRED`                                           | Dialog                                                     | Prove, repeat                           |
| Email of another account                                  | 409 `account.email_in_use`                                       | "In use"                                                   | Another                                 |
| A language that is not enabled                            | 422 on `panelLocale`                                             | The list read again                                        | Choose one                              |
| `panelLocale: null`                                       | 200, follows the browser again                                   | Nothing                                                    | Nothing                                 |
| A mistyped email                                          | 200: it is the sign-in name at once                              | Cannot sign in next time: **dead end**, if also signed out | Another administrator corrects it       |
| Email **and** wrong current password with a valid step-up | 200 when only the email changes                                  | Nothing                                                    | Nothing                                 |
| Second click                                              | 400 for a password (the current one changed)                     | An error over a success                                    | Button disabled                         |
| Session ran out                                           | 401                                                              | One refresh, form kept                                     | Repeat                                  |

**What else changes.** For a password: other sessions end at once, notice `account.password_changed` to
the **old** address. For an email: nothing at all (Found 1). Remembered browsers stay.

**Order and time.** Proof comes before the look for a taken email, so nobody learns who has an account.

**Can it be taken back.** Change it again.

### J3. An administrator goes home

**Where they are.** User menu.

1. `POST /admin/auth/logout`. 200 always. A browser sends no refresh cookie here (its path is `/auth`), so
   the session is found by the access token and its chain is ended; cookies are cleared.
2. "Everywhere" is `POST /auth/logout-all` ([sessions.md](sessions.md#j3-somebody-signs-out-everywhere)).

**Result.** Signed out here.

**If, and else.**

| What is different                    | Answer                                                          | What the person sees              | Next                                                |
| ------------------------------------ | --------------------------------------------------------------- | --------------------------------- | --------------------------------------------------- |
| No session                           | 200                                                             | Sign-in page                      | Nothing                                             |
| The access token had already run out | 200, cookies cleared, **the session lives on** until it expires | Signed out, and still in the list | Refresh first, then sign out; or end it in the list |
| Offline                              | none                                                            | Looks out, is not                 | Say so                                              |
| In an ordinary support visit         | 200: the visit's cookie is dropped from the browser             | Sign-in page                      | Sign in; the visit runs out by itself               |
| In a read-only visit                 | 403 `auth.a_support_session_may_not_do_this`                    | "Leave the visit first"           | [sessions.md](sessions.md)                          |

**What else changes.** Nothing is sent, and no audit line is written.

**Order and time.** At once.

**Can it be taken back.** Sign in again.

### J4. An administrator has lost the password

**Where they are.** Sign-in page, "forgotten".

1. `POST /admin/auth/password-reset` with `{ email }`. 200 with the same words for everybody. The page
   says "if the account exists, a link is on its way".
2. They open the link in 30 minutes; the panel's page takes the token from the path and asks for a new
   password.
3. `POST /admin/auth/password-reset/complete` with `{ token, password }`. 200. They are **not** signed
   in: the page sends them to J1.

**Result.** A new password; every session of the account has ended; `passwordChangeRequired` is off.

**If, and else.**

| What is different                                                            | Answer                                         | What the person sees                             | Next                                                                  |
| ---------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------- |
| Unknown address, a customer's, a disabled administrator's                    | 200, nothing sent                              | Waits for a mail that does not come              | Another administrator                                                 |
| Asked again within two minutes                                               | 200, nothing sent, the first link holds        | The same                                         | Use the first mail                                                    |
| Asked again later                                                            | 200, the first link dies                       | Two mails; the older is "not valid"              | The newest one                                                        |
| The mail channel is down                                                     | 200                                            | Nothing: **dead end** for a single administrator | Server access                                                         |
| Not an address                                                               | 400 `REQUEST_VALIDATION`                       | Box marked                                       | Fix                                                                   |
| Expired, used, made up, a lost race                                          | 400 `auth.password_reset_invalid`              | "Ask for a new link"                             | Step 1                                                                |
| The password breaks a rule                                                   | 422, the rule's key; the link is **not** spent | The rule                                         | Another password                                                      |
| Over 512 characters or empty                                                 | 400 `REQUEST_VALIDATION`                       | Box marked                                       | Fix                                                                   |
| They have a second step and lost the phone                                   | 200, and J1 still asks for it                  | **Dead end**: the reset does not remove it       | Recovery code; nothing else exists ([second-step.md](second-step.md)) |
| They were locked out                                                         | 200, and J1 is still 401 until the window ends | "Not right" with the new password                | Wait without trying                                                   |
| More than five requests, or ten completions, in ten minutes from one address | 429 `RATE_LIMITED`                             | Wait                                             | Wait                                                                  |
| A customer tries it                                                          | 200, nothing                                   | Waits                                            | Codes                                                                 |

**What else changes.** Token hash with its end, notice `auth.admin_password_reset`, audit
`account.password_reset.request`; on completion all sessions revoked, notice `account.password_changed`
("all"), audit `account.password_reset.complete`.

**Order and time.** The policy is asked before the token is spent; the token is spent in the same
conditional write as the password.

**Can it be taken back.** An unused link dies by itself or by a newer one. A request nobody made can be
ignored.

## Seen as a product

1. **Found:** src/services/auth/admin-auth.service.ts:237-283. A change of the administrator's own email
   writes no audit line, sends no notice to the old address, keeps the old confirmation mark on the new
   address and asks nobody to confirm it. A customer's change needs a confirmation link and warns the old
   address; the more powerful account has neither. With a step-up window open, one request moves the
   sign-in name, and J4 then mails the link to the new one.
2. **Found:** src/services/auth/admin-auth.service.ts:192 and :243. A wrong `currentPassword` is neither
   recorded nor limited beyond the write tier; the customer's own change locks after five.
3. **Found:** src/controllers/auth/admin-auth.controller.ts:105. The step-up is read from the cookie only;
   elsewhere `presentedStepUp` (src/plugins/step-up-guard.ts:16) takes the header too. A panel that keeps
   its own tokens is asked for ever.
4. **Found:** src/services/auth/admin-auth.service.ts:139. No `admin.login.succeeded` for a sign-in that
   passed a second step (see [second-step.md](second-step.md#seen-as-a-product)).
5. Open question: administrators may come in by the customer's code and Google doors (checked in code:
   `accountMaySignIn(user, "customer")` does not look at the role), and that session opens the panel. A
   mailbox alone is then enough, past the password, its expiry, its forced change and the suspicion check.
   Should `authenticateAdmin` ask which door opened the session?
6. A password reset keeps remembered browsers, so a stolen one still skips the second step. (checked in code)
7. The reset's two branches take different time (the file says so itself). Open question: queue the mail?
8. Open question: an instance with one administrator and a broken mail channel has no way in from the
   product. The installation guide should name the command, if there is one. _unverified_

## Operations told here

| Operation                                  | Journey | Scenario document                                                                      |
| ------------------------------------------ | ------- | -------------------------------------------------------------------------------------- |
| `POST /admin/auth/login`                   | J1      | [scenario](../../endpoints/scenarios/auth/POST_admin_auth_login.md)                    |
| `GET /admin/auth/me`                       | J1, J2  | [scenario](../../endpoints/scenarios/admin-auth/GET_admin_auth_me.md)                  |
| `PATCH /admin/auth/me`                     | J2      | [scenario](../../endpoints/scenarios/admin-auth/PATCH_admin_auth_me.md)                |
| `POST /admin/auth/logout`                  | J3      | [scenario](../../endpoints/scenarios/admin-auth/POST_admin_auth_logout.md)             |
| `POST /admin/auth/password-reset`          | J4      | [scenario](../../endpoints/scenarios/admin/POST_admin_auth_password_reset.md)          |
| `POST /admin/auth/password-reset/complete` | J4      | [scenario](../../endpoints/scenarios/admin/POST_admin_auth_password_reset_complete.md) |
