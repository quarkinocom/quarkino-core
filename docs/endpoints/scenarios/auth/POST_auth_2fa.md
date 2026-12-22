---
id: POST /auth/2fa
auth: public
feature: "—"
test: test/endpoint/auth/two-factor.test.ts
dependsOn:
  - "POST /auth/otp/verify"
  - "POST /auth/password"
  - "POST /admin/auth/login"
settings: []
i18n: n/a
notes: "a challenge is single-use — its id is spent once the factor verified (#838, repaired)"
perf:
  notBenchable: "every request needs a freshly minted challenge and an unused second factor, so a load test would measure fixture generation"
---

# POST /auth/2fa — scenarios

- **Auth:** public, but only reachable holding a challenge minted by a first factor
- **Rate limit:** 10 / 10 minutes per IP, plus the same soft lockout the first factor uses, keyed by (email, IP)
- **Test:** `test/endpoint/auth/two-factor.test.ts`
- **Flow-level coverage:** `test/integration/two-step-login.test.ts` — the admin and customer round
  trips, the recovery code's single use, and the TOTP step's replay protection. Referenced here
  rather than duplicated; two tests of one rule disagree the day the rule changes.

## What this endpoint is for, and the thing a status code does not describe

It is the **only** place a challenge becomes a session, and it serves both surfaces from one route:
the challenge carries `userId` and `ctx`, so an admin and a customer redeem at the same URL. That is
why it is under `/auth` and not under `/admin` — a second factor for an admin is not an admin
operation, it is the thing standing between them and being one.

Three properties are doing the real work and none of them is visible in a status code:

1. **The subject is inside the signed token, never in the request.** There is no `userId` field to
   tamper with, which is what makes S9 — attacker's challenge, victim's code — a 401 rather than an
   interesting question.
2. **Every failure is one generic 401.** A bad challenge, a wrong code, a locked account and an
   ineligible one are byte-identical (S12). The `LoginAttempt` row is where the precision lives, and
   `reasonFor()` in the service is careful to record a _suspicion_ challenge failure under its own
   reason so the soft lockout can exclude it — the M64 incident where lifting the lockout check was
   not enough because the rows were still being written as ordinary failures.
3. **The `purpose` claim has to hold in both directions.** A challenge must not act as a session
   (S7) and a session must not act as a challenge (S6). Only the first direction had a test before
   this bundle. The second matters because a live session redeeming a challenge would mean a factor
   nobody presented.

## A challenge is single-use (#838, repaired)

`mintTwoFactorChallenge` signs `{ userId, purpose, ctx, jti }` with a 5-minute TTL. After the second
factor has verified, and before any session exists, the service spends the `jti` (`spendChallenge`, a
Redis marker living as long as the token). A second redemption of the same challenge — even with a
different, valid factor — is the same generic 401 and records a `challenge_reused` attempt, so one
login attempt leaves exactly one refresh-token chain. S14 is that scenario.

The spend comes **after** the factor check on purpose: a mistyped code must not burn a challenge the
person is still using. A challenge minted before the `jti` existed has none and stays valid for its
remaining TTL, so the deploy did not sign anyone out mid-login.

A challenge still carries no identity of a login _attempt_, only of an **account** and a token id, so
the bundle's AC4 ("a challenge belonging to a different attempt") is met by the spend: a spent id is
refused whichever attempt it came from. S9 asserts it cannot belong to a different account.

## The lenses

- **customer** — the body is `{ authenticated: true }` and nothing else; the tokens are cookies. S13
  pins that, because a body that grew a `user` object would put a profile behind a single generic 401
  where every failure currently looks the same.
- **ux** — the dead end is a recovery-code holder who has used them all and lost the authenticator.
  There is no route out through this endpoint by design; it is `/me/security`'s problem. Recorded,
  not filed.
