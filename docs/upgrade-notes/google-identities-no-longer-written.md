---
kind: migration
action: none
---

Nothing writes `google_identities` any more: a Google sign-in, a refresh of what Google said and a
person removing their link all touch `external_identities` alone. This is the second step of the
move that `google-identities-are-outside-identities` began; the table stays, unread, and a release
after this one drops it. No migration runs and nothing is asked of an instance.

**Rolling back.** `1.0.0-rc.1` reads `external_identities` only, so it signs in every link, the ones
made after this release included. The old table holds only the rows made before the upgrade; a link
removed or refreshed since is not reflected there, and nothing reads it.

Anything outside this codebase that reads `google_identities` must read `external_identities`
(`provider = 'google'`, `subject` is Google's `sub`) from now on.
