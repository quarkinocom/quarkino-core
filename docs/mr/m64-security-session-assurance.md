# M64 — Security & Session Assurance

## Summary

M34 gave support the power to act as a customer and the two guards that were obviously needed: a
time limit and a denylist of things it may never do. **M64 is the two questions those guards do not
answer** — _could this visit have done less?_ and _what did it actually do?_ — plus the one place an
account holder's own sign-in deserves more suspicion than the policy demands.

Three issues, five tasks, six commits. One closing reference per commit (#699).

## Scope

| task  | issue | commit     | what it delivers                                             |
| ----- | ----- | ---------- | ------------------------------------------------------------ |
| T64.1 | #170  | `e0346a2c` | a support visit that cannot write, by construction           |
| T64.2 | #171  | `ebdc4e55` | what support DID, per VISIT rather than per operator         |
| T64.3 | #171  | `c793b800` | what support SAW — counters that stay, read rows that expire |
| T64.4 | #173  | `3f332a8a` | a sign-in unlike this account's own past                     |
| T64.5 | #173  | `1bdd7140` | the challenge, the notice, and the door that must stay open  |

Breakdown: [`docs/milestones/M64-security-session-assurance.md`](docs/milestones/M64-security-session-assurance.md),
whose status line records every deviation from the approved plan with its reason.

## 🔴 What was FOUND, not built

**A denial-of-service I had already written, caught by its own AC.** T64.5 AC 8 says a failed
challenge must not lock the account, and it was defended in the obvious place: the soft-lockout
CHECK inside the challenge was lifted for a suspicion challenge. That was not enough. The failed
attempts were still recorded as ordinary failures, and the lockout on the **first factor** counts
those — so failing the challenge five times locked the account out of a password that was correct.
Exactly the denial-of-service the AC names, one layer below where it was being defended. The test
that found it was the one asserting the account is still reachable afterwards, which is the half a
"the challenge refuses a wrong code" test never reaches.

**A guard of my own that was vacuous, caught by its own control.** T64.3 AC 3's route-driven version
read only `User` — which is personal — so it would have passed whatever the recorder did. The
non-vacuity control beside it fired. The discovery behind it is worth keeping: a read matching no
rows records nothing, and in a freshly reset database almost every table is empty, so a fixture
hunting for a non-personal model to read through HTTP finds `User` and stops.

**A trap in T64.1 that would have shipped silently.** `assertImpersonationStillLive` re-checks the
operator's right on every request and asked for `impersonation.create` flat. That kills every
read-only visit started by an operator holding only the narrow grant — on their **first** request, as
an expired-session 401 that names nothing, for exactly the role the feature exists to serve.

**R64.1 was real.** `impersonatorId` plus a timestamp separates two visits an hour apart and cannot
separate two five minutes apart, and which of two visits to the same customer did a thing is the
question a reviewer looks closely at. `AuditLog.impersonation_visit_id`, costed here rather than
discovered late.

**D64.3's declared set collapsed into one rule.** The owner named three surfaces — anything personal,
case documents, order history carrying addresses — and the last two are already instances of the
first: `Case`, `CaseDocument`, `Order` and `Address` each declare `holds: "personal"`. A structural
test now asserts the recorder mentions **not one Prisma model**, which is what makes AC 9 free rather
than a promise.

## Key changes

**Read-only is a METHOD rule with no route list** (T64.1, D64.1). The denylist's own header says the
forgotten route is the vulnerability; this is that sentence taken to its end. A route written next
year is covered before anybody writes it — a property an enumeration cannot have at any length. One
exemption, `POST /auth/impersonate/stop`, named with its reason, and a structural test pins the
exemption set at exactly one member: the moment there are two, the rule is an enumeration again.

**A visit is the unit, and it needed a boundary** (T64.2). Not a table — the audit rows already exist
and already say who did what, and a second store of the same facts would be a second thing to keep
true.

**🔴 What the review may not be read as saying** (T64.2 AC 3). The audit log records ACTIONS. Nothing
audits reads, so a visit with no rows means no action was RECORDED, not that nothing happened. That
is carried in the PAYLOAD — every visit has a required `recording` object, on the list as well as the
detail — because a client cannot infer it and everybody will make the stronger claim on the system's
behalf.

**Two records, two lifetimes** (T64.3, D64.3). `EntryVisit` / `EntryVisitDaily` applied to a second
subject, and that pair's own declarations are the argument: the evidence a read happened is
short-lived, and how many reads there were is permanent.

**The Prisma layer is where the recorder had to live.** It is the only place that knows which MODEL
answered a query; every alternative is a per-route declaration of the tables each surface reads,
which is the enumeration AC 9 refuses. One `AsyncLocalStorage.getStore()` per query, returning on the
first line for every request not inside a visit.

**Two severities, not two options** (T64.5, D64.5). A weak signal never blocks at any level; a strong
one challenges. That split is what keeps the feature switched on — a design where every signal could
block would inconvenience a large fraction of real users on their new phone, and the instance would
turn it off, after which the account is less safe than before the feature existed.

## Testing & verification

Green gate, all ten commands, each unpiped with its own exit code read (Node 24, `TEST_WORKERS=4`):
**849 test files, 8600 passed, 8 skipped, 0 failed.** `spec:diff` is the one that is green only
under the `breaking-change` label — see below.

New suites: `read-only-impersonation` (unit + endpoint), `support-visit-review`,
`support-visit-recording` (unit + integration), `sign-in-signals`, `sign-in-risk`.

**Every new guard verified against deliberately broken code** — the break made, the named test
watched to fail, the file restored with `git checkout --` after the commit:

| guard                                             | the break made                                  |
| ------------------------------------------------- | ----------------------------------------------- |
| T64.1 AC 1 — read-only cannot write               | one mutating method allowed through             |
| 🔴 T64.1 — the visit survives its own life-check  | the check asked for `impersonation.create` flat |
| T64.2 — a visit is the unit                       | the visit id never reaches a row                |
| 🔴 T64.2 AC 3 — the recording caveat              | the view claims reads are recorded              |
| 🔴 T64.3 AC 3 — the declared set                  | every read becomes a row                        |
| 🔴 T64.4 AC 5 — a new account is not suspicious   | the empty-history guard removed                 |
| T64.4 — an address is made familiar by a FAILURE  | the success filter dropped                      |
| 🔒 T64.5 AC 5 — the emailed code                  | the code is never sent                          |
| 🔒 T64.5 AC 6 — no second door                    | the degradation removed                         |
| 🔒 T64.5 AC 8 — a challenge is not a rate limiter | the lockout exclusion removed                   |

## Behavior / compatibility

Additive. Every new column is nullable or defaulted, so an existing row keeps its meaning: an audit
row belongs to no visit, a sign-in fired no signals, an impersonation is the writing kind.

**One default is ON**: `sign_in_risk_admin` ships at `CHALLENGE`. An operator with a run of failures
behind a success will be asked for a second factor. `sign_in_risk_customer` ships `OFF` — see D64.5a,
and the reason is notification volume rather than timidity.

### ⚠️ One breaking change, and it needs the `breaking-change` label

`spec:diff` reports three endpoints breaking under `response-property-enum-value-added`:
`admin.capabilities[]` gains `impersonation_readonly:manage` on `POST /admin/auth/login`,
`GET /admin/auth/me` and `PATCH /admin/auth/me`.

It is the **third** entry for this field, and the row above it in
[`docs/api-versioning.md`](docs/api-versioning.md) predicted it: this enum grows whenever a
capability is added, which is what a capability system is for, and every addition is breaking under
that rule however ordinary it is.

It cannot be made additive, and there is nothing this milestone could have done differently — the
alternative was not adding the capability, and **the capability IS the feature**. The whole of
T64.1's D64.2a is that "may enter an account" and "may change it" stop being one right, which cannot
be expressed without a second grant. The same value on the REQUEST enums of `POST /admin/roles` and
`PUT /admin/roles/{id}/capabilities` is not breaking: a request that was valid before still is.

Reasoning, the exact surfaces, and what stops the value vanishing while the label stays are recorded
in `docs/api-versioning.md` under _Breaks that were taken, with the label_. **This merge request
carries `breaking-change`**, applied deliberately and not inherited. Removing the label rejects the
break, and the gate then refuses the branch.

## Migrations & ops

Three, all additive. No data migration, no one-off script, no new environment variable.

| migration                                  | what it adds                                                      |
| ------------------------------------------ | ----------------------------------------------------------------- |
| `20260908120000_audit_impersonation_visit` | `impersonation_visit_id` on `audit_logs`, plus its index          |
| `20260908130000_support_visit_recording`   | `support_visit_stats` + `support_visit_reads`, with their indexes |
| `20260908140000_login_attempt_signals`     | `signals` on `login_attempts`                                     |

**Two new models walked the checklist, and it is now written down** — see
[`new-model-registry-checklist`](docs/milestones/lane-contract.md) in the lane contract's terms:
`personal-data.ts` (`SupportVisitRead` personal + retained, `SupportVisitStat` holds nothing),
`scoped-tables.ts` (both instance-wide, the `AuditLog` reasoning), `retention/policy.ts` (purgeable
with a floor and a setting / retained), a real purge JOB in `retention/registry.ts`, an export section
with a builder, and a furnishing factory.

Two new settings, seeded with their closed vocabulary: `sign_in_risk_admin`,
`sign_in_risk_customer`. One new retention window: `support_read_retention_days`.

One new notification event, `auth.suspicious_sign_in`, in the **MANDATORY** set — category:
**security**, on `auth.new_device`'s reasoning. A recipient who could switch it off could switch off
the only warning they get about somebody else being in their account. The pinned registry count moves
113 → 114, measured on this tree.

## Security 🔒

- a read-only visit refuses every mutation on every route, including one no denylist has heard of,
  and cannot be widened from inside by any header, body or parameter;
- the two kinds of visit are separately grantable, so "may enter an account" and "may change it" stop
  being one right;
- a support visit's read log stores the FACT of a read and its target, **never the payload** — a log
  that copied the data it protects would be a second breach surface, held longer and read by a wider
  group than the record itself;
- a record of whose data was viewed is classified as personal data about that customer, and its
  expiry is what bounds the right-to-erasure conflict to a window rather than to forever;
- the sign-in assessment runs only after a password that was right, so it can never become a second
  oracle for which accounts exist;
- a failed suspicion challenge does not lock the account, and the failure reason it writes is
  excluded from the lockout in the repository — the one place the two controls could be confused;
- an account whose ordinary sign-in is an email code is never challenged with one, because there is
  no second door to open and pretending otherwise is worse than admitting it.

## Reviewer guide

Start with `src/plugins/impersonation-denylist.ts` — the whole of T64.1 is the four lines of
`isDeniedForReadOnlyImpersonation` and the header explaining why there is no list. Then
`src/services/security/support-visit-recording.ts`, which is one idea with its reasoning at the top,
and `test/unit/support-visit-recording.test.ts`, whose structural half is the claim a behavioural test
cannot make. Then `src/services/security/sign-in-risk.ts` for the decision, and
`src/repositories/security/login-attempt.repository.ts` for the two lines that keep a challenge from
becoming a rate limiter.

## Refs

Closes #170. Closes #171. Closes #173.

**M64 is complete with this branch.**

## Checklist

- [x] All ACs met / DoD passed, deviations recorded in the milestone document
- [x] Green gate: typecheck · lint · build · format · generators · spec:diff (green under the label) · full test suite
- [x] Docs updated (milestone status, this report)
- [x] No AI trace
