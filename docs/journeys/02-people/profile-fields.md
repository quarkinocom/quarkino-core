# Profile fields

An instance asks people things that no other instance asks: a national id, a membership number, how
they heard of us. The owner declares the question once; the person's form, the operator's form, the
search and the completion bar follow. The answers live in the account's `metadata`.

## Who, and what must be true first

- **Making, changing, switching off or removing a question is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open, without `answerCount` (how many answered, everywhere).
- Reading: `profile_fields.list`/`view`, given by `settings:manage`, `users:manage` and `users:read`.
  Declaring: `profile_fields.create`/`edit`/`destroy`, given by `settings:manage` alone.
- Any signed-in person reads their own set. The completion bar is part of the customer dashboard and is
  404 where the `cases` feature is off.
- Field types come from the registry of types allowed on a profile; a type of a module that is off
  cannot be answered.

## The map

```mermaid
stateDiagram-v2
  [*] --> Active: POST /admin/profile-fields/
  Active --> Active: PATCH, anything but the key
  Active --> Off: deactivate, answers kept
  Off --> Active: PATCH isActive true
  Active --> [*]: DELETE, nobody answered
  Off --> [*]: DELETE, nobody answered
  Active --> Refused: DELETE, somebody answered
  Off --> Refused: DELETE, somebody answered
  Refused --> Off: deactivate instead
```

## Journeys

### J1. An owner adds a question

**Where they are.** `people.profile_fields`: a list of fields, "New field".

1. → `GET /admin/profile-fields/` (with `includeInactive` for the switched-off) → paged, by `sortOrder`
   then `key`; `?sort=` takes `sortOrder`, `key` or `createdAt`. Each row says when it was made
   (`createdAt`) and how many people answered it (`answerCount`, cleared answers left out).
2. The form: key, type, label, help, placeholder, the type's own configuration, **for whom** (roles;
   none means everybody), **who must answer** (`isRequired`, or required for certain roles), **where**
   (`profile`, `operator`; none means both), unique, searchable, group, order.
3. → `POST /admin/profile-fields/` → 201.
4. The person's form has it at the next read of `GET /me/profile-fields`; the operator's form at the next
   read of the field metadata.

**Result.** The question is asked. Where it is required, every account that has not answered is stopped
at its next edit, in the panel and on the site, whatever the edit was about.

**If, and else.**

| What is different                                                                                                       | The answer                                                                                                                 | What the owner sees                 | What next                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A key with capitals, a dash, over 51 letters                                                                            | 400 naming `key`                                                                                                           | By the field                        | Derive it from the label, once                                                                                                                                                                                    |
| The key is taken, also by a switched-off one                                                                            | 409 `profile_field.key_taken`                                                                                              | —                                   | Reactivate that one                                                                                                                                                                                               |
| An unknown role                                                                                                         | 400 `profile_field.unknown_role`                                                                                           | —                                   | Read the roles again                                                                                                                                                                                              |
| A type that a profile does not have                                                                                     | 422 `field.unknown_type`, `field.not_on_surface` or `field.type_deprecated`                                                | —                                   | Offer only what the registry lists                                                                                                                                                                                |
| A wrong configuration                                                                                                   | 422 `profile_field.config_invalid`, `profile_field.config_invalid_at` with the place, `profile_field.config_not_supported` | By the configuration                | —                                                                                                                                                                                                                 |
| A presentation key in it (colour, icon)                                                                                 | 422 `profile_field.config_presentation_key`, every offender                                                                | —                                   | Not the API's matter                                                                                                                                                                                              |
| A `config.pattern` that does not compile, is unsafe, over 200 characters, or on a type other than `text` and `textarea` | 422 `profile_field.pattern_invalid` at `config.pattern`                                                                    | By the pattern                      | Correct it. A pattern is unanchored: add `^` and `$` to match the whole answer                                                                                                                                    |
| A `config.checksum` other than `luhn` or `mod11_descending`, or on a type other than `text` and `textarea`              | 422 `profile_field.checksum_invalid` at `config.checksum`                                                                  | By the checksum                     | Name one of the two. `luhn` is ISO/IEC 7812's; `mod11_descending` weights the digits before the last from the length down to 2, and the check digit is the remainder by 11 when it is 0 or 1, else eleven less it |
| Unique, and two people already have one value                                                                           | 409 `profile_field.existing_values_collide`; the field is not made                                                         | The message, and no list of whom    | Export and look; or not unique                                                                                                                                                                                    |
| Unique, and the index failed for another cause                                                                          | 500: only the data's own refusal is a collision                                                                            | A general failure                   | Try again                                                                                                                                                                                                         |
| A key nobody declared, but people's data has                                                                            | 201, and the stored values become its answers                                                                              | Answers nobody typed into this form | Choose another key                                                                                                                                                                                                |
| A second click                                                                                                          | 409 `profile_field.key_taken`                                                                                              | —                                   | —                                                                                                                                                                                                                 |
| `users:manage` only                                                                                                     | 403                                                                                                                        | Reads, cannot change                | —                                                                                                                                                                                                                 |

