# The second step

After the first proof, an account with an authenticator or a passkey is asked for a second one before
any session exists. The person may ask the browser to be remembered, and can forget remembered browsers
later.

## Who, and what must be true first

- Somebody who just passed a door of [signing-in.md](signing-in.md),
  [administrator-access.md](administrator-access.md) or a [hand-off](identities-and-hand-off.md), and
  holds the `challengeToken` it returned. It is good for five minutes and one success.
- The account has an authenticator **or** a passkey, or its password sign-in looked odd.
- The browser is not one it remembered. Only cookies remember a browser: a token client is always asked.
- For the list of remembered browsers: an ordinary session.

## The map

```mermaid
flowchart TD
  T["challengeToken (5 minutes)"] --> K{"What do they have?"}
  K -->|"authenticator"| C["POST /auth/2fa with code"]
  K -->|"recovery code"| C
  K -->|"passkey"| O["POST /auth/2fa/webauthn/options (200)"]
  O --> W["Browser asks for the key"]
  W --> CW["POST /auth/2fa with webauthn"]
  K -->|"nothing, sign-in looked odd"| E["Code from the email"]
  E --> C
  C -->|"401"| K
  CW -->|"401"| K
  C --> S["Session, step-up"]
  CW --> S
  S -->|"rememberDevice"| D["trusted_device cookie (30 days)"]
  D -. "skips this step next time" .-> T
```

## Journeys

### J1. Somebody with an authenticator app signs in

**Where they are.** A sign-in answered 200 with `twoFactorRequired: true`. No cookie was set.

1. The screen keeps `challengeToken` in memory (never in the address) and shows a code box, "use a
   recovery code", "use a passkey" and a box "remember this browser".
2. `POST /auth/2fa` with `challengeToken`, `code`, `rememberDevice`. The same box takes the app's code
   or a recovery code; the server tries the first and then the second.
3. 200 `{ authenticated: true }`, cookies (or the pair in the body), and a step-up window. The profile
   is not in the answer: read `GET /admin/auth/me` in the panel or `GET /auth/me` elsewhere.

**Result.** A session. With `rememberDevice`, a `trusted_device` cookie for
`security_trusted_device_days` (30).

**If, and else.**

| What is different                                       | Answer                                      | What the person sees                  | Next                                                                             |
| ------------------------------------------------------- | ------------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------- |
| Wrong code, used recovery code, the same app code twice | 401 `security.invalid_two_factor_challenge` | "Not right"                           | Try again: the challenge is not spent by a miss                                  |
| Older than five minutes, already used, forged           | the same 401                                | The same text; the screen cannot tell | The screen keeps its own five-minute clock and sends them back to the first step |
| Five failures in the window from this address           | the same 401, for the right code too        | The same                              | Wait: tries refused by the lock are not counted, so it ends as the failures age  |
| Account disabled meanwhile                              | the same 401                                | The same                              | **Dead end** by design                                                           |
| Neither `code` nor `webauthn`                           | 401 `security.invalid_two_factor_challenge` | "Not right"                           | Type one                                                                         |
| Lost phone, has recovery codes                          | 200; the code is gone                       | Signed in; a notice arrives           | Make new codes ([J3 there](authenticator-and-recovery.md))                       |
| Lost phone, no codes, no passkey                        | none                                        | **Dead end**: no way out here         | An operator ([J5 there](authenticator-and-recovery.md))                          |
| Page reloaded in between                                | the token is gone                           | First step again                      | Sign in again; by code this needs a new code, since the first was spent          |
| Second click                                            | 401 for the second                          | Ignore once the first succeeded       | Button disabled                                                                  |
| Lost network after success                              | none; the repeat is 401                     | "Not right"                           | Read the profile first: cookies may have arrived                                 |
| Token client sends `rememberDevice: true`               | 200, ignored                                | Asked again next time                 | Nothing                                                                          |
| More than ten in ten minutes from one address           | 429 `RATE_LIMITED`                          | Wait                                  | Wait                                                                             |

