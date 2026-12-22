---
id: POST /me/security/webauthn/register/verify
auth: user
feature: "—"
test: test/endpoint/account-security/webauthn-registration.test.ts
dependsOn:
  - "POST /me/security/webauthn/register/options"
settings:
  - webauthn_rp_id
  - webauthn_origin
i18n: n/a
notes: "🔴 enrolling here with no TOTP creates an account with no recovery path (#856)"
perf:
  notBenchable: "each call consumes a challenge that only the previous call can mint"
---

# POST /me/security/webauthn/register/verify — scenarios

- **Auth:** user · **Depends on:** `POST /me/security/webauthn/register/options`
- **Test:** `test/endpoint/account-security/webauthn-registration.test.ts`

## What this endpoint is for, and the thing a status code does not describe

It turns a signed attestation into a stored credential. Three things have to line up and only one of
them is the signature:

1. **The token's purpose** must be `webauthn-reg`. A login-side `webauthn-auth` token carries a
   `userId` and a `challenge` too, and is a valid signature — S5 asserts it is refused anyway.
2. **The token's subject must be this session** (`payload.userId !== userId` → 400). That is AC4's
   second half, and S3 is it: Alice's enrolment token on Bob's session, both signatures valid,
   refused, and nothing enrolled for either.
3. **The attestation must verify**, which is the library's job and is mocked here.

`counter` is stored from the authenticator's own value and clone detection is built on it advancing
later. S1 asserts it, because a column that defaulted to something else would break clone detection
silently and months afterwards.

## 🔴 This is where #856 begins

Enrolling a passkey on an account with no TOTP makes that key the **only** way in. No recovery codes
are issued here — `replaceRecoveryCodes` is called only from the TOTP paths — the recovery branch at
login is guarded on `twoFactorSecret` and so cannot be reached, and
`/2fa/recovery-codes/regenerate` refuses the account for the same reason. One lost device ends it.

The whole flow succeeds and says nothing about that, which is why the issue calls it _silent_. This
endpoint is the most natural place for the fix — issuing a recovery set here the way `/2fa/enable`
does — so it is written up here rather than only on the issue.

Note what AC4 asked about is **not** the problem: removing the _last_ passkey is safe, because
`userRequiresSecondFactor` then goes false and the one-time code alone signs the person in. That is
asserted in `DELETE /me/security/webauthn/{id}` S6.

## A library throw, a spent token, and stale codes

- The library throws for a wrong origin or challenge; that is `400 security.webauthn_verify_failed`,
  the same as a verification that said no (F-272).
- The registration token is single-use: it is spent after the attestation verified and before the
  credential is written, so a replay is `400 security.webauthn_challenge_used`, with the same or
  another credential. The unique index on the credential id is the net where Redis is down (F-273).
- Recovery codes are issued when the passkey just written is the person's only second step and no
  authenticator is on, even where unused codes of an earlier set exist (they are stale and replaced).
  With another passkey beside codes in use, no second set is issued (F-274).

## The lenses

- **customer** — 🔴 the person enrolling the _stronger_ factor is the one who ends up unrecoverable.
- **ux** — an unlabelled key stores `null` rather than `""` (S2), so a client can render a default
  instead of an empty row.
- **security** — S3 and S5, above. Both are refusals of a valid signature for the right reason.
- **operator / super-admin / ui** — nothing.

| #   | Given / When                                               | Then                                                                                                                                     | Class                      |
| --- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | a valid token + attestation                                | 200; **round-trip** — the credential is stored against this account with its label, `counter` from the authenticator, and its transports | happy 200 · **round-trip** |
| S2  | a _different_ input: no label                              | 200; `label` stored as `null`, not `""`                                                                                                  | happy 200 · **round-trip** |
| S3  | 🔴 a token issued to another session                       | 400; nothing enrolled for either account                                                                                                 | security · ownership       |
| S4  | an expired token                                           | 400, and **not** `REQUEST_VALIDATION` — refused for expiry rather than shape                                                             | security                   |
| S5  | 🔴 a `webauthn-auth` token instead of a `webauthn-reg` one | 400; nothing stored                                                                                                                      | security                   |
| S6  | an attestation that fails to verify                        | 400; nothing stored                                                                                                                      | negative                   |
| S7  | body with no `token`                                       | 400 `REQUEST_VALIDATION` naming `token`                                                                                                  | validation                 |
| S8  | no credentials, malformed body                             | 401 with no `details.fields`                                                                                                             | unauth                     |
| S9  | any success body                                           | no credential material; the stored public key is not echoed                                                                              | pii                        |

**Not applicable:** `forbidden` — no capability. `notfound` — no id or slug. `list`, `locale`,
`feature-gate` — no collection, no translatable content, no flag. `conflict` — a duplicate
authenticator is prevented in the browser by `excludeCredentials`. `ratelimit` — none; a challenge
only the previous call can mint is the bound.
