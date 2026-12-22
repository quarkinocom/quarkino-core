---
id: DELETE /me/identities/{provider}
auth: user
feature: "—"
test: test/endpoint/account/identities.test.ts
dependsOn:
  - GET /me/identities
settings:
  - auth_required_identifiers
i18n: error messages only
notes: "M81 T81.11. Takes one outside identity off the account. 🔴 409 `identity.last_identifier` where the account has no email, no phone and no other identity. The row is found by the SESSION's account and the provider: there is no id in the path that could be somebody else's."
---

# DELETE /me/identities/{provider} — unlink one

- **Auth:** user
- **Test:** `test/endpoint/account/identities.test.ts`

Removes the account's identity of one provider and answers what is left, in the shape of
`GET /me/identities`.

## 🔴 The last thing an account is reached by is not removed

An account keeps at least one of an email address, a phone number and an outside identity. One with
none of the three can be neither written to nor signed in to by anything it remembers. A person who
arrived through a messenger and never added an address or a number has exactly one, and removing it
would be deleting the account without saying so: 409 `identity.last_identifier`, and the message
says what to do first (S3). The count and the removal run in one transaction that locks the
account's row, so two removals of an account's last two identities are decided one after the other.

An email address or a phone number counts only where the door it opens is switched on: by emailed
or texted code (`auth_methods` has `otp` and `auth_otp_identifiers` names it), or by password for a
person who has one. A phone number on an instance that signs in by email codes alone is not a way in,
and an account whose only other thing is that number is still refused (F-271).

This is not the instance's `auth_required_identifiers`. That setting says what an account SHOULD
have and is reported as `missingIdentifiers`; this rule is what an account cannot be without.

## Whose identity

The path names a provider, not a row. The row is looked for under the session's account, so a
provider only somebody else has an identity of is 404 `identity.not_linked`, the same answer as a
provider nobody has and one nobody declares (S2). A provider whose module is no longer composed can
still be unlinked: a person is not left holding a link to something that was removed.

## Not behind a step-up

Removing a way into an account is the safe direction, as cancelling a phone change is. What it must
not do is remove the last one, and that is the 409.

## The lenses

- **ux**: a 409 that only says no would be a dead end. The message names the two things that unblock
  it, and `PATCH /me/profile` is where both are added.
- **customer**: the audit entry names the provider and never the subject.
- **operator**: an operator has no unlink of their own in this task; the kernel's function takes an
  actor for when one is added.

| #   | Given / When                                                                | Then                                                                                 | Class      |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------- |
| S1  | an account with two identities removes one                                  | 200 with the one that is left; the row is gone; one audit entry, acted by the person | round-trip |
| S2  | 🔴 a provider only ANOTHER person has an identity of; one nobody has (AC13) | 404 `identity.not_linked` each; the other person's rows stand                        | ownership  |
| S3  | 🔴 the account's only identifier (AC9); then the same with an email address | 409 `identity.last_identifier`, the row stands; then 200 and the row is gone         | conflict   |
| S4  | a provider that is not a key; no cookie                                     | 400 `REQUEST_VALIDATION`; 401; nothing removed                                       | validation |
| S5  | a second input: the other of two identities (S3's second half)              | 200                                                                                  | happy      |

**Not applicable:** `forbidden` (S2 is the refusal; there is no capability on a person's own
identities), `notfound` (S2), `feature-gate`, `locale`, `pii` (the answer is `GET /me/identities`'s,
whose S1 is the leak assertion), `list`, `ratelimit` (not rate-limited: it spends nothing and
removes access).
