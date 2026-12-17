---
id: POST /me/security/2fa/enable
auth: user
feature: "—"
test: test/endpoint/account-security/two-factor-enrolment.test.ts
dependsOn:
  - "POST /me/security/2fa/setup"
settings: []
i18n: n/a
notes: "the one response in the system that is SUPPOSED to carry recovery codes — expectNoPii cannot be used verbatim"
perf:
  notBenchable: "one-shot per enrolment; a second call needs a fresh setup, so a load test measures its own fixture"
---

# POST /me/security/2fa/enable — scenarios

- **Auth:** user · **Depends on:** `POST /me/security/2fa/setup` · **Test:** `test/endpoint/account-security/two-factor-enrolment.test.ts`

## What this endpoint is for, and the thing a status code does not describe

It is the moment the account becomes two-factor, and it does three things at once: promotes the
pending secret, seeds the replay guard, and issues the recovery set. S1 asserts all of it from the
rows, because a 200 here that skipped `twoFactorLastStep` would leave the replay guard unseeded and
the first code re-playable.

**The recovery codes are returned exactly once and stored hashed.** S1 proves the second half the
only way that means anything: for each returned code, the stored `codeHash` is _not_ the plaintext
and _is_ its hash. Asserting "the column is not the plaintext" alone would pass for a column storing
some other value entirely.

## 🔴 `expectNoPii` cannot be used verbatim here, and that is not a gap in the helper

`recoveryCodes` is on the shared forbidden-key list, correctly — on every other response it is a leak.
This endpoint and `/2fa/recovery-codes/regenerate` are the two places where handing them over **is**
the contract. So S9 lifts the field out deliberately and runs the depth walk over everything else,
rather than dropping the check for the one response in the system that returns credential material.
The exact key set is asserted alongside, which is the assertion that would catch a field nobody
reviewed being added next to it.

Worth noting for whoever builds the next registry: there is a static sweep over customer-facing
schemas for _internal annotations_ (`test/endpoint/_meta/internal-annotations.test.ts`) and none for
credential keys. One would flag `recoveryCodesResponseSchema` and would want it declared as an
exemption with a reason — which is the pattern this repo already uses everywhere else.

## The half-finished states the happy path never visits

- **A wrong code leaves the enrolment pending, not cancelled** (S4). The authenticator app has
  already stored the entry; throwing the secret away on a typo means starting over and deleting a
  duplicate the person cannot tell apart from the new one.
- **A code valid for somebody else's pending secret is refused** (S5). The secret is read from the
  session's own row, so there is nothing in the request to confuse — asserted anyway, because that is
  a property of where the lookup gets its subject and a refactor could move it.
- **Re-enabling replaces the recovery set** (S10). `enable` also calls `replaceRecoveryCodes`, so
  this is AC2's last clause reached through the other door: codes that accumulated would mean a set
  the owner believes is gone.

## The lenses

- **customer** — the codes are shown once and never again. Everything about the response shape is
  downstream of that.
- **ux** — 🔴 S4 is the scenario a real person hits. It is a typo, and the product's answer must not
  be "start again".
- **security** — the owner is notified (S2). Somebody enrolling a factor on this account is a security
  event whether or not it was the owner who did it.
- **operator / super-admin / ui** — nothing.

| #   | Given / When                                         | Then                                                                                                                                                                                          | Class                      |
| --- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | a live code for the pending secret                   | 200 `{ recoveryCodes }`; **round-trip** — pending cleared, secret active and decrypting to the enrolled one, `enabledAt` and `twoFactorLastStep` set, every code stored **hashed** and unused | happy 200 · **round-trip** |
| S2  | any success                                          | `auth.2fa_enabled` raised to the owner                                                                                                                                                        | happy 200                  |
| S3  | enable with no setup first                           | 400; nothing enabled                                                                                                                                                                          | negative                   |
| S4  | 🔴 a _different_ failure: a wrong code               | 400; 2FA still off but the **pending secret survives**, and the right code still works afterwards                                                                                             | negative · **round-trip**  |
| S5  | 🔴 a code valid for another account's pending secret | 400; nothing enabled                                                                                                                                                                          | security · ownership       |
| S6  | body with no `code`                                  | 400 `REQUEST_VALIDATION` naming `code`                                                                                                                                                        | validation                 |
| S7  | body with an unknown field                           | 400 — the body is closed                                                                                                                                                                      | validation                 |
| S8  | no credentials, malformed body                       | 401 with **no** `details.fields` — the guard runs in `onRequest`, ahead of validation                                                                                                         | unauth                     |
| S9  | 🔴 any success body                                  | exactly `["recoveryCodes"]`; no other credential material at any depth; the secret is not echoed                                                                                              | pii                        |
| S10 | 🔴 enrolling a second time                           | the first set is gone, not appended to                                                                                                                                                        | **round-trip**             |
| S11 | 🔴 an account with a second factor on, no step-up    | 403 `STEP_UP_REQUIRED`; nothing is replaced (F-006)                                                                                                                                           | forbidden                  |

**Not applicable:** `forbidden` — no capability. `notfound` — no id or slug. `list`, `locale`,
`feature-gate` — no collection, no translatable content, no flag. `conflict` — the double-enrol case
is S10. `ratelimit` — none; it is gated by needing a live code for a secret only this account holds.
