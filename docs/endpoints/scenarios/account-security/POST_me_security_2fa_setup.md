---
id: POST /me/security/2fa/setup
auth: user
feature: "—"
test: test/endpoint/account-security/two-factor-enrolment.test.ts
dependsOn: []
settings:
  - two_factor_issuer
i18n: n/a
notes: "hands out a live enrolment secret — the response is no-store and the secret is parked in a SEPARATE column"
perf:
  notBenchable: "mints and stores a fresh secret per call, so a load test would enrol the same account thousands of times"
---

# POST /me/security/2fa/setup — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/two-factor-enrolment.test.ts`
- **Flow coverage referenced:** `test/integration/account-2fa.test.ts` walks setup → enable → status → disable.

## What this endpoint is for, and the thing a status code does not describe

**It hands out a credential and changes nothing about the account's security.** That is the whole
design and it lives in one detail: the secret goes to `twoFactorPendingSecret`, never
`twoFactorSecret`. Two columns, and the difference between them is the difference between
_enrolling_ and _enrolled_. AC1 is exactly this, and S1 asserts all three columns rather than the
absence of one — a setup that wrote the active column would be a 200 that silently turned on a factor
the person has not yet proved they can produce.

The response body is the only time the base32 secret leaves the server, so the handler sets
`no-store` by hand. S5 asserts the header: a shared cache holding this body would hand somebody else
the seed for this account's second factor.

**Calling it twice replaces the pending secret** (S2), which is the abandoned-tab case. The
interesting half is not that the new one is stored but that the old one is _dead_ — a valid code for
the first secret can no longer enable. Otherwise every abandoned enrolment would leave a spendable
credential behind.

## The lenses

- **customer** — they get a QR-able `otpauth://` URI carrying their own address and the instance's
  issuer, which is what stops five white-label deployments appearing identically in one authenticator.
- **ux** — 🔴 the failure this endpoint must not have is the reverse of AC1: enabling on setup would
  lock out anyone whose authenticator failed to scan, immediately and with no code to recover with.
- **security** — the stored blob is encrypted, and S1 proves it round-trips to exactly the handed-out
  secret while not _being_ it. Asserting only "not null" would pass for a column storing the plaintext.
- **operator / super-admin / ui** — nothing; no admin surface, no flag.

| #   | Given / When                                      | Then                                                                                                                                                                       | Class                      |
| --- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | a signed-in account                               | 200 `{ secret, otpauthUri }`; **round-trip** — `twoFactorPendingSecret` set and decrypting to the handed-out secret, `twoFactorSecret` and `twoFactorEnabledAt` still null | happy 200 · **round-trip** |
| S2  | a _different_ input: setup called twice           | the second secret replaces the first, and a valid code for the first no longer enables                                                                                     | happy 200 · conflict       |
| S3  | no credentials                                    | 401 `UNAUTHORIZED`                                                                                                                                                         | unauth                     |
| S4  | a garbage token                                   | 401 `UNAUTHORIZED`                                                                                                                                                         | unauth                     |
| S5  | any success                                       | `cache-control` contains `no-store`                                                                                                                                        | security                   |
| S6  | 🔴 two accounts, one enrolling                    | the other's pending column stays null                                                                                                                                      | ownership                  |
| S7  | 🔴 an account with a second factor on, no step-up | 403 `STEP_UP_REQUIRED`; the active and pending secrets and the recovery codes are untouched (F-006). The first factor needs none                                           | forbidden                  |

**Not applicable:** `forbidden` — no capability; everyone may enrol their own factor. `notfound`,
`validation` — no id and no body. `list`, `locale`, `feature-gate` — no collection, no translatable
content, no flag. `pii` — the body is _supposed_ to carry the secret; the protection is `no-store`
(S5) and the fact that it is never returned again (see `/2fa/enable` S9). `ratelimit` — none.
