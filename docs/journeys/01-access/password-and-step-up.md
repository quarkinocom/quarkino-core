# Own password and step-up

A customer sets a first password, changes it, or goes back to codes only. And anybody, customer or
administrator, proves again that it is really them when something sensitive asks for recent proof.

## Who, and what must be true first

- A session, not inside a support visit.
- For the password: role `CUSTOMER`, and `password` among `auth_methods`. Otherwise setting and removing
  answer 404 `auth.password_sign_in_is_not_offered`; reading still answers. An administrator is 403
  `auth.operator_password_is_changed_in_the_panel` and uses
  [administrator-access.md](administrator-access.md).
- For the step-up: a passkey, a second step (app or recovery code), or a password when there is no
  second step. A customer with neither a password nor a second step proves a code to the account's
  own verified phone (J6). A passkey also needs the instance's passkey settings (relying party and origin).

## The map

```mermaid
flowchart TD
  G["GET /me/security/ (hasPassword)"] -->|"false"| N["Set a first password"]
  G -->|"true"| C["Change or remove"]
  N --> U{"Recent proof?"}
  U -->|"no: 403 STEP_UP_REQUIRED"| S["POST /me/security/step-up"]
  S -->|"200"| P
  S -.->|"passkey"| O["POST /me/security/step-up/options"]
  O -->|"signed assertion"| S
  U -->|"yes"| P["PUT /me/security/password"]
  C -->|"current password"| P
  C -->|"remove"| U2{"Recent proof?"}
  U2 -->|"no"| S2["POST /me/security/step-up"]
  U2 -->|"yes"| D["DELETE /me/security/password"]
  S2 --> D
  P --> R["Other sessions end, notice sent"]
  D --> R2["Sessions stay, notice sent"]
```

## Journeys

### J1. Somebody is asked for recent proof and gives it

**Where they are.** In the middle of something: changing the email, exporting their data, removing the
password; or an administrator whose policy is `required`, saving anything in the panel.

1. The write answers 403 with code `STEP_UP_REQUIRED`. Nothing was done; the form keeps its values.
2. The screen reads `GET /me/security/2fa` to know what to ask: `passkeys.count` above 0 offers the
   passkey (J5), `hasSecondFactor` true asks for a code, false for the password.
3. `POST /me/security/step-up` with `{ code }` or `{ password }`, or `{ webauthn }` after J5. 200 `{ steppedUp: true }` and a
   `step_up` cookie for `security_step_up_max_age_minutes` (10). A client with a bearer token gets
   `stepUpToken` and `stepUpExpiresInSeconds`, and sends it as `X-Step-Up-Token`.
4. The screen repeats the first request by itself.

**Result.** For ten minutes sensitive writes go through. A fresh sign-in opens the same window, except a
hand-off.

**If, and else.**

| What is different                                                                             | Answer                                                                                              | What the person sees                                        | Next                                                     |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------- |
| Wrong or already used code                                                                    | 400 `security.code_invalid`                                                                         | "Not right"                                                 | Next code                                                |
| They have a second step and type the password                                                 | 400 `security.code_invalid`                                                                         | "A code is needed"                                          | Type a code                                              |
| Their second step is a passkey, and they send a wrong code                                    | 400 `security.step_up_passkey_only`                                                                 | "Use a recovery code"                                       | The passkey (J5), or a recovery code                     |
| Wrong password, no second step                                                                | 400 `security.password_incorrect`                                                                   | "Not right"                                                 | Again                                                    |
| Five misses in the window, by account and address                                             | 400 `security.code_invalid` (second step) or `security.password_incorrect`, even for a right answer | "Not right"                                                 | Wait the window: refused tries are not counted           |
| No second step **and** no password, and a verified phone (a customer who signs in by text)    | 400 `security.step_up_phone_code_required`, not counted                                             | "We will text you a code"                                   | J6                                                       |
| No second step **and** no password, and no verified phone (a customer who uses emailed codes) | 400 `security.step_up_nothing_to_prove`, not counted                                                | "Add one first", which itself needs the proof: **dead end** | Sign out and in again: a sign-in opens the window        |
| Only a passkey, recovery codes lost                                                           | 200 with the passkey (J5)                                                                           | The key's prompt                                            | —                                                        |
| Came by a hand-off and has neither                                                            | 400 `security.step_up_nothing_to_prove`, and a new hand-off opens no window                         | **Dead end**                                                | Sign in by a code if there is an address; otherwise none |
| The window closed while the form was open                                                     | 403 `STEP_UP_REQUIRED` again                                                                        | The dialog again                                            | Repeat                                                   |
| Dialog closed                                                                                 | no call                                                                                             | The form, unsent                                            | Later                                                    |
| Lost network after the 200                                                                    | the cookie may be there                                                                             | The screen repeats the write first                          | 403 means ask again                                      |
| Session ran out                                                                               | 401                                                                                                 | One refresh; the step-up survives it                        | Repeat                                                   |
| Support visit                                                                                 | 403 `auth.a_support_session_may_not_do_this`                                                        | "Not during a visit"                                        | Leave                                                    |

