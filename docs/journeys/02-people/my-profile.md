# My profile

A signed-in person keeps what the instance knows about them right: names, language, consent, answers,
and the two identifiers that sign them in. Names change at once. An email or a phone changes only
when the new one has been proved, and until then the old one stays the way in.

## Who, and what must be true first

- Any signed-in person, over their own account. Not inside a support visit: reading yes, changing the
  profile or the email no ([support-visits.md](support-visits.md)).
- The email change, and moving or removing the phone, need a fresh step-up, given as a cookie or the
  `X-Step-Up-Token` header (`01-access`).
- The phone change needs an active SMS gateway that reaches the number's country; the switch that stops
  SMS stops it too.
- `auth_required_identifiers` says what cannot be removed. Outside identities of the same account are
  kept in `01-access`.

## The map

```mermaid
flowchart TD
  G["GET /me/profile"] --> E["PATCH /me/profile"]
  E -->|"names, language, consent, answers"| OK["Written at once"]
  E -->|"a new phone, fresh step-up"| PP["Pending, a code by SMS, 15 minutes"]
  E -->|"phone null, fresh step-up"| PN["Removed at once"]
  G -->|"phoneVerified false"| PV["POST /me/profile/phone/code"]
  PV -->|"a code to the present number"| PC
  PP --> PC["POST /me/profile/phone/confirm"]
  PC -->|changed| OK
  PC -->|"expired, unavailable"| G
  PP --> PD["DELETE /me/profile/phone"] --> G
  G --> EM["POST /me/profile/email, fresh step-up"]
  EM --> EP["Pending, a link to the new address, 24 hours"]
  EP -->|"the link"| OK2["Moved"]
  EP --> ED["DELETE /me/profile/email, fresh step-up"] --> G
```

## Journeys

### J1. A person fills in their profile

**Where they are.** "My account" of the site.

1. → `GET /me/profile` → id, email, phone and whether it is proved (`phoneVerified`), names, what is pending with its end, `preferredLocale` (chosen)
   and `effectiveLocale` with `direction` (this request), consent, `metadata`, `missingIdentifiers`, and
   whether a second factor is on or asked for. Nulls, not missing keys.
2. → `GET /me/profile-fields` ([profile-fields.md](profile-fields.md)) → the questions; the form is drawn.
3. A line above the form where `missingIdentifiers` is not empty: "Add a phone number".
4. They save → `PATCH /me/profile` with what changed. `metadata` is merged, one level deep → 200, the
   whole profile; the page re-renders from it, and re-loads itself where the language moved.

**Result.** What was typed is stored.

**If, and else.**

| What is different                               | The answer                                            | What the person sees                           | What next                                                            |
| ----------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------- |
| Nothing changed                                 | 400: at least one key                                 | —                                              | Do not send                                                          |
| `email`, `role` or any other key                | 400 naming it                                         | —                                              | The email has J3                                                     |
| A language that is not enabled                  | 422 under `preferredLocale`                           | —                                              | Offer the enabled ones                                               |
| A required question unanswered, anything edited | 422 `validation.failed`, the field named              | "Cannot change language: national id required" | Answer it. A language switch in the header must be able to show this |
| A wrong answer                                  | 422 by the field                                      | By the input                                   | —                                                                    |
| An answer not asked of them                     | 422 `profile_field.not_asked`                         | —                                              | Read the set again                                                   |
| A unique answer somebody has                    | 409 `profile_field.value_taken`, also in a race       | —                                              | Support                                                              |
| Two tabs                                        | The later wins; of the answers, the whole bag         | A lost answer                                  | —                                                                    |
| `?locale=fa`                                    | Reads in Persian, `direction: rtl`; nothing is stored | A language toggle, not a choice                | Store it with a `PATCH`                                              |
| The network dies                                | Unknown                                               | The form as typed                              | Save again: same result, but for the phone (J2)                      |
| Erased meanwhile                                | 401                                                   | Signed out                                     | —                                                                    |

**What else changes.** Field history; a consent change is stamped with its time; mails and messages come
in the new language from the next one. No audit row, no notification.

**Order and time.** A phone in the same body is asked for **before** the rest is written: an SMS may be
out for a save that then fails.

**Can it be taken back.** Save the old value.

### J2. A person changes their phone number

**Where they are.** "My account", beside the number: "Change". The page shows the number in force and, beneath it, a pending one.

1. The site asks for the proof
   ([`POST /me/security/step-up`](../../endpoints/scenarios/account-security/POST_me_security_step-up.md),
   `01-access`). They type the number → `PATCH /me/profile` `{ phone }` → 200, `phone` as before,
   `pendingPhone` and its end.
   The page asks for six digits and shows fifteen minutes.
