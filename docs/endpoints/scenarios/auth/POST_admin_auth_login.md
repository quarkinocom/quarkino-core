---
id: POST /admin/auth/login
auth: public
feature: "—"
test: test/endpoint/auth/admin-login.test.ts
dependsOn: []
settings:
  - "admin-login rate-limit"
  - "account lockout"
i18n: pending
notes: "expensive by design"
perf:
  notBenchable: "argon2/rate-limited"
---

# POST /admin/auth/login — scenarios

- **Tier:** 4 (back-office) · **Auth:** public (password)
- **Depends on:** an existing `ADMIN` user
- **Settings:** admin-login per-IP rate limit; per-account soft lockout (M20)
- **Test:** `test/endpoint/auth/admin-login.test.ts`

| #   | Given / When                                 | Then                                                                                       | Class                      |
| --- | -------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------- |
| S1  | valid admin creds                            | 200 `{ admin }`; sets cookies; the session reads GET /admin/auth/me                        | happy 200 + **round-trip** |
| S2  | a wrong password                             | 401 generic; no cookies                                                                    | negative                   |
| S3  | an unknown email                             | 401 identical (no enumeration)                                                             | security                   |
| S4  | body without `password`                      | 400 `REQUEST_VALIDATION` + `details.fields`                                                | validation                 |
| S5  | a CUSTOMER with a valid password             | 401/403; never an admin session                                                            | authz                      |
| S6  | 🔴 a wrong password, then an unknown address | byte-identical responses — and `LoginAttempt` rows of `bad_password` and `unknown_account` | security                   |
| S7  | a successful sign-in                         | a `LoginAttempt` row too, `success: true`, `method: password`                              | round-trip                 |
| S8  | 🔴 the account is disabled mid-session       | the NEXT request is 403, not a cookie ridden to expiry                                     | security                   |
| S9  | 🔴 the ceiling the route applies             | `x-ratelimit-limit: 10` — the bespoke number, not the deployment one                       | ratelimit                  |

**Perf note:** deliberately expensive (argon2 verify) + rate-limited + records a login attempt → not load-benchable naively. Single-shot latency ≈ argon2 cost (tens of ms, by design); measure under a perf profile that relaxes the limit.

## 🔴 The response hides what the log records (T30.52 AC 2)

The two halves of this pull in opposite directions and both are required.

A caller must not be able to tell **an unknown address** from **a wrong password**, or the endpoint
is an admin-account oracle: try an address, read the difference, learn who works here. S6 asserts the
two responses are identical in status **and body**, not merely both 401.

An operator reading the security log must be able to tell, or "somebody tried to get in" is
unactionable. So `LoginAttempt.failureReason` records exactly the distinction the response refuses to
make — `bad_password` against a real account is somebody working on a password they will eventually
guess; `unknown_account` is somebody guessing addresses. Different problems, different responses.

S7 exists because a log that records only failures cannot answer _was this session ever used from
that address_, which is the first question an incident asks.

## 🔴 Deactivation takes effect on the next request (T30.52 AC 3, M4 T4.12)

`authenticateAdmin` re-reads the user row on **every** request and refuses anything whose `status` is
not `ACTIVE`. The alternative — trusting the token until it expires — would mean that revoking an
operator's access took effect at some unpredictable point up to the access token's lifetime later,
which is not a revocation an incident can rely on.

The status enum is `ACTIVE` / `DISABLED`. Written against `SUSPENDED` first, which Prisma rejected;
the value is worth naming here because it reads like a status enum that would have one.

## The two conformance exemptions, re-examined (T30.52 AC 4)

`docs/endpoints/conformance-allowlist.json` exempts this endpoint and `POST /admin/auth/logout` from
`spec-security`, both `by-design`. Both still hold, and both are now asserted rather than trusted:

- **Login** cannot require a session, because obtaining one is its whole job. It is under `/admin` by
  path only.
- **Logout** must succeed for a caller whose session has already expired, or the one state in which
  an admin most wants the button to work is the state in which it refuses them. Asserted in
  `admin-session-and-self.test.ts` S2 of the logout block, with no cookie and with a garbage one.