**What else changes.** A failure writes a login-attempt row (`twofa_failed` or `bad_password`), so it
counts toward the lockout of the sign-in door. A success writes none. No notice.

**Order and time.** The proof names the person, not the session: it is good in another session of the
same account that holds the cookie or token, and it outlives a sign-out until its time ends.

**Can it be taken back.** It ends by itself. There is no "end now".

### J2. A customer sets a first password

**Where they are.** Security page. `GET /me/security/` answered `{ hasPassword: false }`.

1. They type a new password twice; the page shows `passwordPolicy.minLength` from `GET /auth/config`.
2. `PUT /me/security/password` with `{ newPassword }`. Without recent proof, 403 `STEP_UP_REQUIRED` and
   J1. Soon after a sign-in it passes at once.
3. 200 `{ hasPassword: true, sessionsRevoked: 1 }`. "Other devices were signed out."

**Result.** The password door works for them, if it is on.

**If, and else.**

| What is different                             | Answer                                                                                            | What the person sees     | Next                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------- |
| Too short, too long                           | 422 `auth.password_too_short`, `auth.password_too_long`                                           | The rule under the box   | Another                             |
| A missing class                               | 422 `auth.password_needs_lower_case`, `…_upper_case`, `…_a_digit`, `…_a_symbol`                   | The rule                 | Another                             |
| Known from a leak                             | 422 `auth.password_is_known_to_be_breached`                                                       | "This one is known"      | Another                             |
| Door off                                      | 404 `auth.password_sign_in_is_not_offered`                                                        | The section is not drawn | Owner                               |
| An administrator                              | 403 `auth.operator_password_is_changed_in_the_panel`                                              | A link to the panel      | There                               |
| A second tab set one meanwhile                | 422 `auth.current_password_required`, or 409 `auth.password_changed_meanwhile` at the same moment | "It has a password now"  | J3                                  |
| Empty, or over 512 characters                 | 400 `REQUEST_VALIDATION`                                                                          | Box marked               | Fix                                 |
| More than ten in ten minutes from one address | 429 `RATE_LIMITED`                                                                                | Wait                     | Wait                                |
| Network lost after the save                   | it is set                                                                                         | Thinks nothing happened  | The repeat asks for the current one |

**What else changes.** Other sessions end at once. Notice `account.password_changed` (cannot be switched
off), audit `account.password.set`.

**Order and time.** Who may, proof, policy, one conditional write, then the consequences.

**Can it be taken back.** J4.

### J3. A customer changes the password

**Where they are.** Security page, `hasPassword: true`.

1. `PUT /me/security/password` with `{ currentPassword, newPassword }`. A step-up does not stand in for
   the current one.
2. 200 `{ hasPassword: true, sessionsRevoked }`; this session stays.

**Result.** As J2, audit `account.password.change`.

**If, and else.** As J2, and:

| What is different                          | Answer                                                                   | What the person sees       | Next                         |
| ------------------------------------------ | ------------------------------------------------------------------------ | -------------------------- | ---------------------------- |
| No current password sent                   | 422 `auth.current_password_required`                                     | Box marked                 | Type it                      |
| Wrong                                      | 401 `auth.current_password_incorrect`: not about the session, no refresh | "Not right"                | Again                        |
| Five wrong in the window from this address | the same 401 for the right one; the sign-in door is locked too           | "Not right"                | Wait the window              |
| Forgotten                                  | none                                                                     | A link "remove it instead" | J4, then J2: both by step-up |
| The same as now, or used lately            | 422 `auth.new_password_must_differ`, `auth.password_was_used_recently`   | The rule                   | Another                      |
| Two changes at once                        | 409 `auth.password_changed_meanwhile` for one                            | "Changed a moment ago"     | Sign in with the other       |

**What else changes.** As J2.

**Order and time.** As J2; the current password is proved before the new one is judged.

**Can it be taken back.** By another change, unless reuse is refused.

### J4. A customer goes back to codes only

**Where they are.** Security page, perhaps after forgetting the password.

1. "Remove the password", with the warning that codes are what remains.
2. `DELETE /me/security/password`, with recent proof (always asked). 200 `{ hasPassword: false }`.

**Result.** The password door refuses them as it refuses an unknown identifier.

**If, and else.**

