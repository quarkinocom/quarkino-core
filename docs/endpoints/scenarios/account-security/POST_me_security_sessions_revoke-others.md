---
id: POST /me/security/sessions/revoke-others
auth: user
feature: "—"
test: test/endpoint/account-security/sessions.test.ts
dependsOn:
  - "GET /me/security/sessions"
settings: []
i18n: n/a
notes: "A revoked session is refused on its next request (#864, F-578), so it cannot call this."
perf:
  notBenchable: "each run needs its own multi-session fixture and destroys it"
---

# POST /me/security/sessions/revoke-others — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/sessions.test.ts`

## What this endpoint is for, and the thing a status code does not describe

"Sign out everywhere except here." The contract is two claims at once and the response carries
neither: every other session dies, **and this one does not**. S1 asserts both.

**"This one" is the session the access token names** (`sid`, #864), never the refresh cookie. That
cookie's path is `/auth`, so a browser does not send it here: while the endpoint read it, the session
that asked ended with the rest (#1298). S3 sends the access token alone, as a browser does.

**A token that names no session revokes everything**, including the caller's (S3a). That is
documented as the safe direction and it is worth stating why: without a current session to keep,
"keep an arbitrary one" would be the failure this endpoint exists to prevent. Ending up signed out
everywhere is a recoverable inconvenience; leaving one session alive with nobody able to say which is
not.

## 🔴 A test-ordering trap that produced a true statement about the wrong thing

Presenting a **revoked** refresh token to `/auth/refresh` is defined as evidence of theft, and the
response is to revoke the entire chain for that account. So a test that probes the killed sessions
first and then checks the caller's own reports "revoke-others killed the calling session" — a true
observation about a state the test itself created.

S1 therefore asserts the caller's survival **first**, behaviourally, and confirms the others from
their rows. S1b isolates the behavioural half so it cannot contaminate S1. Recorded because the
failure looks exactly like a product defect and is not one.

## A revoked session cannot call it (#864, F-578)

Before #864, a session that had just been revoked could call this endpoint for the remaining life of
its access token and end every legitimate session on the account. The authentication guard now asks
whether the token's session is still live on every request (`sessionIsLive` in
`src/plugins/auth.plugin.ts`), so a revoked session is refused with 401 before it reaches this handler.

## The lenses

- **customer** — `revoked` is a count, and it is the only feedback they get that anything happened.
- **ux** — pressing it with a single session must be a clean `revoked: 0` (S2), not an error.
- **security** — 🔴 S5 is the two-actor scenario: another account's sessions are untouched and the
  count proves the query never reached them.
- **operator** — the admin equivalent keeps nothing, deliberately: an operator has none of the
  customer's sessions to keep, so "others" has no meaning there.
- **super-admin / ui** — nothing.

| #   | Given / When                                     | Then                                                                                                               | Class                      |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| S1  | 🔴 three sessions, called from one               | 200 `{ revoked: 2 }`; **round-trip** — the caller's own still rotates, and the other two are revoked in their rows | happy 200 · **round-trip** |
| S1b | 🔴 a revoked session presented afterwards        | 401, and the whole account's chain is revoked — theft detection doing its job                                      | security                   |
| S2  | a _different_ input: the only session            | 200 `{ revoked: 0 }`; it still rotates                                                                             | happy 200                  |
| S3  | 🔴 the access token alone, as a browser sends it | 200; the session it names is kept and the other is revoked (#1298)                                                 | security                   |
| S3a | 🔴 a token that names no session                 | 200; **everything** is revoked, the documented safe direction                                                      | security                   |
| S4  | no credentials                                   | 401 `UNAUTHORIZED`                                                                                                 | unauth                     |
| S5  | 🔴 another account holding sessions              | its rows are untouched, and the count says so                                                                      | ownership                  |
| S6  | any success body                                 | `{ revoked }` only; no credential material                                                                         | pii                        |

**Not applicable:** `forbidden` — no capability. `notfound`, `validation` — no id and no body.
`list`, `locale`, `feature-gate` — no collection, no translatable content, no flag. `conflict` —
calling twice is S2 by another name. `ratelimit` — none.
