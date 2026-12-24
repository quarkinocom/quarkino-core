---
id: POST /auth/otp/verify
auth: public
feature: "—"
test: test/endpoint/auth/otp-verify.test.ts
dependsOn:
  - "POST /auth/otp/request"
settings:
  - auth_methods
  - auth_otp_max_attempts
  - auth_registration_open
  - auth_required_identifiers
i18n: pending
notes: "a disabled or erased account is refused, byte-identically to a wrong code (#835); the refusal does not say which failure it was (#836)"
perf:
  notBenchable: "one-time codes plus a per-IP ceiling of 10/10min — a load test would spend its run on 429s"
---

# POST /auth/otp/verify — scenarios

- **Auth:** public → issues a session, or hands back a second-factor challenge
- **Depends on:** `POST /auth/otp/request` (needs a live code)
- **Rate limit:** 10 / 10 minutes per IP. The real brute-force bound on guessing a code is the
  per-token `attempts` counter (`OTP_MAX_VERIFY_ATTEMPTS = 5`), not this.
- **Notifications:** `account.welcome`, new users only, deduped per user id
- **Test:** `test/endpoint/auth/otp-verify.test.ts`

## What this endpoint is for, and the thing a status code does not describe

It is **three operations wearing one status code**: it verifies a code, it _creates the account_ the
first time an address is seen, and it starts a session — unless a second factor is enrolled, in
which case it starts no session at all and answers 200 anyway. A client reading only `res.statusCode`
cannot tell a completed sign-in from a half-finished one; the fork is `twoFactorRequired` in the
body.

The sharp part is **when the code is spent**. `verifyOtpAndLogin` consumes the token
(`auth.service.ts:114`) _before_ it asks about the second factor, so a challenge does not leave a
live code behind for somebody to replay while the second factor is being guessed. That ordering is
the whole of S9's second assertion, and it is the kind of thing a reordering refactor would undo
silently.

Single-use and time-bound are both enforced in **one place** — the `WHERE` of
`findActiveOtpToken`, which filters `consumedAt: null` and `expiresAt > now()`
(`otp-token.repository.ts:31`). So a replayed code and an expired code do not fail a comparison;
they fail to be _found_, and the endpoint answers as if no code was ever requested. That is why S6
and S7 assert the absence of a session and the row count rather than only the status.

One consequence worth writing down: `findActiveOtpToken` returns the **most recent** live token, so
requesting a second code silently retires the first for practical purposes — the older code is still
unconsumed and unexpired in the table, but nothing will ever match against it. Considered and left
alone: the behaviour is right, the row is merely untidy.

## Two defects this bundle found here, both repaired

- ✅ **#835 — FIXED in wave 4.** A deactivated or soft-deleted account used to be signed in:
  `findUserByEmail` filters nothing, and this path had no eligibility check. Now the code is spent
  first and the account is checked after, and a `DISABLED` or erased account gets the **same 400** a
  wrong code gets, with no cookies (S12 and S13). The refused attempt still spends the code, so a
  refusal leaves no live code for somebody to keep trying; and the refusal is byte-identical to a wrong
  code on a healthy account, so the endpoint is no oracle for which addresses are disabled.
- ✅ **#836 — FIXED in wave 4.** The refusal used to say which failure it was: "No active code for
  this email" and "Invalid or expired verification code" were two messages under one code. Not an
  account oracle — S10 proves account existence is invisible — but it reported whether a sign-in was
  in flight for an address, unauthenticated, one request per address. Both now answer byte-identically
  (S10b, inverted); `auth.otp_no_active_code` remains in the catalogue and is written to the request
  LOG, which is where precision belongs. S10c is the other half of the claim: the correct code still
  works, so the two refusals do not match because nothing succeeds.

## By challenge, with a key for each failure (M80 T80.9)

Asserted in `test/endpoint/auth/otp-by-identifier.test.ts`.

