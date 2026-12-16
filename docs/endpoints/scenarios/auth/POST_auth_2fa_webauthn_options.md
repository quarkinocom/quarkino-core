---
id: POST /auth/2fa/webauthn/options
auth: public
feature: "—"
test: test/endpoint/auth/two-factor-webauthn-options.test.ts
dependsOn:
  - "POST /auth/otp/verify"
  - "POST /auth/password"
settings: []
i18n: n/a
notes: "the only 2FA route that answers 400 — an account with no passkey"
perf:
  notBenchable: "mints a per-request WebAuthn challenge behind a freshly minted 2FA challenge; rate-limited 10/10min"
---

# POST /auth/2fa/webauthn/options — scenarios

- **Auth:** public, but only reachable holding a first-step `purpose: "2fa"` challenge
- **Rate limit:** 10 / 10 minutes per IP
- **Test:** `test/endpoint/auth/two-factor-webauthn-options.test.ts`
- **Assertion-level coverage:** `test/integration/webauthn.test.ts` drives a fake authenticator
  through registration and verification, including clone detection. This file covers the half a
  browser reaches _before_ it has an authenticator's answer.

## What this endpoint is for, and the thing a status code does not describe

It is a **middle step that hands out two things at once** and is easy to read as handing out one. The
`options` go to the browser's `navigator.credentials.get()`; the `token` beside them is a second,
differently-scoped JWT (`purpose: "webauthn-auth"`) carrying the same challenge, which comes back to
`POST /auth/2fa` in `webauthn.authToken`. The server keeps no state between the two calls — the
challenge it will check the signature against is the one it signed into that token.

That makes **three token purposes live at once** on this flow — `2fa`, `webauthn-auth`, and an
ordinary session — and the whole safety of it is that each door accepts exactly one. S7 and S8 walk
the two wrong directions: a session presented as a first-step challenge, and the second-step token
recycled as a first-step challenge. Both are 401.

The other thing a status code hides: `allowCredentials` is the account's credential allow-list, so
this response is what stops a browser from offering a passkey belonging to somebody else. S1 asserts
the list, not just the 200.

**`cache-control: private, no-store` is set by hand in the controller** rather than inherited. A
per-account challenge sitting in a shared cache would be served to the next person through the same
proxy, so S3 asserts the header — one line that would be silently lost in any refactor of the
handler.

## An asymmetry worth recording

An account with **no** passkey gets a **400** (`security.webauthn_no_passkeys`), while every other
refusal on this route is a 401. The route's schema declares only `200`, `401` and `429`, so the 400
has no response schema of its own and rides the error handler's envelope. That is correct today, and
S9 pins the number — a status with no declared schema is exactly the kind of thing that turns into a
500 the day a serialiser is added for it.

Considered as a leak and dismissed: the discriminator is only reachable holding a valid challenge for
that account, which means having already passed a first factor as its owner. It tells you about
yourself.

## The lenses

- **customer** — nothing here is theirs to read; the body is machine input for the browser API.
- **ux** — 🔴 the real dead end: an account whose _only_ second factor is a passkey, on a device
  without it. That person gets a 400 here and a 401 from `POST /auth/2fa` (the "no usable factor"
  branch), and neither says "use a recovery code". Recorded, not filed — the messages are deliberately
  generic and changing that is a product decision, not a defect.
- **security** — the claim "an attacker could enumerate which accounts have passkeys" dies on the
  challenge requirement, as above.
- **operator / super-admin / ui** — nothing. No flag, no list, no admin surface.

| #    | Given / When                                                                  | Then                                                                                                 | Class               |
| ---- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------- |
| S1   | a valid challenge for an account with one passkey                             | 200 `{ options, token }`; `options.allowCredentials` is exactly that account's credential            | happy 200           |
| S2   | a _different_ input: an account with two passkeys                             | 200; both credential ids offered                                                                     | happy 200           |
| S3   | any success                                                                   | `cache-control: private, no-store`                                                                   | security            |
| S4   | body with no `challengeToken`                                                 | 400 `REQUEST_VALIDATION` naming `challengeToken`                                                     | validation          |
| S5   | a garbage challenge                                                           | 401                                                                                                  | negative            |
| S6   | an expired challenge                                                          | 401                                                                                                  | security            |
| S7   | 🔴 an ordinary access token presented as the challenge                        | 401                                                                                                  | security            |
| S8   | 🔴 the `webauthn-auth` token from a previous call, presented as the challenge | 401                                                                                                  | security            |
| S9   | a valid challenge for an account with no passkey                              | 400 in the standard envelope — never a 500                                                           | notfound-equivalent |
| S10  | any success body                                                              | no credential material at any depth                                                                  | pii                 |
| S10b | 🔴 the minted `token`, verified with the server's own key                     | carries this `userId`, `purpose: "webauthn-auth"`, and **the same challenge** as `options.challenge` | **round-trip**      |
| S11  | 🔴 the challenge token presented as the `access_token` cookie                 | 401 `UNAUTHORIZED`                                                                                   | security            |

## The round-trip, and the version of it that proved nothing

The endpoint writes no row. Its whole output is a signed token that comes back to `POST /auth/2fa`,
so the token **is** the persistence and the read-back is verifying it with the server's own key —
the same relationship a row has to Prisma.

The obvious version of this scenario was written first and was wrong. It handed the minted token to
`POST /auth/2fa` with a nonsense assertion and asserted a `LoginAttempt` with `method: "webauthn"`,
reasoning that only the branch which accepted the token could write that row. It passed. It also
passed with the token replaced by the string `"garbage-not-a-token"` — because the branch is chosen
by `params.webauthn` being _present_, and an unreadable token and a bad signature are caught by the
same `catch` and recorded identically. There is no observable difference between the two at the
endpoint, so the assertion had to move to where one exists. S10b is the rewrite, and breaking the
minted challenge turns it red.

**Not applicable:** `unauth`/`forbidden` — the challenge is the credential and no capability is
involved. `conflict`, `ownership`, `list`, `locale`, `feature-gate` — no write, no collection, no
translatable content, no flag. `ratelimit` — 10/10min, covered by the same argument as
`POST /auth/2fa`.
