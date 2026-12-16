---
kind: migration
action: none
---

One migration, `20261013050928_google_identities_into_external_identities`, copies every row of
`google_identities` into `external_identities` under the provider `google`: one `INSERT … SELECT`
over the old table, a count of the rows that have no copy, and `ANALYZE`. It changes no column and
drops nothing, so the previous release runs on the upgraded database as it did.

Signing in with Google answers what it answered. What changed is where the link is kept: the door
reads `external_identities` and nothing else, and for this release it still writes
`google_identities` as well, which is all the previous release reads. An instance rolled back to
the previous release therefore signs in everybody who has a Google link, the links made after the
upgrade included. The old table is no longer written in the release after this one and is dropped
in the one after that.

What an operator should know:

- **If the migration fails**, it says how many rows of `google_identities` have no copy. Nothing
  before this release writes a row the copy cannot place, so none is expected; what was copied
  stays. Find the rows (below), resolve them, mark the migration rolled back
  (`npx --no prisma migrate resolve --rolled-back 20261013050928_google_identities_into_external_identities`)
  and run the upgrade again: the copy skips what it already copied.

  ```sql
  SELECT g.* FROM google_identities g
   WHERE NOT EXISTS (SELECT 1 FROM external_identities e
                      WHERE e.provider = 'google' AND e.subject = g.google_sub
                        AND e.user_id = g.user_id);
  ```

- **After a rollback and a second upgrade**, a Google link the previous release made in between is
  in `google_identities` only, and the migration does not run twice. Such a person is found by
  their address at the next Google sign-in and linked again. To copy those links instead, run the
  migration's `INSERT` statement by hand: it is written to be run again.
- **A person can now remove their Google link** (`DELETE /me/identities/google`) and sees it among
  their identities (`GET /me/identities`); the user detail of the back office lists it with its
  subject, and the user search finds a person by it. An account holding a Google link counts as
  holding an outside identity, so it may give up an email address the instance does not require.
- **`auth_identity_providers_creating_accounts` does not concern Google.** A first Google sign-in
  makes an account by the address Google verified, as before, whatever that list holds.
- An address whose account already has another Google account linked is refused with 401
  `auth.invalid_or_expired_google_credential`. The previous release answered 500 there.
- The personal-data export shows the link as the `google` line of `signIn`, as before, and now also
  in `identities` with Google's id for the person.
