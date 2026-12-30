# Find and open a person

Somebody writes or calls, and an operator has a name, half a phone number or an order in front of
them. This is how the account is found, opened and, when a list must leave the panel, taken out as a
file.

## Who, and what must be true first

- `users.list` for the list, `users.view` for a person and their addresses, `users.export` for the
  file. `users:manage` and `users:read` both give the three.
- No feature switch: accounts are the kernel's. The counts of submissions are zero where the forms
  module holds none.
- Erased and absorbed accounts are not people any more: they are in no list; opened by id, an absorbed one
  answers 410 and names its survivor.
- **Only for an operator who speaks for the instance** (acting in its own organisation, or holding the permission
  for every organisation): an account is not one organisation's. Anyone else is 403 `user.instance_only`, whatever
  their role grants, and finds their customers at [the people of an organisation](people-of-an-organisation.md) ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  L["GET /admin/users/"] -->|"nothing found"| Z["Empty list: try the last four digits, the outside id, or create"]
  L -->|"a row"| D["GET /admin/users/{id}"]
  L -->|"the same filters"| E["GET /admin/users/export"]
  D -->|"404"| G["Gone: erased or never there"]
  D -->|"410 user.merged"| S["The survivor, by details.mergedIntoId"]
  D --> A["GET /admin/users/{id}/addresses"]
  D --> W["Correct, close, roles, sessions, visit, merge"]
  E --> F["users.csv, and an audit row that says so"]
