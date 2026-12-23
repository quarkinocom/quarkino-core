# Passkeys

An account holder adds a passkey (a fingerprint, a face, a security key) that answers the second step,
sees the ones they have, and removes one. A passkey here is a second step only: nobody signs in with it
alone.

## Who, and what must be true first

- An account holder with a session, customer or administrator, not inside a support visit.
- Adding a passkey to an account that already has a second step (an authenticator or another passkey),
  and removing any passkey, needs a recent [step-up](password-and-step-up.md), the cookie or
  `X-Step-Up-Token`. A first second step needs only the session.
- Adding needs the feature `two_factor` (both calls are 404 without it). Listing and removing do not.
- The instance's relying party (`security_webauthn_rp_id`, `security_webauthn_origin`, default
  `localhost`) must be the domain the page is on. One instance has one origin.
- A browser with passkeys, over HTTPS or on `localhost`.

## The map

```mermaid
sequenceDiagram
  participant P as Person
  participant S as Screen
  participant A as API
  P->>S: Add a passkey
  S->>A: POST /me/security/webauthn/register/options
  A-->>S: options, token (5 minutes)
  S->>P: The browser's own dialog
  P-->>S: Touch
  S->>A: POST /me/security/webauthn/register/verify
  A-->>S: the passkey, and recovery codes when it is the only second step
```

## Journeys

### J1. Somebody adds a first passkey and has no authenticator

**Where they are.** My account, security, passkeys: an empty list from `GET /me/security/webauthn`.

1. "Add": `POST /me/security/webauthn/register/options`. 200 `{ options, token }`. Keys they already
   have are in `excludeCredentials`, so the browser itself refuses the same key twice.
