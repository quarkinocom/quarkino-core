---
kind: migration
action: none
---

One migration, `20261012163942_external_identities`, creates two empty tables (M81 T81.11). No
existing row is read or rewritten, and nothing is asked of an instance that upgrades.

- `external_identities`: a person as another system knows them, by a provider's key and that
  system's own id for the person. `(provider, subject)` and `(user_id, provider)` are unique. Rows
  go with the account (`ON DELETE CASCADE`), are exported in a new `identities` section of a
  person's data export, and are deleted by an erasure.
- `session_handoffs`: single-use codes a module asks for and a client exchanges for a session at
  `POST /auth/handoff`. Only a code's SHA-256 is stored. Rows are purged seven days after they were
  written (the purge job `session_handoffs`).

**Nothing opens by itself.** No module shipped in this release declares an identity provider, so no
identity can be written and no hand-off code can be issued until one is composed. When one is, it
still makes no account until an operator lists its key in the setting
`auth_identity_providers_creating_accounts` (group `auth`, comma-separated provider keys, absent by
default). `docs/identities.md` is the page.

**What is new for a client.** Three operations, all `experimental`: `POST /auth/handoff`,
`GET /me/identities` and `DELETE /me/identities/{provider}`. `GET /admin/users/{id}` and the other
operations that answer a user's detail gain `identities`, a list that is empty for every existing
account. The `q` of `GET /admin/users` and the panel's search also match an identity's subject,
exactly.

**What changes for an existing account.** Nothing. The rule "an account keeps at least one of an
email address and a phone number" now also counts an outside identity, which no existing account
has.

**A session hand-off is for customers.** `identityApi.createSessionHandoff` refuses an account that
holds a role (`identity.handoff_role_holder`), and `POST /auth/handoff` answers a code of such an
account `401 auth.handoff_invalid`, as it answers a spent one (the M81 review's A5). An operator
signs in to the web at the panel's own door.

**A closed registration is closed to an outside identity too.** With `auth_registration_open` off,
`identityApi.signIn` makes no account for a new subject, whatever
`auth_identity_providers_creating_accounts` lists, and refuses with the 403
`identity.account_creation_closed` it answers for a provider that is not listed (the M81 review's
Q1). An account that exists still signs in. Nothing to do on an instance that left the setting
alone: it is on by default.