2. Their contact address is told that a change was asked for (`account.phone_change_requested`). The new
   number gets the code (`account.phone_change_confirm`).
3. They type the code → `POST /me/profile/phone/confirm` `{ code }` → 200
   `{ outcome: "changed", phone }`. The number is theirs, and proved.
   Where the number in force is not proved (`phoneVerified: false`: support or an import wrote it), "Confirm this
   number" beside it → `POST /me/profile/phone/code` → 200 `{ pending: { phone, expiresAt } }`, a code to that number, and the
   same confirm. No proof is asked for: nothing moves.
4. Or they cancel → `DELETE /me/profile/phone` → 200 `{ pending: null }`, also when nothing was pending.
5. Or they remove their number: `PATCH` `{ phone: null }`, with the proof → at once, with whatever was
   pending.

**Result.** The new number is a way in and the old one is not.

**If, and else.**

| What is different                                               | The answer                                                                  | What the person sees                                   | What next                                                               |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------- |
| Not in international form                                       | 400 by `phone`; after the pattern, 422 `account.phone_invalid`              | —                                                      | A country picker                                                        |
| The same number                                                 | 200, nothing asked for, nothing counted                                     | —                                                      | —                                                                       |
| The present number, verified already; none at all               | 409 `account.phone_already_verified`; 422 `account.phone_not_set`           | —                                                      | Offer the button only while `phone` is set and `phoneVerified` is false |
| Support or an import replaced the number while its code was out | 200 `unavailable`; the new number stands, unproved                          | "This number is no longer on your account"             | Read the profile, ask again                                             |
| No gateway reaches it, or SMS is stopped                        | 422 `account.phone_verification_unavailable`, nothing pending               | "We cannot send to this number"                        | **Dead end** until the instance changes; support can set it unproved    |
| No fresh proof, and the number moves or is removed              | 403 code `STEP_UP_REQUIRED`, nothing written, the rest of the body included | The proof's dialog                                     | Repeat; the other fields alone ask nothing                              |
| The seventh change in an hour                                   | 429 `account.phone_changed_too_often`; nothing of the request is written    | —                                                      | Wait, or save the rest without the phone                                |
| The store that counts is down                                   | The same 429: the count fails closed                                        | A reason that is not the real one                      | Later                                                                   |
| Somebody else's number                                          | 200, the very same answer; no code is ever sent                             | "Enter the code", and none comes                       | After fifteen minutes it lapses. It must not say more                   |
| The SMS does not arrive                                         | The same                                                                    | No "send again" as such: `PATCH` again is a new change | Counts as one of the six                                                |
| A wrong code                                                    | 422 `account.phone_code_invalid`                                            | By the input                                           | Ten tries in fifteen minutes, then 429                                  |
| A code spent already                                            | 422, the same                                                               | An error after a success                               | Read the profile: it may have moved                                     |
| Too late                                                        | 200 `expired`                                                               | "The code has run out"                                 | Ask again                                                               |
| Somebody took the number meanwhile                              | 200 `unavailable`, the old one stands                                       | "This number cannot be used"                           | Another number                                                          |
| Removing a required or the last identifier                      | 422 `account.phone_required` / `account.identifier_required`                | —                                                      | Change it instead                                                       |
| The code is the same as somebody's open one                     | 200: each change is confirmed against its own stored code                   | —                                                      | —                                                                       |

**What else changes.** History. After the change nobody is told that it **happened**: the notice was of
the request. Contact numbers of the address book are other records and do not move.

**Order and time.** A second request replaces the first in one write: the first code is worth nothing.
A code lives on the row after its time until something touches it.

**Can it be taken back.** Ask for the old number again, with its code.

### J3. A person changes their email

**Where they are.** "My account", beside the email: "Change".

1. "Change email" → the site asks for the proof
   ([`POST /me/security/step-up`](../../endpoints/scenarios/account-security/POST_me_security_step-up.md), `01-access`), then → `POST /me/profile/email` `{ email }` →
   200 `{ pending: { email, expiresAt } }`.
2. The old address is told at once (`account.email_change_requested`). The new one gets a link, if nobody
   has it. Both are written in the account's language, and the deadline is a date in it (#214).
3. They open the link on any device, signed in or not → [`GET /auth/verify-email/{token}`](../../endpoints/scenarios/auth/GET_auth_verify_email_token.md) (`01-access`) →
   moved.
4. Or → `DELETE /me/profile/email`, with the proof → 200 `{ pending: null }`. An administrator's own
   change of their panel email (`PATCH /admin/auth/me`, `01-access`) is this same pending change, and is
   called off here too.