2. The browser asks for the touch. The screen asks for a name ("Work laptop", up to 100 characters).
3. `POST /me/security/webauthn/register/verify` with `{ token, response, label }`. 200 `{ id, label,
transports, createdAt, lastUsedAt: null, recoveryCodes }`.
4. The screen shows `recoveryCodes` once, as in
   [the authenticator's journey](authenticator-and-recovery.md#j1-somebody-turns-the-second-step-on).

**Result.** Every next sign-in asks for the key or a recovery code.

**If, and else.**

| What is different                                               | Answer                                                        | What the person sees                                | Next                                                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| They have an authenticator, or another passkey and unused codes | 200 without `recoveryCodes`                                   | The earlier codes still hold                        | Nothing                                                                                           |
| Only unused codes of keys removed earlier                       | 200 with a fresh `recoveryCodes`; the old set dies            | The new codes, once                                 | Keep them                                                                                         |
| They already have a second step, no step-up                     | 403 `STEP_UP_REQUIRED` on `register/options`                  | The step-up prompt                                  | Prove, repeat                                                                                     |
| No name typed                                                   | 200, `label: null`                                            | "Passkey" and the date                              | It cannot be named later: no such call                                                            |
| They cancel, or the key is already there                        | no call                                                       | Back to the list, or "already added"                | Again with another key                                                                            |
| Five minutes passed                                             | 400 `security.webauthn_challenge_expired`                     | "Start again"                                       | Press add                                                                                         |
| Token of another session, or of a sign-in                       | 400 `security.webauthn_challenge_invalid`                     | The same                                            | Press add                                                                                         |
| The answer does not verify                                      | 400 `security.webauthn_verify_failed`                         | "Could not be added"                                | Another key                                                                                       |
| The page is on another domain than the configured one           | the browser refuses, or 400 `security.webauthn_verify_failed` | **Dead end**                                        | Owner sets the relying party                                                                      |
| Same answer sent twice                                          | 200, then 400 `security.webauthn_challenge_used`              | An error over a key that was added                  | Read the list again                                                                               |
| Lost network after the save                                     | the key is in, the codes were not seen                        | Adds it again: the browser says it is already there | Step up with the key, remove it (J2) and add it again: with no other passkey a fresh set is shown |
| Feature off                                                     | 404                                                           | No "add" button; the list is still there            | Owner                                                                                             |
| Support visit                                                   | 403 `auth.a_support_session_may_not_do_this`                  | "Not during a visit"                                | Leave                                                                                             |

**What else changes.** A credential row with the key's counter; recovery-code hashes when a set is
issued; audit `account.passkey.add`; notice `auth.passkey_added` to the owner (mandatory).

**Order and time.** Two keys added at once by an account without codes can each issue a set, and the
second set replaces the first.

**Can it be taken back.** J2.

### J2. Somebody removes a passkey, for example of a lost laptop

**Where they are.** The list: name, transports, created, last used.

1. "Remove", with a confirmation that says what remains to sign in with.
2. `DELETE /me/security/webauthn/{id}`. 200.

**Result.** That key no longer answers a second step. If it was the last one and there is no
authenticator, the second step is off; unused recovery codes stay in the store and open nothing.

**If, and else.**

| What is different                    | Answer                                                              | What the person sees     | Next                                               |
| ------------------------------------ | ------------------------------------------------------------------- | ------------------------ | -------------------------------------------------- |
| No step-up                           | 403 `STEP_UP_REQUIRED`                                              | The step-up prompt       | Prove with a key, a code or a recovery code        |
| Already removed, or another person's | 404 `security.webauthn_credential_not_found`                        | The row goes away        | Read again                                         |
| It was the last second step          | 200                                                                 | Must be warned before    | Add another                                        |
| Session ran out                      | 401 `auth.access_expired` or `auth.missing_or_invalid_access_token` | One refresh, then repeat | Nothing is lost                                    |
| Support visit                        | 403 `auth.a_support_session_may_not_do_this`                        | "Not during a visit"     | Leave                                              |
| The stolen laptop is also signed in  | 200                                                                 | Still in there           | [End its session](sessions.md), forget the browser |

**What else changes.** Audit `account.passkey.remove`; notice `auth.passkey_removed` to the owner
(mandatory). Sessions and remembered browsers stay.

**Order and time.** A second step already begun with that key fails at its end.

**Can it be taken back.** The same key can be added again, as a new one.

## Seen as a product

1. **Fixed (F-009):** `deleteWebAuthnCredential` calls `assertFactorChangeProven`, writes an audit row and tells the owner through `announcePasskeyChange` (`src/services/security/webauthn.service.ts`).
2. **Fixed (F-009):** `beginWebAuthnRegistration` calls `assertFactorChangeProven`, and `finishWebAuthnRegistration` writes an audit row and tells the owner through `announcePasskeyChange` (`src/services/security/webauthn.service.ts`).
3. **Fixed (F-272):** `finishWebAuthnRegistration` catches a throw of `verifyRegistrationResponse` (a
   wrong origin or challenge, a malformed attestation) and answers 400 `security.webauthn_verify_failed`
   (`src/services/security/webauthn.service.ts`).
4. **Fixed (F-273):** the registration token is spent after the attestation verifies and before the key
   is written; a repeat is 400 `security.webauthn_challenge_used`, and the unique index answers the same
   where the claim could not be made (`src/services/security/webauthn.service.ts`).
5. **Fixed (F-274):** `issueRecoveryCodesIfUnrecoverable` keeps unused codes only while another passkey
   stands behind them; for a first passkey beside stale codes it issues a fresh set
   (`src/services/security/webauthn.service.ts`).
6. A passkey cannot be renamed. Since #127 it can prove a [step-up](password-and-step-up.md) (J5 there).
   (checked in code)
7. Open question: the storefront and the panel on two origins cannot share passkeys. Is one origin
   enough for instances whose panel has its own host?

8. **Fixed (F-576):** docs/endpoints/scenarios/account-security/POST_me_security_webauthn_register_verify.md:12
   and docs/endpoints/scenarios/account-security/DELETE_me_security_webauthn_id.md:44 now say that the first
   passkey of an account without an authenticator is given recovery codes (#856, repaired).

## Operations told here

| Operation                                     | Journey | Scenario document                                                                                    |
| --------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------- |
| `GET /me/security/webauthn`                   | J1, J2  | [scenario](../../endpoints/scenarios/account-security/GET_me_security_webauthn.md)                   |
| `POST /me/security/webauthn/register/options` | J1      | [scenario](../../endpoints/scenarios/account-security/POST_me_security_webauthn_register_options.md) |
| `POST /me/security/webauthn/register/verify`  | J1      | [scenario](../../endpoints/scenarios/account-security/POST_me_security_webauthn_register_verify.md)  |
| `DELETE /me/security/webauthn/{id}`           | J2      | [scenario](../../endpoints/scenarios/account-security/DELETE_me_security_webauthn_id.md)             |
