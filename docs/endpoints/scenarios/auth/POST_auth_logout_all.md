---
id: POST /auth/logout-all
auth: user
feature: "—"
test: test/endpoint/auth/logout-all.test.ts
dependsOn:
  - "POST /auth/otp/verify"
settings: []
i18n: n/a
notes: "the endpoint somebody reaches for after losing a laptop — completeness is the whole contract"
perf:
  notBenchable: "each run needs its own multi-session fixture and destroys it; session-mutating"
---

# POST /auth/logout-all — scenarios

- **Auth:** user (`access_token` cookie, `fastify.authenticate`)
- **Test:** `test/endpoint/auth/logout-all.test.ts`

## What this endpoint is for, and the thing a status code does not describe

This is what somebody presses **after losing a laptop**, so its contract is **completeness**: every
refresh token for the account, including the ones on devices the caller is not holding and cannot
see. A 200 that revoked only the presented session would be indistinguishable from a correct one
from the client's side and would leave the thief signed in. S1 is written against that specific
failure — it signs in twice, calls this from one device, and then proves the _other_ device's refresh
token is dead by using it.

Unlike `POST /auth/logout` this one **is** guarded, and it has to be: it is a destructive operation on
an account, so it needs to know whose account. That makes the token-purpose boundary matter here in a
way it does not next door. S6 is the scenario: a 2FA challenge token travels in a **response body**,
not an HttpOnly cookie, so it is the token most likely to be lying around in a log or an error
tracker — and it must not be able to end an account's sessions. It is refused, and nothing is revoked
on the way to the refusal.

One asymmetry worth writing down: **revoking refresh tokens does not invalidate access tokens.** They
are stateless JWTs with their own TTL, and nothing here revokes them, which is why S8's second call
still authenticates. The window is bounded by the ~15-minute access-token TTL and by
`authenticate` re-loading the user on every request, so a disabled or deleted account loses access
immediately regardless. Worth knowing before reading "logged out of all devices" as "every credential
is dead this instant" — it means every _refresh_ credential is.

## It removes every push registration of the person — F-064

A push registration records the session that made it, and ending every session ends every registration:
all of the person's devices stop being sent notifications, the browser they used included. Another
account may then register those browsers. `test/integration/push-session.test.ts` asserts the sign-out of one session; this endpoint's sweep of all of a person's registrations has no scenario of its own yet.

## The lenses

- **customer** — the message says "all devices", and S1 is what entitles it to.
- **ux** — the caller ends up signed out of the device they are using as well (S2 clears its cookies),
  which is the right default: a person doing this expects to have to sign in again.
- **security** — 🔴 two claims, both kept as scenarios: a purpose-scoped token must not reach it (S6),
  and it must not reach past the account it belongs to (S7). A cross-account variant of this endpoint
  would be a one-request denial of service against anybody.
- **operator** — nothing here; ending _somebody else's_ sessions is an admin operation and lives at
  `DELETE /admin/users/{id}/sessions/{sessionId}`.
- **super-admin / ui** — no flag, no list.

| #   | Given / When                                                       | Then                                                                                                        | Class                      |
| --- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | signed in on two devices, called from one                          | 200; **round-trip** — no live token remains and **both** refresh tokens are refused at `POST /auth/refresh` | happy 200 · **round-trip** |
| S2  | any success                                                        | this request's own cookies are cleared too                                                                  | happy 200                  |
| S3  | no credentials                                                     | 401 `UNAUTHORIZED`                                                                                          | unauth                     |
| S4  | a garbage token                                                    | 401 `UNAUTHORIZED`                                                                                          | unauth                     |
| S5  | an expired token                                                   | 401 `UNAUTHORIZED`                                                                                          | unauth                     |
| S6  | 🔴 a 2FA challenge token as the `access_token` cookie              | 401; nothing revoked; the account's session still refreshes                                                 | security                   |
| S7  | 🔴 Alice calls it while Bob is signed in                           | Bob keeps his session and can still refresh                                                                 | ownership                  |
| S8  | a _different_ input: one session, and calling twice                | 200 both times; nothing live afterwards                                                                     | conflict (idempotency)     |
| S9  | a `DISABLED` account presenting a token issued while it was active | 401 — the guard re-loads the user on every request                                                          | security                   |
| S10 | any success body                                                   | `{ message }` only; no credential material at any depth                                                     | pii                        |

**Not applicable:** `forbidden` — no capability is involved; every authenticated person may end their
own sessions, so there is no actor who is authenticated and refused, and a `forbidden` scenario for it
is not expressible. `notfound` — no id or slug. `validation` — no body. `list`, `locale`,
`feature-gate` — no collection, no translatable content, no flag. `ratelimit` — none, for the same
reason as `POST /auth/logout`: throttling the way out is how somebody stays signed in.

## Under a bearer access token (M80 T80.11)

A request authenticated by `Authorization: Bearer` ends every session of the account, as a cookie
request does, and is sent **no** `Set-Cookie`: it holds no cookie to clear. Held by AC8 in
`test/endpoint/auth/token-transport.test.ts`, which also shows that a bearer write naming a foreign
`Origin` is not refused as a cross-site write, and that the same write with a cookie is.
