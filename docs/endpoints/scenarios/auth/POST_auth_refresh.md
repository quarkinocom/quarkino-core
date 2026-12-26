---
id: POST /auth/refresh
auth: public
feature: "—"
test: test/endpoint/auth/refresh.test.ts
dependsOn:
  - "POST /auth/otp/verify"
settings:
  - auth_session_idle_days
  - auth_session_max_days
  - auth_refresh_reuse_seconds
i18n: n/a
notes: "rotation with theft detection — replaying a stale token revokes the whole chain. M81 T81.21: how long a session lasts is two settings, and a session past its absolute end is a lapsed one, closed by expiry and never by revocation."
perf:
  notBenchable: "every request consumes the token the next one would need, so a load test measures its own fixture running out"
---

# POST /auth/refresh — scenarios

- **Auth:** the `refresh_token` cookie, which is scoped to `/auth`. No guard runs before the handler.
- **Rate limit:** 60 / 10 minutes per IP — above legitimate refresh cadence across tabs
- **Test:** `test/endpoint/auth/refresh.test.ts`

## What this endpoint is for, and the thing a status code does not describe

Rotation, not renewal. Every call **retires** the token it was given and issues a new pair, and the
consumed row stays behind pointing at its replacement. That chain is what makes theft detectable: a
token that has already been rotated can only be presented by somebody who kept a copy, so presenting
one is treated as evidence the chain is compromised and **every token in it is revoked** (S3). The
legitimate holder is signed out too. That is the intended trade — it is the only response that
actually helps the person whose token was stolen.

None of that is in the status code. A 200 that issued a new pair without revoking the old one would
pass any test that only checked the new pair works, and it would silently turn every past rotation
into a still-usable credential. So S1 reads **both** rows back and asserts `revokedAt` and
`replacedByTokenId`, and S6 walks a two-step chain and asserts that exactly one token is live however
long it gets.

## The refusal that is not about the refresh token at all

`POST /auth/refresh` runs **before any auth guard**, so it inspects the `access_token` cookie itself
to see whether the caller is presenting an impersonation — and refuses if so (M34 T34.1a). There is
no refresh token for the customer in a support visit, but the **operator's own** refresh cookie is
still in their browser, and rotating it here would quietly end the impersonation and hand back a
fresh operator session instead. A surprising outcome dressed up as a success, so it is a refusal.

That cookie is **decoded, not verified**, and the comment in the controller says why: the only
question at that point is whether the caller is _presenting_ an impersonation, and verifying first
would turn a malformed token into the wrong error. Covered by
`test/endpoint/auth/impersonation-session.test.ts`; referenced rather than re-driven here.

## The lenses

- **customer** — invisible. It runs in the background of every long session, and the only thing they
  ever notice is being signed out when it fails.
- **ux** — 🔴 the failure that matters is a **false positive** on theft detection: a client that
  retries a refresh after a timeout presents the same token twice and gets the whole chain revoked.
  Recorded, not filed — the alternative is to not detect theft, and a retrying client should hold the
  new pair from the first response. Worth knowing before reading a support ticket about random
  sign-outs.
- **security** — the subject comes from the stored row, never from anything the caller sent (S7).
  There is no field to tamper with, which is why a cross-account variant is not expressible here.
- **operator / super-admin / ui** — nothing.

| #   | Given / When                                                                                            | Then                                                                                                                                                                | Class                      |
| --- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | a live refresh cookie                                                                                   | 200; **round-trip** — the new access token authenticates `GET /auth/me`, the consumed row is `revokedAt` and points at its replacement, and the replacement is live | happy 200 · **round-trip** |
| S2  | no refresh cookie                                                                                       | 401                                                                                                                                                                 | unauth                     |
| S3  | 🔴 replaying an already-rotated token                                                                   | 401 once its window is over, **and every token in the chain is revoked** — theft detection, not a bare refusal; the person's other sessions go on (#205)            | security · **round-trip**  |
| S4  | a garbage refresh token                                                                                 | 401; nothing minted                                                                                                                                                 | negative                   |
| S5  | a token revoked by `POST /auth/logout`                                                                  | 401                                                                                                                                                                 | security                   |
| S6  | a _different_ input: rotating twice in a row                                                            | 200; three rows in the chain and exactly **one** live                                                                                                               | **round-trip**             |
| S7  | 🔴 Alice's token rotated while Bob is signed in                                                         | the new session is Alice's; Bob's token is untouched                                                                                                                | ownership                  |
| S8  | any success body                                                                                        | `{ message }` only — the new pair travels in cookies, never in the body                                                                                             | pii                        |
| S9  | M81 T81.21: no lifetime saved; `auth_session_idle_days = 7`, unused seven days and used on the sixth    | the environment's lifetime from each refresh, with no end; 401 `auth.refresh_expired`, and seven more days                                                          | happy 200                  |
| S10 | 🔒 M81 T81.21: `auth_session_max_days = 30`, refreshed every day; a maximum saved after a session began | 401 `auth.refresh_expired` on the thirty-first; no live token left, the access token refused, a second try the same answer, other sessions untouched                | security · **round-trip**  |
| S11 | M81 T81.21: a token from before the upgrade, with a recorded start and without                          | held to the maximum from its own start or its own creation, never from the upgrade                                                                                  | security                   |

