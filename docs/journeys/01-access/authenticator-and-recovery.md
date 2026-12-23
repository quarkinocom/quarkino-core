# The authenticator app and recovery codes

An account holder turns on a second step with an authenticator app, keeps the recovery codes that come
with it, makes new ones, and turns it off. Administrators do it on the same routes: there is no
separate panel operation.

## Who, and what must be true first

- An account holder with a session, customer or administrator. Not inside a support visit (403
  `auth.a_support_session_may_not_do_this` for each write below).
- Turning on needs the feature `two_factor`. When it is off, `setup` and `enable` are 404, as if the
  routes did not exist; whatever is already on keeps working and can be turned off
  [src/services/features/platform.features.ts].
- Making new codes or turning it off needs a proof: a current app code or an unused recovery code,
  **and** the password when the account has one. Wrong answers count toward the sign-in lock (five in
  the window, by account and address), and while it holds even a right answer is refused.
- Setting up or enabling an app on an account that already has a second step (an app or a passkey)
  needs a recent [step-up](password-and-step-up.md), the cookie or `X-Step-Up-Token`; the first second
  step needs only the session.
- A role may have the policy `off`, `optional` or `required` (`two_factor_policy`). The policy is shown
  (`admin.twoFactor.policy`) and, when `required`, asks every administrator write for a recent
  [step-up](password-and-step-up.md). It does not force enrolment by itself.

## The map

```mermaid
stateDiagram-v2
  [*] --> Off
  Off --> Pending: POST setup (secret, QR text)
  Pending --> Pending: POST setup again, or a wrong code
  Pending --> On: POST enable (recovery codes, once)
  On --> On: POST regenerate (old codes die)
  On --> Pending2: POST setup while on
  Pending2 --> On: POST enable (new secret, new codes)
  On --> Off: POST disable
```

## Journeys

### J1. Somebody turns the second step on

**Where they are.** My account, security. An administrator may be sent here by the panel, because
`admin.twoFactor` is `{ enabled: false, policy: "required" }`. There `enabled` is true for any second
step, a passkey alone included; on this page `enabled` is the app only.

1. `GET /me/security/2fa` answers `enabled` (the app only), `enabledAt`, `recoveryCodesRemaining`,
   `hasSecondFactor` (app or passkey: the question a sign-in asks) and `passkeys.count`. Everything is
   `private, no-store`. The page says "protected" from `hasSecondFactor`, never from `enabled`.
2. "Set up": `POST /me/security/2fa/setup`, no body. 200 `{ secret, otpauthUri }`. The screen draws the
   QR from `otpauthUri` itself and shows `secret` for typing, left to right in any language.
3. They scan, and type the app's code. `POST /me/security/2fa/enable` with `{ code }`.
4. 200 `{ recoveryCodes: [...] }`, the only time they are shown. The screen offers copy, download and
   print, and leaves only after "I have kept them".

**Result.** The next sign-in asks for a code, on every door.

**If, and else.**

| What is different                        | Answer                                                              | What the person sees                                       | Next                                                  |
| ---------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------- |
| The feature is off                       | 404 on `setup` and `enable`                                         | The section is not drawn (read `features` from `/config/`) | Owner turns it on                                     |
| Wrong code                               | 400 `security.2fa_code_invalid`                                     | "Not right, try the next one"                              | Type again: the secret waits                          |
| The phone's clock is wrong               | the same 400, for ever                                              | The same                                                   | Set the clock; the text should say so                 |
| `enable` without `setup`                 | 400 `security.2fa_setup_first`                                      | "Start again"                                              | Press set up                                          |
| "Set up" in two tabs                     | 200 twice; the **second** secret counts                             | A code from the first QR is "not right"                    | Delete the first entry in the app, scan the second    |
| Page closed between setup and enable     | nothing on                                                          | Still "off"                                                | Set up again; an orphan stays in the app              |
| Page closed or network lost after enable | it is on, the codes are gone                                        | Comes back to "on", `recoveryCodesRemaining` 10, none kept | Make new codes at once (J3), with the app             |
| Second click on enable                   | 400 `security.2fa_setup_first`: nothing is pending                  | An error over a page that shows the codes                  | Screen disables the button and keeps the first answer |
| A passkey is already on, no step-up      | 403 `STEP_UP_REQUIRED` on `setup` and `enable`                      | The step-up prompt                                         | Prove with the passkey or a recovery code, repeat     |
| Empty code                               | 400 `REQUEST_VALIDATION`                                            | Box marked                                                 | Type                                                  |
| Session ran out                          | 401 `auth.access_expired` or `auth.missing_or_invalid_access_token` | One refresh, then the same                                 | Nothing is lost                                       |
| Support visit                            | 403 `auth.a_support_session_may_not_do_this`                        | "Not during a visit"                                       | Leave it                                              |

