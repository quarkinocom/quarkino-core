---
id: GET /auth/me
auth: user
feature: "—"
test: test/endpoint/auth/me.test.ts
dependsOn:
  - "POST /auth/otp/verify"
settings: []
i18n: n/a
notes: "measured 300e-200u; `impersonated` is ALWAYS present, never inferred from a missing field"
---

# GET /auth/me — scenarios

- **Auth:** user (`access_token` cookie)
- **Depends on:** a valid session (`POST /auth/otp/verify`)
- **Test:** `test/endpoint/auth/me.test.ts`

## What this endpoint is for, and the thing a status code does not describe

It answers **two** questions, and only one of them is in the name: who this request is, and **who is
answerable for it**. `impersonated` and `impersonator` are the second answer, and `impersonated` is
**always present** (M34 T34.1a AC5) — a client that had to infer "not impersonated" from a missing
field would render a support session as an ordinary one the first time the field was omitted by
accident. S4 asserts it with `toHaveProperty`, not a falsy check, because `undefined` is falsy and
`undefined` is precisely the bug.

The operator, when there is one, is named with the shared closed actor shape (#545) — a display name
and nothing else. The customer looking at this is entitled to know a human is in their account; they
are not entitled to that human's email.

## The token is re-checked against the database on every request

The guard does not trust the ~15-minute JWT. It re-loads the user, so a deactivated or GDPR-deleted
account loses access on its **very next request** rather than whenever the token happens to expire.
That is a security property with no visible surface, which is why it gets two scenarios of its own
(S5, S6) rather than a line in a comment: both mint a real session first and then change the row
underneath it. A test that created the disabled user _before_ signing in would prove something much
weaker.

S6 is the sharper half. A soft-deleted row is a scrubbed tombstone, and serving it back as a profile
would be a data-protection failure rather than an access-control one.

## The third token that is not a session

`GET /auth/me` is the cheapest place in the system to check that a **2FA challenge token cannot act
as a session** (S2c), and it is worth checking here rather than only on the admin surface: the
challenge travels in a **response body**, not an HttpOnly cookie, so it is the token most likely to
end up in a log, an error tracker or a client-side store. If the guard did not check `purpose`,
holding one would be a complete second-factor bypass — the first factor hands it to you _before_ the
second is asked for. The mirror direction (a session presented as a challenge) is asserted in
`test/endpoint/auth/two-factor.test.ts` S6.

## The lenses

- **customer** — the whole body is about them, which makes it the natural place for a leak. The PII
  assertion walks it at every depth rather than checking two keys, because a user object is usually
  safe at the top level and leaks when something embeds it.
- **operator** — sees themselves named on a session they are running, by display name only.
- **ux / ui** — this is the endpoint a client boots from, so its p95 is the first thing a person
  waits on. Measured at **1ms** / ~19k rps on the `300e-200u` seed against a ≤80ms target: idempotent
  and not rate-limited, so it is one of the few endpoints in this bundle that is cleanly
  load-benchable (`--as-user`). Record: `docs/endpoints/perf/GET_auth_me.json`.
- **super-admin** — no flag, no setting.

| #   | Given / When                                           | Then                                                                         | Class           |
| --- | ------------------------------------------------------ | ---------------------------------------------------------------------------- | --------------- |
| S1  | no cookie                                              | 401 `UNAUTHORIZED`                                                           | unauth          |
| S2  | a garbage token                                        | 401 `UNAUTHORIZED`                                                           | unauth          |
| S2b | an expired token                                       | 401 `UNAUTHORIZED`                                                           | unauth          |
| S2c | 🔴 a 2FA challenge token as the `access_token` cookie  | 401 `UNAUTHORIZED`                                                           | security        |
| S3  | a valid session                                        | 200 `{ user }` with the right email, and no credential material at any depth | happy 200 · pii |
| S4  | a _different_ input: an ordinary (non-support) session | 200 with `impersonated: false` **present**, `impersonator: null`             | happy 200       |
| S5  | 🔴 a live session whose account is then disabled       | 401 on the very next request                                                 | security        |
| S6  | 🔴 a live session whose account is then soft-deleted   | 401 — a tombstone is never served back as a profile                          | security        |

**Not applicable:** `forbidden` — no capability is involved; every authenticated person may read
themselves, so there is no actor who is authenticated and refused. `notfound` — the endpoint takes no
id or slug; a session whose user has vanished is a 401, not a 404, and deliberately so.
`round-trip` — it writes nothing. `validation`, `conflict` — no body. `ownership` — the subject comes
from the signed token and there is no parameter naming a person, so there is nothing to scope; the
cross-account variant is not expressible. `list`, `locale`, `feature-gate` — no collection, no
translatable content, no flag. `ratelimit` — none, deliberately: it is polled on every client boot.
