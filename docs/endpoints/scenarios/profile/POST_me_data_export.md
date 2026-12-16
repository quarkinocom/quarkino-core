---
id: POST /me/data-export
auth: user
feature: "—"
test: test/endpoint/account/data-export.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "🔴 Two limiters counting different things — an office router is one address, a stolen session is one account."
perf:
  notBenchable: "5 an hour per address and a daily ceiling per account — a load test measures the limiters"
---

# POST /me/data-export — scenarios

- **Auth:** user, **plus an unconditional fresh step-up**
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/account/data-export.test.ts`

## The largest single act of exfiltration this API can perform

That sentence is the whole design. A full export is the most valuable thing somebody holding a
stolen session could ask for, so the request sits behind an **unconditional** step-up — not a
policy-driven one, because an instance that has not required 2FA would otherwise have no wall at
all. GDPR Recital 64 asks for _reasonable measures to verify the identity of the data subject_, and
a session cookie alone is not that for a request of this size.

The `GET` beside it is deliberately **not** walled: it reports a state and carries nothing, and
making somebody re-authenticate to learn whether their export had finished would protect nothing.

## 🔴 Two limiters, and the criterion asks for both halves

Per address on the route, per **account** in the service. The existing criterion block proves one
account's ceiling does not exhaust another's. The half added by this bundle proves it from the
address's side: the noisy account and the quiet one both send from **one address**, and the quiet
one still gets its 202. If the two were the same limiter, the second account would be refused —
which is precisely the failure an office router turns into an outage and a stolen session turns into
a free pass.

## A second request is refused, not queued

Two bundles for one person means two links alive at once, and the older one is the one nobody is
watching. The scenario asserts the row count afterwards, not just the 409: a "refusal" that still
created a second request would satisfy the status code and leave the extra link behind it.

## 202, and the answer is a state

Nothing has been created that the caller can fetch, so it is not a 201. The response carries the
request's id, status and timing and **nothing collectable** — no bundle, no token, no object key.
That is asserted against the row's own `tokenHash` and `objectKey` values rather than against a list
of key names, because a token arriving under a new name would pass a key check.

| #   | Given / When                                                      | Then                                                                  | Class      |
| --- | ----------------------------------------------------------------- | --------------------------------------------------------------------- | ---------- |
| S1  | a stepped-up caller who has not asked before                      | 202; the exact key set; the row exists and is `PENDING`               | round-trip |
| S2  | 🔴 the account ceiling reached, then another account, one address | 429 then **202** — the ceiling is per account, not per address (AC 2) | ratelimit  |
| S3  | a **different** input: asking while one is pending                | 409, and still exactly one row                                        | conflict   |
| S4  | no credentials, then a garbage token                              | 401 both                                                              | unauth     |
| S5  | 🔴 any successful request (AC 3)                                  | the row's token hash and object key appear nowhere in the body        | pii        |

**Also covered, in the criterion-shaped blocks above it:** the step-up wall refused on its own and
accepted with a fresh token, the impersonation denylist naming both identities, the per-account
daily ceiling, the rolling-day window, one account not exhausting another's, the job building and
storing the bundle, and a FAILED job recording a reason rather than leaving a spinner.

**Not applicable:** `validation` (no body, no query), `forbidden` (no capability sits above a
person's right of access — the step-up wall is a proof-of-presence check, not an authorisation one,
and it has its own rows above), `notfound` (nothing is addressed by id), `ownership` (the route
addresses the caller), `feature-gate`, `locale`, `list`.
