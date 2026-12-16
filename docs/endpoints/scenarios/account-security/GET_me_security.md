---
id: GET /me/security/
auth: user
feature: "—"
test: test/endpoint/account-security/own-password.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "M81 T81.14. `hasPassword` for the caller's own account. Answered on every instance: whether passwords are offered is `GET /auth/config`'s to say."
---

# GET /me/security/ — what the account is protected by

- **Auth:** user
- **Test:** `test/endpoint/account-security/own-password.test.ts`

One fact about the caller's own account: `hasPassword`. A settings screen needs it to choose between
"set a password" and "change your password", and nothing else said it: `GET /auth/me` describes the
person, and `GET /me/security/2fa` the second factor.

The milestone's specification says "`GET /me/security` reports `hasPassword`" as if the route
existed. It did not: this task adds it, as the root of the group, and it is an object so that what
else protects an account can be said here later without a new route.

## What it deliberately does not say

- **Whether the instance offers passwords.** `GET /auth/config` says that, to everybody. So this
  route is not 404 where they are off: an account may still hold a hash from when they were on, and
  the true answer is `true`.
- **Anything derived from the hash**: not its age, not its algorithm, not whether it has expired.
  The boolean is `passwordHash !== null` and the body is that boolean (S1 asserts no `argon2` in
  the answer).

It answers for an operator's account too: the fact is the same fact, and the two password routes
beside it are the ones that refuse an operator.

| #   | Given / When                                                                   | Then                                                           | Class  |
| --- | ------------------------------------------------------------------------------ | -------------------------------------------------------------- | ------ |
| S1  | an account with a password; one without                                        | 200 `hasPassword: true`; `false`; `no-store`; no hash material | happy  |
| S2  | a token-transport session; an operator                                         | 200 for each, the same shape                                   | happy  |
| S3  | no cookie; a garbage token; an account disabled since it signed in             | 401                                                            | unauth |
| S4  | the read after a write and after a removal (the write's S1, S1 of the removal) | `true`, then `false`                                           | happy  |
| S5  | `password` not in `auth_methods` (the write's S10)                             | 200 all the same                                               | happy  |

**Not applicable:** `validation` (no input), `forbidden` and `ownership` (there is no id: the
account is the session's), `notfound`, `feature-gate` (S5), `locale`, `pii` (S1), `list`,
`ratelimit` (not rate-limited: one primary-key read).
