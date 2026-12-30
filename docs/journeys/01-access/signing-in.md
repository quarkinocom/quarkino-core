# Signing in

A person opens the sign-in page, proves who they are by a code, a password or Google, and leaves with
a session; a first sign-in by code or Google also makes the account. The second step, when the account
has one, continues in [second-step.md](second-step.md).

## Who, and what must be true first

- Anybody. No session is needed, and one that exists is simply replaced in the browser's cookies (the
  old session is not ended; it stays in the list of [sessions](sessions.md)).
- The door must be in the setting `auth_methods` (default `otp,google`; empty or unknown values fall
  back to the default). A door that is off answers 403 `auth.this_sign_in_method_is_not_available`,
  and for codes both the request and the check.
- A code by text needs a working gateway and an instance that accepts phones
  (`auth_otp_identifiers`, default `email`).
- Google needs the instance's client id, which is in its environment, and `auth_google_enabled` (default
  on); with the switch off the route is 403 `auth.this_sign_in_method_is_not_available`, as a door
  missing from `auth_methods` is.
- A new account needs `auth_registration_open` (default on), the identifiers of
  `auth_required_identifiers` (default `email`), and the documents marked as required at registration.

## The map

```mermaid
flowchart TD
  C["GET /auth/config"] --> Q{"Which door?"}
  Q -->|"code"| R["POST /auth/otp/request (200)"]
  R --> V["POST /auth/otp/verify"]
  Q -->|"password"| P["POST /auth/password"]
  Q -->|"Google"| G["POST /auth/google"]
  P -->|"challengeRequired"| W["Solve work or captcha"]
  W --> P
  V -->|"422 documents owed"| D["Accept documents"]
  D --> V
  G -->|"422 documents owed"| D2["Accept documents"]
  D2 --> G
  V --> X{"Second step?"}
  P --> X
  G --> X
  X -->|"yes"| S2["POST /auth/2fa"]
  X -->|"no"| S["Session and step-up"]
  S2 --> S
  S --> M["GET /auth/me"]
  E["Link in an email"] --> VE["GET /auth/verify-email/{token} (302)"]
```

## Journeys

### J1. Somebody opens the sign-in page for the first time

**Where they are.** On the storefront or in an app, signed out.

1. The page asks `GET /auth/config`, with nothing in it. The answer says which identifiers the
   instance knows (`identifiers.email`, `.phone`, `.username`), which a new account must have
   (`requiredIdentifiers`), the doors (`methods`: for a code its channels, identifiers and
   `codeLength`), `registrationOpen`, `documentsAtRegistration` (key, title, version),
   `passwordPolicy.minLength` and `antiAutomation`.
2. The page draws only the doors with `enabled: true`, one identifier box that says "email" or
   "email or phone", as many code boxes as `codeLength`, and the documents with their boxes when
   registration is open.