**What else changes.** Attempt row (method `totp`, `recovery`, `webauthn` or `email_code`), last
login, session, `auth.recovery_code_used` notice when a recovery code was used, and the browser's row
in the trusted list.

**Order and time.** The factor is checked first; then the challenge's id is marked used, so two
different factors for one challenge give one session. That mark lives in the shared store and is skipped when the store
is away. An app code is refused once its time step was used.

**Can it be taken back.** Sign out; forget the browser (J4).

### J2. Somebody signs in with a passkey

**Where they are.** At the second step, with a passkey.

1. `POST /auth/2fa/webauthn/options` with `challengeToken`. 200 `{ options, token }`, never cached.
2. The browser shows its own dialog; the person touches the key.
3. `POST /auth/2fa` with `challengeToken`, `webauthn: { authToken: token, response }`, `rememberDevice`.
4. 200 as in J1.

**Result.** A session, and the key's counter and last use are updated.

**If, and else.**

| What is different                                   | Answer                                      | What the person sees             | Next                                        |
| --------------------------------------------------- | ------------------------------------------- | -------------------------------- | ------------------------------------------- |
| Challenge no longer good                            | 401 `security.invalid_two_factor_challenge` | First step                       | Sign in again                               |
| The account has no passkey                          | 400 `security.webauthn_no_passkeys`         | Button hidden, code box          | Use a code                                  |
| They cancel the dialog, or it times out             | no call                                     | Back to the choice               | Again, or a code                            |
| The options are older than five minutes             | 401, generic                                | "Not right"                      | Ask for options again                       |
| A key of somebody else, a copied key (counter back) | 401, recorded as `twofa_failed`             | "Not right"                      | Another factor                              |
| The panel and the shop are on different domains     | 401: the key belongs to one domain          | Always "not right": **dead end** | Recovery code; owner sets the relying party |
| Old browser without passkeys                        | no call                                     | Button hidden                    | A code                                      |

**What else changes.** As J1.

**Order and time.** Options may be asked for many times; each has its own token of five minutes. The
token carries an id and is spent by its first verified assertion, so an authenticator that does not
count cannot replay it.

**Can it be taken back.** As J1.

### J3. Somebody without a second step is asked because the sign-in looks odd

**Where they are.** A right password after at least five failures in a row, at an instance whose level
for this kind of account is `CHALLENGE` (administrators by default; customers are `OFF`).

1. The password door answers `twoFactorRequired`, sends a code to the account's email, and a notice
   `auth.suspicious_sign_in`.
2. `POST /auth/2fa` with `challengeToken` and the emailed `code`.
3. 200 as in J1, and only now is the sign-in recorded as a success: the password half was recorded as
   `risk_challenged`. A wrong code here is recorded as `risk_challenge_failed` and does not lock the
   account.

**Result.** A session.

**If, and else.**

| What is different                                                                     | Answer                                         | What the person sees                                 | Next                                                          |
| ------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------- |
| A code was asked for too soon or too often (three in ten minutes, or the resend wait) | 200 `twoFactorRequired`, no new code           | The code sent earlier is the one to type             | Type it; else wait and sign in again                          |
| The code could not be sent (the mail channel failed)                                  | 503 `auth.otp.channel_unavailable`             | "Cannot send a code now"                             | Later                                                         |
| The account has no email                                                              | 503 `auth.otp.channel_unavailable`             | "Cannot send a code now": **dead end** for this door | Sign in another way                                           |
| The account has an authenticator                                                      | no email is sent; the usual second step        | J1                                                   | J1                                                            |
| An account with no password                                                           | never challenged (the code is its first proof) | Signed in, with a notice                             | Nothing                                                       |
| Two wrong codes                                                                       | 401 `security.invalid_two_factor_challenge`    | "Not right"                                          | Again; the code locks after its own limit, with the same text |

**What else changes.** The notice goes at most once per account, signals and hour.

**Order and time.** The code is sent before the answer. Trying the same password again is challenged
again: the challenge is not a success, so the run of failures it was raised on stands.

**Can it be taken back.** Not applicable.

### J4. Somebody looks at remembered browsers and forgets one