| What is different                                                | Answer                                 | What the person sees          | Next                                                            |
| ---------------------------------------------------------------- | -------------------------------------- | ----------------------------- | --------------------------------------------------------------- |
| No recent proof                                                  | 403 `STEP_UP_REQUIRED`                 | J1                            | A forgotten password cannot prove itself: sign in again by code |
| No address or number a code could go to, or the code door is off | 409 `auth.password_is_the_only_way_in` | Why, and "add an email first" | Add one, then again                                             |
| None to remove                                                   | 200 `{ hasPassword: false }`           | As after a removal            | Nothing                                                         |
| Changed at the same moment                                       | 409 `auth.password_changed_meanwhile`  | "Changed a moment ago"        | Read again                                                      |
| Door off, administrator, visit                                   | 404, 403, 403 as J2                    |                               |                                                                 |

**What else changes.** Earlier passwords are forgotten, notice `account.password_removed`, audit
`account.password.remove`. No session ends.

**Order and time.** The check of a code that could arrive reads the settings as they are now; closing the
code door afterwards strands these people.

**Can it be taken back.** J2.

### J5. Somebody proves it with a passkey

**Where they are.** In the step-up dialog of J1, on a device that holds one of their passkeys.
`GET /me/security/2fa` said `passkeys.count` is above 0.

1. "Use a passkey" → `POST /me/security/step-up/options`, no body → 200 `{ options, token }`, never
   cached: the assertion options for **every** passkey of the account (relying party, challenge,
   allowed credentials and their transports, user verification preferred), and a challenge token that
   lives five minutes.
2. The browser asks the authenticator: a touch, a face, a PIN. It answers a signed assertion.
3. `POST /me/security/step-up` with `{ webauthn: { authToken: <token>, response: <assertion> } }`.
   The server checks the token, that the credential is this account's, the signature, the relying
   party and origin, and that the counter moved; it spends the challenge, moves the counter, and
   answers as J1: 200 `{ steppedUp: true }` and the `step_up` cookie, or the token for a bearer
   client.
4. The screen repeats the first request by itself.

**Result.** As J1: for `security_step_up_max_age_minutes` (10) sensitive writes go through. A passkey
works for an administrator and a customer alike, whatever their policy, and is asked before a code
or a password is looked at.

**If, and else.**

| What is different                                 | Answer                                                  | What the person sees                | Next                        |
| ------------------------------------------------- | ------------------------------------------------------- | ----------------------------------- | --------------------------- |
| No passkey on the account                         | 400 `security.webauthn_no_passkeys` on the options      | Offer a code or the password        | J1 with those               |
| They cancel the browser's prompt                  | no second call                                          | The dialog                          | Again, or a code            |
| More than five minutes between the two calls      | 400 `security.webauthn_verification_failed`, counted    | "Not verified"                      | Ask for new options         |
| The same assertion sent twice                     | 400 `security.webauthn_verification_failed`, counted    | The second fails; the first stood   | Nothing: the window is open |
| A key of another account, or a forged answer      | 400 `security.webauthn_verification_failed`, counted    | "Not verified"                      | Another key                 |
| A cloned authenticator whose counter did not move | 400 `security.webauthn_verification_failed`, counted    | "Not verified"                      | Remove that passkey         |
| Too many misses: the proof is locked              | 400 `security.code_invalid` before the key is looked at | "Not right", even for the right key | Wait for the lockout to end |
| A challenge token of another account              | 400 `security.webauthn_verification_failed`             | "Not verified"                      | Ask for new options         |
| Not signed in, or the session ran out             | 401                                                     | One refresh                         | Repeat                      |
| A support visit                                   | 403 `auth.a_support_session_may_not_do_this`, audited   | "Not during a visit"                | Leave                       |
| The account was disabled meanwhile                | 401 `auth.user_gone` on the step-up                     | Signed out                          | —                           |

**What else changes.** The options call writes nothing that stays: the challenge lives in the token.
The verified assertion moves the passkey's counter and spends the challenge. A failed one writes a
login-attempt row (`twofa_failed`), counted toward the lockout of the sign-in door, as a wrong code is.
No notice, no audit row on success.

**Order and time.** Options first, then within five minutes the step-up; each challenge is good once.
Two dialogs asking options at once get two challenges, each good for its own assertion. The options
call is not counted and not limited beyond the general ceiling.

**Can it be taken back.** As J1, it ends by itself.

### J6. A customer with no password proves a code to their phone

**Where they are.** In the step-up dialog of J1, signed in by a code to their phone: no password, no
second step, the login phone verified. The first step-up without a proof answered
`security.step_up_phone_code_required`.

1. "Text me a code" → `POST /me/security/step-up/phone-code`, no body → 200
   `{ codeLength, expiresInSeconds }`. The code goes to the account's own login number, never to one
   typed here, as the sign-in code's text (`auth.otp_code_sms`): the same pattern on a gateway that
   sends patterns, metered and stopped by the text kill switch like every text.