**What else changes.** Pending secret (encrypted) on each setup; on enable the active secret, the time
step of the code (so that it cannot be used again), ten recovery codes as hashes, audit
`account.2fa.enable`, notice `auth.2fa_enabled`.

**Order and time.** A pending secret has no end of its own. Other sessions are kept: a device that was
already in stays in without a second step.

**Can it be taken back.** J4.

### J2. Somebody moves to a new phone

**Where they are.** Security page, the app is on, both phones in hand.

1. A [step-up](password-and-step-up.md) with a code from the old phone (or a recovery code, or a
   passkey), then `POST /me/security/2fa/setup` gives a new secret; the old one goes on working until
   the end.
2. They scan it with the new phone and send its code to `POST /me/security/2fa/enable`.
3. 200 with a **new** set of recovery codes.

**Result.** The old phone's codes stop, and so do the earlier recovery codes.

**If, and else.** As J1, and:

| What is different                                  | Answer                                         | What the person sees          | Next                                     |
| -------------------------------------------------- | ---------------------------------------------- | ----------------------------- | ---------------------------------------- |
| No step-up                                         | 403 `STEP_UP_REQUIRED` on `setup` and `enable` | The step-up prompt            | Prove, repeat                            |
| The old phone and the recovery codes are both away | 403 `STEP_UP_REQUIRED`: nothing to prove with  | Cannot move                   | An operator removes it (J5), then J1     |
| They stop after the first call                     | nothing changed                                | The old phone goes on working | Delete the orphan in the new phone's app |
| The feature is off                                 | 404: an existing factor cannot be moved either | The section without "set up"  | Owner                                    |

A person who printed the first set must be told that it is void; the notice says only "turned on".

**What else changes.** As J1: the same audit line and notice as a first enrolment.

**Order and time.** The old secret works until the new code is accepted, then stops at once.

**Can it be taken back.** Only by enrolling the old phone again.

### J3. Somebody makes new recovery codes

**Where they are.** Security page; few codes are left, or the paper is lost.

1. `POST /me/security/2fa/recovery-codes/regenerate` with `{ code, password? }`. `code` is from the app
   or a recovery code.
2. 200 `{ recoveryCodes }`, shown once. All earlier ones are void.

**Result.** Ten fresh codes.

**If, and else.**

| What is different                                   | Answer                                             | What the person sees                | Next                                                                                                                             |
| --------------------------------------------------- | -------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| No second step at all                               | 400 `security.2fa_not_enabled`                     | "Turn it on first"                  | J1                                                                                                                               |
| The account has a password and it is wrong or empty | 400 `security.password_incorrect`                  | Password box marked                 | Type it; a forgotten one is another journey                                                                                      |
| Wrong code                                          | 400 `security.code_invalid`                        | Code box marked                     | Again                                                                                                                            |
| Five wrong answers in the window                    | 400 `security.code_invalid`, even for a right code | Code box marked                     | Wait the window: refused tries are not counted                                                                                   |
| Passkeys only, all codes used or lost               | 400 `security.code_invalid`                        | No box can be filled                | Step up with the key, remove it and add it again for a fresh set ([passkeys.md](passkeys.md)); without the key, an operator (J5) |
| A recovery code used as proof                       | 200                                                | It is spent with the rest           | Nothing                                                                                                                          |
| Second click                                        | 400 for an app code (already used)                 | Codes of the first answer must stay | Screen disables the button                                                                                                       |
| Lost network after success                          | old codes void, new ones not seen                  | Thinks nothing happened             | Press again with the next app code                                                                                               |

**What else changes.** Audit `account.2fa.recovery_regenerate`. No notice is sent. A wrong password or
code is a failed attempt in the sign-in ledger.

**Order and time.** The password is asked before the code, so a wrong password does not spend one.

**Can it be taken back.** No: the earlier codes are gone.

### J4. Somebody turns the second step off

**Where they are.** Security page, "turn off".

1. The screen warns, and asks for password (if any) and code.
2. `POST /me/security/2fa/disable` with `{ code, password? }`. 200.
3. `GET /me/security/2fa` again: if `hasSecondFactor` is still true there are passkeys, and the page
   must not say "off".

**Result.** The authenticator is gone, and every recovery code with it, unless a passkey remains: then
the codes are kept.

**If, and else.** As J3, and:

| What is different                 | Answer                                       | What the person sees                                        | Next                                 |
| --------------------------------- | -------------------------------------------- | ----------------------------------------------------------- | ------------------------------------ |
| A role whose policy is `required` | 200: a deliberate decision, see the scenario | Off; the panel sends them back to enrol                     | J1                                   |
| Passkeys remain                   | 200; the recovery codes are kept             | "Off" in the notice, yet the next sign-in asks for the key  | The codes still stand in for the key |
| An account with passkeys only     | 200, with a recovery code as proof           | That code is spent, the rest are kept; nothing else changes | Nothing                              |
| Already off                       | 400 `security.2fa_not_enabled`               | "Already off"                                               | Read the status again                |

