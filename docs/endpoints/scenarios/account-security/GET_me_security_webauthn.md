---
id: GET /me/security/webauthn
auth: user
feature: "—"
test: test/endpoint/account-security/webauthn-credentials.test.ts
dependsOn:
  - "POST /me/security/webauthn/register/verify"
settings: []
i18n: n/a
notes: "the `id` here is the ROW id, which is what DELETE takes — not the authenticator's credentialId"
---

# GET /me/security/webauthn — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/webauthn-credentials.test.ts`

## What this endpoint is for, and the thing a status code does not describe

It is the list the person removes a key from, so its most load-bearing field is the one nobody looks
at: **`id` is the row id, not the authenticator's `credentialId`.** The two are both opaque strings
and the wrong one makes every delete a 404 — a failure that looks like a permissions problem and is
not. S2 asserts the returned ids against the database rows for exactly that reason.

**The empty set is `{ credentials: [] }`, not an absent field** (S1). The screen renders "no passkeys
yet" from it, and a missing key makes a client choose between crashing and inventing a default.

The `publicKey` and the `credentialId` are both absent from the response (S5). Neither is a secret in
the cryptographic sense — the public key is public by definition — but neither is any use to a client
either, and a `credentialId` in a body is a stable per-account identifier that would otherwise leak
into logs and analytics for no benefit.

## The lenses

- **customer** — labels and transports are what makes one row distinguishable from another. Without
  them a person with two keys is choosing at random which to revoke.
- **ux** — an unlabelled key comes back with `label: null`, so the client can render "Unnamed key"
  rather than a blank.
- **security** — 🔴 S4: the list is scoped in the query by `userId`, so another account's keys are not
  filtered out afterwards, they are never fetched. Asserted with two real actors.
- **operator / super-admin / ui** — nothing; no admin surface.

| #   | Given / When                                            | Then                                                                           | Class            |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------- |
| S1  | an account with no passkeys                             | 200 `{ credentials: [] }` — the **empty set**, present and empty               | happy 200 · list |
| S2  | a _different_ input: two keys, one labelled and one not | 200 with both, their labels, and ids that match the **row** ids `DELETE` takes | happy 200        |
| S3  | no credentials                                          | 401 `UNAUTHORIZED`                                                             | unauth           |
| S4  | 🔴 two accounts each holding a key                      | each sees exactly its own                                                      | ownership        |
| S5  | 🔴 any success body                                     | no credential material, no `publicKey`, no `credentialId`                      | pii              |

**Not applicable:** `forbidden` — no capability; everyone may read their own keys. `notfound`,
`validation` — no id and no query. `round-trip` — a read, and the write's round-trip is asserted in
`register/verify` S1. `conflict`, `locale`, `feature-gate` — no write, no translatable content, no
flag. `list` pagination — the collection is bounded by how many authenticators a person owns, so it
is unpaginated by design and carries no `total`/`page`/`pageSize`; the empty-set half of the class is
S1. `ratelimit` — none.
