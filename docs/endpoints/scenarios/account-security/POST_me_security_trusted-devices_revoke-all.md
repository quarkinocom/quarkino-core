---
id: POST /me/security/trusted-devices/revoke-all
auth: user
feature: "—"
test: test/endpoint/account-security/trusted-devices.test.ts
dependsOn:
  - "GET /me/security/trusted-devices"
settings: []
i18n: n/a
notes: "AC2 answered by signing in again — a row count proves the revocation and not the consequence"
perf:
  notBenchable: "each run needs its own fixture of remembered browsers and destroys it"
---

# POST /me/security/trusted-devices/revoke-all — scenarios

- **Auth:** user · **Test:** `test/endpoint/account-security/trusted-devices.test.ts`

## What this endpoint is for, and the thing a status code does not describe

"Forget every browser." The person pressing it has usually lost a device, and what they are buying is
that the next sign-in from it is challenged again. **That consequence is the contract, and the
response only carries a count.**

## 🔴 AC2, answered by signing in rather than by counting

S1 drives a real one-time-code sign-in on both sides of the call:

|                                                    | second factor asked for?              |
| -------------------------------------------------- | ------------------------------------- |
| **before**, presenting the remembered cookie       | no — step two skipped, session issued |
| **after** `revoke-all`, presenting the same cookie | **yes** — challenged, no session      |

A row count would have proved the revocation and said nothing about what the browser can still do,
which is the whole question. The mechanism behind it is that `isTrustedDevice` looks the cookie up
against _active_ rows, so a revoked grant stops matching and the caller falls back to the challenge —
silently, which is right: a cookie that no longer matches must not be distinguishable from one that
never did.

Unlike session revocation (#864) this bites immediately. There is no cached token to outlive the row,
because the cookie is only ever meaningful when checked against the database.

## The lenses

- **customer** — `revoked` is the count of browsers forgotten, and the next sign-in proves it.
- **ux** — pressing it with nothing remembered is a clean `revoked: 0` (S2), not an error.
- **security** — 🔴 S5: it never reaches another account. A cross-account variant would be a
  one-request way to force somebody's second factor on every device they own.
- **operator / super-admin / ui** — nothing.

| #   | Given / When                                 | Then                                                                                                       | Class                      |
| --- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------- |
| S1  | 🔴 a remembered browser on a 2FA account     | 200 `{ revoked: 1 }`; **round-trip** — the same cookie skipped step two before and is **challenged** after | happy 200 · **round-trip** |
| S2  | a _different_ input: nothing remembered      | 200 `{ revoked: 0 }`                                                                                       | happy 200                  |
| S3  | three remembered browsers                    | all three go, not just the newest; the directory is empty afterwards                                       | **round-trip**             |
| S4  | no credentials                               | 401 `UNAUTHORIZED`                                                                                         | unauth                     |
| S5  | 🔴 another account with a remembered browser | its row is untouched, and the count says so                                                                | ownership                  |
| S6  | any success body                             | `{ revoked }` only; no credential material                                                                 | pii                        |

**Not applicable:** `forbidden` — no capability. `notfound`, `validation` — no id and no body.
`list`, `locale`, `feature-gate` — no collection, no translatable content, no flag. `conflict` —
calling twice is S2 by another name. `ratelimit` — none.