**What else changes.** No audit row and no history for any change of a definition. For a unique field a
partial unique index on the accounts table. The completion percentage of everybody moves, if required.

**Order and time.** The row is made first, then the index; when the index fails the row is removed. A
person saving in between meets a unique rule that is not there yet.

**Can it be taken back.** Deactivate, or delete while nobody has answered.

### J2. An owner changes or retires a question

**Where they are.** One field of the list, opened.

1. → `GET /admin/profile-fields/{id}` → `PATCH /admin/profile-fields/{id}` with what changes; a key
   left out is left alone. The key itself is refused (400).
2. Retire: `POST /admin/profile-fields/{id}/deactivate` → 200, `isActive: false`. Bring back: `PATCH`
   with `isActive: true`.
3. Remove: `DELETE /admin/profile-fields/{id}` → 200.

**Result.** Retired: the question leaves every form, the answers stay. Removed: the definition is gone.

**If, and else.**

| What is different                          | The answer                                            | What the owner sees                     | What next                                                                    |
| ------------------------------------------ | ----------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------- |
| Unknown id                                 | 404 `profile_field.not_found`                         | "This field is not there"               | —                                                                            |
| Delete, and people answered                | 400 `profile_field.still_answered` with how many      | "Answered by 12 people"                 | Deactivate                                                                   |
| Delete, and everybody cleared their answer | 200: a cleared answer (stored as null) is not counted | Removed                                 | —                                                                            |
| The type is changed under answers          | 200; the old answers stay as they were                | Saved; nothing warns of the old answers | Each is refused when its owner next saves, if required or touched            |
| The options lose one that people chose     | 200, the same                                         | The same                                | The same                                                                     |
| Deactivated while unique                   | 200; the index stays                                  | Switched off                            | A value somebody holds is still refused with 409 `profile_field.value_taken` |
| Two owners                                 | The later wins, key by key                            | The form of whoever saved last          | —                                                                            |
| Deactivate twice                           | 200                                                   | No change                               | —                                                                            |

**What else changes.** Nothing is recorded. Turning `isUnique` on or off makes or drops the index before
the row is written, in no one transaction: a failure between leaves the two telling different things.

**Order and time.** A form that was open over a deactivation sends a key that is now undeclared, and it
is stored as any undeclared key is.

**Can it be taken back.** All but the delete and the type.

### J3. A person is asked, and sees how far they got

**Where they are.** The profile page of the site, or the first steps after registration.

1. → `GET /me/profile-fields` → the fields asked of **this** person (their live roles decide), on their
   surface, each with control, rules, group, order, and labels in their language.
2. The page draws them with the form renderer it uses elsewhere, fills them from `metadata` in
   `GET /me/profile` ([my-profile.md](my-profile.md)), and saves with `PATCH /me/profile`.
3. → `GET /me/profile-completion` → `{ percent }`: first name, last name, email, and each field they are
   obliged to answer. Optional ones never count.

**Result.** The answers are stored; the bar moves.

**If, and else.**