**What else changes.** Audit `account.2fa.disable`, notice `auth.2fa_disabled`. Remembered browsers,
sessions and step-ups stay.

**Order and time.** Immediate for the next sign-in.

**Can it be taken back.** Turn it on again with a new secret.

### J5. An operator removes a lost second step

**Where they are.** The person lost the phone and the paper, and has no passkey, so none of J1 to J4
can be done: each asks for a proof they cannot give. They contact support, who check who they are by
their own means.

1. The operator opens the person in the panel, and asks to remove the second step. The panel asks for
   a fresh [step-up](password-and-step-up.md) first.
2. `DELETE /admin/users/{id}/second-factor`. 200 `{ user, removed: { authenticator, passkeys, codes }, changed }`.
3. The person signs in with their password alone, and may turn the second step on again (J1).

**Result.** The authenticator, every passkey and every recovery code are gone, in one step.

**If, and else.**

| What is different                               | Answer                                               | What the operator sees       | Next                             |
| ----------------------------------------------- | ---------------------------------------------------- | ---------------------------- | -------------------------------- |
| The operator lacks `second_factor_reset:manage` | 403                                                  | No such button               | Ask an administrator             |
| The step-up is stale                            | 403 `STEP_UP_REQUIRED`                               | The step-up prompt           | Prove themselves, repeat         |
| An operator acting for one organisation         | 403 `security.second_factor_is_the_instances`        | No such button               | An operator of the instance      |
| Their own account                               | 403 `security.second_factor_not_your_own`            | "Use your security settings" | J4                               |
| The account holds a role they do not outrank    | 403 `role.cannot_act_on_role_at_or_above_your_level` | "Not for your rank"          | A more senior operator           |
| The account has none                            | 200 `changed: false`                                 | "Nothing to remove"          | Nothing; no notice, no audit row |
| An id nobody has                                | 404 `user.not_found`                                 | "No such person"             | Search again                     |

**What else changes.** Audit `user.second_factor_remove` with what was there, by count; notice
`account.second_factor_removed_by_support` to the person (mandatory), and a line in their security
activity. Sessions and remembered browsers stay.

**Order and time.** One transaction; immediate for the next sign-in.

**Can it be taken back.** The person turns it on again (J1); what was removed is not restored.

## Seen as a product

0. **Fixed (F-277):** an operator can remove a lost second step (J5).
1. **Fixed (F-006):** `beginTwoFactorSetup` and `enableTwoFactor` call `assertFactorChangeProven` before replacing the secret and the recovery codes (`src/services/security/two-factor.service.ts`).
2. **Fixed (F-007):** `assertSecondFactor` counts and limits wrong codes and passwords through `proofFor(...).assertNotLockedOut` and `.failed` (`src/services/security/two-factor.service.ts`, `proof-lockout.ts`).
3. **Fixed (F-008):** `disableTwoFactor` keeps the recovery codes (`clearTwoFactor` with `keepRecoveryCodes`) while the account still has a passkey (`src/services/security/two-factor.service.ts`).
4. **Fixed (F-574):** `getTwoFactorStatus` counts the unused recovery codes whatever the factor, so a
   passkey-only account sees its true `recoveryCodesRemaining` (`src/services/security/two-factor.service.ts`).
5. New recovery codes send no notice, though they void the paper somebody kept and are what a thief
   would make first. (checked in code)
6. Policy `required` changes nothing for an account that never enrolls, except that its writes ask for a
   step-up by password. (checked in code; open question: should the panel be closed until enrolment?)

7. **Partly fixed (F-575):** both scenario documents now tell the repair of #856 and #857: a passkey-only
   account regenerates with a recovery code, and the status has five keys. Left:
   docs/endpoints/scenarios/account-security/GET_me_security_2fa.md:46 and :72 still say "three fields" and
   "three scalars".

## Operations told here

| Operation                                         | Journey | Scenario document                                                                                        |
| ------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `GET /me/security/2fa`                            | J1, J4  | [scenario](../../endpoints/scenarios/account-security/GET_me_security_2fa.md)                            |
| `POST /me/security/2fa/setup`                     | J1, J2  | [scenario](../../endpoints/scenarios/account-security/POST_me_security_2fa_setup.md)                     |
| `POST /me/security/2fa/enable`                    | J1, J2  | [scenario](../../endpoints/scenarios/account-security/POST_me_security_2fa_enable.md)                    |
| `POST /me/security/2fa/recovery-codes/regenerate` | J3      | [scenario](../../endpoints/scenarios/account-security/POST_me_security_2fa_recovery-codes_regenerate.md) |
| `POST /me/security/2fa/disable`                   | J4      | [scenario](../../endpoints/scenarios/account-security/POST_me_security_2fa_disable.md)                   |
| `DELETE /admin/users/{id}/second-factor`          | J5      | [scenario](../../endpoints/scenarios/admin-users/DELETE_admin_users_id_second_factor.md)                 |
