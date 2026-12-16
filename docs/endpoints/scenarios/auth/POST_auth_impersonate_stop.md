---
id: POST /auth/impersonate/stop
auth: user
feature: "—"
test: test/endpoint/auth/impersonation-start-stop.test.ts
dependsOn:
  - POST /admin/users/{id}/impersonate
settings: []
i18n: n/a
notes: "🔴 It kills the TOKEN, not the cookie — the caller is the one thing that certainly still has it."
---

# POST /auth/impersonate/stop — scenarios

- **Auth:** user — an impersonated session, which is the only kind that can call it
- **Depends on:** `POST /admin/users/{id}/impersonate`
- **Test:** `test/endpoint/auth/impersonation-start-stop.test.ts`

## The way out cannot live behind the door it is locked out of

This is the only impersonation endpoint **not** under `/admin`, and that is the whole reason it is
here: an impersonated session cannot reach the admin surface at all, so a stop endpoint there would
be unreachable from inside the visit it exists to end. It reads the operator's identity from the
impersonation token itself, which is the only thing the caller is holding.

It is also the single exemption in the read-only denylist. A read-only visit refuses every mutating
method on every route — and `POST` here is a mutating method. Without the exemption the safe visit
would be the one you cannot leave.

## 🔴 AC 5: killing the cookie is not killing the session

`stopImpersonations` writes the end marker **before** anything else, and the order is argued in the
controller: if the marker cannot be written, the visit has not ended, and handing the operator back
their own cookies while the impersonation token stayed alive would be the worst of both outcomes.

The scenario therefore presents **the same token again** afterwards and expects a 401. A stop that
merely cleared the cookie would pass any assertion made about the response, because the response is
the same either way — and the caller is the one party that certainly still holds the token.

## One call, not a round trip through re-authentication

The operator's own `refresh_token` cookie is never touched by the visit — only `access_token` is
replaced — so stopping is an ordinary rotation of a cookie that was always theirs. The controller
also checks that the refreshed identity **is** the operator the token named; nothing legitimate
produces a mismatch, and accepting one would let a stolen impersonation token pull somebody else's
session out of a browser that happened to hold both.

## Stopping twice is a 401, not a 409

There is a 409 — `auth.this_is_not_a_support_session` — for a caller on an ordinary session, and
that is the right answer there. A second stop with the same cookie never reaches it: the token is
dead, so the request fails to authenticate. The honest answer to "I am holding a dead credential" is
401, and the scenario asserts that rather than the tidier-sounding 409.

| #   | Given / When                                        | Then                                                                   | Class      |
| --- | --------------------------------------------------- | ---------------------------------------------------------------------- | ---------- |
| S1  | 🔴 a live visit, stopped, the token presented again | 200, then **401** — the token is dead, not merely uncookied            | round-trip |
| S2  | the same stop, following the returned cookie        | the operator is themselves again, `impersonated: false`, in one call   | happy      |
| S3  | 🔴 a **different** input: stopping twice            | 200 then 401 — not a 409; the credential is gone before the check runs | conflict   |
| S4  | no credentials at all                               | 401                                                                    | unauth     |
| S5  | any successful stop                                 | the body is `{ message }`; the operator's refresh token is not in it   | pii        |

**Also covered, in the criterion-shaped blocks above it:** the audit row for the stop, written as
the customer's request with the operator answerable — the same shape as everything else during the
visit, because only _start_ is the operator's own act; the 409 on an ordinary session; and, in
`read-only-impersonation.test.ts`, that a read-only visit may call this and only this.

**Not applicable:** `validation` (no body, no query, no parameters), `forbidden` (there is no
capability — holding the visit's token IS the authorisation), `notfound` (nothing is addressed by
id), `ownership` (the token names its own operator; there is no other visit to reach),
`feature-gate`, `locale`, `list`, `ratelimit` (app default).
