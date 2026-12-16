---
id: DELETE /me/security/password
auth: user
feature: "—"
test: test/endpoint/account-security/own-password.test.ts
dependsOn:
  - "PUT /me/security/password"
  - "POST /me/security/step-up"
settings:
  - auth_methods
  - auth_otp_identifiers
  - security_step_up_max_age_minutes
i18n: error messages only
notes: "M81 T81.14. Back to sign-in codes only, behind a step-up. The account is sent `account.password_removed`; no session ends. 🔴 409 `auth.password_is_the_only_way_in` where a code could not reach the account. It is also the first half of recovering a forgotten password."
perf:
  notBenchable: "each call consumes the password it removes: the second call on an account is the idempotent no-op, so a load test measures a read of one row"
---

# DELETE /me/security/password — back to codes only

- **Auth:** user (a customer's account), behind a recent re-authentication
- **Test:** `test/endpoint/account-security/own-password.test.ts`

Removes the account's password and the hashes of its earlier ones, and answers what
`GET /me/security/` now says. The account signs in with a code from then on.

It asks for a **step-up and not for the password**, on purpose: this is where a person who forgot
their password goes after signing in with a code (which opens the step-up), and asking for what they
forgot would close the only way back. An account that knows its password can step up with it
(`POST /me/security/step-up`).

## 🔴 Refused where a code could not reach the account

409 `auth.password_is_the_only_way_in`, with nothing written, where after the removal the person
would have nothing to sign in with from memory (S3):

- the instance does not sign people in by code (`otp` not in `auth_methods`), or
- the account has no email address and no phone number of a kind the instance sends codes to
  (`auth_otp_identifiers`). A number on an instance that sends codes to email only does not count.

An outside identity does not count either (M81 T81.11): it is a way in through the system that
vouches for it, and nothing this instance can send a code to. Google is not counted: whether a
Google sign-in alone makes the removal safe is put to the owner, and the refusal is the careful
reading.

This is asked of the settings as they are at the request. An operator who later turns codes off
leaves accounts that removed their password without a way in; that is the setting's consequence
and is not guarded here.

## The account is told

A removal that happened sends `account.password_removed` once, to the account (S7): a security
notice (`account_security`), which its holder cannot switch off, addressed by account so that one
with a phone and no email is reached by a kind that needs no address (the inbox, where it is on).
It says the password was removed, that the account signs in with a code from now on, and that
nobody was signed out. It is not `account.password_changed`: that notice says a new password is
needed and that other sessions were ended, and neither is true here. A refused removal and the
removal of a password that is not there send nothing. The audit entry and the person's own activity
feed record it as before.

## What it does not do

- **It ends no session.** Every device that was signed in still is (S7). A removal is what a person
  does from the one session they have after forgetting a password, and ending their other sessions
  would punish that (the owner's answer to the M81 review's Q4).
- **It does not apply to an operator**: 403 `auth.operator_password_is_changed_in_the_panel`.
- An account with no password answers 200 `{ "hasPassword": false }` and records nothing (S4).

404 `auth.password_sign_in_is_not_offered` where the instance does not offer passwords, as on the
write (its S10 asserts both routes).

## The lenses

- **ux**: the 409 names what unblocks it: add an address or a number a code can reach.
- **customer**: the audit entry is `account.password.remove`, with the address and no hash.
- **super-admin**: see "as they are at the request" above.
- **operator**, **ui**: dismissed, nothing of theirs here.

| #   | Given / When                                                                                                            | Then                                                                                                         | Class      |
| --- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | a password sign-in's own step-up (cookie; then token), one history row, a second session open                           | 200 `hasPassword: false`; hash, date and history gone; the door is 401; a code signs in; one entry           | round-trip |
| S2  | no step-up; another account's step-up                                                                                   | 403 `STEP_UP_REQUIRED`; both hashes stand                                                                    | ownership  |
| S3  | 🔴 no email and no phone; a phone where codes go to email only; an email where there are no codes; then codes to phones | 409 `auth.password_is_the_only_way_in` three times, nothing written or recorded; then 200                    | conflict   |
| S4  | a second input: an account with no password                                                                             | 200 `hasPassword: false`; no entry                                                                           | happy      |
| S5  | no cookie; a garbage token                                                                                              | 401                                                                                                          | unauth     |
| S6  | an operator with a step-up (the write's S11)                                                                            | 403 `auth.operator_password_is_changed_in_the_panel`; the hash stands                                        | forbidden  |
| S7  | three sessions; a removal without a step-up, then with one, then again                                                  | 403 and no notice; 200, one `account.password_removed` by account, all three sessions good; no second notice | happy      |

**Not applicable:** `validation` (no body, no query), `notfound` (no id in the path),
`feature-gate` (the write's S10 covers both routes), `locale`, `pii` (the answer is one boolean),
`list`, `ratelimit` (not rate-limited: it compares nothing and removes access).
