---
id: POST /me/security/step-up/phone-code
auth: user
feature: "—"
test: test/endpoint/account-security/step-up-phone-code.test.ts
dependsOn:
  - POST /auth/otp/verify
settings:
  - security_step_up_phone_cooldown_hours
  - auth_otp_code_length
  - auth_otp_code_ttl_seconds
  - auth_otp_max_attempts
i18n: error messages only
notes: "The step-up of a customer with no password and no second step: a code to the account's own verified phone, kept apart from sign-in codes, refused for a number verified recently."
perf:
  notBenchable: "sends a metered text message per call, three per account in fifteen minutes"
---

# POST /me/security/step-up/phone-code — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/step-up-phone-code.test.ts`

## What this endpoint is for, and the thing a status code does not describe

Before it, a customer who signs in by a code to their phone had nothing to give a step-up
(`security.step_up_nothing_to_prove`), so every walled action (a change of email, of phone, a first
password) was a dead end short of signing out and in again. It is the proof of last resort and is
built narrow, because it is only as strong as the phone number:

- **Only an account with no password and no second step.** One that has either proves that, so a
  stolen session and a swapped SIM are never a way around a password the owner chose.
- **Only a customer.** The step-up token also opens the back office's write wall.
- **Only the account's own verified login number.** Nothing in the request names where it goes.
- **Not a number verified recently.** A number whose `phoneVerifiedAt` falls within
  `security_step_up_phone_cooldown_hours` (24 by default, at least 1) refuses the send and the
  step-up. The window runs from the moment the number was PROVED, not from when it was typed or
  changed: a number support set stays unverified until a code to it is typed back, and a window
  counted from the change could have run out before then. A number that arrived within the window
  with an older proof (an account merge moves one, a tracked change of `phone`) is refused as well:
  the window is open while either moment is recent. The number an account was made with,
  proved by the sign-up's own code in the write that made the account and never changed since (no
  tracked change of `phone`), has no window.
- **Its own code and its own tries.** Kept in Redis under the account, not in `otp_tokens`, so a
  sign-in code by challenge can never be spent as a step-up nor the other way round. A new send
  replaces the earlier code; each code has `auth_otp_max_attempts` tries, counted in one script, and
  the last wrong one burns it. Wrong codes are failed attempts in the login ledger, under the sign-in
  door's lockout. With no Redis it fails closed: nothing is sent.

The text is the sign-in code's own event (`auth.otp_code_sms`), sent through `notify()`, so a gateway
that sends approved patterns sends the pattern already bound to it, and the text is metered, ledgered
and stopped by the kill switch as every text is.

| #   | Given / When                                                  | Then                                                                                                      | Class        |
| --- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | a phone-only customer, a gateway                              | 200 `{ codeLength, expiresInSeconds }`; one `auth.otp_code_sms` to the login number                       | happy        |
| S2  | then `POST /me/security/step-up` with the code                | 200, the cookie; the same code again is `step_up_phone_code_expired`                                      | round-trip   |
| S3  | an account with a password, or with a second step             | 400 `security.step_up_phone_not_offered`, nothing sent                                                    | forbidden    |
| S4  | no phone, an unverified phone, or an operator                 | 400 `security.step_up_nothing_to_prove`, nothing sent                                                     | forbidden    |
| S5  | 🔴 the login phone changed inside the window; then outside it | 400 `security.step_up_phone_changed_recently`, nothing sent; then 200 to the new number                   | validation   |
| S6  | texts switched off; no gateway reaching the number            | 503 `security.step_up_phone_unavailable`, nothing sent                                                    | feature-gate |
| S7  | a fourth send in fifteen minutes, or a send while locked out  | 429 `security.step_up_phone_code_too_often` with `Retry-After`; three sent                                | ratelimit    |
| S8  | nobody signed in                                              | 401                                                                                                       | unauth       |
| S9  | 🔴 five wrong codes, then the right one                       | 400 `step_up_phone_code_invalid` with `attemptsLeft` 4…1, then `expired` for both; failures in the ledger | conflict     |
| S10 | 🔴 the number moved after the code was sent                   | 400 `security.step_up_phone_changed_recently`                                                             | validation   |
| S11 | 🔴 a sign-in code for the same number                         | not accepted as a step-up                                                                                 | validation   |
| S12 | 🔴 support set the number two days ago; it is proved only now | 400 `security.step_up_phone_changed_recently`: the window runs from the proof                             | validation   |
| S13 | the number the account was made with, proved a moment ago     | 200: the sign-up's own number has no window                                                               | happy        |
| S14 | 🔴 a number moved in now with a proof two days old (a merge)  | 400 `security.step_up_phone_changed_recently`                                                             | validation   |

A number on `SMS_TEST_NUMBERS` (never in production) is sent no text: its code is the number's
fixed one, with no gateway needed, and the send is an `auth.otp.test_number` audit entry
(`stage: step_up_issued`). Pinned in `test/endpoint/auth/otp-test-numbers.test.ts`.

**Not applicable.** `notfound`, `list`, `locale` (no id, no list, no content), `pii` (the body is two
numbers), `ownership` (the account is the caller's own; nothing in the request names another).