2. `POST /me/security/step-up` with `{ phoneCode }`. 200 `{ steppedUp: true }` and the `step_up`
   cookie, or the token for a bearer client, as J1.

**Result.** As J1. The code is spent.

**If, and else.**

| What is different                                                                   | Answer                                                                     | What the person sees        | Next                                      |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------- | ----------------------------------------- |
| The account has a password or a second step                                         | 400 `security.step_up_phone_not_offered` on the send                       | Offer that proof            | J1 or J5                                  |
| No verified phone, or an operator                                                   | 400 `security.step_up_nothing_to_prove`                                    | "Nothing to confirm with"   | Sign in again                             |
| The login phone was proved in the last `security_step_up_phone_cooldown_hours` (24) | 400 `security.step_up_phone_changed_recently`, on the send and the step-up | "Number confirmed recently" | Sign in again: a sign-in opens the window |
| A fourth code in fifteen minutes, or the step-up locked out by wrong tries          | 429 `security.step_up_phone_code_too_often`, `Retry-After`                 | A countdown                 | Wait                                      |
| Texts are off, or no gateway reaches the number                                     | 503 `security.step_up_phone_unavailable`, nothing sent                     | "Cannot text you now"       | Sign in again                             |
| A wrong code                                                                        | 400 `security.step_up_phone_code_invalid`, `details.attemptsLeft`, counted | "n tries left"              | Type again                                |
| The last wrong try (`auth_otp_max_attempts`), an old, spent or never-sent code      | 400 `security.step_up_phone_code_expired`, counted                         | "Ask for a new code"        | Step 1 again                              |
| The number moved after the code was sent                                            | 400 `security.step_up_phone_changed_recently`                              | "Number changed recently"   | Sign in again                             |

The window of `security_step_up_phone_changed_recently` runs from the moment the number was proved
(`phoneVerifiedAt`), not from when it was typed or changed: a number support set stays unproved
until a code to it is typed back, and only then does the window start. A number that arrived
recently with an older proof (an account merge moves one) is refused too: the window is open while
either the proof or the last change of the number is recent. The number the account was made with,
proved by its sign-up's own code and never changed, has none.

**What else changes.** A wrong code writes a login-attempt row (`twofa_failed`, method `otp`), counted
toward the lockout of the sign-in door. A sign-in code is not a step-up code and the other way round:
the step-up's is kept apart, under the account.

**Order and time.** A new code replaces the earlier one. It lives `auth_otp_code_ttl_seconds` and has
`auth_otp_max_attempts` tries of its own.

**Can it be taken back.** As J1, it ends by itself.

## Seen as a product

1. **Fixed (F-007):** `performStepUp` asks `proofFor(...).assertNotLockedOut` and records each miss through `proof.failed`, so a guess at the step-up locks as the sign-in door does (`src/services/security/step-up.service.ts`).
2. **Fixed (F-275, #127):** the step-up accepts a passkey assertion (J5); an account with neither a
   password nor a second step is told `security.step_up_nothing_to_prove` instead of a wrong password,
   and a passkey account that sends a wrong code is told to use a recovery code. A customer who signs in
   by emailed code still has nothing to give: no emailed code is accepted for a step-up. One who signs
   in by texted code proves a code to the account's own verified phone (J6).
   (`src/services/security/step-up.service.ts`, checked in code)
3. The proof is not bound to the session and is not cleared by signing out (checked in code). On a shared
   computer it dies only by its ten minutes.
4. The step-up dialog cannot learn from the 403 which proof to ask for; it needs a second call. (checked
   in code)
5. Open question: should the owner closing `otp` be told how many accounts have no other way in?
6. Password expiry (`auth_password_expiry_days`) has no warning call: a customer learns of it when
   refused ([J4 there](signing-in.md)). (checked in code)

## Operations told here

| Operation                              | Journey    | Scenario document                                                                             |
| -------------------------------------- | ---------- | --------------------------------------------------------------------------------------------- |
| `POST /me/security/step-up`            | J1, J5, J6 | [scenario](../../endpoints/scenarios/account-security/POST_me_security_step-up.md)            |
| `POST /me/security/step-up/phone-code` | J6         | [scenario](../../endpoints/scenarios/account-security/POST_me_security_step-up_phone-code.md) |
| `POST /me/security/step-up/options`    | J5         | [scenario](../../endpoints/scenarios/account-security/POST_me_security_step_up_options.md)    |
| `GET /me/security/`                    | J2, J3     | [scenario](../../endpoints/scenarios/account-security/GET_me_security.md)                     |
| `PUT /me/security/password`            | J2, J3     | [scenario](../../endpoints/scenarios/account-security/PUT_me_security_password.md)            |
| `DELETE /me/security/password`         | J4         | [scenario](../../endpoints/scenarios/account-security/DELETE_me_security_password.md)         |