3. If a cookie from before still works, `GET /auth/me` answers `{ user, impersonated, impersonator }`
   and the page is skipped. `impersonated: true` is a support visit: the page shows the banner of
   [sessions.md](sessions.md#j6-an-operator-leaves-a-support-visit).

**Result.** A page that offers only what will be accepted.

**If, and else.**

| What is different                                              | Answer                                     | What the person sees                        | Next                             |
| -------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------- | -------------------------------- |
| No cookie, at `GET /auth/me`                                   | 401 `auth.missing_or_invalid_access_token` | The sign-in page                            | Sign in                          |
| The access token ran out                                       | 401 `auth.access_expired`                  | Nothing: one refresh, then the same request | [sessions.md](sessions.md)       |
| The account went away between the guard and the read           | 401 `auth.user_gone`                       | The sign-in page                            | Sign in with another account     |
| No door is enabled and reachable (`google` only, no client id) | 200, every method `enabled: false`         | A page with nothing to press: **dead end**  | The owner changes `auth_methods` |
| `registrationOpen: false`                                      | 200                                        | No "new here?" text                         | Known people still sign in       |
| More requests than the public tier allows                      | 429 `RATE_LIMITED`                         | The last known page, "try again"            | Wait `retryAfterSeconds`         |
| No network                                                     | none                                       | A retry button, not an empty form           | Retry                            |

**What else changes.** Nothing is written.

**Order and time.** The answer is a description and can be stale: a door closed a second later is
still refused by its own route, so the 403 must be handled even for a door that was drawn.

**Can it be taken back.** Nothing to take back.

### J2. A returning customer signs in with a code

**Where they are.** Sign-in page, code door.

1. They type an address or number and press "send". `POST /auth/otp/request` with `identifier` (or
   `email`, as older clients do; exactly one). It answers 200 with `challengeId`, `channel` (`email` or
   `sms`), `codeLength`, `validForSeconds` (600), `resendAfterSeconds` (0). The answer is the same for a
   known and an unknown identifier, so the page says "if this address can be used, a code is on its
   way".
2. The page keeps `challengeId`, shows the code boxes, and counts down `resendAfterSeconds` on "send
   again".
3. They type the code. `POST /auth/otp/verify` with `challengeId`, `code`, and the language and device
   headers. It answers 200 `{ user, isNewUser: false }` and sets the cookies, or adds
   `accessToken`, `refreshToken`, `expiresInSeconds`, `refreshExpiresInSeconds` for a token client. A
   step-up window is opened too ([password-and-step-up.md](password-and-step-up.md)).
4. With a second step: 200 `{ twoFactorRequired: true, challengeToken }` and no session. Go to
   [second-step.md](second-step.md#j1-somebody-with-an-authenticator-app-signs-in).

**Result.** Signed in; the identifier the code went to is marked verified.

**If, and else.**

| What is different                                                         | Answer                                                                         | What the person sees                              | Next                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------ |
| Nothing typed, or both `identifier` and `email`                           | 400 `REQUEST_VALIDATION`                                                       | The box is marked                                 | Fix it                                                                   |
| Not an address and not a phone                                            | 422 `auth.otp.identifier_invalid`                                              | "Not an email or a phone"                         | Fix it                                                                   |
| A phone, and codes go to email only                                       | 422 `auth.otp.identifier_not_allowed`                                          | "Use your email"                                  | Type the email                                                           |
| A phone, no gateway or the text kind is switched off                      | 503 `auth.otp.channel_unavailable`                                             | "Texts cannot be sent now"                        | Use an email if the account has one; otherwise **dead end** until repair |
| A phone on `SMS_TEST_NUMBERS` (a stage that is not `NODE_ENV=production`) | 200, no text, the number's fixed code signs in; audited `auth.otp.test_number` | The tester types the fixed code                   | Sign in                                                                  |
| Asked again before `auth_otp_resend_after_seconds`                        | 429 `auth.otp.too_soon`, `retryAfterSeconds`                                   | The countdown                                     | Wait; the earlier code still works                                       |
| A fourth request for one identifier in ten minutes                        | 429 `OTP_RATE_LIMITED`                                                         | "Too many codes asked"                            | Wait; the codes already sent still work                                  |
| A fourth request from one address in ten minutes, whatever it is for      | 429 `RATE_LIMITED`                                                             | "Too many requests"                               | Wait; people behind one office address share this                        |
| The message never comes                                                   | 200 already given                                                              | Nothing: the API cannot tell them                 | Check spam, ask again, try another identifier                            |
| Registration is closed and the identifier is unknown                      | 200, the code is stored and **nothing is sent**                                | Waits for a code that does not come: **dead end** | Contact the instance; the page can say that registration is closed       |
| Wrong code, with `challengeId`                                            | 400 `auth.otp.wrong_code`, `details.attemptsLeft`                              | "Not the code, n tries left"                      | Type again                                                               |
| The last allowed wrong code, or any after it                              | 429 `auth.otp.too_many_attempts`                                               | "Too many tries"                                  | Ask for a new code                                                       |
| A code with a wrong number of digits                                      | 422 `auth.otp.code_length` (not counted)                                       | The count of boxes                                | Type again                                                               |
| Letters in the code                                                       | 400 `REQUEST_VALIDATION`                                                       | The box is marked                                 | Type digits; Persian digits must be turned into Latin ones by the screen |
| Expired, spent or unknown challenge                                       | 400 `auth.otp.expired`                                                         | "Ask for a new code"                              | Request again                                                            |
| By `email` instead of `challengeId`: none waiting, or wrong               | 400 `OTP_INVALID`, one answer                                                  | "Not valid"                                       | Ask again                                                                |
| The account is disabled or erased                                         | 400 `OTP_INVALID`, **after** the code is spent                                 | "Not valid", with a right code                    | **Dead end** on purpose: the answer must not say who is banned           |
| Second click on "sign in"                                                 | the second is 400 `OTP_INVALID`                                                | Ignore it when the first succeeded                | Screen disables the button                                               |
| Network lost after the code was spent                                     | none, then 400 on the repeat                                                   | "Not valid" though it worked                      | `GET /auth/me` first (cookies may have arrived), else a new code         |
| More than ten checks from one address in ten minutes                      | 429 `RATE_LIMITED`                                                             | Wait                                              | Wait                                                                     |
| The door was closed between the two calls                                 | 403 `auth.this_sign_in_method_is_not_available`                                | Page draws itself again                           | Another door                                                             |

**What else changes.** A code row (hash, address, browser). Notice `auth.otp_code` or
`auth.otp_code_sms`, in the language of the request, to that one identifier. On success the last-login
time, `emailVerifiedAt` or `phoneVerifiedAt`, a session row, and the reactions modules hang on a
sign-in, such as joining a guest's visit. For an email, what a guest left under that address (messages,
marketing consent, orders) is joined to the account. Every outcome of the check is a login-attempt row
(method `otp`, a failure as `otp_failed` or `inactive`), so it is in the history, a new browser gets
`auth.new_device`, and a wrong code is counted for abuse control (`auth.otp_verify`). A refused request
(400, 422, 429) is counted toward `auth.otp_request`; an address that trips either is refused with 429.

**Order and time.** The wrong-code count is raised under a lock on the code's row, so guesses at the
same moment cannot get more tries than `auth_otp_max_attempts`. The code is spent in one conditional
write, so two right ones cannot both get a session. Asking again does not cancel the first code.

**Can it be taken back.** By [signing out](sessions.md). A code cannot be withdrawn; it expires.

### J3. Somebody new makes an account by a code

**Where they are.** Sign-in page; they have never been here.

1. `POST /auth/otp/request`, as in J2: the code is sent because registration is open and a first
   sign-in by this kind of identifier may make an account.
2. They tick the documents the page showed. `POST /auth/otp/verify` with `challengeId`, `code`,
   `acceptedDocuments: [{ key, version }]`.
3. 200 `{ user, isNewUser: true }`. The screen welcomes them and offers the profile.

**Result.** An account with one verified identifier, its wallet, the request's language as preferred
language, and the acceptances with address, device and version.

**If, and else.**

| What is different                                       | Answer                                                                   | What the person sees      | Next                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------- | ------------------------------------------------- |
| Documents missing or of an older version                | 422 `documents.acceptance_required_at_registration`, `details.documents` | The boxes to tick         | Tick and send the **same code**: it was not spent |
| The same, but the code runs out while they read         | 400 `auth.otp.expired`                                                   | "Ask for a new code"      | Request again                                     |
| The instance also requires a phone (code came by email) | 422 `account.phone_required`                                             | "Sign up with your phone" | The phone door if on; otherwise **dead end**      |
| The instance also requires an email (code came by text) | 422 `account.email_required`                                             | "Sign up with your email" | The email door; otherwise **dead end**            |
| Registration closed between request and check           | 400 `OTP_INVALID`                                                        | "Not valid"               | None; the page can read `registrationOpen` again  |
| Two checks at once for the same new address             | one 200, the other 400 `OTP_INVALID`                                     | One account, one session  | Nothing                                           |
| The wallet could not be made                            | 200 all the same                                                         | Nothing                   | It is made on first read                          |
| The welcome message could not be sent                   | 200 all the same                                                         | Nothing                   | Nothing                                           |

**What else changes.** Notice `account.welcome`, once per account, by text where the account has a phone alone and an operator
switched that route on (#356). Account record and acceptances in
one write.

**Order and time.** Documents are asked before the code is spent; eligibility after. The account
exists from the first 200 even if the person closes the page.

**Can it be taken back.** Only by deleting the account, which is another feature (02-people).

### J4. Somebody signs in with a password

**Where they are.** Sign-in page, password door (off unless the owner lists `password`).

1. They type identifier (email, phone or user name, as `identifiers` allows) and password.
   `POST /auth/password` with `identifier`, `password`. 200 `{ user, isNewUser: false }` and cookies.
   A phone may be typed in its national form (`0912…`) and in Persian or Arabic digits: an account
   a code made is under the E.164 number, and the national form is completed with
   `auth_default_calling_code` to find it (with no calling code nothing is guessed).
2. After three recent failures from this address (`security_pow_after_failures`) the answer is 200
   `{ challengeRequired: true, powChallenge: { prefix, difficulty } }` or `captcha`. The screen solves
   the puzzle in the background, or shows the captcha, and sends the same body with `powPrefix` and
   `powSolution`, or `captchaToken`.
3. With a second step, 200 `{ twoFactorRequired, challengeToken }`.

**Result.** Signed in, with a line in the login history and a step-up window.

**If, and else.**

| What is different                                                              | Answer                                                          | What the person sees                 | Next                                                                                                      |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Unknown identifier, wrong password, no password, disabled, erased              | 401 `auth.invalid_credentials`, same text and same cost in time | "Not right"                          | Try again, or the code door                                                                               |
| Five failures in fifteen minutes from this address for this identifier         | 401 `auth.invalid_credentials`, even for the right password     | "Not right"                          | Wait the window: a try refused by the lock is not counted, so it ends when the failures age out           |
| The puzzle's answer is wrong or older than five minutes                        | 200 `challengeRequired` again, with a fresh puzzle              | Nothing, or the captcha again        | The screen solves it again                                                                                |
| Right password, older than `auth_password_expiry_days`                         | 401 `auth.password_has_expired`                                 | "Your password has expired"          | Sign in by code or Google and change it; with neither, **dead end** for a customer                        |
| The sign-in does not look like this account (strong signal, level `CHALLENGE`) | 200 `twoFactorRequired` and an emailed code                     | "We sent you a code"                 | [second-step.md](second-step.md#j3-somebody-without-a-second-step-is-asked-because-the-sign-in-looks-odd) |
| The same, and the code cannot be sent or there is no email                     | 503 `auth.otp.channel_unavailable`                              | "Cannot send a code now"             | Later, or another door                                                                                    |
| The same, and the account has a second step                                    | 200 `twoFactorRequired`, no emailed code; the notice is sent    | The usual second step                | [second-step.md](second-step.md)                                                                          |
| The same, level `NOTIFY`, or a weak signal (new address or browser)            | 200, signed in                                                  | Nothing; a notice arrives            | Read the notice                                                                                           |
| More than ten in ten minutes from one address                                  | 429 `RATE_LIMITED`                                              | Wait                                 | Wait                                                                                                      |
| Door off                                                                       | 403 `auth.this_sign_in_method_is_not_available`                 | Page draws itself again              | Another door                                                                                              |
| Body has another field, or is empty                                            | 400 `REQUEST_VALIDATION`                                        | Fields marked                        | Fix                                                                                                       |
| Forgotten password (customer)                                                  | there is no reset call for customers                            | A link "sign in with a code instead" | Sign in by code, then set a password ([J2 there](password-and-step-up.md)); with codes off, **dead end**  |

**What else changes.** A login-attempt row with the reason (`unknown_account`, `inactive`,
`bad_password`, `locked`, `expired`, `risk_challenged`, `twofa_required`, or success). A failure is also
counted for abuse control, except `twofa_required` and `risk_challenged`, which are not wrong answers. Notice
`auth.suspicious_sign_in`, at most one per account, signal set and hour; `auth.new_device` on a new
browser; by text, where the account has a phone alone and an operator switched that route on, at most once a day, because
the browser names itself and could be a new one every time (#356) [src/services/security/login-attempt.service.ts].

**Order and time.** Lockout, then puzzle, then eligibility, then password, then expiry, then suspicion,
then second step. Counting is per identifier **and** address: another address is not locked. An IPv6 client
counts by its /64, here and at every door this lock stands at. A
challenged sign-in is a success only when its code is answered, so posting the same password again is
challenged again.

**Can it be taken back.** By signing out.

### J5. Somebody signs in with Google

**Where they are.** Sign-in page, Google button.

1. The Google script returns an ID token. `POST /auth/google` with `idToken`, and `acceptedDocuments`
   when the person is new and the page showed documents.
2. The server checks signature, audience and expiry with Google's keys, then looks for an account by
   Google's own subject, then by the verified address, then makes one.
3. 200 `{ user, isNewUser }` and cookies, or a second step.

**Result.** Signed in; the Google identity is linked and listed under
[identities](identities-and-hand-off.md); empty first and last names are filled, filled ones are kept.

**If, and else.**

| What is different                                            | Answer                                                   | What the person sees      | Next                                          |
| ------------------------------------------------------------ | -------------------------------------------------------- | ------------------------- | --------------------------------------------- |
| Bad, expired or foreign token                                | 401 `auth.invalid_or_expired_google_credential`          | "Try Google again"        | Press again                                   |
| Account disabled, or its address already has another Google  | the same 401                                             | The same                  | **Dead end** by design; use another door      |
| New account while `auth_registration_open` is off            | the same 401                                             | The same                  | An existing account still signs in            |
| `auth_google_enabled` off, or `google` not in `auth_methods` | 403 `auth.this_sign_in_method_is_not_available`          | The button is not drawn   | Another door                                  |
| Google has not verified the address                          | 401 `auth.this_google_account_s_email_address`           | "Verify it with Google"   | Verify there                                  |
| Token without subject or address                             | 401 `auth.google_credential_is_missing_required_profile` | "Google sent too little"  | Allow the email scope                         |
| New account, a phone is required                             | 422 `account.phone_required`                             | "Sign up with your phone" | Phone door                                    |
| New account, documents owed                                  | 422 `documents.acceptance_required_at_registration`      | Boxes                     | Tick, send the same token (good for its hour) |
| Popup closed, popup blocked                                  | no call                                                  | The page as it was        | Press again                                   |
| Second click                                                 | 200 both times; linking again only refreshes             | Two sessions in the list  | End one                                       |
| More than twenty in ten minutes                              | 429 `RATE_LIMITED`                                       | Wait                      | Wait                                          |
| Google's keys cannot be fetched                              | 401 `auth.invalid_or_expired_google_credential`          | "Try again"               | Another door; the text blames the person      |

**What else changes.** Identity row and audit `identity.linked`; attempt row with method `google` (the
first half of a sign-in with a second step is `twofa_required`, counted neither by the lock nor for
abuse); welcome notice for a new account; what a guest left under the verified address (messages,
marketing consent, orders) is joined to the account.

**Order and time.** Two first sign-ins at once make one account: the loser reads the winner's.

**Can it be taken back.** The identity can be removed unless it is the last way to reach the account.

### J6. Somebody follows the link that confirms an address

**Where they are.** In their mailbox, maybe on another device and not signed in.

1. They open `GET /auth/verify-email/{token}`. No session is needed.
2. The server answers 302 to a page of the site the account belongs to (#214): an operator's to
   `{ADMIN_APP_URL}/account?emailStatus=…`, the panel's account page (after a sign-in, in a browser with
   no session), and a customer's to
   `{storefront}/email-verified?status=…`, on the storefront of their organisation, or the instance's
   when they are in none or in several. The address in the request never decides. `status` is
   `verified` (first confirmation), `changed` (a new sign-in email took effect), `unavailable`
   (somebody has that address now), `expired`, `invalid`.
3. That page reads `status` and says it in the reader's language.

**Result.** The address is confirmed or changed. At a first confirmation the messages sent to a guest
under that address, that guest's marketing consent and the orders placed with it are joined to the
account [src/services/notifications/history-linking.ts]; a sign-in code to the address and Google do
the same. A changed address joins nothing (see the Found item on this in
[my-profile.md](../02-people/my-profile.md#seen-as-a-product)).

**If, and else.**

| What is different                               | Answer                                                                                   | What the person sees                 | Next                                                              |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------- |
| Link opened twice, or by a mail scanner first   | 302 `invalid`                                                                            | "Not a valid link", though it worked | The page should say "or already used"                             |
| Older than 48 hours (24 for a change)           | 302 `expired`                                                                            | "Expired"                            | Sign in by code (which verifies too), or ask for the change again |
| A change whose address is taken meanwhile       | 302 `unavailable`                                                                        | "Cannot be used"                     | Ask for another address                                           |
| A change that was cancelled                     | 302 `invalid`                                                                            | "Not valid"                          | Nothing                                                           |
| Storefront address not set or wrong             | 302 to a wrong page                                                                      | A foreign 404: **dead end**          | Owner fixes the setting; the link worked                          |
| An operator, and `ADMIN_APP_URL` is not set     | 302 to the instance's storefront                                                         | The outcome, on the shop             | Owner sets it                                                     |
| A link nobody holds (spent, cancelled, made up) | 302 `invalid` to the instance's storefront, an operator's too: nothing says whose it was | "Not valid"                          | Open the panel                                                    |
| Another language                                | the 302 carries no language                                                              | The storefront's default             | Storefront decides                                                |

**What else changes.** The token is spent. Sessions are kept. For a change, audit `user.email_change`
with both addresses, which shows in the person's [activity](account-history.md) as "email changed". The
old address was told when the change was asked for, not now.

**Order and time.** A pending change is tried first, then a first confirmation. A GET that writes: any
prefetch of the link confirms it.

**Can it be taken back.** A change is undone by another change.

## Seen as a product

1. **Fixed (F-003):** a sign-in challenged as suspicious is recorded as a failure (`risk_challenged`) in `src/services/auth/password-login.ts` and as a success only when the code is answered, so the same password posted again is challenged again.
2. **Fixed (F-017):** password expiry and the suspicion check are asked before the second-step early return in `src/services/auth/password-login.ts`, so an account with a second step meets both.
3. **Fixed (F-018):** a try refused during a lockout (reason `locked`) is listed in `NOT_COUNTED_BY_LOCKOUT` in `src/repositories/security/login-attempt.repository.ts`, so `countRecentFailures` does not count it and the lock ends.
4. **Fixed (F-019):** a new account by Google asks `registrationOpen()` and refuses when registration is closed (`src/services/auth/google-auth.service.ts`).
5. **Fixed (F-020):** the code door writes its outcomes to the login ledger (`recordOtp` in `verifyOtpAndLogin`, `src/services/auth/auth.service.ts`), so history, the new-device notice and the abuse count see it.
6. **Fixed (F-021):** `assertMethodEnabled("google")` in `src/services/settings/auth-settings.ts` also reads `auth_google_enabled`, and `postGoogleLogin` calls it, so the route refuses when the switch is off.
7. **Fixed (F-022):** the first half of a Google sign-in is still recorded as `twofa_required`, but that reason is in `NOT_COUNTED_BY_LOCKOUT` and `NOT_A_WRONG_ANSWER` (`src/repositories/security/login-attempt.repository.ts`), so neither the lockout nor the abuse counter counts it.
8. **Fixed (F-023):** `verifyOtpFor` counts the try under a lock on the code's row (`tryOtpCode` in `src/services/auth/otp.service.ts`), so parallel guesses cannot exceed `auth_otp_max_attempts`.
9. **Fixed (F-579):** the published description of the verify link lists all five statuses, `verified`,
   `changed`, `unavailable`, `invalid` and `expired` (`src/routes/auth/auth.routes.ts`).
10. Open question: registration closed and an unknown identifier leave the person waiting for a code.
    The silence protects who has an account; could the request say "if you have an account" and the page
    say that registration is closed? (checked in code: nothing is sent)
11. Open question: customers have no forgotten-password call, and a customer whose password expired on an
    instance with only the password door cannot get in. (checked in code)
12. Open question: the limit of three code requests per address in ten minutes is shared by everybody
    behind one office or mobile network. (checked in code)

13. **Fixed (F-580):** docs/endpoints/scenarios/auth/POST_auth_password.md:14 now says that the body takes
    `powPrefix`, `powSolution` and `captchaToken` (#841, repaired).
14. **Fixed (F-581):** docs/endpoints/scenarios/auth/POST_auth_otp_verify.md:14 and :118 say that a disabled
    account is refused as a wrong code is (#835), and docs/endpoints/scenarios/auth/POST_auth_google.md:64-69 that
    Google asks the second step (#834) and refuses a disabled account (#835).

## Operations told here

| Operation                        | Journey | Scenario document                                                         |
| -------------------------------- | ------- | ------------------------------------------------------------------------- |
| `GET /auth/config`               | J1      | [scenario](../../endpoints/scenarios/auth/GET_auth_config.md)             |
| `GET /auth/me`                   | J1      | [scenario](../../endpoints/scenarios/auth/GET_auth_me.md)                 |
| `POST /auth/otp/request`         | J2, J3  | [scenario](../../endpoints/scenarios/auth/POST_auth_otp_request.md)       |
| `POST /auth/otp/verify`          | J2, J3  | [scenario](../../endpoints/scenarios/auth/POST_auth_otp_verify.md)        |
| `POST /auth/password`            | J4      | [scenario](../../endpoints/scenarios/auth/POST_auth_password.md)          |
| `POST /auth/google`              | J5      | [scenario](../../endpoints/scenarios/auth/POST_auth_google.md)            |
| `GET /auth/verify-email/{token}` | J6      | [scenario](../../endpoints/scenarios/auth/GET_auth_verify_email_token.md) |
