# People and profiles

An account is one person: an identifier or two (email, phone), a name, the answers to the questions
the instance asks, an address book, a tax profile, perhaps a public face, perhaps roles. This folder
tells everything that is done **to** that account: by the person on the storefront, by an operator in
the panel, and by the clock. Signing in is the folder before it; what the person buys, writes or
sends is in the folders after it.

## Who takes part

| Who              | What they do here                                                                       | What opens it                                                                                                                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visitor          | Reads a public profile                                                                  | The `public_profiles` switch                                                                                                                                                                                     |
| Signed-in person | Keeps the profile, addresses, tax data, preferences, tour; asks for a copy of the data  | A live session; a fresh proof of identity for the email, the phone and the copy                                                                                                                                  |
| Support operator | Finds a person, corrects the account, ends sessions, looks at the site as the person    | `users.list/view/edit/block/destroy/create/export`, `impersonation.create`, `impersonation.readonly.create`. `users:manage` gives all `users.*` and `roles.*`; `users:read` gives the reading actions of `users` |
| Role manager     | Gives and takes roles                                                                   | `roles.view`, `roles.permit`                                                                                                                                                                                     |
| Merge operator   | Makes one account of two                                                                | `user_merges.create` (capability `users:merge`, reached by no other grant) and a fresh step-up                                                                                                                   |
| Instance owner   | Declares the profile fields, reads the retention report                                 | `profile_fields.create/edit/destroy`, `settings:manage`                                                                                                                                                          |
| Supervisor       | Reads what support did in somebody's account                                            | `audit.list`, `audit.view`                                                                                                                                                                                       |
| The system       | Builds and deletes data copies, deletes postponed documents, purges tables by their age | Queues and schedules, whatever the switches say                                                                                                                                                                  |

**An account is the instance's.** Whoever acts for one organisation is 403 `user.instance_only` on `/admin/users` and all under
it, and has [the people of their organisation](people-of-an-organisation.md) instead.

Rank is a second gate on most operator acts. Where an account holds a live role grant, the operator
must outrank **every** role it holds, strictly: a peer is refused as a senior is, with 403
`role.cannot_act_on_role_at_or_above_your_level` [src/services/authz/guards.ts]. The grants are read,
not the account's panel flag, so a demoted senior is still protected. An account without a role is
anybody's who holds the permission.

## The map of the features

```mermaid
flowchart TD
  F["Find and open a person"] --> C["Create and correct an account"]
  F --> X["Close, reopen, erase"]
  F --> R["Roles of a person"]
  F --> S["Sessions and activity"]
  F --> V["Support visits"]
  F --> M["Merge two accounts"]
  PF["Profile fields"] --> MP["My profile"]
  PF --> C
  MP --> H["My home: dashboard, tour, preferences"]
  MP --> A["Address book"]
  MP --> T["Tax profile"]
  MP --> P["Public profile"]
  MP --> D["A copy of my data"]
  X --> D
  M --> X
  C --> S
  V -.->|"acts as the person inside"| MP
```

## The states an account moves through

```mermaid
stateDiagram-v2
  [*] --> Active: first sign-in or POST /admin/users/
  Active --> Disabled: deactivate
  Disabled --> Active: activate
  Active --> Operator: promoted, password set for them
  Operator --> Active: demoted, grants kept
  Operator --> FirstPassword: first sign-in
  FirstPassword --> Operator: password changed
  Active --> Tombstone: erased
  Disabled --> Tombstone: erased
  Active --> Absorbed: merged into another
  Tombstone --> [*]
  Absorbed --> Tombstone: the survivor is erased
```

The smaller records: an email or phone change is none, pending, or lapsed (24 hours, 15 minutes); a
data copy is PENDING, BUILDING (shown to the person as PENDING), READY, FAILED or EXPIRED; a postponed
erasure is PENDING, overdue, or DISCHARGED; a public profile is PENDING, APPROVED or REJECTED, and
public or hidden; a profile field is active or not; a role grant is open-ended, dated, or expired.

## Answers that are the same on every screen here

The journeys name only what is particular to the act. These can meet any of them:

