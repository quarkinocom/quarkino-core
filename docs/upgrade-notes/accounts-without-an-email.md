---
kind: migration
action: none
---

One migration, `20261011133314_users_email_optional`, drops the `NOT NULL` from `users.email`. The
unique index stays and admits any number of accounts without an address; no row is rewritten, and
the statement takes its lock for the length of a catalogue update. Nothing is asked of an instance
that upgrades.

What an account must have is now a setting, `auth_required_identifiers`, in the `auth` group beside
`auth_identifiers` and `auth_methods`: a comma-separated list of `email` and `phone`. It is not
defined on an upgraded instance, and an undefined or unreadable value means `email`, which is what
the schema enforced before. Under that default no door makes or leaves an account without an email,
and no response changes.

Set to `phone` or to `email,phone`:

- The panel's create and edit, the order desk, a customers import and a recipe's `user` step are
  handed the whole account, and are refused unless it has every required identifier
  (`account.email_required`, `account.phone_required`; a row of an import says so on its `phone`
  column).
- A sign-in code and Google prove an email address. They make a new account only where the instance
  requires an email; the account then says what it still lacks in `missingIdentifiers` on
  `GET /me/profile`, and a client asks for it. An existing account always signs in.
- An identifier is removed only while the account is still one the instance allows, and an account
  never ends with neither an email nor a phone (`account.identifier_required`). An operator removes
  an address with `PATCH /admin/users/{id}/email` and `{ "email": null }`.
- Tightening the setting refuses nobody a read. Accounts made before keep working and report what
  they lack.

An account without an email is written to on its phone, or in its inbox. An event that only an
email channel carries is recorded for it as skipped, with the reason. Its data export and its
erasure reach what is linked to the account, and nothing by an address it does not have.

A customers import names a customer by email, and a row with no email by its phone number, so a
list exported from an instance whose accounts have no email imports back. A file carries the Email
column, the Phone column or both. `GET /admin/users/export` carries the phone as its last column.

A customers import used to store a phone cell as it was typed. It now stores E.164, on every
instance, and refuses the row (`transfer.import.customer.invalid_phone`) where the cell cannot be
brought to it. A number written with its country code is accepted as before. A number in its
national form (`0912…`) is completed with the instance's `auth_default_calling_code`; set it before
importing a file of national numbers, since without it each such row is refused. A number an
earlier import stored as typed, exported and imported back unchanged, is left as it is.

For a client the change is one of type: every response that carries a user's email declares it
`string | null` (`docs/api-versioning.md`).