**Result.** The new address signs in, and gets the password resets. Sessions stay.

**If, and else.**

| What is different                 | The answer                                                  | What the person sees                     | What next                                                                        |
| --------------------------------- | ----------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------- |
| No fresh proof                    | 403 code `STEP_UP_REQUIRED`                                 | The proof's dialog                       | Repeat. An account with neither password, second factor nor passkey: `01-access` |
| Not an address                    | 422 `account.email_invalid` by `email`                      | —                                        | —                                                                                |
| Their own                         | 422 `account.email_unchanged`                               | —                                        | —                                                                                |
| Somebody's                        | 200, the same answer; no link is sent                       | "Open the link", and none comes          | After 24 hours it lapses                                                         |
| The sixth in an hour              | 429, per account, whatever the address                      | —                                        | —                                                                                |
| Asked twice                       | The second replaces the first                               | Only the newest link works               | —                                                                                |
| They did not ask for it           | They read the notice, and to cancel they need the proof     | A link to "cancel" that asks for a proof | End other sessions and change the password first                                 |
| The account has no email          | 200: this is how one is added; the notice goes to the phone | —                                        | —                                                                                |
| Support moved the email meanwhile | The pending one stays and still works                       | The address moves twice                  | —                                                                                |
| Cancel with nothing open          | 200                                                         | —                                        | —                                                                                |

**What else changes.** History. When the link is followed, audit `user.email_change` by the person,
with both addresses, and the activity feed shows "email changed" (`src/services/auth/email-change.service.ts`).

**Order and time.** 24 hours. Both the address and its freedom are checked again when the link is opened.

**Can it be taken back.** Before: cancel. After: change it back, with the same steps.

## Seen as a product

1. **Fixed (F-286):** the pending phone code is compared with the caller's own stored hash
   (`findUserByPendingPhoneCode(userId, codeHash)` in `src/services/auth/phone-change.service.ts`), and
   the column `pendingPhoneCodeHash` is no longer unique (`prisma/schema/kernel/identity.prisma`), so two
   open changes with the same six digits both complete.
2. **Fixed (F-070):** moving or removing the number through `PATCH /me/profile` asks a fresh step-up (`src/services/account/profile.service.ts`).
3. **Fixed (F-069, #253):** `updateUserProfile` (`src/repositories/user/user.repository.ts`) sets `phoneVerifiedAt` to null whenever the number is written, and the customer import, which writes the number by another path, clears it in the same write.
4. **Fixed (F-585):** the route of `PATCH /me/profile` (`src/routes/account/profile.routes.ts`) says that a new phone opens a pending change confirmed by a code, and that a step-up is needed.
5. **Fixed (F-287):** `updateProfile` maps a unique profile field lost in a race to
   `409 profile_field.value_taken` (`src/services/account/profile.service.ts`).
6. The limit of phone changes is told as "too often" when it is the counter that is down. Checked.
7. Nobody is sent a notice when a phone or an email **has** changed; the person learns it from the
   request alone. An email moved by the link is at least in their activity feed.
8. Cancelling an email change needs the proof, cancelling a phone change does not, and for the same
   reason the code gives for the phone. Align.
9. One unanswered required question blocks the language switch. A `PATCH` of language alone should pass.
10. **Fixed (#341):** a new email proved by the change link attaches what a guest left under that address
    (orders, deliveries, consent), as the first verification of an address, a sign-in code and Google do
    (`confirmEmailChange` in `src/services/auth/email-change.service.ts`).
11. The person cannot close or erase the account here
    ([close-reopen-and-erase-an-account.md](close-reopen-and-erase-an-account.md)).

## Operations told here

| Operation                        | Journey | Scenario document                                                              |
| -------------------------------- | ------- | ------------------------------------------------------------------------------ |
| `GET /me/profile`                | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_profile.md)                |
| `PATCH /me/profile`              | J1, J2  | [scenario](../../endpoints/scenarios/profile/PATCH_me_profile.md)              |
| `POST /me/profile/phone/code`    | J2      | [scenario](../../endpoints/scenarios/profile/POST_me_profile_phone_code.md)    |
| `POST /me/profile/phone/confirm` | J2      | [scenario](../../endpoints/scenarios/profile/POST_me_profile_phone_confirm.md) |
| `DELETE /me/profile/phone`       | J2      | [scenario](../../endpoints/scenarios/profile/DELETE_me_profile_phone.md)       |
| `POST /me/profile/email`         | J3      | [scenario](../../endpoints/scenarios/profile/POST_me_profile_email.md)         |
| `DELETE /me/profile/email`       | J3      | [scenario](../../endpoints/scenarios/profile/DELETE_me_profile_email.md)       |
