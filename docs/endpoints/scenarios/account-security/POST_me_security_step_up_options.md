---
id: POST /me/security/step-up/options
auth: user
feature: "—"
test: test/endpoint/account-security/step-up-passkey.test.ts
dependsOn:
  - POST /me/security/webauthn/register/verify
settings: []
i18n: error messages only
notes: "The assertion challenge for a step-up with a passkey (#127). Its token is spent by the first verified assertion."
---

# POST /me/security/step-up/options — scenarios

- **Tier:** 2 · **Auth:** user · **Area:** account-security
- **Test:** `test/endpoint/account-security/step-up-passkey.test.ts`

A person whose second factor is a passkey asks here for the assertion options and a short-lived
`token`, signs the challenge, and sends both to `POST /me/security/step-up` as `webauthn`. The token
names the caller and carries an id that the first verified assertion spends, so an authenticator
that does not count cannot replay it. An account with no passkey has nothing to sign: 400.

| #   | Given / When                                          | Then                                                                                          | Class                  |
| --- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | an account with a passkey                             | 200 `{ options, token }`; the options carry the challenge and name only the caller's passkeys | happy · **round-trip** |
| S2  | the token, with a verified assertion, sent to step-up | 200 and the `step_up` cookie; the same pair again is 400                                      | round-trip             |
| S3  | an account with no passkey                            | 400 `security.webauthn_no_passkeys`                                                           | validation             |
| S4  | no session                                            | 401                                                                                           | unauth                 |
| S5  | another person's token presented at step-up           | 400, counted as a failed attempt                                                              | ownership              |

**Not applicable:** `forbidden` — no capability. `conflict` — two challenges are two windows.
`notfound` — no id.