- **security** — 🔴 the soft lockout applies here too, so guessing a six-digit TOTP is bounded. The
  deliberate exception is a suspicion challenge (`risk: true`), which must never lock, or knowing
  somebody's address would be enough to lock them out of a sign-in they were entitled to.
- **operator** — `LoginAttempt.method` distinguishes `totp` · `recovery` · `webauthn` · `email_code`,
  which is what makes a security-activity feed readable. S1 and S2 assert it, because a log that
  recorded every second factor as "totp" would look right and be useless.
- **super-admin / ui** — nothing. No feature flag, no list, no settings.

| #   | Given / When                                                                  | Then                                                                                                                                                      | Class                      |
| --- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | a valid challenge + a TOTP code                                               | 200 `{ authenticated: true }`; **round-trip** — the cookie authenticates `GET /auth/me`, one `RefreshToken` row, and a `LoginAttempt` with `method: totp` | happy 200 · **round-trip** |
| S2  | a _different_ input: the same shape redeemed with a recovery code             | 200 with a session and a `LoginAttempt` with `method: recovery`                                                                                           | happy 200 · **round-trip** |
| S3  | `rememberDevice: true`                                                        | 200; a `trusted_device` cookie **and** the `TrustedDevice` row that lets the server recognise it later                                                    | **round-trip**             |
| S4  | body with no `challengeToken`                                                 | 400 `REQUEST_VALIDATION` naming `challengeToken`                                                                                                          | validation                 |
| S5  | a garbage challenge                                                           | 401; no cookies                                                                                                                                           | negative                   |
| S6  | 🔴 an ordinary access token presented as the challenge                        | 401 — the purpose check in the other direction                                                                                                            | security                   |
| S7  | 🔴 a challenge token presented as the `access_token` cookie on `GET /auth/me` | 401 `UNAUTHORIZED`                                                                                                                                        | security                   |
| S8  | an expired challenge with a correct code                                      | 401; no `RefreshToken` created                                                                                                                            | security                   |
| S9  | 🔴 attacker's own valid challenge + victim's valid TOTP code                  | 401; no session for either account                                                                                                                        | security · ownership       |
| S10 | a wrong code                                                                  | 401 and a `LoginAttempt` with `failureReason: twofa_failed`                                                                                               | negative · **round-trip**  |
| S11 | a disabled account redeeming a challenge it was issued                        | 401; no session                                                                                                                                           | security                   |
| S12 | a wrong code vs a bad challenge                                               | byte-identical bodies — one generic refusal                                                                                                               | security                   |
| S13 | any success body                                                              | `{ authenticated: true }` exactly; no credential material at any depth                                                                                    | pii                        |
| S14 | 🔴 the same challenge redeemed twice, with two different factors              | the second use is 401 and exactly one live refresh-token chain remains                                                                                    | security                   |

**Not applicable:** `unauth` in its usual sense — the challenge _is_ the credential, and S5/S8 are
that class under another name. `forbidden` — no capability is involved; a second factor is not a
permission. `notfound` — no id or slug, and an unknown subject is a 401 rather than a 404 on purpose.
`conflict` — the double-submit case is S14. `list`, `locale`, `feature-gate` —
no collection, no translatable content, no flag. `ratelimit` — the per-IP ceiling of 10/10min is
real; it is not asserted here because the bound that actually protects this endpoint is the (email,
IP) soft lockout, which `test/endpoint/auth/admin-login.test.ts` exercises against the same shared
`getLockoutPolicy`.

## Token transport (M80 T80.11)

A client that is not a browser sends `X-Session-Transport: token`. The rule and its reasons
are `docs/api-contract-standards.md` §9; the scenarios are in
`test/endpoint/auth/token-transport.test.ts` and, for this endpoint, scenario `S-T` of `test/endpoint/auth/two-factor.test.ts`.

- The answer carries the token fields beside `authenticated: true`, and sets **no** cookie.
- **`rememberDevice` is ignored.** Remembering a device is a cookie; no cookie is set and no
  trusted-device row is written for one that was never set.
