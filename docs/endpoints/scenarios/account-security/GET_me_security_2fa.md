---
id: GET /me/security/2fa
auth: user
feature: "—"
test: test/endpoint/account-security/two-factor-status.test.ts
dependsOn:
  - "POST /me/security/2fa/enable"
settings:
  - two_factor_policy
i18n: n/a
notes: "enabled stays the TOTP fact; hasSecondFactor and passkeys.count answer for a passkey (#857, repaired)"
---

# GET /me/security/2fa — scenarios

- **Auth:** user (`access_token` cookie); the whole `/me/security` tree is behind `fastify.authenticate`
- **Test:** `test/endpoint/account-security/two-factor-status.test.ts`
- **Flow coverage referenced, not duplicated:** `test/integration/account-2fa.test.ts` drives the
  full setup → enable → status → disable cycle.

## What this endpoint is for, and the thing a status code does not describe

It is the security screen's whole model of the account, in five fields (`enabled`, `enabledAt`, `recoveryCodesRemaining`, `hasSecondFactor`, `passkeys.count`), and the interesting one is
`recoveryCodesRemaining` — **remaining**, not issued. A count that reported the size of the set handed
out at enrolment would say ten forever and be wrong precisely when somebody is deciding whether to
regenerate. S3 asserts it follows the rows by marking one used. It is the count of unused rows whichever factor the account has: a passkey-only account holds codes too (F-574).

The endpoint is a read and writes nothing, so `round-trip` does not apply; what takes its place is
that every number here is derived from rows rather than from a column that could drift.

## Two questions, two fields (#857, repaired)

`enabled`, `enabledAt` and `recoveryCodesRemaining` are TOTP facts and keep their meaning. The login
flow asks a wider question — `userRequiresSecondFactor`, TOTP **or** a passkey — and the answer is
`hasSecondFactor`, which calls that same function so the screen and the sign-in cannot disagree again
(S9 of the test compares them for every account shape). `passkeys.count` says how many keys the
account holds. An account with a passkey and no TOTP therefore reports `enabled: false`,
`hasSecondFactor: true`, `passkeys.count ≥ 1`.

That account also holds recovery codes, issued at its first passkey, and `recoveryCodesRemaining`
counts them (F-574); it can mint a new set with `POST /me/security/2fa/recovery-codes/regenerate`
(#856, repaired).

## The lenses

- **customer** — five fields, all about them (`enabled`, `enabledAt`, `recoveryCodesRemaining`, `hasSecondFactor`, `passkeys`; F-575). The one they act on is the remaining count.
- **ux** — 🔴 the dead end this endpoint _causes_: "two-factor: off" with an enable button, shown to
  somebody who is asked for a factor every sign-in and cannot reconcile the two. The likely response
  is to enrol TOTP as well — harmless, but caused by a wrong screen rather than a choice.
- **security** — the encrypted secret is never serialised. S6 asserts the exact key set rather than
  only walking the PII list, because the failure here would be a _new_ field rather than a known-bad
  one, and an exact key set is the only assertion that catches an addition nobody reviewed.
- **super-admin** — `two_factor_policy` is read by the `/me`-style responses, not by this one. The
  policy is **surfaced and never enforced** (`two-factor-policy.ts:33`, owner decision «قفل نکن»),
  which is why nothing here refuses anything.
- **operator** — no admin surface; an operator reads another account's status through `/admin/users`.

| #   | Given / When                                   | Then                                                                                                                 | Class     |
| --- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------- |
| S1  | an account with nothing enrolled               | 200 `{ enabled: false, enabledAt: null, recoveryCodesRemaining: 0, hasSecondFactor: false, passkeys: { count: 0 } }` | happy 200 |
| S2  | a _different_ input: a TOTP account with codes | 200 with `enabled: true`, the stored `enabledAt`, and the code count                                                 | happy 200 |
| S3  | one recovery code marked used                  | the count drops by one — it follows the rows, not the enable event                                                   | happy 200 |
| S4  | no credentials                                 | 401 `UNAUTHORIZED`                                                                                                   | unauth    |
| S5  | a garbage token                                | 401 `UNAUTHORIZED`                                                                                                   | unauth    |
| S6  | 🔴 any success body                            | no credential material at any depth, and **exactly** the documented keys                                             | pii       |
| S7  | 🔴 two accounts, one enrolled and one not      | each sees only its own answer                                                                                        | ownership |
| S8  | 🔴 an account holding a passkey and no TOTP    | 200 `enabled: false` (no TOTP), `hasSecondFactor: true`, `passkeys.count: 1`                                         | security  |
| S9  | 🔴 a no-factor, a passkey and a TOTP account   | `hasSecondFactor` equals `userRequiresSecondFactor` for each                                                         | security  |

**Not applicable:** `forbidden` — no capability is involved; everyone may read their own status, so
there is no actor who is authenticated and refused. `notfound` — no id or slug. `validation`,
`conflict`, `round-trip` — no body and no write. `list` — one object of five fields, not a collection. `locale`,
`feature-gate` — no translatable content, no flag. `ratelimit` — none; it is polled whenever the
security screen opens.
