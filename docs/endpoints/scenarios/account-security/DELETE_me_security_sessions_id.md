---
id: DELETE /me/security/sessions/{id}
auth: user
feature: "—"
test: test/endpoint/account-security/sessions.test.ts
dependsOn:
  - "GET /me/security/sessions"
settings: []
i18n: n/a
notes: "revocation ends the session on the next request — the access token carries the session id and the guard asks if it is live (#864, repaired)"
perf:
  notBenchable: "destroys the chain it needs; each run must mint a fresh session first"
---

# DELETE /me/security/sessions/{id} — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/sessions.test.ts`

## What this endpoint is for, and the thing a status code does not describe

This is the button somebody presses when they think a device is not theirs any more. Everything about
whether it works is invisible in the 200.

**It follows the rotation chain, and that is the careful part.** Revoking the listed row alone has a
silent race: the directory shows row X, the browser rotates X into Y before the click lands, and
revoking X leaves Y live with nothing anywhere saying so. `revokeSession` walks forward along
`replacedByTokenId` and kills every descendant, bounded by a visited set so a corrupted cycle cannot
spin. S2 asserts it by rotating between the listing and the revoke — the exact race — and then
proving the successor is dead.

A 404 is reserved for an id that is **not this user's at all**, never for one rotation happened to
revoke a moment ago; otherwise the fix for the race would turn it into a confusing error instead of a
closed session. S7 is that: revoking twice is 200 twice.

## Revocation ends the session on the next request (#864, repaired)

An access token carries the id of the session it belongs to (`sid`), and `fastify.authenticate`
asks `sessionIsLive(sid)` on **every** request, beside re-loading the user. Revoking a row therefore
ends the device at once, not when its fifteen-minute access token runs out. S8 asserts it with the
revoked device's own `access_token` cookie: `GET /auth/me` is 401, and so is
`POST /me/security/sessions/revoke-others`, so the revoked device can neither read what the owner did
nor end the legitimate sessions. The same test checks that the session that revoked is untouched.

A token minted before the `sid` existed carries none and is honoured until it expires, so the deploy
did not sign anyone out; nothing mints such a token now.

What a fix must not undo, and what stays right: the chain walk above.

## The lenses

- **customer** — the promise of this screen is containment, and S8 is that promise kept.
- **ux** — revoking your **own** current session is allowed (S6) and must not silently no-op, or the
  row stays live while the person believes they signed themselves out.
- **security** — S4 is the two-actor scenario AC3 asks for, and it asserts the victim's row
  **survives** rather than only that the status was 404. A 404 that had already deleted the row would
  be the worst possible combination.
- **operator** — the admin revoke reuses this same function, chain walk and all, and notifies the
  customer, and the ending it announces has happened by the next request.
- **super-admin / ui** — nothing.

| #   | Given / When                                              | Then                                                                                  | Class                      |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------- |
| S1  | another of the caller's sessions                          | 200; **round-trip** — `revokedAt` set **and** that refresh token can no longer rotate | happy 200 · **round-trip** |
| S2  | 🔴 the row rotated between listing and click              | 200; the **descendant** is dead too — the chain walk                                  | security · **round-trip**  |
| S3  | an id that does not exist                                 | 404                                                                                   | notfound                   |
| S4  | 🔴 a _different_ input: another account's real session id | 404 — and that session still rotates afterwards                                       | ownership                  |
| S5  | no credentials                                            | 401; nothing revoked                                                                  | unauth                     |
| S6  | the caller's **own** current session                      | 200; the row is genuinely revoked                                                     | happy 200                  |
| S7  | the same id twice                                         | 200 both times — a revoked row is not a missing one                                   | conflict (idempotency)     |
| S8  | 🔴 the revoked device's access token, next request        | 401 on `GET /auth/me` and on `revoke-others`; the revoking session is untouched       | security                   |
| S9  | any success body                                          | `{ message }` only; no credential material                                            | pii                        |

**Not applicable:** `forbidden` — no capability. `validation` — no body. `list`, `locale`,
`feature-gate` — no collection, no translatable content, no flag. `ratelimit` — none.

## A token session ends the same way (M80 T80.11)

Revoking a session whose transport is `token` refuses its bearer access token on the very next
request, the bound a cookie session has had since #864, and its refresh token after it. Held by
AC7 in `test/endpoint/auth/token-transport.test.ts`.
