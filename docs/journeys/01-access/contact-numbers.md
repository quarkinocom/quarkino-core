# Contact numbers

An account holder keeps the phone numbers they can be called on, with one as the main one. These are not
the number they sign in with, and nothing here proves a number.

## Who, and what must be true first

- An account holder with a session, customer or administrator.
- Nothing else: no step-up, no feature, no limit on how many.
- The number somebody **signs in** with is on the profile and is changed there, by proof (02-people).

## The map

```mermaid
stateDiagram-v2
  [*] --> Primary: first number added
  [*] --> Other: later number added
  Other --> Primary: make primary
  Primary --> Other: another becomes primary
  Other --> [*]: deleted
  Primary --> [*]: deleted, the oldest other becomes primary
```

## Journeys

### J1. Somebody adds a number, then makes another the main one

**Where they are.** My account, phone numbers: `GET /me/phones/` (paged), the main one first. Empty list:
"no number yet", never a 404.

1. They type a number with its country code and a label ("Work"). `POST /me/phones/` with `{ number,
label, isPrimary }`. 201 `{ phone }` with the cleaned number; `verifiedAt` is always null.
2. The first one is the main one, whatever was sent. A later one is main only with `isPrimary: true`.
3. "Make main" on another: `POST /me/phones/{id}/primary`. 200 `{ phone }`; the screen reads the list
   again, because another row changed.

**Result.** Exactly one main number.

**If, and else.**

| What is different                                           | Answer                                                                                               | What the person sees                    | Next                                     |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------- |
| No country code (`0912…`)                                   | accepted, completed with `auth_default_calling_code`; 400 `contact.phone_malformed` when none is set | The full number                         | Nothing                                  |
| Too short, letters, Persian digits                          | 400 `contact.phone_malformed`                                                                        | "Begin with + and the country"          | The screen should turn digits into Latin |
| `00` at the start, spaces, brackets, dashes                 | accepted and cleaned                                                                                 | The clean form                          | Nothing                                  |
| Under 6 or over 32 characters, label over 50, unknown field | 400 `REQUEST_VALIDATION`                                                                             | Box marked                              | Fix                                      |
| They have it already                                        | 400 `contact.phone_duplicate`                                                                        | "Already on your list"                  | Nothing                                  |
| Somebody else has it                                        | accepted                                                                                             | Nothing                                 | A shared home phone is fine              |
| The same add twice at one moment                            | one 201, the other 400 `contact.phone_duplicate`                                                     | "Already on your list"                  | Read again                               |
| "Make main" on the main one                                 | 200, same                                                                                            | Nothing                                 | Nothing                                  |
| Deleted in another tab                                      | 404 `contact.phone_not_found`                                                                        | The row goes                            | Read again                               |
| Another person's id                                         | 404 `contact.phone_not_found`                                                                        | The same                                | Nothing                                  |
| Session ran out with the form filled                        | 401 `auth.access_expired` or `auth.missing_or_invalid_access_token`                                  | One refresh, form kept                  | Repeat                                   |
| A read-only support visit                                   | 403 `auth.a_support_session_may_not_do_this`                                                         | "Not during a visit"                    | Leave                                    |
| An ordinary support visit                                   | accepted                                                                                             | Support may keep numbers for a customer | No audit line is written by these routes |

**What else changes.** Nothing: no message, no audit line, no notice. The number is not used to sign in
and no code is sent to it.

**Order and time.** The main one is moved by one statement over all rows, so two at once end with one.

**Can it be taken back.** J2.

### J2. Somebody corrects or removes a number

**Where they are.** The same list.

1. "Edit": `PATCH /me/phones/{id}` with any of `number`, `label`, `isPrimary` (at least one). 200.
2. "Delete": `DELETE /me/phones/{id}`. 204. If it was the main one, the oldest other becomes main.

**Result.** Addresses that named the deleted number stay, without a number.

**If, and else.**

| What is different                        | Answer                                                        | What the person sees         | Next              |
| ---------------------------------------- | ------------------------------------------------------------- | ---------------------------- | ----------------- |
| `isPrimary: false` on the main one       | 200, still main                                               | Looks refused without a word | Make another main |
| An empty body                            | 400 `REQUEST_VALIDATION`                                      | A screen's bug               | Send a field      |
| Changed to one they have                 | 400 `contact.phone_duplicate`                                 | "Already on your list"       | Delete one        |
| Malformed                                | 400 `contact.phone_malformed`                                 | As J1                        | Fix               |
| Second click on delete                   | 404 `contact.phone_not_found`                                 | Treated as done              | Nothing           |
| The last one                             | 204, empty list                                               | "No number yet"              | Add               |
| An address of an order under way used it | 204; the order keeps its copy or not: _unverified_, 12-buying | Nothing                      | Nothing           |
| Lost network after the 204               | 404 on the repeat                                             | Treated as done              | Nothing           |

**What else changes.** `userPhoneId` of addresses becomes null.

**Order and time.** The edit of the number and the move of the main flag are two writes; the delete and
the promotion too. Between them a list can show no main number.

**Can it be taken back.** Add it again; addresses must be pointed at it again by hand.

## Seen as a product

1. `contact.phone_malformed` and `contact.phone_duplicate` are 400, while the sign-in's own malformed
   identifier is 422: a form cannot treat them alike. (checked in code)
2. **Fixed (F-269):** `addPhone` and `editPhone` answer a unique violation of a race as 400
   `contact.phone_duplicate`, and `removePhone` answers a delete that removed nothing as 404
   `contact.phone_not_found` (`src/services/account/user-phone.service.ts`).
3. **Fixed (F-270):** `normaliseOrRefuse` calls `completePhoneNumber` with `auth_default_calling_code`, as
   the sign-in door does, so a national number is good in both boxes
   (`src/services/account/user-phone.service.ts`).
4. `verifiedAt` is exposed and can never be set. Open question: a "confirm by text" step, or hide it?
5. Deleting tells nobody which addresses lose their number. The screen cannot ask beforehand. (checked in code)

## Operations told here

| Operation                      | Journey | Scenario document                                                          |
| ------------------------------ | ------- | -------------------------------------------------------------------------- |
| `GET /me/phones/`              | J1      | [scenario](../../endpoints/scenarios/profile/GET_me_phones.md)             |
| `POST /me/phones/`             | J1      | [scenario](../../endpoints/scenarios/profile/POST_me_phones.md)            |
| `POST /me/phones/{id}/primary` | J1      | [scenario](../../endpoints/scenarios/profile/POST_me_phones_id_primary.md) |
| `PATCH /me/phones/{id}`        | J2      | [scenario](../../endpoints/scenarios/profile/PATCH_me_phones_id.md)        |
| `DELETE /me/phones/{id}`       | J2      | [scenario](../../endpoints/scenarios/profile/DELETE_me_phones_id.md)       |
