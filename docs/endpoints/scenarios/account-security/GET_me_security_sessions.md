---
id: GET /me/security/sessions
auth: user
feature: "—"
test: test/endpoint/account-security/sessions.test.ts
dependsOn:
  - "POST /auth/otp/verify"
settings: []
i18n: n/a
notes: "a session is a rotation chain of RefreshToken rows — there is no `prisma.session` model"
---

# GET /me/security/sessions — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/sessions.test.ts`

## What this endpoint is for, and the thing a status code does not describe

🔴 **A session is not a row in a `Session` table — there is no such model.** It is a rotation chain
of `RefreshToken` rows, and the `id` in this directory is the head row's id. Every fixture in the
test file therefore mints a real pair through `issueTokenPair`; `asUser` alone signs a JWT with no
row behind it and lists as nothing at all. That single fact is the difference between a suite that
exercises this endpoint and one that quietly asserts an empty array.

**`current` is flagged only when it can be known.** It is the session the access token names
(`sid`, #864), which is what a browser sends here; the refresh cookie's path is `/auth` and it never
arrives, so read from it no row was ever current (#1298, S3). A token that names no session flags
none rather than one being guessed (S3a). Guessing would put "this device" against a session the person is not sitting on,
which is worse than saying nothing on the one screen where they are deciding what to kill.

**Support visits are listed first and counted in the total.** They have no `RefreshToken` row at
all — an impersonation token _is_ the session — so they are reconstructed from the audit trail and
prepended on the first page only, since repeating them on every page would make three phones look
like six. The owner decided a support visit appears in the customer's own directory rather than being
hidden, which is why `kind` and `supportOperator` are always present rather than omitted when absent.

## The lenses

- **customer** — IP, user agent and `current` are what make one row distinguishable from another.
- **ux** — a person on this screen is deciding what to revoke, so a mislabelled `current` is the
  costly error: they sign themselves out and leave the intruder.
- **security** — 🔴 S8: the raw refresh token and its stored hash are both absent. `current` is
  computed by hashing the caller's cookie and comparing, so the flag is available without the value.
- **operator** — reads the same listing through the admin surface, which calls this exact function
  with no current-session token rather than re-querying. A second definition of "live session" would
  disagree the first time one of them changed.
- **super-admin / ui** — nothing.

| #   | Given / When                                     | Then                                                                               | Class          |
| --- | ------------------------------------------------ | ---------------------------------------------------------------------------------- | -------------- |
| S1  | one session, listed from itself                  | 200 with `current: true`, `kind: "device"`, its IP and user agent                  | happy 200      |
| S2  | a _different_ input: three sessions              | 200, `total: 3`, and **exactly one** flagged current                               | happy 200      |
| S3  | 🔴 the access token alone, as a browser sends it | exactly the session it names is `current: true` (#1298)                            | security       |
| S3a | 🔴 a token that names no session                 | every row `current: false`: nothing is guessed                                     | security       |
| S4  | page 2, and a page past the end                  | correct `page`/`pageSize`/`total`; past the end is an **empty** page, not an error | list           |
| S5  | after revoking another session                   | it is gone from the directory and the total drops                                  | **round-trip** |
| S6  | no credentials                                   | 401 `UNAUTHORIZED`                                                                 | unauth         |
| S7  | 🔴 two accounts with sessions each               | each sees only its own                                                             | ownership      |
| S8  | 🔴 any success body                              | no raw refresh token and no `tokenHash` anywhere                                   | pii            |

**Not applicable:** `forbidden` — no capability. `notfound`, `validation` — no id, and no body beyond
the list query. `conflict`, `locale`, `feature-gate` — no write, no translatable content, no flag.
`ratelimit` — none.

## Transport and device (M80 T80.11)

Each device session says how its tokens travel, `transport: "cookie" | "token"`, and what the
client called its device, `deviceId` (the `X-Device-Id` it sent at sign-in, or null). Both are null
on a support visit, which is neither. The device id is the client's own word: it is shown so a
person can tell their phone from their tablet, and trusted for nothing. Held by AC7 in
`test/endpoint/auth/token-transport.test.ts`.
