# Create and correct an account

An operator opens an account for somebody who did not open it themselves, and repairs what is wrong
in one that exists: a name, a phone, an answer to a profile field, the email it is reached by, an
outside identity, an address. Every one of these is an act on somebody else's way into their own
account, so most of the journeys are about who is told and what stays in force.

## Who, and what must be true first

- `users.create` for a new account; `users.edit` for the name, phone, answers, email and identities;
  `users.destroy` for an address.
- The setting `auth_required_identifiers` says whether an account must have an email, a phone, both, or
  one of them.
- For the phone and the email of an account with a role, and for its outside identities: rank, unless
  it is the operator's own account. A customer's are anybody's with `users.edit`.
- The profile fields shown to operators (surface `operator`, or no surface named) are declared in
  [profile-fields.md](profile-fields.md).
- A notification channel that can reach the person, or the mails below go nowhere.
- **Only for an operator who speaks for the instance** (acting in its own organisation, or holding the permission
  for every organisation): an account is not one organisation's. Anyone else is 403 `user.instance_only`, whatever
  their role grants, and finds their customers at [the people of an organisation](people-of-an-organisation.md) ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  N["POST /admin/users/"] -->|201| ACC["Account, customer, no session"]
  N -->|"422 identifier missing, 409 taken"| N
  ACC --> P["PATCH /admin/users/{id}: name, phone, language, consent, answers"]
  ACC --> E["PATCH /admin/users/{id}/email"]
  ACC --> I["DELETE /admin/users/{id}/identities/{provider}"]
  ACC --> A["DELETE /admin/users/{id}/addresses/{addressId}"]
  P -->|"required field unanswered"| RF["422: nothing can be saved until it is answered"]
  P -->|"phone set"| PEND["Pending: a code goes to the new number; the email and the old number are told"]
  PEND -->|"the person enters the code"| LIVE["The number and its proof, together"]
  ACC --> OV["POST /admin/users/{id}/phone-override: a lost phone, with a reason"]
  E --> MOVED["The new address is the account's at once"] --> OLD["Notice to the old address"]
  OLD -->|"not vouched"| LINK["Verification link to the new address"]
  I -->|"only way in"| STOP["409 identity.last_identifier"]
