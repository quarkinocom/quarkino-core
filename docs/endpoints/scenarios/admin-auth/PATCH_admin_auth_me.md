---
id: PATCH /admin/auth/me
auth: admin
feature: "—"
test: test/endpoint/admin/admin-session-and-self.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: per-locale
notes: "Three fields, two of them credentials. The EMAIL now needs the current password or a live step-up (#804), and a password change ends every OTHER session (#805). `panelLocale` still needs nothing. An address another account holds is a 409, not the 400 it was."
---

# PATCH /admin/auth/me — scenarios

- **Auth:** admin, any · **Test:** `test/endpoint/admin/admin-session-and-self.test.ts`

## One endpoint, three fields, and two of them are credentials

`changeAdminCredentials` writes `email`, `passwordHash` and `panelLocale`. Until #804 only the
password branch asked for anything; the email branch moved the account's **login address** on a
session cookie alone.

The asymmetry was visible inside this repository the whole time: a CUSTOMER changing their own
address goes through `POST /me/profile/email`, which requires a step-up and then a two-phase
confirmation. The admin surface — the account that can reach every other account — did it in one
unproven PATCH.

| Field         | Proof required                          | Why                                                                                                          |
| ------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `panelLocale` | none                                    | a preference; a password prompt in front of a language menu teaches people to type their password at prompts |
| `email`       | current password **or** a live step-up  | it is the login identity, and moving it is a takeover                                                        |
| `newPassword` | the current password, and **only** that | the current password is the thing being retired                                                              |

A step-up token stands in for the password when the email moves, because the step-up flow _is_ a
re-authentication. It does not stand in when the password is replaced.

## Two refusals, deliberately different

No proof at all is **403 `STEP_UP_REQUIRED`** — a code the panel already handles, and a flow a 2FA
admin can actually complete, where a bare 400 would send them to a password prompt their account may
not answer. A `currentPassword` that is **wrong** is the 400 the password branch has always given,
because there the caller made a specific claim and it was false.

## 🔴 The wall runs before the uniqueness lookup

S5 had to be stepped up to keep passing, and that is the right order rather than an inconvenience: a
caller who could tell "already in use" from "accepted" without proving anything would have an
account-existence oracle over every address on the instance, from a session cookie alone.

## 🔴 A password change ends the other sessions (#805)

Changing a password is what a person does when they believe somebody else has their credentials —
and the other session used to survive it. It now revokes every refresh row but the caller's own, and
because #864 put the session id in the access token, the revoked sessions are refused on their very
next request rather than up to fifteen minutes later.

**The acting session is kept.** An admin who signs themselves out by changing their own password
learns not to change it.

The notice goes to the address the account held when the request **arrived**: one call can move the
email and the password together, and notifying the new address would be notifying whoever just took
the account.

## 🔴 The fixture had no password, and two scenarios passed on that

`asAdmin` creates an admin whose `passwordHash` is **null**. The wrong-current-password scenario was
written first without noticing and passed — a wrong password and a null hash both fail
`verifyPassword`, so the 400 was real and proved nothing about the check. Recorded because the
fixture reads like it would have one.

## 🔴 And an actor cookie is not a session

`asAdmin` mints a token directly and creates no `RefreshToken` row, so it carries no session id and
is never checked against one. The #805 scenarios sign in **for real**, twice — the earlier version of
S4 signed in once and called the same cookie both "stolen" and the acting session, which could not
have told an ends-the-others fix from an ends-nothing one.

## The duplicate email is a 409 now, and it was a 400

This document used to file `conflict` under not-applicable, because a duplicate email answered a
**400** `account.email_in_use` rather than a 409 — "worth knowing before writing a client that
switches on the code". #977's census is what made that a defect rather than a quirk:
`PATCH /admin/users/{id}` answers **409** for the same message key, from adjacent admin code, so one
collision had two answers and neither was decided. S5 is a `conflict` row now.

The order of the two checks does not change: since #804 the step-up wall runs **before** the
uniqueness lookup, and that is the security property, not an inconvenience. An unproven caller who
could tell "taken" from "free" would have an account-existence oracle over every address on the
instance, from a session alone. Moving the status moves nothing about that — a 409 is reachable
only by a caller who has already proved they are the account holder.

## Not applicable

`notfound` (the target is the caller), `list`, `feature-gate`, `ratelimit` (inherits the admin tier).

| #   | Given / When                                        | Then                                                         | Class              |
| --- | --------------------------------------------------- | ------------------------------------------------------------ | ------------------ |
| S1  | `panelLocale: "fa"`                                 | 200; the row carries `fa`, and no proof was asked for        | happy + round-trip |
| S2  | a new password with the WRONG current one           | 400 `auth.current_password_incorrect`; the hash is unchanged | validation         |
| S3  | an email change with a session and nothing else     | 403 `STEP_UP_REQUIRED`; the row is unchanged                 | security           |
| S3b | an email change with the WRONG current password     | 400; the row is unchanged                                    | validation         |
| S3c | an email change with the RIGHT current password     | 200; the address moves                                       | happy              |
| S3d | an email change with a live step-up and no password | 200; the address moves                                       | security           |
| S3e | an email change with ANOTHER admin's step-up token  | 403; the row is unchanged                                    | security           |
| S4  | a session from before a password change             | 401 on its next admin request                                | security           |
| S4b | the session that PERFORMED the password change      | still 200                                                    | security           |
| S4c | one call moving the email and the password together | the notice names the OLD address                             | security           |
| S4d | a locale-only change with a second session live     | that session still reads; no password-changed notice         | round-trip         |
| S5  | an email another account already holds (stepped up) | 409 `account.email_in_use`; the row is unchanged             | conflict           |
| S6  | a `panelLocale` that is not an enabled locale       | 422                                                          | validation         |
| S7  | an empty body                                       | 400, and nothing is written (#1058)                          | validation         |
| S8  | no cookie, then a garbage token                     | 401 both times, and nothing is written                       | unauth             |
