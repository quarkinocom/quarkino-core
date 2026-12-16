---
id: POST /me/security/2fa/recovery-codes/regenerate
auth: user
feature: "—"
test: test/endpoint/account-security/two-factor-management.test.ts
dependsOn:
  - "POST /me/security/2fa/enable"
settings: []
i18n: n/a
notes: "🔴 refuses a passkey-only account (#856) — it checks twoFactorSecret, which those accounts do not have"
perf:
  notBenchable: "replaces the whole recovery set per call and needs a live factor as the proof"
---

# POST /me/security/2fa/recovery-codes/regenerate — scenarios

- **Auth:** user, plus the same proof `disable` requires · **Test:** `test/endpoint/account-security/two-factor-management.test.ts`

## What this endpoint is for, and the thing a status code does not describe

It exists for the person who has used most of their codes, or printed them somewhere they regret.
The contract is **replace**, not add — and the only assertion that can tell those apart is
behavioural. S1 does both halves: the old hashes are gone from the table, **and** an old code
presented afterwards as the proof is refused. Counting rows would pass just as well if the old set
were sitting there alongside the new one, which is exactly the bug AC2's last clause is about.

The proof gate is shared with `disable` (`assertSecondFactor`), so a valid current TOTP or an unused
recovery code, plus the password where the account has one. That means a recovery code can be spent
to mint a fresh set — S2 — which is the case a person with a lost authenticator actually needs.

## 🔴 The endpoint refuses the accounts that most need it

`assertSecondFactor` opens with `if (!user.twoFactorEnabledAt || !user.twoFactorSecret) throw
security.2fa_not_enabled`. A **passkey-only** account has neither field set, so the endpoint that
exists to hand out recovery codes tells it two-factor is not enabled — while the login flow demands a
second factor from it on every sign-in.

That is one of the five guards composing into **#856**: a passkey-only account has no recovery codes,
cannot be issued any here, cannot present one at login because that branch is guarded on the same
field, and cannot remove the passkey without a session. One lost device ends the account. Recorded
here rather than only on the issue, because this endpoint is where the fix most naturally lands.

## The lenses

- **customer** — the codes are shown once. Same as enrolment, and the same one-shot response shape.
- **ux** — 🔴 the person this endpoint is for is often mid-crisis, and #856 is them being told the
  thing they are trying to fix does not apply to them.
- **security** — S3 proves the new set is stored hashed and unused; S4 proves a failed attempt does
  not destroy the set the person still depends on.
- **operator / super-admin / ui** — nothing.

| #   | Given / When                                              | Then                                                                                                                    | Class                      |
| --- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | 🔴 a live TOTP                                            | 200; **round-trip** — old hashes gone, **and** an old code is refused as a proof afterwards while a new one is accepted | happy 200 · **round-trip** |
| S2  | a _different_ input: an unused recovery code as the proof | 200                                                                                                                     | happy 200                  |
| S3  | 🔴 any success                                            | every new code stored **hashed** and unused                                                                             | **round-trip**             |
| S4  | a wrong code                                              | 400; the existing set survives intact                                                                                   | negative · **round-trip**  |
| S5  | an account with no 2FA                                    | 400                                                                                                                     | negative                   |
| S6  | no credentials                                            | 401 `UNAUTHORIZED`                                                                                                      | unauth                     |
| S7  | body with no `code`                                       | 400 `REQUEST_VALIDATION` naming `code`                                                                                  | validation                 |
| S8  | 🔴 two enrolled accounts, one regenerating                | the other's set is untouched                                                                                            | ownership                  |
| S9  | any success body                                          | exactly `["recoveryCodes"]` — the same deliberate `expectNoPii` exception as `/2fa/enable` S9                           | pii                        |

**Not applicable:** `forbidden` — no capability. `notfound` — no id or slug. `list`, `locale`,
`feature-gate` — no collection, no translatable content, no flag. `conflict` — regenerating twice is
S1's last step. `ratelimit` — none; the proof requirement is the bound.