```

## Journeys

### J1. An operator opens an account for a person at the counter

**Where they are.** `people.users`, "New account": email, names, phone, language, consent, "I know that
this email is theirs".

1. They fill what they have → `POST /admin/users/` with `email`, `firstName`, `lastName`, `phone` (in
   international form), `locale`, `marketingConsent`, `emailVerified` → 201 and the whole detail. The
   email is trimmed and lower-cased.
2. The panel opens the new person (the detail of
   [find-and-open-a-person.md](find-and-open-a-person.md)).
3. The person, elsewhere, gets a welcome message and, where the email was not vouched for, a link to
   prove it. They sign in by a code; there is no password to hand over.

**Result.** An active customer account with its wallets, no session, no accepted documents and no
answers to profile fields.

**If, and else.**

| What is different                         | The answer                                                                              | What the person sees                      | What next                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------- |
| The instance requires an email or a phone | 422 `account.email_required` / `account.phone_required`, under the field                | The message by the input                  | Fill it                                                         |
| Neither was given                         | 422 `account.identifier_required`                                                       | The same                                  | One of the two                                                  |
| The email belongs to somebody             | 409 `account.email_in_use`                                                              | "Somebody has it", and here it may say so | Search for it and open that person                              |
| The phone belongs to somebody             | 409 `account.phone_in_use`                                                              | The same                                  | The same; perhaps a merge                                       |
| `role: "ADMIN"` in the body               | 400 naming `role`                                                                       | —                                         | Create first, then [roles-of-a-person.md](roles-of-a-person.md) |
| A phone typed as `0912…`                  | 400 naming `phone`                                                                      | The form must ask for the country code    | Let the input add it                                            |
| A language that is not enabled            | 422 `locale.not_enabled` on `locale`                                                    | The message by the input                  | Choose an enabled one                                           |
| No language chosen                        | 201, stored as the instance's default language                                          | —                                         | —                                                               |
| A second click                            | The second is 409 by the email or the phone                                             | An error after a success                  | Disable the button; on 409 look the address up and open it      |
| The network dies after the call           | The account exists                                                                      | An unknown outcome                        | Press again: the 409 is the proof                               |
| Required profile fields exist             | 201, they are not asked for                                                             | —                                         | They will stop the **next** edit (J2)                           |
| The wallet could not be made              | 201: the failure is logged and the account stands [src/services/auth/account-points.ts] | Nothing                                   | The wallet is opened later, by the panel or at the next use     |

**What else changes.** Audit `user.create` with whether the email was vouched for; a field-history
entry; wallets in the default currencies; `account.welcome` to the contact address (the email, else the phone,
by text once that route is switched on), once per account;
`account.email_verify` to an unproved email. The registration event of a person who registers
themselves is **not** emitted, so whatever an outside integration does on registration does not happen.

**Order and time.** Welcome and verification are queued before the answer, so a mail may arrive before
the panel has drawn the page. Two operators creating one person at the same moment: the unique index
decides, the loser reads 409.

**Can it be taken back.** Only by an erasure
([close-reopen-and-erase-an-account.md](close-reopen-and-erase-an-account.md)). The welcome stays sent.

### J2. An operator corrects a name, a phone, a language or an answer

**Where they are.** The person's page, "Edit".

1. The panel reads which questions it may show from
   [`GET /admin/field-metadata/profile`](../../endpoints/scenarios/admin-field-metadata/GET_admin_field-metadata_profile.md), and draws them
   under the fixed fields. It cannot prefill the answers: the detail does not carry them.
2. They change what is wrong → `PATCH /admin/users/{id}` with only the changed keys:
   `firstName`, `lastName`, `phone`, `preferredLocale`, `marketingConsent`, `metadata` → 200 and the
   detail. A key left out is left alone, `null` clears.
3. Answers inside `metadata` are merged into the stored ones, one level deep, and validated as the
   person's own edit would be, on the operator's surface and with the **person's** roles.

**Result.** The record says what was typed, except a new phone (#252). A new number is held pending
(`pendingPhone` on the answer, with when it lapses): a code goes to it, and it becomes the account's
number, verified, only when the person enters that code signed in (`POST /me/profile/phone/confirm`).
Until then the old number stays, with its verified mark, and the pending one counts for no sign-in, no
step-up and no message. A phone cleared (`null`) is written at once. A person who lost their phone and
cannot sign in to enter a code is J2b.

**If, and else.**

| What is different                                                | The answer                                                                                                                         | What the operator sees                              | What next                                                                                     |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| An `email` in the body                                           | 400 naming it                                                                                                                      | —                                                   | J3                                                                                            |
| An empty form sent                                               | 400: at least one key                                                                                                              | —                                                   | Do not send                                                                                   |
| The account holds a role at or above theirs, and the phone moves | 403 `role.cannot_act_on_role_at_or_above_your_level`, nothing written, the name included                                           | The whole save refused                              | Send the name without the phone                                                               |
| The same phone sent back with a senior's corrected name          | 200: an unchanged number compares no rank                                                                                          | Saved                                               | —                                                                                             |
| The number is somebody else's                                    | 409 `account.phone_in_use`                                                                                                         | By the phone                                        | Find the holder                                                                               |
| A unique answer (a national id) is somebody else's               | 409 `profile_field.value_taken`, also when the field was deactivated and when two requests race                                    | By the answer                                       | Find the holder                                                                               |
| The phone moved more than six times in an hour on this account   | 429 `account.phone_changed_too_often`, nothing written                                                                             | Refused                                             | Wait                                                                                          |
| No gateway reaches the new number                                | 422 `account.phone_verification_unavailable`, nothing written, the name included                                                   | The whole save refused                              | Turn SMS on, or J2b                                                                           |
| The person never answered a required field                       | 422 `validation.failed`, `details.fields` names it, whatever was edited                                                            | A spelling correction refused over another question | Answer for them in the same save; where the operator does not know the answer, a **dead end** |
| An answer to a field not asked of this person                    | 422 `profile_field.not_asked` on it                                                                                                | —                                                   | The panel showed a field it should not have                                                   |
| A field whose type's module is off                               | 422 `field.type_unavailable`                                                                                                       | —                                                   | Leave it alone: an untouched one is skipped                                                   |
| The phone is cleared and the instance requires it                | 422 `account.phone_required`; 422 `account.identifier_required` where it was the last identifier and no outside identity is linked | By the phone                                        | Set another instead                                                                           |
| Erased meanwhile                                                 | 404 `user.not_found`                                                                                                               | —                                                   | Leave the page                                                                                |
| A language nobody enabled                                        | 422 `locale.not_enabled` on `preferredLocale`, nothing written                                                                     | By the language                                     | Choose an enabled one                                                                         |

**What else changes.** Audit `user.update` with the person and the operator, and without what changed;
the field history beside the record has it, as far as it records values. When a new phone was asked
for, also audit `user.phone_change` with `{ from, to, pending: true }`, the code goes to the new
number (`account.phone_change_confirm`), and the person is told at once by
`account.phone_change_started_by_support` (the new number, when it lapses, and to write back if they
did not ask) at their contact address and at the old number. When the phone was cleared, audit
`user.phone_change` with `{ from, to: null }` and `account.phone_changed_by_support`. Both rows are in
the activity feed the person reads, in their language. Sessions stay. A pending change of the person's
own is replaced by support's: one number waits at a time.

### J2b. A person who lost their phone (#252)

**Where they are.** The person's page, "Put a number in force". Only for an operator holding
`phone_override:manage` (the super-admin and the developer, and nobody else unless the instance grants
it), acting for the instance.

1. They check who is calling, then step up (`POST /me/security/step-up`).
2. `POST /admin/users/{id}/phone-override` with `phone` and `reason` (how the caller was verified) →
   200 and the detail.

**Result.** The number is the account's at once, unproved: `phoneVerifiedAt` is cleared and set again
the first time a code sent to it signs the person in, so it counts for no step-up until then. Any
pending change is dropped. Every session and every trusted device on the account ends: the lost phone
may be signed in, and the person signs in again.

**If, and else.**

| What is different                                     | The answer                                                 |
| ----------------------------------------------------- | ---------------------------------------------------------- |
| No `phone_override:manage`                            | 403, nothing written                                       |
| No fresh step-up                                      | 401/403 asking for one                                     |
| No `reason`                                           | 400                                                        |
| The caller's own account                              | 403 `account.phone_override_not_your_own`: J2 and the code |
| An operator acting for one organisation               | 403 `account.phone_override_is_the_instances`              |
| The account holds a role at or above the caller's     | 403 `role.cannot_act_on_role_at_or_above_your_level`       |
| The number is somebody else's                         | 409 `account.phone_in_use`                                 |
| The number the account already has                    | 422 `account.phone_unchanged`                              |
| Six changes of this account's number in the last hour | 429 `account.phone_changed_too_often`                      |

**What else changes.** Audit `user.phone_override` with `{ from, to, reason, sessionsEnded,
devicesForgotten }`; the person's activity feed lists the change and who made it, without the reason.
`account.phone_put_in_force_by_support` goes to their email and, by text, to the number the account
lost, which is where the real owner still reads if somebody talked support into this; an account with
no email is told once, at that number. Every session and trusted device ends.

**Can it be taken back.** By another override, or by the person changing the number themself.

**Order and time.** Read-then-write on the whole answers bag: an operator and the person saving
different answers in the same moment lose one of the two. The fixed columns are written one by one, so
different fields do not collide.

**Can it be taken back.** By hand, or with the history's restore where the value was recorded
(`03-governance`). A number that let somebody in has already done so.

### J3. An operator moves the email of somebody who mistyped it

**Where they are.** The person on the phone, the page open, "Change email".

1. They type the right address, perhaps tick "I know that it is theirs" → `PATCH /admin/users/{id}/email`
   `{ email, markVerified }` → 200 and the detail.
2. The old address gets `account.email_changed_by_support` with the new address and the time.
3. Not ticked: the new one gets a verification link, and the account shows "not verified".
4. The person signs in with the new address. Their sessions were never interrupted.

**Result.** The account answers to the new address **at once**, proved or not: a sign-in code asked for
there opens it. There is no pending state, unlike the person's own change
([my-profile.md](my-profile.md)).

**If, and else.**

| What is different                                | The answer                                                                 | What the operator sees | What next           |
| ------------------------------------------------ | -------------------------------------------------------------------------- | ---------------------- | ------------------- |
| The same address, not ticked                     | 200, nothing done, nobody told                                             | No change              | —                   |
| The same address, ticked                         | 200, proved; the notice of a "change" goes out, to the same address        | Verified               | —                   |
| Somebody has it                                  | 409 `account.email_in_use`                                                 | By the field           | Find them, or merge |
| Somebody takes it in the same second             | 409, nothing moved, nobody told                                            | Refused                | Find them, or merge |
| `email: null` on an instance that requires one   | 422 `account.email_required`                                               | By the field           | —                   |
| `email: null` and no phone                       | 422, the last identifier is never removed                                  | —                      | Set the phone first |
| A peer or a senior                               | 403 rank; nobody told, nothing moved                                       | —                      | Somebody above      |
| More than thirty in an hour                      | 429                                                                        | —                      | Wait                |
| The account had no email                         | 200; the notice goes to the phone, if it can                               | —                      | —                   |
| The person has an email change of their own open | 200; theirs stays open, and its link still moves the account when followed | —                      | Tell them           |

**What else changes.** Audit `user.email_change` with both addresses and the tick; the person's
activity shows "email changed"; password-reset mail goes to the new address from now on.

**Order and time.** Rank and the taken-address check, then the write, then the audit row, then the
notice to the old address, then the link. A repeat after a lost answer is the no-op of the first row
(not ticked), or a second notice (ticked).

**Can it be taken back.** Move it back: a second notice to the address that now is old.

### J4. An operator unlinks an outside identity

**Where they are.** The person's identities: a messenger, a social sign-in.

1. "Unlink" → `DELETE /admin/users/{id}/identities/{provider}` → 200 and the ones that remain.

**Result.** That way in is closed. Sessions opened through it stay open; end them in
[sessions-and-activity.md](sessions-and-activity.md).

**If, and else.**

| What is different                                                                                                       | The answer                     | What the operator sees    | What next                                       |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------- | ----------------------------------------------- |
| Not linked, or no such account                                                                                          | 404 `identity.not_linked`      | —                         | Read again                                      |
| No other identity, and no email or phone whose sign-in door is on (by code, or by password for an account that has one) | 409 `identity.last_identifier` | "It is their only way in" | Add an email or a phone first, or open its door |
| A peer or a senior                                                                                                      | 403 rank                       | —                         | —                                               |
| A second click                                                                                                          | 404                            | An error after a success  | Treat 404 as done                               |
| The panel offers "link"                                                                                                 | There is no such operation     | —                         | Deliberate: linking would be signing in as them |

**What else changes.** Audit `identity.unlinked` with the provider. The person is not told. For the
social sign-in of the kernel the old column is cleared as well. Experimental.

**Order and time.** The row is locked while the last-identifier rule is read, so two unlinks at once
cannot remove both ways in.

**Can it be taken back.** Only by the person, by linking again.

### J5. An operator removes an address that should not be there

**Where they are.** The person's address tab; somebody else's address was saved, or a courier refused it.

1. "Remove" → `DELETE /admin/users/{id}/addresses/{addressId}` → 204.

**Result.** The address is gone; if it was the default, the one edited last becomes it. Orders keep the
copy that they were placed with.

**If, and else.**

| What is different                | The answer                             | What the operator sees   | What next                                                                               |
| -------------------------------- | -------------------------------------- | ------------------------ | --------------------------------------------------------------------------------------- |
| Another person's address id      | 404 `address.not_found`, theirs stands | —                        | —                                                                                       |
| A second click                   | 404; in the same instant, 500          | An error after a success | Treat 404 as done                                                                       |
| It was the only one              | 204, none left, none default           | An empty book            | The person adds one at the next purchase                                                |
| A senior's address               | 204: no rank here                      | —                        | —                                                                                       |
| The operator wants to correct it | There is no such operation             | —                        | **Dead end**: ask the person, or a write visit ([support-visits.md](support-visits.md)) |

**What else changes.** Audit `user.address_delete` with the id of the address and nothing of what it
said. The person is not told. A cart or a checkout that points at it is told of in `12-buying`.

**Order and time.** Delete and promotion are two steps: a request between them reads a book with no
default.

**Can it be taken back.** No. Nothing keeps what it said: neither the audit row nor a history.

## Seen as a product

1. **Fixed (F-068, #252):** `updateUserForAdmin` no longer writes a new number. It opens the same
   pending change the person's own does (`requestPhoneChange`, `src/services/auth/phone-change.service.ts`),
   tells the email and the old number at once (`account.phone_change_started_by_support`), audits
   `user.phone_change` with `{ from, to, pending: true }`, and keeps the seventh move in an hour at 429.
   The number and its proof are written together when the code is entered. A lost phone is the separate
   override (J2b), with its own capability, a fresh step-up and a kept reason. Both rows are in the
   activity feed (`src/services/security/activity-feed.service.ts`).
2. **Fixed (F-069, #253):** `updateUserForAdmin` passes the phone to `updateUserProfile` only when it moves, and `updateUserProfile` then clears `phoneVerifiedAt`. The customer import's `apply` (`src/services/import/definitions/customers.import.ts`) clears it too, in the same write as a number that moves.
3. **Fixed (F-281):** `updateUserForAdmin` maps a unique violation by the index it lost at: a unique
   profile field is `409 profile_field.value_taken`, only the phone column is `account.phone_in_use`
   (`src/services/user/admin-user.service.ts`, `src/services/user/profile-fields/values.ts`).
4. **Fixed (F-282):** `changeUserEmailForAdmin` writes the address, then the audit row, then the notice
   to the old address, so a request that loses the race tells nobody
   (`src/services/user/admin-user.service.ts`).
5. **Fixed (F-283):** the operator's edit and create refuse a language the instance has not enabled with
   `422 locale.not_enabled`; an absent `preferredLocale` leaves the language alone and an absent `locale`
   on create takes the instance's default (`src/services/user/admin-user.service.ts`).
6. **Fixed (F-582):** the scenario document of the email change
   (`docs/endpoints/scenarios/admin-users/PATCH_admin_users_id_email.md`) now says that the old address
   is told after the write and that the audit row names both addresses.
7. A required field added to a running instance stops every edit of every account that has not answered
   it, for the operator as for the person. Either the edit checks only what it touches, or the panel
   must put the unanswered ones into every edit form. Checked.
8. The panel cannot read the answers it can write (no `metadata` in the admin detail). Checked.
9. Creating an account asks for no profile answers and accepts no documents; the first edit then fails
   on them. A create form that asks the required ones would help, and needs the API to take them.
10. Emitting no registration event for an account made by an operator: decide and write it down.
11. An operator cannot add or correct an address. Support's commonest request has no operation.
12. No confirmation shows who will be told what. The email dialog should say "the old address will be
    told"; the phone dialog, "the person will be mailed".

## Operations told here

| Operation                                        | Journey | Scenario document                                                                              |
| ------------------------------------------------ | ------- | ---------------------------------------------------------------------------------------------- |
| `POST /admin/users/`                             | J1      | [scenario](../../endpoints/scenarios/admin-users/POST_admin_users.md)                          |
| `PATCH /admin/users/{id}`                        | J2      | [scenario](../../endpoints/scenarios/admin-users/PATCH_admin_users_id.md)                      |
| `POST /admin/users/{id}/phone-override`          | J2b     | [scenario](../../endpoints/scenarios/admin-users/POST_admin_users_id_phone-override.md)        |
| `PATCH /admin/users/{id}/email`                  | J3      | [scenario](../../endpoints/scenarios/admin-users/PATCH_admin_users_id_email.md)                |
| `DELETE /admin/users/{id}/identities/{provider}` | J4      | [scenario](../../endpoints/scenarios/admin-users/DELETE_admin_users_id_identities_provider.md) |
| `DELETE /admin/users/{id}/addresses/{addressId}` | J5      | [scenario](../../endpoints/scenarios/admin-users/DELETE_admin_users_id_addresses_addressId.md) |