| What is different                                                                  | The answer                                                                                             | What the person sees                  | What next                                                                                                                                        |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| No fields declared                                                                 | 200, none                                                                                              | Names and email only                  | —                                                                                                                                                |
| An account by phone on an instance without email                                   | The email counts as missing                                                                            | A bar that never reaches 100          | **Dead end**; below                                                                                                                              |
| A retired field                                                                    | It leaves the set; the answer survives in `metadata`                                                   | Nothing                               | —                                                                                                                                                |
| A role given or ended                                                              | The set changes at the next read                                                                       | A new question, perhaps required      | —                                                                                                                                                |
| An answer to a text field that does not match its `config.pattern`                 | 422 `validation.failed`, the field's key in `details.fields` with the message of `field.text.pattern`  | At the field                          | Correct it. The same rule holds wherever the field is answered, the panel's form included                                                        |
| An answer to a text field with a `config.checksum` whose last digit does not check | 422 `validation.failed`, the field's key in `details.fields` with the message of `field.text.checksum` | At the field                          | Correct the digits. Persian and Arabic digits are read, and the number is stored in ASCII digits; the length and the pattern are checked on that |
| A value somebody else has (unique)                                                 | 409 `profile_field.value_taken`                                                                        | Which tells them that somebody has it | —                                                                                                                                                |
| The same in the same instant                                                       | 409 `profile_field.value_taken`, from the index                                                        | The same                              | —                                                                                                                                                |
| `cases` is off                                                                     | 404 on the completion                                                                                  | No bar                                | Hide it                                                                                                                                          |

**What else changes.** Nothing by the reads.

**Order and time.** The percentage is computed on every read; nothing is stored.

**Can it be taken back.** An answer can be cleared, unless required.

## Seen as a product

1. **Fixed (F-290):** `resolveProfileMetadata` checks a taken value against every unique field, active
   or not, since a deactivated one keeps its index, and a write that loses at the index is
   `409 profile_field.value_taken` for the person and the operator alike
   (`src/services/user/profile-fields/values.ts`).
2. **Fixed (F-291):** the admin list's default order is `sortOrder`, then `key`
   (`src/models/user/profile-field.schemas.ts`).
3. **Fixed (F-586):** `enableUnique` calls only the data's own refusal a collision
   (`profile_field.existing_values_collide`); any other failure of the index is rethrown
   (`src/services/user/profile-fields/definitions.service.ts`).
4. **Fixed (F-292):** `countUsersHoldingProfileValue` counts only answers that are not null, so cleared
   answers no longer block the delete (`src/repositories/user/profile-field.repository.ts`).
5. **Fixed (F-066, #356):** a field asked on the operator's form alone (`surfaces` without `profile`) is not in the
   `metadata` of `GET` and `PATCH /me/profile`, switched off or not; its stored value is kept when the person saves
   (`answersForThePerson`, `src/services/user/profile-fields/values.ts`). A field that names no surface is asked of
   both, so the person reads it. The copy of their data a person asks for still holds every answer.
6. Undeclared keys are accepted and stored without limit of their own. Checked. A person can store
   anything, and a later declaration adopts it.
7. No trace of who declared, changed or removed a question. Checked: no audit, no history.
8. The completion bar lives under the `cases` feature, and counts the email on an instance that collects
   none (`src/services/user/profile-fields/completion.ts:45`). Checked.
9. A required field should come with a grace: ask at the next visit, refuse only its own form.
10. Two edits at once lose one: the bag is read, merged and written whole. Checked.

## Operations told here

| Operation                                    | Journey | Scenario document                                                                                     |
| -------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /admin/profile-fields/`                 | J1      | [scenario](../../endpoints/scenarios/admin-profile-fields/GET_admin_profile-fields.md)                |
| `POST /admin/profile-fields/`                | J1      | [scenario](../../endpoints/scenarios/admin-profile-fields/POST_admin_profile-fields.md)               |
| `GET /admin/profile-fields/{id}`             | J2      | [scenario](../../endpoints/scenarios/admin-profile-fields/GET_admin_profile-fields_id.md)             |
| `PATCH /admin/profile-fields/{id}`           | J2      | [scenario](../../endpoints/scenarios/admin-profile-fields/PATCH_admin_profile-fields_id.md)           |
| `POST /admin/profile-fields/{id}/deactivate` | J2      | [scenario](../../endpoints/scenarios/admin-profile-fields/POST_admin_profile-fields_id_deactivate.md) |
| `DELETE /admin/profile-fields/{id}`          | J2      | [scenario](../../endpoints/scenarios/admin-profile-fields/DELETE_admin_profile-fields_id.md)          |
| `GET /me/profile-fields`                     | J3      | [scenario](../../endpoints/scenarios/admin-profile-fields/GET_me_profile-fields.md)                   |
| `GET /me/profile-completion`                 | J3      | [scenario](../../endpoints/scenarios/cases/GET_me_profile_completion.md)                              |