The body is `{ challengeId, code }`, or `{ email, code }` as 1.0 took it. By email every failure
but a lock is still one answer (#836): an address is public, and whether a code is waiting for it is
not for an unauthenticated caller to learn. A challenge id is random and was handed to whoever
asked, so by challenge each failure says what it is: 400 `auth.otp.wrong_code` (with
`details.attemptsLeft`, the tries the code has left, so a screen can warn before the last), 400
`auth.otp.expired` (too old, spent, or unknown), 429 `auth.otp.too_many_attempts`, and 422
`auth.otp.code_length` for a code of the wrong length, which is not counted as an attempt. The last
wrong code allowed by `auth_otp_max_attempts` burns the challenge: the right code no longer works.

A challenge keeps the length and the lifetime it was issued with when the settings change under it.

A code sent to a phone signs in the account that holds the number. A first sign-in makes an account
with that phone, verified, and no email, where `auth_registration_open` is on and the instance
makes accounts by phone (`auth_required_identifiers`). It stamps the phone as verified and never the
email. The second factor follows exactly as after an email code.

## The lenses

- **customer** — the body is `{ user, isNewUser }`, and `isNewUser` is the only signal that an
  account was just created for them. Claim "a wrong code should say how many attempts remain" —
  **dismissed**: that is a counter an attacker gets for free, and the lockout is deliberately silent.
- **ux** — the dead end is the account that has burned its five attempts and its three requests per
  ten minutes; there is no way forward inside this flow and no message that says how long to wait.
  Claim recorded, not filed: it is a product decision, not a defect — and #836's fix did not
  introduce a "try again in N minutes" oracle, which was the thing to watch.
- **security** — the three questions this endpoint has to answer identically are "is that address
  known", "was a code asked for" and "is that the right code". It answers the first correctly (S10)
  and the second identically too, since #836 (S10b · S10c).
- **operator / super-admin / ui** — nothing beyond the `auth_methods` gate, which
  `sign-in-methods.test.ts` already asserts on **both halves** of the flow.

| #    | Given / When                                                                                          | Then                                                                                                    | Class                     |
| ---- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------- |
| S1   | a fresh address + its valid code                                                                      | 200 `{ isNewUser: true, user }`; both cookies set; the `User` row is created; `account.welcome` raised  | happy 200                 |
| S2   | the cookie that verify returned, sent to `GET /auth/me`                                               | 200 with the same identity — the session is real, not merely set                                        | **round-trip**            |
| S3   | a _different_ input: a returning account verifies again                                               | 200 `isNewUser: false`; no second welcome                                                               | happy 200                 |
| S4   | a wrong code                                                                                          | 400; no cookies                                                                                         | negative                  |
| S5   | body without `code`                                                                                   | 400 `REQUEST_VALIDATION` + `details.fields`                                                             | validation                |
| S6   | 🔴 the same code a second time, after a success                                                       | 400; no second session; exactly one `RefreshToken` row for that user                                    | security · **round-trip** |
| S7   | 🔴 a never-used code whose `expiresAt` has passed                                                     | 400; no cookies; no account created                                                                     | security                  |
| S8   | 🔴 one address's live code submitted against another address                                          | 400; no account created for either; the code still works for its own address                            | security                  |
| S9   | an account with a second factor enrolled                                                              | 200 `{ twoFactorRequired, challengeToken }`, **no** cookies — and the code is `consumedAt` all the same | security · **round-trip** |
| S10  | a wrong code against an address that has an account vs one that does not, both in the same code state | byte-identical bodies — account existence is invisible                                                  | security                  |
| S10b | a wrong code where a code was requested vs an address where none was                                  | **byte-identical** bodies — whether a sign-in is in flight is invisible (#836, inverted)                | security                  |
| S10c | the correct code, right after S10b's shape                                                            | 200 — the premise under S10b: the two refusals do not match because nothing works                       | security · **premise**    |
| S11  | any success body                                                                                      | no credential material at any depth                                                                     | pii                       |
| S12  | 🔴 an account with `status: DISABLED`                                                                 | the same 400 a wrong code gets, no cookies; the code is spent; a replay is refused too                  | security                  |
| S13  | 🔴 an account with `deletedAt` set                                                                    | refused, no session — a tombstone is not served back as a profile                                       | security                  |

**Not applicable:** `unauth`, `forbidden` — the endpoint is the way in. `notfound` — no id or slug;
an unknown address is a 400, not a 404, and deliberately so. `conflict` — a double-submitted verify
is the replay case, S6. `ownership`, `list`, `locale` — no owner-scoped resource, no collection, no
translatable content (the _email_ is localised, and that is `POST /auth/otp/request`'s business).
`feature-gate` — asserted once in `sign-in-methods.test.ts`, which covers **both** halves of the
flow. `ratelimit` — the per-IP ceiling is asserted on `POST /auth/otp/request`, where the limit is
the security control; here the bound that matters is the per-token attempt counter.

## Token transport (M80 T80.11)

A client that is not a browser sends `X-Session-Transport: token`. The rule and its reasons
are `docs/api-contract-standards.md` §9; the scenarios are in
`test/endpoint/auth/token-transport.test.ts` .

- The answer carries `accessToken`, `refreshToken`, `expiresInSeconds`, `refreshExpiresInSeconds`, `stepUpToken` and
  `stepUpExpiresInSeconds` beside `user` and `isNewUser`, and **no** `Set-Cookie`.
- Without the header the answer sets the cookies and carries none of those fields.
- `X-Device-Id` (8 to 128 of letters, digits, `.`, `_`, `:`, `-`) is stored on the session; a value
  that is not one is ignored, never refused.
- **Trusted device: not available.** The `trusted_device` cookie is neither read nor set.

## Guest orders (F-262, F-263)

When this proves the account's address, guest orders placed with that exact address and owned by nobody become the account's, with the guest's deliveries and consent; an order that already has an owner is never moved. Held by `test/endpoint/auth/guest-orders-link.test.ts`.
