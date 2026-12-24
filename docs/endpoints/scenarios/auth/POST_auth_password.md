---
id: POST /auth/password
auth: public
feature: "—"
test: test/endpoint/auth/password.test.ts
dependsOn: []
settings:
  - auth_methods
  - auth_identifiers
  - security_max_failures
  - security_lockout_minutes
  - pow_after_failures
  - auth_default_calling_code
i18n: n/a
notes: "the proof-of-work challenge it raises can be answered: the body takes powPrefix, powSolution and captchaToken (#841, repaired)"
perf:
  notBenchable: "argon2 by design, plus a per-IP ceiling of 10/10min and a per-(identifier,IP) gate at 3 failures"
---

# POST /auth/password — scenarios

- **Auth:** public → issues a session, a second-factor challenge, or an anti-automation challenge
- **Rate limit:** 10 / 10 minutes per IP; and a separate per-(identifier, IP) gate at 3 recent failures; and a soft lockout at 5
- **Off by default:** `auth_methods` does not include `password` on a fresh instance
- **Test:** `test/endpoint/auth/password.test.ts`
- **Also covered by:** `test/endpoint/auth/sign-in-methods.test.ts` — the method gate, identifier
  normalisation, the byte-identical refusal, the second-factor composition, the deactivated account.
  That file registers as coverage for nothing because its `describe` titles are not
  `METHOD /path — text`, which is what `conventions.test.ts` reads endpoints out of. It is
  **referenced, not duplicated**.

## A phone typed the way a person types it

An account a one-time code made holds its number in E.164 (`+98912…`): the code door completes a
national number with `auth_default_calling_code` before the account exists. The password door looks
the identifier up in its loose form first (an account stored under the number as typed), then in
that completed form, so `0912…` reaches the account. Persian (`۰–۹`) and Arabic (`٠–٩`) digits and
the direction marks a right-to-left contacts app pastes are read as the ASCII number. With no
calling code there is no completed form and nothing is guessed. Pinned by
`test/endpoint/auth/sign-in-methods.test.ts` ("signs in by a NATIONAL number …").

## What this endpoint is for, and the thing a status code does not describe

One 200 with **three different meanings**. The response schema is
`{ type: "object", additionalProperties: true }` — deliberately, so `fast-json-stringify` serialises
whichever of the three shapes the handler produced:

| Body                                    | Means                                      |
| --------------------------------------- | ------------------------------------------ |
| `{ user, isNewUser }` + cookies         | signed in                                  |
| `{ twoFactorRequired, challengeToken }` | step one passed; present the second factor |
| `{ challengeRequired, powChallenge }`   | prove you are not a robot and try again    |

A client that branches on `res.statusCode` gets all three wrong. That single fact is also why the
PII assertion here has to walk the whole serialised body: with `additionalProperties: true` there is
**no serialisation net** under this route — nothing is stripped, so anything the handler puts in the
object reaches the wire.

The endpoint is **off by default** because turning it on gives every existing instance a second way
into every customer account on upgrade, which is a security change wearing a feature's clothes.

## The anti-automation challenge can be answered (#841, repaired)

The gate fires at three recent failures for an (identifier, IP) pair and returns `challengeRequired`.
`passwordLoginBodySchema` takes `powPrefix`, `powSolution` and `captchaToken` (bounded strings, in
`src/models/auth/auth.schemas.ts`), and the controller forwards them as the admin sign-in does, so a
person who solves the puzzle gets in with the correct password. S9 solves it and asserts a session.
Before the repair the body was closed to those fields (a 400) and three wrong guesses disabled the
correct password for the fifteen-minute window.

A side effect is worth knowing on its own: the gate returns **before** the password is checked, so
no further failure is recorded. Recent failures stay pinned at 3 and the soft lockout's threshold of
5 is unreachable through this endpoint. That is why S7 seeds `LoginAttempt` rows rather than driving
the request — the two rules are separate, and a test that tried to reach the lockout by repeating the
call would sit forever at three and prove nothing.

## A challenge nobody can answer

Where the sign-in is challenged for risk and the account has no authenticator, a code is emailed. If
it could not be sent, or the account has no email address to send it to, the person is not told to
type a code: the attempt is recorded as challenged and the holder is told, and the answer is `503
auth.otp.channel_unavailable`, the one the code door gives when a code cannot reach an account
(F-276). A code asked for again too soon or too often is one already sent, and the challenge stands.