## How long a session lasts (M81 T81.21)

`test/endpoint/auth/session-lifetime.test.ts` holds S9 to S11, with a clock the test moves.

A rotation issues a token that expires at the **earlier** of "the idle lifetime from now" and "the
maximum from the session's start". The idle lifetime is `auth_session_idle_days`, or
`REFRESH_TOKEN_TTL` where the instance never saved one; the maximum is `auth_session_max_days`, and
`0` or nothing saved is no end at all, which is what every instance did before. The session's start
is on every token of it (`family_started_at`), copied by each rotation.

🔴 **A session past its absolute end is closed by EXPIRY, not by revocation.** Ordinarily its last
token was already issued to expire at the end, and the refusal is the plain
`auth.refresh_expired`. The other case is a token issued before the maximum existed, or under a
longer one: it is refused at the rotation, and its row's `expiresAt` is moved back to the moment
the session ended. Had it been revoked instead, the client's second try would have been read as
the replay of a rotated token (S3), and every session of the account would have been ended for a
theft nobody committed. Expired, the second try is `auth.refresh_expired` again, the session's
access token is refused by the guard, and taking the maximum away later does not revive it.

The answer's `refreshExpiresInSeconds`, and the cookie's `Max-Age`, are the token's real remaining
life: near the end of a session they are shorter than the idle lifetime.

**Not applicable:** `forbidden` — no capability is involved. `notfound` — no id or slug; an
unrecognised token is a 401. `validation`, `conflict` — the endpoint takes no body. `list`, `locale`,
`feature-gate` — no collection, no translatable content, no flag. `ratelimit` — 60/10min, not
asserted: reaching it needs sixty successful rotations, each consuming the token the next one needs,
which measures the fixture rather than the limiter. The bound that actually protects this endpoint is
rotation itself — a stolen token is good for one use and then kills the chain.

## Token transport (M80 T80.11)

A client that is not a browser sends `X-Session-Transport: token` and the refresh token in the body, `{ "refreshToken": "…" }`. The rule and its reasons
are `docs/api-contract-standards.md` §9; the scenarios are in
`test/endpoint/auth/token-transport.test.ts`.

- The new pair is in the answer and **no** cookie is set. The device named at sign-in is carried
  over unless the request names one again.
- A rotated token presented again answers `auth.refresh_reused` and revokes the family, as a
  cookie does.
- **A session does not change transport.** A refresh token issued as a cookie and presented in a
  body, or the reverse, is `401 auth.refresh_invalid`; the refusal spends and revokes nothing.
- No token in the body is `401 auth.refresh_missing`. A `refresh_token` cookie on the same request
  is not a fallback.

## The reuse interval (`auth_refresh_reuse_seconds`, 30 by default)

The decision and its sources are [D-014](../../../decisions/D-014-refresh-token-reuse.md). A client whose refresh
answer was lost (a dropped connection, a proxy's 502) sends the same token again. Within the window (0 to 60
seconds, 0 is off) a replay of the token **just** rotated is answered with the successor that rotation issued: the same
refresh token, and a fresh access token for the same session. The successor is kept in Redis in the secret box for
exactly the window; no row is written, so no second chain exists. The successor must still be live, travel the same
way, and the account must still be allowed in.

After the window, for an older token of the chain, or with no kept successor (no Redis), the replay is theft and the
session it belongs to ends. The person's other sessions are untouched. The holder's own next refresh is `auth.refresh_reused`
too, so their client can say why.

Two refreshes at one moment: the loser of the claim is answered with the winner's successor; with the window at 0 it is
refused `auth.refresh_invalid` and nothing is ended (F-014).

Audited as `account.session.reuse_ended` and `account.session.reuse_answered`, with the session, address and user agent and no
token material. Pinned in `test/endpoint/auth/refresh-reuse.test.ts`.
