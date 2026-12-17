---
id: POST /auth/logout
auth: public
feature: "—"
test: test/endpoint/auth/logout.test.ts
dependsOn:
  - "POST /auth/otp/verify"
settings: []
i18n: n/a
notes: "answers 200 with no session at all, deliberately — a 401 here would be an oracle for cookie validity"
perf:
  notBenchable: "after the first request every other one takes the no-token early return, so a load test would measure an empty function"
---

# POST /auth/logout — scenarios

- **Auth:** none. It works from the `refresh_token` cookie, and reads `access_token` only to learn who is leaving.
- **Rate limit:** none, and that is right — throttling the way out is how somebody stays signed in.
- **Test:** `test/endpoint/auth/logout.test.ts`

## What this endpoint is for, and the thing a status code does not describe

It ends **this** session and no others. The distinction from `POST /auth/logout-all` is the whole
design and it is completely invisible in the response: both answer 200 with a message. S7 is the
scenario that makes it visible — two sign-ins for one person, the phone logs out, the laptop is still
in.

**It carries no auth guard on purpose.** A logout that required a valid access token would fail
exactly when it is most needed — an expired session, a token the browser has already dropped — and
would leave the refresh token live. So the endpoint takes whatever it is given, revokes the refresh
token if it recognises one, clears both cookies, and answers 200 either way (S3, S5). That makes it
**idempotent and non-informative**, which is the deliberate part: a 401 for an unrecognised token
would turn this into a free oracle for whether a stolen refresh token is still good.

Two things beneath the message that a 200 does not say:

- **The refresh cookie is scoped to `/auth`**, so `clearCookie` has to name that path or the browser
  quietly keeps it. S2 asserts the path on both cleared cookies, because a mismatched path is a
  logout that looks completely successful and leaves the credential in the browser.
- **`revokedAt` is not re-stamped** by a second logout (S4). It records when the session ended; a
  repeat call moving it would make the audit trail say the wrong thing about the same event.

## Signing out takes the session's push registrations with it — F-064

A push registration records the session that made it. Logging out removes the registrations of the
session being ended, so the browser stops receiving the person's notifications at the moment they sign
out, and the next person to use it may register it. The person's other devices, on other sessions, are
untouched. `test/integration/push-session.test.ts`.

## The side effect that is not in the name

Logging out also ends any **support session** the person is running (`endAnySupportSessions`, M34
T34.1d). An operator who walks away and signs out should not leave a session running as somebody else
for the rest of its TTL, and they will not think to press stop first — from their side the visit is
over. It is best-effort by design: a logout that failed because that marker could not be written
would leave the person signed in, which is worse. Covered by the impersonation suites
(`test/endpoint/auth/impersonation-start-stop.test.ts`), referenced rather than re-driven here.

## The lenses

- **customer** — the answer is the same whether or not they had a session, which is the right answer
  to give a person pressing "sign out" on a page whose session already expired.
- **ux** — 🔴 the failure this endpoint must not have is a **partial** logout: cookies cleared,
  refresh token still live. The person believes they are out; the credential is not. S1 asserts the
  behaviour (the token stops working) rather than only the revocation, because those are two
  different claims and only the second one is what a thief would notice.
- **security** — the claim "a caller could revoke somebody else's token by guessing it" survives as a
  scenario (S5): a wrong token changes nothing, and the response is identical to a right one.
- **operator / super-admin / ui** — nothing.

| #   | Given / When                                                           | Then                                                                                                   | Class                      |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------- |
| S1  | a live session's cookies                                               | 200; **round-trip** — the row is revoked _and_ the refresh token stops working at `POST /auth/refresh` | happy 200 · **round-trip** |
| S2  | any logout                                                             | both cookies cleared, `access_token` at path `/` and `refresh_token` at path `/auth`                   | security                   |
| S3  | a _different_ input: no cookies at all                                 | 200 with the same body — never a 401                                                                   | happy 200                  |
| S4  | logging out twice with the same cookies                                | 200 both times; `revokedAt` is not moved by the second                                                 | conflict (idempotency)     |
| S5  | a refresh cookie that matches nothing                                  | 200; nothing revoked; the real session still works                                                     | security                   |
| S6  | 🔴 Alice logs out while Bob is signed in                               | Bob's session is untouched and still refreshes                                                         | ownership                  |
| S7  | 🔴 one account signed in on two devices, one logs out                  | exactly one session survives, and it is the other device's                                             | **round-trip**             |
| S7b | a signed-in browser has a push registration, then logs out (**F-064**) | 200; that session's registration is removed and the person's other device keeps its own                | round-trip                 |
| S8  | any success body                                                       | `{ message }` only; no credential material at any depth                                                | pii                        |

**Not applicable:** `unauth` and `forbidden` — there is no guard to fail, which is the design and is
S3. `notfound` — no id or slug; an unrecognised token is a 200. `validation` — the endpoint takes no
body at all. `list`, `locale`, `feature-gate` — no collection, no translatable content, no flag.
`ratelimit` — deliberately absent; see above.

## Token transport (M80 T80.11)

A client that is not a browser sends `X-Session-Transport: token` and the refresh token in the body, `{ "refreshToken": "…" }`. The rule and its reasons
are `docs/api-contract-standards.md` §9; the scenarios are in
`test/endpoint/auth/token-transport.test.ts`.

- The session is revoked and its access token is refused on the next request. **No** cookie is
  set or cleared.
- A token that is unknown, already revoked or absent is still a 200.