| When                                                  | Answer                                                                                                                     | What the screen does                                                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| No session, or one that was ended                     | 401 `auth.missing_or_invalid_access_token`                                                                                 | Try one refresh, then sign in again, keep what was typed                                                                 |
| The access token is older than its 15 minutes         | 401 `auth.access_expired`                                                                                                  | Refresh, then repeat the call. The only 401 for which a repeat is right                                                  |
| The account was disabled or erased a moment ago       | 401 on `/me`, 403 `auth.administrator_access_required` on `/admin`                                                         | Sign out. Nobody tells the person why (see [close-reopen-and-erase-an-account.md](close-reopen-and-erase-an-account.md)) |
| A cookie and an `Authorization` header together       | 400 `auth.two_transports`                                                                                                  | A client bug, never a person's                                                                                           |
| An operator with a password somebody else set         | `auth.password_change_required`                                                                                            | Nothing else opens until the password is changed                                                                         |
| The permission is missing                             | 403 `auth.you_do_not_have_permission_to`                                                                                   | The control should not have been shown                                                                                   |
| An admin change without recent proof of identity      | 403 code `STEP_UP_REQUIRED`, on roles whose second-factor policy is `required`; always on the merge and the support visits | Ask for the proof, repeat the call with the same body                                                                    |
| A support visit on `/admin`                           | 403 `auth.support_session_cannot_use_the_admin_area`                                                                       | End the visit                                                                                                            |
| The module or feature is off                          | 404, as if the route did not exist                                                                                         | Leave the entry out of the menu                                                                                          |
| An unknown body or query key, a wrong type            | 400 code `REQUEST_VALIDATION`, `details.fields`                                                                            | The message beside its input                                                                                             |
| Too many requests                                     | 429, `Retry-After` and `details.retryAfterSeconds`                                                                         | Disable the button for that long                                                                                         |
| Another change holds the administrator floor too long | 503 `authz.administrators_busy`                                                                                            | Try again in a moment; nothing was written                                                                               |
| A database conflict that the service did not catch    | 500                                                                                                                        | Nothing useful; see the **Found** items                                                                                  |

Messages come in the language of the request (a 429 in the language of the header). A panel shown right to
left changes layout only: ids, emails, phone numbers, handles, VAT ids and export file names stay
left to right inside the line.

## Files

- [find-and-open-a-person.md](find-and-open-a-person.md): the list, the search, the file, the detail, the address book seen from the panel
- [people-of-an-organisation.md](people-of-an-organisation.md): who dealt with one organisation, for its own operators
- [create-and-correct-an-account.md](create-and-correct-an-account.md): a new account, its name, phone, answers and email, an outside identity, a wrong address
- [close-reopen-and-erase-an-account.md](close-reopen-and-erase-an-account.md): deactivate, activate, erase
- [roles-of-a-person.md](roles-of-a-person.md): the panel door, the roles behind it, the end date of a grant
- [sessions-and-activity.md](sessions-and-activity.md): where a person is signed in and what happened
- [support-visits.md](support-visits.md): looking at the site as somebody, and who reads about it later
- [merge-two-accounts.md](merge-two-accounts.md): one person, two accounts
- [profile-fields.md](profile-fields.md): the questions an instance asks, and how far a person got
- [my-profile.md](my-profile.md): name, language, consent, email and phone
- [address-book.md](address-book.md): a person's addresses
- [my-home.md](my-home.md): the dashboard, the tour, the preferences
- [public-profile.md](public-profile.md): a public face
- [tax-profile.md](tax-profile.md): business data and the VAT id
- [privacy-and-retention.md](privacy-and-retention.md): a copy of my data, the privacy desk, what is deleted by age

## Neighbours

The folders are listed in [the parent](../README.md). [01-access](../01-access/README.md) signs a person in and owns the
step-up, the second factor, the person's own sessions and the end of a support visit. [03-governance](../03-governance/README.md)
owns the roles themselves, the audit log, remarks, labels and field history. [04-instance](../04-instance/README.md) owns the
settings and the feature switches named here. `08-engagement` moderates public profiles, `11-order-desk`
and [13-money](../13-money/README.md) hold the orders and the wallet that an erasure keeps, `14-messaging` owns channels,
templates and the notification preferences, `15-data-support` the exports, and `03-governance` the bulk actions, that
run the same services as these screens.
