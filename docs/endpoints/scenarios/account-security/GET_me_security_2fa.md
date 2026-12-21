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
notes: "🔴 #857 — answers enabled:false for an account protected by a passkey"
---

# GET /me/security/2fa — scenarios

- **Auth:** user (`access_token` cookie); the whole `/me/security` tree is behind `fastify.authenticate`
- **Test:** `test/endpoint/account-security/two-factor-status.test.ts`
- **Flow coverage referenced, not duplicated:** `test/integration/account-2fa.test.ts` drives the
  full setup → enable → status → disable cycle.

## What this endpoint is for, and the thing a status code does not describe

It is the security screen's whole model of the account, in three fields, and the interesting one is
`recoveryCodesRemaining` — **remaining**, not issued. A count that reported the size of the set handed
out at enrolment would say ten forever and be wrong precisely when somebody is deciding whether to
regenerate. S3 asserts it follows the rows by marking one used. It is the count of unused rows whichever factor the account has: a passkey-only account holds codes too (F-574).

The endpoint is a read and writes nothing, so `round-trip` does not apply; what takes its place is
that every number here is derived from rows rather than from a column that could drift.

## 🔴 The defect: two functions disagree about what a second factor is

|                                                                     | Counts a passkey? |
| ------------------------------------------------------------------- | ----------------- |
| `getTwoFactorStatus` — `Boolean(user.twoFactorEnabledAt)`           | **no**            |
| `userRequiresSecondFactor` — TOTP **or** `userHasWebAuthn(user.id)` | **yes**           |

The second is what the login flow uses. So an account with a passkey and no TOTP is challenged at
every sign-in while this endpoint tells it two-factor is off — **#857**. S8 is the failing scenario
and is `skip`ped.

The fix is a response shape rather than a boolean: `enabled` cannot describe an account with a
passkey and no TOTP, and overloading it would then misreport `enabledAt` and
`recoveryCodesRemaining`, which are TOTP facts. That makes it a contract change wanting
`breaking-change` handling.

**#856 is the same confusion with teeth** — those accounts also have no recovery codes and no way to
mint any, so losing the device ends the account. Named here because a reader who fixes the display
should know the display is the smaller half.

## The lenses

- **customer** — three fields, all about them. The one they act on is the remaining count.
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

| #   | Given / When                                   | Then                                                                           | Class     |
| --- | ---------------------------------------------- | ------------------------------------------------------------------------------ | --------- |
| S1  | an account with nothing enrolled               | 200 `{ enabled: false, enabledAt: null, recoveryCodesRemaining: 0 }`           | happy 200 |
| S2  | a _different_ input: a TOTP account with codes | 200 with `enabled: true`, the stored `enabledAt`, and the code count           | happy 200 |
| S3  | one recovery code marked used                  | the count drops by one — it follows the rows, not the enable event             | happy 200 |
| S4  | no credentials                                 | 401 `UNAUTHORIZED`                                                             | unauth    |
| S5  | a garbage token                                | 401 `UNAUTHORIZED`                                                             | unauth    |
| S6  | 🔴 any success body                            | no credential material at any depth, and **exactly** the three documented keys | pii       |
| S7  | 🔴 two accounts, one enrolled and one not      | each sees only its own answer                                                  | ownership |
| S8  | 🔴 an account holding a passkey and no TOTP    | **should** report a second factor — **is** `enabled: false` (`skip`, #857)     | security  |

**Not applicable:** `forbidden` — no capability is involved; everyone may read their own status, so
there is no actor who is authenticated and refused. `notfound` — no id or slug. `validation`,
`conflict`, `round-trip` — no body and no write. `list` — three scalars, not a collection. `locale`,
`feature-gate` — no translatable content, no flag. `ratelimit` — none; it is polled whenever the
security screen opens.
