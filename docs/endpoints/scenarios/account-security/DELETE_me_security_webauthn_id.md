---
id: DELETE /me/security/webauthn/{id}
auth: user
feature: "—"
test: test/endpoint/account-security/webauthn-credentials.test.ts
dependsOn:
  - "GET /me/security/webauthn"
settings: []
i18n: n/a
notes: "AC4 answered: removing the LAST passkey leaves the account reachable — asserted by signing in again"
perf:
  notBenchable: "destroys the row it needs; each run must re-seed a credential first"
---

# DELETE /me/security/webauthn/{id} — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/webauthn-credentials.test.ts`

## What this endpoint is for, and the thing a status code does not describe

A hard delete, scoped in the `WHERE`. `deleteWebAuthnCredentialForUser(id, userId)` returns a count,
and a count of zero is the 404 — so **a stranger's id and a non-existent id are indistinguishable**,
which is both the correct refusal and the correct non-answer. S2 and S3 are the same status reached
two ways, and S3 additionally asserts the other account's key **survives**: a 404 that had already
deleted the row would be the worst possible combination.

## 🔴 AC4, answered by signing in rather than by counting

The criterion asks whether removing the last passkey while TOTP is off leaves the account with a
usable factor "rather than silently unauthenticatable". It does, and S6 proves it the only way that
means anything — by driving a real sign-in on both sides of the delete:

|                                 | first factor alone       |
| ------------------------------- | ------------------------ |
| **before**, holding one passkey | challenged, no session   |
| **after** the delete            | signs in, session issued |

`userRequiresSecondFactor` counts passkeys, so removing the last one takes the account back to
single-factor and the one-time code alone is enough. A row count would have proved the removal and
said nothing about the consequence, which is the whole question.

**The danger AC4 imagined is not where the danger is.** The unrecoverable case is the _opposite_
one — an account that still **has** its only passkey and has lost the device. It has no recovery
codes, cannot be issued any, and cannot present one at login. That is **#856**, and this endpoint is
the door it cannot reach: removing the passkey would fix everything, and it needs a session to do it.

## The lenses

- **customer** — one fewer key, and the list agrees immediately (S1 reads it back through `GET`).
- **ux** — 🔴 a person removing a key expects to still be able to get in. S6 is that expectation
  written down.
- **security** — S3 (another account's key survives) and S4 (unauthenticated deletes nothing) are the
  two that matter. S5 covers the double-submit: a repeat is a clean 404, never a 500.
- **operator** — an operator cannot remove somebody else's key here; that is `/admin/users`.
- **super-admin / ui** — nothing.

| #   | Given / When                                      | Then                                                                                         | Class                      |
| --- | ------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | one of two keys                                   | 200; **round-trip** — the row is gone and `GET /me/security/webauthn` returns only the other | happy 200 · **round-trip** |
| S2  | an id that does not exist                         | 404 in the standard envelope                                                                 | notfound                   |
| S3  | 🔴 a _different_ input: another account's real id | 404 — and that key still exists afterwards                                                   | ownership · notfound       |
| S4  | no credentials                                    | 401; the key is untouched                                                                    | unauth                     |
| S5  | the same id twice                                 | 200 then 404 — never a 500                                                                   | conflict (idempotency)     |
| S6  | 🔴 the account's **last** passkey, TOTP off       | 200; and the one-time code alone now completes a sign-in that was challenged before          | **round-trip**             |
| S7  | any success body                                  | `{ message }` only; no credential material                                                   | pii                        |
| S8  | 🔴 no step-up                                     | 403 `STEP_UP_REQUIRED`; the key survives (F-009)                                             | forbidden                  |
| S9  | a removal                                         | audited `account.passkey.remove`, and the owner is told `auth.passkey_removed` (F-009)       | audit                      |

**Not applicable:** `forbidden` — no capability; everyone may remove their own key, so there is no
actor who is authenticated and refused. `validation` — no body. `list`, `locale`, `feature-gate` — no
collection, no translatable content, no flag. `ratelimit` — none.
