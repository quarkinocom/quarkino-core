---
id: POST /me/security/2fa/disable
auth: user
feature: "—"
test: test/endpoint/account-security/two-factor-management.test.ts
dependsOn:
  - "POST /me/security/2fa/enable"
settings:
  - two_factor_policy
i18n: n/a
notes: "a `required` role policy does NOT refuse this — the policy is surfaced, never enforced (owner decision)"
perf:
  notBenchable: "destroys the fixture it needs; each run must re-enrol the account first"
---

# POST /me/security/2fa/disable — scenarios

- **Auth:** user, plus a proof · **Test:** `test/endpoint/account-security/two-factor-management.test.ts`
- **Proof required:** a live TOTP **or** an unused recovery code, plus the account password when the account has one

## What this endpoint is for, and the thing a status code does not describe

Turning a factor off is as sensitive as turning it on, so the session is not enough. `assertSecondFactor`
demands a current factor and — 🔴 **when the account has a password** — the password too. S5 is why:
without it, a borrowed unlocked laptop is sufficient, because the session is already there and the
authenticator is on the phone sitting beside it.

**"Disabled" means five columns and a table.** `clearTwoFactor` nulls `twoFactorSecret`,
`twoFactorPendingSecret`, `twoFactorEnabledAt` and `twoFactorLastStep`, and deletes every
`RecoveryCode`. S1 asserts all of them rather than the flag, because a disable that left the secret
behind would leave a live credential nobody can see and nobody expects — and a later re-enable would
find a secret it did not mint.

The mirror scenario is S4: a **failed** disable must change nothing. A partial teardown on a wrong
code would be the worst of both, and it is the shape a refactor introduces.

## 🔴 A `required` role policy does not refuse this, on purpose

AC3 originally asked for a refusal here. It was **amended during this bundle**
(#584, coordinator ruling) because it contradicted an explicit owner decision.
`src/services/security/two-factor-policy.ts:33`:

> _"Crucially the policy is **only surfaced** — resolved and returned to the frontend, never enforced
> as a server-side lock (owner decision «قفل نکن»)."_

Verified rather than taken on the comment's word: `disableTwoFactor` consults no policy, and
`resolvePolicyFor` has two callers — `src/plugins/step-up-guard.ts` and
`src/services/features/feature-flags.service.ts` — neither on a write path.

S10 asserts the current behaviour deliberately. An untested decision is indistinguishable from an
oversight, and if the lock is ever built this scenario turns red, which makes it a decision somebody
takes rather than a change nobody notices. The consequence — an admin whose role policy is `required`
can turn 2FA off for themselves — has been passed to the owner as information.

## The lenses

- **customer** — one response, and the account is genuinely back to single-factor.
- **ux** — the recovery codes go too, which is right and is worth a warning in the client: a person
  who disables and re-enables gets a _new_ set and their printed sheet is waste paper.
- **security** — 🔴 S5 (password required) and S9 (never reaches another account) are the two that
  would matter in an incident.
- **operator** — no admin surface; an operator cannot disable somebody else's factor here.
- **super-admin** — sets `two_factor_policy`, which this endpoint reads not at all. See above.
- **ui** — nothing beyond the message.

| #   | Given / When                                                      | Then                                                                              | Class                      |
| --- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------- |
| S1  | a live TOTP                                                       | 200; **round-trip** — all four columns nulled **and** every recovery code deleted | happy 200 · **round-trip** |
| S2  | a _different_ input: an unused recovery code as the proof         | 200; 2FA off                                                                      | happy 200                  |
| S3  | any success                                                       | `auth.2fa_disabled` raised to the owner                                           | happy 200                  |
| S4  | 🔴 a wrong code                                                   | 400; 2FA still on **and** the recovery codes still there                          | negative · **round-trip**  |
| S5  | 🔴 an account with a password, correct TOTP, no password supplied | 400; still enabled. With the password, the same request succeeds                  | security                   |
| S6  | an account with no 2FA                                            | 400                                                                               | negative                   |
| S7  | no credentials, empty body                                        | 401 with no `details.fields`                                                      | unauth                     |
| S8  | body with no `code`                                               | 400 `REQUEST_VALIDATION` naming `code`                                            | validation                 |
| S9  | 🔴 two enrolled accounts, one disabling                           | the other keeps its factor and its codes                                          | ownership                  |
| S10 | 🔴 a `required` role policy                                       | **200** — surfaced, not enforced (see above)                                      | feature-gate               |
| S11 | any success body                                                  | `{ message }` only; no credential material                                        | pii                        |

**Not applicable:** `forbidden` — no capability. `notfound` — no id or slug. `list`, `locale` — no
collection, no translatable content. `conflict` — disabling twice is S6 by another name.
`ratelimit` — none; the proof requirement is the bound.
