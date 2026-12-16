---
id: POST /admin/users/{id}/impersonate/readonly
auth: admin
feature: "—"
test: test/endpoint/auth/impersonation-start-stop.test.ts
dependsOn:
  - POST /auth/otp/verify
settings:
  - security.notify_on_support_access
i18n: n/a
notes: "🔴 A separate door with a separate grant — so every rank refusal has to be asserted on it too."
---

# POST /admin/users/{id}/impersonate/readonly — scenarios

- **Auth:** admin, `impersonation.readonly.create`, **plus an unconditional fresh step-up**
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/auth/impersonation-start-stop.test.ts`

## Why it is a second route and not a flag

The capability check runs `onRequest`, before a body has been parsed. A kind carried in the body
could therefore not be gated where every other permission in this codebase is gated. Two routes make
the kind a property of the **grant the operator came through**, which is why nothing inside the
session can widen it — there is no decision left to change.

That design decision is also what creates this document's sharp scenario.

## 🔴 Every rank refusal in the suite is asserted against the OTHER door

`impersonation-start-stop.test.ts`'s criterion blocks test the privilege guard, the install-tier
rule and the step-up wall on `POST /admin/users/{id}/impersonate`. This is a **separate
registration** with a **separate grant**, and today both call one `startImpersonation`. A shared
implementation is not a shared test: "it is the safe visit" is exactly the wording under which
somebody later argues the rank guard is unnecessary here, and every existing test would stay green.

So the guard is re-asserted on this door: a peer at equal rank, an account above, and the install
tier at any operator rank. Cheap, and it is the assertion that would notice the split.

## The two doors must answer an unknown subject identically

Two different answers for one id would make the pair an oracle: the caller learns something from the
disagreement that neither answer was meant to tell them. S5 compares the status **and** the error
code between the two routes rather than asserting 404 twice.

| #   | Given / When                                              | Then                                                                | Class      |
| --- | --------------------------------------------------------- | ------------------------------------------------------------------- | ---------- |
| S1  | a permitted operator, fresh step-up, an ordinary customer | 200; the same `subject` + `expiresAt` shape as the writing door     | happy      |
| S2  | 🔴 a peer at equal rank, then an account above (AC 2)     | 403 both — the guard is on this door, not only the other            | forbidden  |
| S3  | 🔴 an install-tier account, operator ranked 200           | 403 — the tier is unreachable by acting as it, on either door       | forbidden  |
| S4  | a stale step-up (AC 1)                                    | 403 carrying `STEP_UP_REQUIRED` — the challenge, not a flat refusal | forbidden  |
| S5  | 🔴 an unknown subject, compared against the writing door  | 404, **same status and same code** — the pair is not an oracle      | notfound   |
| S6  | a guest                                                   | 401                                                                 | unauth     |
| S7  | a started visit, read three ways                          | answer, token `exp` and audit row agree — as on the writing door    | round-trip |

**Also covered, in `read-only-impersonation.test.ts`:** every mutating method refused on every route
including one no denylist mentions, an ordinary visit doing the same thing successfully (so the
refusal is a feature and not a broken product), the visit surviving a sequence of requests, the
`kind` on the audit row, the way out staying open, the refusal disclosing nothing, and AC 8 — that
`impersonation_readonly:manage` alone starts this visit and is refused the writing one at the gate.

**Not applicable:** `validation` (covered on the writing door, whose params schema is the same
object), `conflict`, `ownership`, `feature-gate`, `locale`, `list`, `ratelimit`.