**Where they are.** My account, security, trusted browsers.

1. `GET /me/security/trusted-devices` (paged): label or browser, created, last used, `expiresAt`.
   Empty: "no browser is remembered".
2. "Forget" on one: `DELETE /me/security/trusted-devices/{id}`. 200. The row leaves the list.
3. "Forget all": `POST /me/security/trusted-devices/revoke-all`. 200 `{ revoked: 2 }`.

**Result.** The next sign-in from there asks for the second step. Nobody is signed out.

**If, and else.**

| What is different                      | Answer                                                              | What the person sees   | Next                               |
| -------------------------------------- | ------------------------------------------------------------------- | ---------------------- | ---------------------------------- |
| Already forgotten, or another person's | 404 `security.trusted_device_not_found`                             | The row goes away      | Read the list again                |
| Forget all with none                   | 200 `{ revoked: 0 }`                                                | "Nothing to forget"    | Nothing                            |
| Session ran out                        | 401 `auth.access_expired` or `auth.missing_or_invalid_access_token` | One refresh            | Repeat                             |
| Support visit                          | 403 `auth.a_support_session_may_not_do_this`                        | "Not during a visit"   | Leave the visit                    |
| Token client                           | 200, list as for anybody                                            | It has none of its own | Nothing                            |
| They expected the device to be out     | 200                                                                 | Still signed in there  | [End the session](sessions.md) too |

**What else changes.** Nothing else: no notice, no audit line.

**Order and time.** Immediate: the row is read at every sign-in. The list does not mark which row is
this browser.

**Can it be taken back.** Remember again at the next second step.

## Seen as a product

1. The page cannot know whether to offer the authenticator box, a passkey button or "check your email":
   the 200 says only `twoFactorRequired`. A passkey is discovered by a 400. (checked in code)
2. **Fixed (F-276):** a suspicion challenge whose code could not be sent, or whose account has no email,
   is refused with 503 `auth.otp.channel_unavailable` instead of a prompt; a code asked too soon or too
   often counts as the one already sent (`sendSuspicionCode` in `src/services/auth/password-login.ts`).
3. **Fixed (F-024):** an administrator's sign-in finished by `POST /auth/2fa` sends `admin.login.succeeded`, as a password one does.
   A customer's sends none.
4. **Fixed (F-277):** an operator holding `second_factor_reset:manage` removes a lost second step with
   `DELETE /admin/users/{id}/second-factor`, behind a fresh step-up, with an audit row and a notice
   to the person ([J5 there](authenticator-and-recovery.md)).
5. Password change and password reset keep remembered browsers (checked in code: neither revokes
   trusted devices). After a theft the stolen browser still skips the second step.
6. One generic 401 for expired, used, locked and wrong is safe and unhelpful: a person locked out keeps
   typing right codes. The page should name all reasons in one sentence.

7. **Fixed (F-577):** docs/endpoints/scenarios/auth/POST_auth_2fa.md:12 and :48 now say that a challenge is
   single-use, its id spent once the factor verified (#838, repaired), as `src/services/security/challenge-spend.ts` does.

## Operations told here

| Operation                                      | Journey    | Scenario document                                                                                     |
| ---------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------- |
| `POST /auth/2fa`                               | J1, J2, J3 | [scenario](../../endpoints/scenarios/auth/POST_auth_2fa.md)                                           |
| `POST /auth/2fa/webauthn/options`              | J2         | [scenario](../../endpoints/scenarios/auth/POST_auth_2fa_webauthn_options.md)                          |
| `GET /me/security/trusted-devices`             | J4         | [scenario](../../endpoints/scenarios/account-security/GET_me_security_trusted-devices.md)             |
| `DELETE /me/security/trusted-devices/{id}`     | J4         | [scenario](../../endpoints/scenarios/account-security/DELETE_me_security_trusted-devices_id.md)       |
| `POST /me/security/trusted-devices/revoke-all` | J4         | [scenario](../../endpoints/scenarios/account-security/POST_me_security_trusted-devices_revoke-all.md) |
