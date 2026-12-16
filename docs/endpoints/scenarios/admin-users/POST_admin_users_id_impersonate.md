---
id: POST /admin/users/{id}/impersonate
auth: admin
feature: "—"
test: test/endpoint/auth/impersonation-start-stop.test.ts
dependsOn:
  - POST /auth/otp/verify
settings:
  - security.notify_on_support_access
i18n: n/a
notes: "🔴 Two gates refusing different things — a stale step-up is a challenge, never a flat 403."
---

# POST /admin/users/{id}/impersonate — scenarios

- **Auth:** admin, `impersonation.create`, **plus an unconditional fresh step-up**
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/auth/impersonation-start-stop.test.ts`

## The bundle is the refusals, and they were already written

Every one of #638's eight criteria is covered, criterion by criterion, across five files:
`impersonation-start-stop.test.ts` (who may start, the session it hands back, stopping),
`impersonation-session.test.ts` (what the token is and is not),
`impersonation-audit.test.ts` (both identities on every row, and the ways a visit ends),
`impersonation-denylist.test.ts` (what a support session may never touch) and
`read-only-impersonation.test.ts` (M64's eight). Nothing here duplicates them.

🔴 **All five are titled by acceptance criterion**, and `_meta/conventions.test.ts` reads a file's
endpoints out of its `describe` titles by splitting on an em dash. Roughly fifty tests across five
files registered as covering **nothing**, and this bundle's generated "Current state" line counted
all three endpoints as already reached. The endpoint-shaped block appended by T30.69 is what puts
them in the registry.

## Two gates, and the difference between their answers is the feature

`impersonation.create` answers _may this operator ever do this_. The step-up wall answers _is this
operator at the keyboard right now_ — and it is **unconditional**, not policy-driven, because an
unattended admin session holding the permission is precisely the case it exists for and a
policy-driven wall would have let it through on any instance that had not required 2FA.

The criterion insists they are refused separately, and it is right to: an operator who holds the
permission and whose step-up has lapsed must get the **challenge**, so their client can ask them to
re-authenticate. A flat 403 there teaches an operator that they lack a permission they hold.

## What the rank rule is, exactly

"At or above" — **equal counts**. Two peers who can each impersonate the other can between them do
anything either could do, with each half attributed to the other. The install tier is refused
whatever the operator's rank, because a tier that exists to recover an instance must not be
reachable by acting as it.

The boundary case is the operator themselves: equal rank, and the one target every operator can
always name. Refused, and asserted here — a session resolving as yourself while attributed as a
support visit would be a way to write your own acts into somebody else's column.

## An unknown subject is a 404 in the ordinary shape

Not a 403 and not a distinct message. An erased account is a 404 too — a tombstone is not somebody
you can be — and it answers identically to an id that never existed, so the endpoint is not a
directory of which accounts have been deleted.

| #   | Given / When                                                | Then                                                                      | Class      |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------- | ---------- |
| S1  | a permitted operator, fresh step-up, an ordinary customer   | 200; exactly `subject` and `expiresAt`; the visit is bounded              | happy      |
| S2  | a **different** input: the subject is an admin ranked below | 200 — a lower-ranked administrator is a legitimate subject                | happy      |
| S3  | 🔴 the operator names their own id                          | 403 — equal rank, and the boundary of AC 2                                | forbidden  |
| S4  | 🔴 a support session tries to start another                 | 403, and **no second audit row** — chained visits would launder the trail | forbidden  |
| S5  | no cookie, then a garbage token                             | 401 both                                                                  | unauth     |
| S6  | an id longer than the params schema allows                  | 400 naming `id` — not a 404, or the schema is decorative                  | validation |
| S7  | 🔴 a started visit, read three ways                         | the answer, the token's `exp` and the audit row agree on when it ends     | round-trip |

**Also covered, in the criterion-shaped blocks above it:** the permission refused on its own, the
stale step-up answered with the challenge, a target at or above the operator, the install tier, an
unknown subject, an erased subject, a guest, the audit row against the operator naming the subject,
the resulting session resolving as the customer, and its inability to reach `/admin`.

## 🔴 Three sources have to agree about when the visit ends

The answer the client counts down from, the token that actually stops working, and the row a
reviewer reads afterwards. Any **two** of them agreeing is not enough: a client whose countdown
outlives the token strands an operator mid-task, and a row that disagrees with the token
misdescribes how long somebody had access to an account. S7 checks all three, and also that the
opening row carries the visit id — everything written later reads that id off the token, and only
this row is the operator's own act, made before the session exists.

**Not applicable:** `conflict`; `ownership` (the operator owns nothing here — the rank rule is the
equivalent, and it has its own class above); `feature-gate`; `locale`; `list`; `ratelimit` (app
default; the step-up wall is the real ceiling on repetition).