```

## Journeys

### J1. An operator finds the account of somebody on the phone

**Where they are.** `people.users` in the panel: a table, a search box, filters for panel or
customer, for active or disabled, dates.

1. The list opens → `GET /admin/users/` → twenty rows, newest account first, with a total. A row has
   the email, names, phone, whether it is a customer or an operator (`role`), the status, when the
   email was proved, the last sign-in and the day it was created. For an operator who may read orders it also
   has how many the person has in the acting organisation (`summaries["commerce.orders"].count`). It does not have
   roles, money or the answers to profile fields.
2. They type into the search → `?q=`. The text is looked for anywhere in the email and the two names,
   without case; it must equal an outside identity's `subject` exactly; and it is compared with the
   **end** of the phone number when it is only digits, spaces and `()-.+` and holds at least four
   digits. A leading zero is also tried without it, so a national number finds the stored
   international one [src/repositories/user/user.repository.ts].
3. They narrow → `role`, `status`, `group` (a customer group's id: its members, #349), `createdFrom`/`createdTo`, the same pair for the last update, and
   `dateCalendar=persian` for dates typed in that calendar. Filters and search are joined by AND, and
   the total is counted by the same condition as the rows.
4. They sort by `createdAt`, `email` or `lastLoginAt`, and page with `page` and `pageSize` (at most 100).
5. They open a row: J2.

**Result.** The person is on the screen, or it is known that no living account answers to what was typed.

**If, and else.**

| What is different                             | The answer                                                    | What the person sees          | What next                                                            |
| --------------------------------------------- | ------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------- |
| Three digits of a number                      | 200, searched as text only                                    | Usually nothing               | Say "four digits or more" under the box                              |
| Full name in one box ("first last")           | 200, empty: neither column holds both                         | Nothing                       | Search one half of the name                                          |
| The instance has accounts without an email    | 200, `email: null`                                            | A row named by its phone      | Never use the email as the row's key                                 |
| An unknown filter, `pageSize=500`, a bad sort | 400 with the field                                            | The filter's own message      | Fix the URL; a saved view made by an older panel may hold such a key |
| A page past the end                           | 200, no rows, the right total                                 | An empty page                 | Go to the last page                                                  |
| The person was erased                         | 200, absent by id and by name                                 | Nothing                       | Nothing. That is the promise of an erasure                           |
| The person was merged into another            | 200, absent. Their old email finds nothing if it did not move | Nothing                       | Ask for another identifier; **dead end** if there is none            |
| `users.list` without `users.view`             | 403 on opening the row                                        | A list whose rows do not open | Show the rows as text                                                |

**What else changes.** Nothing. Reading the list is not audited.

**Order and time.** The list is a fresh read; a row may be erased before it is opened (404 in J2).
Rows created while paging by newest shift the pages by one: a person may be seen twice.

**Can it be taken back.** Nothing to take back.

### J2. An operator opens a person and reads the whole of them

**Where they are.** A row of the list, a hit of the global search, or a link from an order.

1. → `GET /admin/users/{id}` → the row of the list and, beside it: language, marketing consent, when
   the phone was proved, the addresses, how many addresses and submissions there are, and the outside
   identities linked to the account (`provider`, its label in the operator's language, `subject`, when
   it was linked, verified and last seen).
   Beside the account, `summaries` says what each module knows, for whoever may read that module's page:
   how many orders, when the last was paid and what was spent, a row per currency, in the acting organisation;
   and what the person's wallets hold, a row per currency.
2. The panel draws tabs and fills each with its own call: roles
   ([roles-of-a-person.md](roles-of-a-person.md)), sessions and activity
   ([sessions-and-activity.md](sessions-and-activity.md)), and from other folders the wallet, tax,
   orders, remarks, labels, timeline and history.
3. The address tab → `GET /admin/users/{id}/addresses` → the same rows, with the map pin and the
   second phone where the person gave them, paged and sorted, the default first; for a book too long for the detail.

**Result.** Everything the account itself holds is on the screen, but for the answers to the profile fields.

**If, and else.**

| What is different                             | The answer                                                         | What the person sees          | What next                                        |
| --------------------------------------------- | ------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------ |
| Erased, or never existed                      | 404 `user.not_found`, the same for the two                         | "This account is not there"   | Deliberate for an erasure                        |
| Absorbed by a merge (a bookmark of yesterday) | 410 `user.merged`, `error.details.mergedIntoId` names the survivor | "Merged into another account" | Open the survivor                                |
| No addresses                                  | 200, an empty list                                                 | "No addresses"                | The operator cannot add one; only the person can |
| The person holds roles                        | The detail does not say so                                         | `role: ADMIN` and no more     | Read the roles tab                               |
| An outside identity of a module that is off   | 200, the label falls back to the provider's key                    | A bare key                    | Still can be unlinked                            |
| The panel is in Persian                       | Labels in Persian, right to left                                   | `subject` left to right       | Isolate it in the line                           |

**What else changes.** Nothing is written and nothing is audited, unlike the session and activity tabs.

**Order and time.** Two operators on one person each see the state of their own read. There is no
version on the record: the later save wins, field by field (see
[create-and-correct-an-account.md](create-and-correct-an-account.md)).

**Can it be taken back.** Nothing to take back.

### J3. An operator takes the list out as a file

**Where they are.** The list, with filters on.

1. They press "Export" → `GET /admin/users/export` with the list's filters → `text/csv`, downloaded as
   `users.csv`. The columns: id, email, first and last name, role, status, whether the email is
   verified, counts of addresses and submissions, the day created, and the phone last.
2. The browser saves the file. The whole filtered set is in it, not the page.

**Result.** A file with the personal data of everybody the filter names, on the operator's computer.

**If, and else.**

| What is different                      | The answer                                                                                    | What the person sees                   | What next                                      |
| -------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------- | ---------------------------------------------- |
| A date filter, a label or a sort is on | 200: every filter of the list applies; `page`, `pageSize` and `sort` are accepted and ignored | The whole filtered set                 | —                                              |
| The thirty-first time in an hour       | 429                                                                                           | "Try again in …"                       | Wait                                           |
| It cannot be recorded who took it      | 503 `transfer.download_not_recorded`                                                          | No file                                | Try again                                      |
| Nothing matches                        | 200, the header row alone                                                                     | An empty table in the spreadsheet      | —                                              |
| A name beginning with `=`              | 200, the cell is neutralised                                                                  | The name as text                       | —                                              |
| A very large instance                  | One answer built in memory, no streaming                                                      | A long wait, perhaps a proxy's timeout | Use the generic exports, which run in a worker |
| The connection is lost half way        | The audit row is already there                                                                | No file                                | Press again: a second row in the log           |
| No step-up, even where it is required  | 200: it is a GET, and the wall stands before changes only                                     | The file                               | A decision to make: see below                  |

**What else changes.** An audit row `bulk_export.taken` with the number of rows and the filters used
(not the page or the sort), written **before** the
answer goes out [src/controllers/user/admin-user.controller.ts].

**Order and time.** The file is the state of one moment. Whoever is erased a second later is still in it.

**Can it be taken back.** No. The file is outside the system, and an erasure does not reach it.

## Seen as a product

1. The detail has no profile answers, so a panel can write `metadata` and cannot show what is stored.
   Either the detail carries it, or the edit screen writes blind. Checked: the admin detail mapper
   returns no `metadata`.
2. The list has no filter for "holds a role", "has no email", "never signed in" or for a profile
   field. "Every operator" is `role=ADMIN`, which is the panel door and not the roles.
3. One search box, and a full name finds nobody. Checked in the list's condition.
4. **Fixed (F-284):** `readUserForAdmin` answers `410 user.merged` with `details.mergedIntoId` for an
   absorbed account, so a bookmark leads to the survivor; writes keep the plain 404
   (`src/services/user/admin-user.service.ts`).
5. **Fixed (F-285):** the export takes every filter the list takes, through the list's own contract, and
   ignores the page and the sort (`src/services/user/admin-user.service.ts`,
   `src/controllers/user/admin-user.controller.ts`).
6. **Fixed (F-583):** the scenario document of the export
   (`docs/endpoints/scenarios/admin-users/GET_admin_users_export.md`) now says that formula cells are
   neutralised and that the export is audited with its row count and filters.
7. The export is the largest disclosure of the panel and the one admin act on people without a
   step-up: the wall is for changes, and this is a read. Decide whether an export is a change.
8. The admin address row drops `userPhoneId`
   (the schema of the admin detail), so an operator reading an address to a courier lacks the contact
   number that the person chose for it. It has `divisionId`, the place that decides the delivery price,
   with `cityName` and `provinceName` in the operator's language.

## Operations told here

| Operation                         | Journey | Scenario document                                                                 |
| --------------------------------- | ------- | --------------------------------------------------------------------------------- |
| `GET /admin/users/`               | J1      | [scenario](../../endpoints/scenarios/admin-users/GET_admin_users.md)              |
| `GET /admin/users/{id}`           | J2      | [scenario](../../endpoints/scenarios/admin-users/GET_admin_users_id.md)           |
| `GET /admin/users/{id}/addresses` | J2      | [scenario](../../endpoints/scenarios/admin-users/GET_admin_users_id_addresses.md) |
| `GET /admin/users/export`         | J3      | [scenario](../../endpoints/scenarios/admin-users/GET_admin_users_export.md)       |
