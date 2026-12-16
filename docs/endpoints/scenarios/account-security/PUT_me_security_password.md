---
id: PUT /me/security/password
auth: user
feature: "—"
test: test/endpoint/account-security/own-password.test.ts
dependsOn:
  - "GET /me/security/"
  - "POST /auth/password"
settings:
  - auth_methods
  - auth_password_min_length
  - security_max_failures
  - security_lockout_minutes
  - security_step_up_max_age_minutes
i18n: error messages only
notes: "M81 T81.14. A customer sets a first password or replaces theirs. 🔴 What proves the person differs: the current password where there is one (a step-up does not stand in), a step-up where there is none (a session alone does not). Ends every other session."
perf:
  notBenchable: "hashes a password with argon2id (19 MiB, two passes) on every accepted call and is rate-limited to ten per ten minutes per address: a load test measures the hash and then the limiter"
---

# PUT /me/security/password — set it, or replace it

- **Auth:** user (a customer's account)
- **Test:** `test/endpoint/account-security/own-password.test.ts`

`POST /auth/password` has read a customer's identifier since M34, and no customer could hold a
password: the hash was written for operators only. This is the customer's write. It exists only
where the instance offers password sign-in (`password` in `auth_methods`); elsewhere it is 404
`auth.password_sign_in_is_not_offered`, as a feature that is off answers. Nobody signed in is 401
first, so the 404 is not a way to read the setting without an account.

## 🔴 What proves the person is not the same in the two cases

| The account      | The proof                                                                                  | Without it                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| has a password   | `currentPassword`. A live step-up does **not** stand in: the password is what is retired.  | absent: 422 `auth.current_password_required`. Wrong: 401 `auth.current_password_incorrect` |
| has none         | a live step-up (the `step_up` cookie, or `X-Step-Up-Token`), which a sign-in by code opens | 403 `STEP_UP_REQUIRED` (`error.step_up_required`)                                          |
| is an operator's | none is enough: 403 `auth.operator_password_is_changed_in_the_panel`                       |                                                                                            |

A session alone is what somebody holding a taken device or cookie has. A password set from one
would be a way in that outlives the session and that the owner does not know exists, which is why
the first password needs the step-up (S2, S3). And it is why a forgotten password needs no reset
flow: sign in with a code, which opens the step-up, remove the password
(`DELETE /me/security/password`, which asks for the step-up and not for the password), then set a
new one. There is no unauthenticated endpoint here that says whether an account exists.

## The guesses are counted where the sign-in door counts them

A wrong `currentPassword` is a failed attempt in the sign-in ledger (`LoginAttempt`, method
`password`, under the account's sign-in name and the request's address), and the instance's lockout
is read before the comparison. After `security_max_failures` wrong tries from one address inside
`security_lockout_minutes`, the right password is refused from that address too, with the answer a
wrong one gets (S5). The door reads the same ledger, so the tries here and the tries there are one
count. The route's own ceiling is the door's: ten per ten minutes per address (S13).

The 401 is on a route whose session is good. A client must read the key: `auth.access_expired` and
`auth.missing_or_invalid_access_token` are about the session; `auth.current_password_incorrect` is
about the field.

## What a change does afterwards

- **Every other session of the account is ended, at once** (S8, S9): the access token names its
  session and the guard asks whether that row is live. The acting session stays.
  `sessionsRevoked` says how many.
- **The account is told**: `account.password_changed`, the mandatory security notice operators
  already get, to the account's contact address. It is an email event: an account with only a phone
  number is told nothing today (put to the owner).
- **One audit entry**: `account.password.set` for a first password, `account.password.change` for a
  replacement, carrying the address and the number of sessions ended. 🔒 Never the password, its
  hash or its length (S8 asserts it over the entry and the notice). Both appear in the person's own
  `/me/security/activity`.

## The policy is the instance's

`acceptPassword` is the one door every password write takes: the minimum and maximum length, the
character classes if the instance asks for them, the bundled list of breached passwords, the reuse
window, and "not the one you have". Each refusal is 422 with the key of the rule (S7). The request
schema only bounds the string at what `POST /auth/password` will read (512), so a password that can
be set can be typed.

## Two requests at once

The write names the hash it read. Of two changes that both proved the same old password, one
writes and the other is 409 `auth.password_changed_meanwhile` with nothing written (S14, asserted at
the write; the endpoint was not raced with real connections).

## Accounts T81.11 and T81.12 made possible

- An account that only an outside identity names has no code to sign in with, and its hand-off
  opens no step-up, so by itself it cannot set a password. With a second factor it can step up and
  set one; no identifier names it at the door, so the password signs nobody in until the account
  has an email, a phone or a username the instance accepts (S15). Whether to refuse that write is
  put to the owner.
- A merge destroys the absorbed account's password and its history, and the survivor keeps exactly
  what it had (S16). No model or column is new here, so there is no new merge decision.

## The lenses

- **ux**: the three refusals of a missing proof are three keys, so a screen knows whether to ask
  for the current password, to send the person to sign in again, or that it is the wrong screen.
- **customer**: the answer says nothing about the password. `hasPassword` and a count.
- **operator**: an operator cannot set a customer's password, here or anywhere: there is no such
  route. Considered and left out: a password somebody else chose is the initial-password problem
  (IDEA-71.1) for every customer.
- **super-admin**: turning `password` off in `auth_methods` leaves the hashes in place and the
  routes 404; turning it on again makes them usable again. Nothing is destroyed by a toggle.
- **ui**: dismissed. The answer is two fields.

| #   | Given / When                                                                                           | Then                                                                                                      | Class        |
| --- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | AC1: an account made by a phone code, with the step-up its sign-in opened (cookie; then token)         | 200; the row holds an argon2id hash and its date; `POST /auth/password` with the phone signs it in        | round-trip   |
| S2  | AC2: a session, no step-up, no current password                                                        | 403 `STEP_UP_REQUIRED`; no hash, no audit entry, no notice                                                | forbidden    |
| S3  | 🔴 AC2: another account's step-up (cookie and header), a made-up one, a `currentPassword` with no hash | 403 each; neither account is written                                                                      | ownership    |
| S4  | AC3: a wrong current password, with a live step-up                                                     | 401 `auth.current_password_incorrect`; hash and date unchanged; one failed attempt in the ledger          | forbidden    |
| S5  | 🔴 AC3: five wrong tries from one address, then the right password from it, then from another          | 401 for the sixth, recorded `locked`; the door refuses from that address too; 200 from the other          | ratelimit    |
| S6  | AC3: an account with a password sends none                                                             | 422 `auth.current_password_required` naming the field; no attempt counted                                 | validation   |
| S7  | AC4: too short; on the breach list; the same as the current one                                        | 422 with each rule's own key, `password` named; nothing written                                           | validation   |
| S8  | AC5: three sessions and a stranger's; one changes the password (cookie; then token)                    | 200 `sessionsRevoked: 2`; the two are 401 at once, the acting one and the stranger's stay; notice; audit  | happy        |
| S9  | AC5: a first password with a second session open                                                       | the second session is ended; the entry is `account.password.set`                                          | happy        |
| S10 | AC6: `password` not in `auth_methods`, for an account that passed a moment before                      | 404 `auth.password_sign_in_is_not_offered`; nobody signed in is 401; the hash stands                      | feature-gate |
| S11 | 🔴 AC7: an operator with the right current password and a step-up                                      | 403 `auth.operator_password_is_changed_in_the_panel`; hash and date unchanged; no attempt, no entry       | forbidden    |
| S12 | no `newPassword`; an empty one; 513 characters; an unknown field; no cookie; a garbage token           | 400 `REQUEST_VALIDATION` naming the field; 401                                                            | unauth       |
| S13 | the eleventh request from one address in ten minutes                                                   | 429; the hash stands                                                                                      | ratelimit    |
| S14 | two writers that read the same hash; an operator's row; a deleted row                                  | the first writes, the second writes nothing; neither of the other two is written                          | conflict     |
| S15 | T81.11: an account only an outside identity names, without and with a step-up                          | 403; then 200, nobody to tell, and the door finds no account by its id                                    | happy        |
| S16 | T81.12: an account with a password is absorbed, into one without and into one with its own             | the absorbed row has none; the survivor has none, or exactly its own; the absorbed password opens nothing | round-trip   |

**Not applicable:** `notfound` (no id in the path; the 404 is S10), `locale` (messages only),
`pii` (the answer carries no user; S8 is the leak assertion over what is recorded and sent),
`list`.
