---
id: POST /me/security/step-up
auth: user
feature: "—"
test: test/endpoint/account-security/step-up-and-history.test.ts
dependsOn:
  - "GET /auth/me"
settings:
  - two_factor_policy
  - security_step_up_phone_cooldown_hours
i18n: n/a
notes: "for a 2FA account the password is never sufficient — the session already proves it was right once"
perf:
  notBenchable: "consumes a TOTP step or a single-use recovery code per call"
---

# POST /me/security/step-up — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/step-up-and-history.test.ts`

## What this endpoint is for, and the thing a status code does not describe

Proving you are still the person who signed in, so a guard walling a sensitive action will let it
through. The proof is a **short-lived cookie**, not the body — S1 asserts `step_up` is actually set,
because `{ steppedUp: true }` with no cookie would be a success the guard cannot see.

🔴 **For an account with a second factor, the password is never sufficient** (S3). The reasoning is
worth stating because the code reads as an asymmetry: the _session already proves_ the password was
right, once, at sign-in. Re-typing it is not fresh evidence of anything. Only the second factor is,
which is why the two branches are exclusive rather than either-or.

For an account with **no** second factor the password is the proof, which makes step-up available to
a non-2FA admin. A passwordless customer with no second factor reaches neither branch and cannot step
up here at all — they get their window from signing in, since a completed sign-in opens one
(M34 T34.6b). Recorded as a dead end worth knowing rather than filed: it only bites if a
customer-facing action is ever put behind step-up, and none is today.

**A failed step-up is recorded as a login attempt** under its own reason — `twofa_failed` or
`bad_password` (S4, S6). That is what makes repeated step-up failures visible in the security feed
rather than silent, and it is asserted per branch because a single reason for both would make the log
say the wrong thing about which credential was wrong.

## When there is nothing to give

Step-up accepts a password, an authenticator code, a recovery code or a passkey assertion (#127):
`POST /me/security/step-up/options` gives the challenge and the assertion comes back as
`webauthn: { authToken, response }`. A verified assertion is 200; one that does not verify, or one
already used (the challenge is spent by the first), is `400 security.webauthn_verification_failed`
and counted as a failed attempt. So the refusal says what is true (F-275): an
account with no password and no second step is `400 security.step_up_nothing_to_prove` and nothing
is counted against it; an account whose second step is a passkey alone, given a wrong or missing
code, is `400 security.step_up_passkey_only` (a recovery code works), counted as a failed code.

## The lenses

- **customer** — one call, and the sensitive action they were trying to do proceeds.
- **ux** — the recovery code works here too (S2) and is **consumed**, which is right and is worth
  warning about in the client: a person stepping up with their last code has spent it.
- **security** — 🔴 S8 is the two-actor scenario: the factor is read from the session's own row, so
  another account's live TOTP is meaningless here.
- **operator / super-admin / ui** — nothing.

| #   | Given / When                                     | Then                                                                             | Class                      |
| --- | ------------------------------------------------ | -------------------------------------------------------------------------------- | -------------------------- |
| S1  | a live TOTP on a 2FA account                     | 200 `{ steppedUp: true }`; **round-trip** — the `step_up` cookie is actually set | happy 200 · **round-trip** |
| S2  | a _different_ input: an unused recovery code     | 200; and the code is **consumed** — reusing it is refused                        | happy 200 · **round-trip** |
| S3  | 🔴 the correct password on a 2FA account         | 400, and no `step_up` cookie                                                     | security                   |
| S4  | a wrong code                                     | 400, and a `LoginAttempt` with `failureReason: twofa_failed`                     | negative · **round-trip**  |
| S5  | a non-2FA account with a password                | 200 — the password is the proof when there is no second factor                   | happy 200                  |
| S6  | a wrong password on that account                 | 400, and a `LoginAttempt` with `failureReason: bad_password`                     | negative · **round-trip**  |
| S7  | no credentials                                   | 401 `UNAUTHORIZED`                                                               | unauth                     |
| S8  | 🔴 another account's live TOTP                   | 400                                                                              | ownership                  |
| S10 | a passkey assertion for the caller's own passkey | 200 and the `step_up` cookie; the same assertion again is 400 (#127)             | happy 200 · **round-trip** |
| S9  | any success body                                 | `{ steppedUp }` only; no credential material                                     | pii                        |

**Not applicable:** `forbidden` — no capability. `notfound` — no id or slug. `list`, `locale`,
`feature-gate` — no collection, no translatable content, no flag. `conflict` — stepping up twice is
simply two windows. `ratelimit` — none at the route; the per-(email, IP) lockout bounds repeated
failures, and a recovery code is single-use.

## Under a bearer access token (M80 T80.11)

A request authenticated by `Authorization: Bearer` is answered `stepUpToken` and
`stepUpExpiresInSeconds` beside `steppedUp`, and **no** cookie: the client presents the proof as
`X-Step-Up-Token` on a route that asks for one. A cookie request is answered the cookie and no
token, as before. The header is read only when the request carries no `step_up` cookie.

## A customer with no password and no second step: `phoneCode`

Such an account proves `phoneCode`, the code `POST /me/security/step-up/phone-code` sent to its own
verified phone. Without one it is 400 `security.step_up_phone_code_required` where the phone may be
used, and `security.step_up_nothing_to_prove` as before where it may not (no verified phone, an
operator; a number verified within `security_step_up_phone_cooldown_hours`, counted from its proof,
is `security.step_up_phone_changed_recently`). A wrong code is
400 `security.step_up_phone_code_invalid` with `details.attemptsLeft`; one that is spent, expired or
never sent is `security.step_up_phone_code_expired`; both are counted. An account with a password
or a second step ignores `phoneCode`. Pinned in `test/endpoint/account-security/step-up-phone-code.test.ts`.
