---
id: DELETE /me/security/sessions/{id}
auth: user
feature: "—"
test: test/endpoint/account-security/sessions.test.ts
dependsOn:
  - "GET /me/security/sessions"
settings: []
i18n: n/a
notes: "🔴 #864 — revocation stops the session RENEWING itself; the device keeps full access for 15 minutes"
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

## 🔴 The defect: revocation does not end the session

**#864.** Revoking stops the session **renewing** itself and leaves it fully authenticated for the
rest of its access token — up to fifteen minutes. Measured on the revoked device, using only its
`access_token` cookie:

|                                                                           |         |
| ------------------------------------------------------------------------- | ------- |
| access-token TTL                                                          | 900s    |
| reads `/auth/me`, `/me/profile`, the session directory, the login history | 200     |
| **calls `POST /me/security/sessions/revoke-others`**                      | **200** |
| legitimate sessions left alive afterwards                                 | **0**   |

The last two rows are the finding. The revoked device can read the directory to see what the owner
just did, then end every legitimate session and keep its own window. **The owner's response to a
compromise hands the attacker the last word.**

The cause is that an access token carries `{ userId }` and nothing else — no `jti`, no session id.
`fastify.authenticate` re-loads the **user**, so a disabled account loses access at once, but nothing
ties a token back to the row this directory calls a session. S8 is the failing scenario and is
`skip`ped.

What is already right and a fix must not undo: the chain walk above.

## The lenses

- **customer** — 🔴 the promise of this screen is containment, and #864 is that promise failing.
- **ux** — revoking your **own** current session is allowed (S6) and must not silently no-op, or the
  row stays live while the person believes they signed themselves out.
- **security** — S4 is the two-actor scenario AC3 asks for, and it asserts the victim's row
  **survives** rather than only that the status was 404. A 404 that had already deleted the row would
  be the worst possible combination.
- **operator** — the admin revoke reuses this same function, chain walk and all, and notifies the
  customer — which under #864 announces an ending that has not happened yet.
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
| S8  | 🔴 the revoked device's access token, next request        | **should** be 401 — **is** 200, and it can revoke everyone else (`skip`, #864)        | security                   |
| S9  | any success body                                          | `{ message }` only; no credential material                                            | pii                        |

**Not applicable:** `forbidden` — no capability. `validation` — no body. `list`, `locale`,
`feature-gate` — no collection, no translatable content, no flag. `ratelimit` — none.

## A token session ends the same way (M80 T80.11)

Revoking a session whose transport is `token` refuses its bearer access token on the very next
request, the bound a cookie session has had since #864, and its refresh token after it. Held by
AC7 in `test/endpoint/auth/token-transport.test.ts`.