## Three overlapping limits, and which one answers

Worth stating once, because they are easy to read as one thing and they fire in this order:

1. **Per-IP ceiling** — 10 / 10 minutes, at the route. Answers **429**. Blind to the identifier.
2. **Anti-automation gate** — 3 recent failures for (identifier, IP). Answers **200 + a challenge**, before the password is checked.
3. **Soft lockout** — 5 recent failures for (identifier, IP), 15-minute window. Answers **401**, identical to a wrong password, and records `failureReason: "locked"`.

## The lenses

- **customer** — the worst outcome here would be a correct password refused behind a challenge the
  screen cannot answer; S9 holds that the answer is accepted.
- **ux** — the three-faced 200 is the flow's whole difficulty. Claim "the second-factor branch should
  be a different status" — **dismissed**: it matches how the admin login has always answered, and
  changing it would break the panel. Recorded so the next reader does not re-derive it.
- **security** — the refusal must be one refusal. An unknown identifier, a wrong password, an
  inactive account and a locked one are byte-identical, asserted in `sign-in-methods.test.ts`; the
  precise reason goes to `LoginAttempt`, asserted here in S1, S5 and S7.
- **operator** — `LoginAttempt.method`/`context`/`failureReason` are what a security-activity feed
  reads. S7 asserts the `locked` row specifically, because a lockout that refused silently and logged
  nothing would be invisible in exactly the incident it exists for.
- **super-admin** — `auth_methods` gates the whole endpoint at a 403 (not a 404: the route exists on
  every instance, and pretending otherwise makes an upgrade look like a deployment error).
- **ui** — nothing to render but the three branches.

| #   | Given / When                                                    | Then                                                                                                                                                     | Class                      |
| --- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | a correct password                                              | 200; **round-trip** — the cookie authenticates `GET /auth/me`, one `RefreshToken` row, and a `LoginAttempt` with `method: password`, `context: customer` | happy 200 · **round-trip** |
| S2  | a _different_ input: the same account by username               | 200 resolving to the same email                                                                                                                          | happy 200                  |
| S3  | body with no `password`                                         | 400 `REQUEST_VALIDATION` naming `password`                                                                                                               | validation                 |
| S4  | body with an unknown field                                      | 400 — the body is closed (`additionalProperties: false`)                                                                                                 | validation                 |
| S5  | a wrong password                                                | 401 and a `LoginAttempt` with `failureReason: bad_password`                                                                                              | negative · **round-trip**  |
| S6  | 11 correct sign-ins from one address in the window              | the eleventh is 429 in the standard envelope                                                                                                             | ratelimit                  |
| S7  | 🔴 five seeded recent failures, then the **correct** password   | 401, no session, and a `LoginAttempt` with `failureReason: locked`                                                                                       | security · **round-trip**  |
| S8  | 🔴 three wrong passwords from one address, then the correct one | 200 `{ challengeRequired: true }`, no cookies, and no fourth failure recorded                                                                            | security                   |
| S9  | 🔴 the challenge answered with `powPrefix`/`powSolution`        | accepted: a wrong solution is refused first, then the right one signs the person in                                                                      | security                   |
| S10 | any success body                                                | no credential material at any depth                                                                                                                      | pii                        |

**Not applicable:** `unauth`, `forbidden` — the endpoint is the way in; the only refusal that looks
like `forbidden` is the method gate, which is a 403 and is asserted in `sign-in-methods.test.ts`.
`notfound` — no id or slug; an unknown identifier is a 401 on purpose. `conflict`, `ownership`,
`list`, `locale` — no create, no owner-scoped resource, no collection, no translatable content.
`feature-gate` — asserted once, in `sign-in-methods.test.ts`.

## Token transport (M80 T80.11)

A client that is not a browser sends `X-Session-Transport: token`. The rule and its reasons
are `docs/api-contract-standards.md` §9; the scenarios are in
`test/endpoint/auth/token-transport.test.ts` and, for this endpoint, scenario `S-T` of `test/endpoint/auth/password.test.ts`.

- The session face of the answer carries the token fields and sets **no** cookie. The second-factor
  and anti-automation faces are unchanged: neither is a session.
- **Trusted device: not available.** The `trusted_device` cookie is neither read nor set, so an
  account with a second factor is asked for it at every sign-in on this transport.
