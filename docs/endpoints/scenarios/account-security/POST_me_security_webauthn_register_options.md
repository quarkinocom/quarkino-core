---
id: POST /me/security/webauthn/register/options
auth: user
feature: "—"
test: test/endpoint/account-security/webauthn-registration.test.ts
dependsOn: []
settings:
  - webauthn_rp_id
  - webauthn_rp_name
  - webauthn_origin
i18n: n/a
notes: "excludeCredentials is what stops one authenticator being enrolled twice"
---

# POST /me/security/webauthn/register/options — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/webauthn-registration.test.ts`
- `@simplewebauthn/server` is mocked, the same seam `test/integration/webauthn.test.ts` uses: the
  crypto is the library's job, and what is under test is our wiring.

## What this endpoint is for, and the thing a status code does not describe

It hands the browser something to sign and hands the _caller_ a token to bring back. The server keeps
no state between the two calls, so the **token is the persistence** — it carries the challenge that
`register/verify` will check against. S1 is the round-trip, verified with the server's own key: the
token's `userId` is this session's, its `purpose` is `webauthn-reg`, and its `challenge` is the very
value put in the options. Any of those three drifting turns enrolment into a hole rather than an error.

**`excludeCredentials` is the quiet one.** It lists the account's existing credential ids so the
browser refuses to enrol an authenticator already registered. Without it a person taps the same key
twice and ends up with two rows they cannot tell apart — and then cannot safely delete either. S2
asserts what is passed to the library rather than the response, because that is where the list
actually goes.

`no-store` is set by hand (S3): the body carries a live challenge.

## The lenses

- **customer** — nothing readable; this is machine input for `navigator.credentials.create()`.
- **security** — 🔴 S6 is the one worth having: a 2FA challenge token must not open enrolment. A
  purpose-scoped token reaching here would let a half-finished **login** register a new passkey on the
  account, which is the strongest possible foothold and needs no password at all.
- **ux** — the `userName` in the options is the account's email, which is what the authenticator shows
  in its own list later. Asserted in S2 for that reason rather than as a formality.
- **operator / super-admin / ui** — nothing.

| #   | Given / When                                                 | Then                                                                                                                                             | Class                      |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| S1  | a signed-in account                                          | 200 `{ options, token }`; **round-trip** — the token verifies to this `userId`, `purpose: "webauthn-reg"`, and the same challenge as the options | happy 200 · **round-trip** |
| S2  | a _different_ input: an account that already holds a passkey | the existing credential id is passed as `excludeCredentials`, and `userName` is the account's email                                              | happy 200                  |
| S3  | any success                                                  | `cache-control` contains `no-store`                                                                                                              | security                   |
| S4  | no credentials                                               | 401 `UNAUTHORIZED`                                                                                                                               | unauth                     |
| S5  | a garbage token                                              | 401 `UNAUTHORIZED`                                                                                                                               | unauth                     |
| S6  | 🔴 a 2FA challenge token as the session cookie               | 401 — a half-finished login cannot enrol a credential                                                                                            | security                   |
| S7  | any success body                                             | no credential material at any depth                                                                                                              | pii                        |
| S8  | 🔴 an account that already has a second factor, no step-up   | 403 `STEP_UP_REQUIRED` (F-009); the first passkey of an account with none needs none                                                             | forbidden                  |

**Not applicable:** `forbidden` — no capability; everyone may enrol their own key. `notfound`,
`validation` — no id and no body. `conflict` — enrolling twice is prevented in the browser via
`excludeCredentials` (S2) rather than by a 409 here. `list`, `locale`, `feature-gate` — no collection,
no translatable content, no flag. `ratelimit` — none.
