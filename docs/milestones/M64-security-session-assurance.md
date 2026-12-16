# Milestone M64 — Security & Session Assurance (task breakdown)

**Status:** ✅ **MERGED 2026-09-08** — !139, merge commit `afc2fddc`. All five tasks, three issues (#170, #171, #173), one commit each for the closing references; `closes-audit verify 139` reports 3 declared · 3 executed · 0 by hand.

**Deviations from this document, each with its reason:**

- **T64.1 ships as a second ROUTE, not a flag on the existing one.** D64.2 says read-only is chosen when the visit starts; the capability gate runs `onRequest`, before a body exists to read, so a kind sent in a body could not be gated where every other permission in this codebase is. Two doors is what makes the kind a property of the grant.
- **T64.5 AC 7 names `step-up-guard.ts`; the implementation uses the 2FA CHALLENGE primitive instead.** Step-up gates an action inside a live session, and at sign-in there is no session yet. The primitive that actually applies is `mintTwoFactorChallenge` / `completeTwoFactorLogin` — the same idea one step earlier. No second challenge mechanism was built, which is what the AC is protecting.
- **T64.3's declared set turned out to be ONE rule.** The owner named three surfaces; `Case`, `CaseDocument`, `Order` and `Address` all already declare `holds: "personal"`, so the last two are instances of the first and the set names a classification with no members.
- **T64.2 needed the schema change R64.1 predicted.** `AuditLog.impersonation_visit_id`, costed rather than discovered late.
- **`impersonation_readonly:manage` is `UNASSIGNED_BY_DEFAULT`**, and for a reason unlike the other two entries: granting it to a seeded role would grant nothing, since `impersonation:manage` already reaches the resource. No migration follows.

**Entry criteria the lane proceeded under, stated:** D64.4 (no country signal) is forced — #172 is closed and there is no location data to use. D64.5a's asymmetric defaults were taken as recommended; they are a `Setting` and reversible.

_(originally: ✅ Approved by the owner, 2026-09-05. Every decision in this document is answered; the breakdown itself was approved with the other seven of its round.)_
**Milestone:** `M64 — Security & Session Assurance` (GitLab milestone id 465)
**Issues:** #170 (impersonation read-only mode), #171 (support session recording), #173 (suspicious
sign-in challenge)

---

## Recap — the goal, from → to

**The thesis.** M34 gave support the power to act as a customer, and gave it the two guards that were
obviously needed: a time limit and a denylist of things it may never do. **M64 is about the two
questions those guards do not answer** — _could this session have done less?_ and _what did it
actually do?_ — plus the one place where the account holder's own sign-in deserves more suspicion
than the policy demands.

**From.** An impersonation may write anything the denylist does not name. What it _did_ is partly
recorded and has no view. What it _saw_ is not recorded at all. And a sign-in from a device and place
nobody has ever seen is treated exactly like one from the customer's own desk.

**To.** A support visit that can be granted with **no** write power at all; one screen answering
"what did support do in this visit"; a decided position on recording what they saw; and a sign-in that
can be challenged on evidence the system already holds.

**Effort:** L. **Dependencies:** none blocking — **but see F1, which removes half of one issue.**

---

## What the code says — read before planning

### F1 — 🔴 Half of #173 is already declined. The owner closed #172 today.

#173 asks for a challenge _"when a sign-in comes from a **new country** or an unusual pattern"_.

**There is no country.** Turning an IP into a place is #172, and the owner **declined and closed it on
2026-09-05** — because it means either vendoring a geolocation database or sending the user's IP to a
third party, and the latter is a disclosure rather than an API call. `LoginAttempt` carries
`ipAddress` and no location, and `package.json` has no geolocation dependency.

**So #173 splits, and the half that survives is the better half.** _"An unusual pattern"_ needs no
geolocation at all, and `LoginAttempt` already holds everything it needs:

```prisma
email · userId · success · failureReason · method · context · ipAddress · userAgent · createdAt
@@index([email, createdAt])  @@index([userId, createdAt])  @@index([success, createdAt])
```

A first sign-in from this IP, a first sign-in from this user agent, a run of failures followed by a
success, a sign-in at an hour this account has never used — all answerable from that table, with the
indexes for it already in place. D64.4 takes the pattern half and states the country half as declined
rather than deferred, so nobody re-derives it.

### F2 — 🟢 #170 is the stronger form of a mechanism that already argues for itself

`plugins/impersonation-denylist.ts` denies **every mutation beneath `/me/security`** plus named routes
outside that prefix, and its header states the reasoning:

> _"The forgotten route is the vulnerability, so the rule is shaped to make forgetting impossible
> rather than unlikely."_

**That sentence is the argument for #170.** A prefix plus a named list is _shorter_ than the set of
things that could hurt somebody; an allowlist of nothing has no forgotten member by construction. A
read-only visit is the same reasoning taken to its end, and the denylist stays exactly where it is for
the visits that do need to write.

### F3 — 🟢 Half of #171 is already recorded, and indexed

```prisma
/// The operator who was acting AS `actorId` when this happened (M34 T34.1d).
/// ... a row with an impersonator is distinguishable from a genuine act by the
/// same account without parsing anything.
impersonatorId String? @map("impersonator_id")
@@index([impersonatorId])
```

Every audited action taken during a visit already carries who was really behind it, on an indexed
column. **"What did support do" is a query today.** What does not exist is a view that assembles one
visit's rows into something reviewable — which is most of what #171 is asking for, at a fraction of
what it sounds like.

### F4 — 🔴 What #171 asks for cannot live where #171 says

#171 says the recording should be _"a reviewable timeline"_ and is targeted at M37. `TimelineNode`'s
own doc comment forbids it:

> _"`payload` — Small, structured context. **Never PII**: this is read by anyone who may read the
> target, which is a wider audience than the record itself has."_

A support session's request trail is URLs, parameters and — if reads are captured — the customer's own
data. It is PII by construction, and its audience is narrower than the target's, not wider. The audit
log is the right home: it is already gated behind `audit:read`, and `legacy-aliases.ts` records why
that grant is read-shaped — _"the one record whose value is that nobody can edit it."_

### F5 — 🔴 The expensive half of #171 is reads, and nothing audits reads

The audit log records **actions**. A support visit's value to a reviewer is largely _what support
saw_ — and no read path writes an audit row, for the obvious reason that it would multiply the log by
the traffic.

So #171 is two tasks, not one, and they have completely different costs and risks. T64.2 is a view
over data that exists. T64.3 is a decision about volume and privacy, and **"we decided not to" is an
acceptable outcome** provided it is written down.

### F6 — 🟢 The challenge primitive exists

`plugins/step-up-guard.ts` + `verifyStepUpToken` + the step-up route under `/me/security` already
implement "prove it again before this action". #173's response half is that primitive applied at
sign-in rather than at a sensitive action — not a new mechanism.

---

## Technical research

| Finding                                                                                                                                                                                                                                                                                                                                        | What it decides                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Risk-based authentication conventionally scores a sign-in on **signals the service already holds** — device, IP reputation, velocity, time-of-day — and geolocation is one input among many, not the foundation. Systems that lean on country alone produce false positives for travellers and VPN users and miss the local attacker entirely. | D64.4: the pattern half is not a consolation prize for the declined country half. It is the half that carries most of the signal. |
| The standard failure of step-up-on-suspicion is **locking out the legitimate user who cannot satisfy the challenge** — no second factor enrolled, no access to the recovery address. The mitigation is that the challenge must have a path that does not require what the user may not have.                                                   | T64.5 AC 4, and it is the AC that decides whether this feature can be enabled at all.                                             |
| Read auditing is conventionally applied **narrowly and deliberately** — to a named set of sensitive surfaces — rather than globally, because a global read log grows with traffic and becomes a second copy of the data it protects.                                                                                                           | D64.3: if reads are recorded at all, the set is declared and small.                                                               |
| Read-only enforcement is conventionally done at the **transport boundary** (refuse the method) rather than inside handlers, because a handler-level check is a rule every future handler must remember.                                                                                                                                        | D64.1, and it is the same reasoning as the denylist's prefix.                                                                     |

---

## Decisions

### D64.1 — Read-only is enforced at the **boundary**, by method, not by route

A read-only visit refuses every mutating method — `POST`, `PATCH`, `PUT`, `DELETE` — at the same
plugin layer the denylist already occupies. **No list, no exemptions, nothing to forget**, which is
the denylist header's own argument taken to its end.

The denylist stays for ordinary visits. The two are not alternatives: an ordinary visit is denied a
named set; a read-only visit is denied everything.

### D64.2 — Read-only is a property of the **grant**, chosen when the visit starts

Not a role, not a setting, not a per-request flag the client sends. The operator starting the visit
declares it, it is recorded on the visit, and it cannot be widened from inside the session. A
read-only visit that can promote itself is not read-only.

Whether some operators may _only_ ever start read-only visits is a **capability** question, answered
in D64.2a.

### D64.2a — ✅ A second, narrower capability for the read-only visit

**Owner's decision, 2026-09-05: option (b).** Today `impersonation` declares one action (`create`) and
one capability reaches it, so whoever may enter a customer's account may always write. Read-only would
then be a courtesy the operator extends, not a control the instance holds.

So a **sub-resource with its own coarse grant**: `impersonation.readonly`, and
`impersonation_readonly:manage` beside `impersonation:manage`.

**Additive, and that is the argument.** No role loses anything, and there is no migration — a role
that was never given the new grant is not diminished by its existence. It is also the split this
codebase has made every previous time a narrower power had to come out of a coarse one:
`orders.reopen`, `coupons.release`, `order_desk.discounts`, `order_desk.payments`. **The rarer power
gets a grant of its own; the existing grant is never redefined underneath the roles that hold it.**

**And the writing grant must expand to BOTH.** `impersonation:manage` covers `impersonation.create`
_and_ `impersonation.readonly.create` — otherwise a senior operator cannot start the safe kind of
visit, which is the exact inversion of the point.

**The alternative was considered and refused, not overlooked.** Making `impersonation:manage` mean
read-only and putting writing behind a second grant is the fail-safe direction — carelessness lands on
reading rather than on full control. Its cost is that it **changes the meaning of a grant roles
already hold**, silently, and that `manage` would then name a read power. The owner took the additive
split; the fail-safe inversion is recorded here as the road not taken, because it is cheap now and
expensive after an installed base exists.

### D64.3 — ✅ **Both** — and the asymmetry between them is a pattern this codebase already declares

**Answered by the owner, 2026-09-05**, and the answer is better than either option as posed.

Two records, answering two different questions, with **two different lifetimes**:

|                     | what it is                                                                         | how long it lives                                     |
| ------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **Volume counters** | _"this visit touched 147 records in 9 minutes"_ — on the visit itself              | **permanent.** Names no record and no customer's data |
| **Read rows**       | _"this operator opened this document"_ — for a **declared, small** set of surfaces | **purgeable**, with a `settingKey` and a floor        |

**This is `EntryVisit` / `EntryVisitDaily`, exactly.** That pair's own declarations say so:

```
EntryVisit: purgeable("… it is EVIDENCE that a visit happened, and the measurement it feeds —
  EntryVisitDaily — is retained separately", { by: "age", days: 90,
  settingKey: "visit_retention_days", floorDays: 1 })

EntryVisitDaily: retained("… that asymmetry IS the design: the evidence a read happened is
  short-lived, and how many reads there were is permanent.")
```

So the combination is not a compromise between recording and not — it is **the shape this project
already chose for this exact trade**, applied to a second subject.

#### One objection withdrawn

The breakdown originally argued that recording reads creates _"a second store of the customer's
data"_. That was overstated: **the visit record already names the customer** — an impersonation is a
statement that operator X entered customer Y's account. Read rows add _which parts were seen_, not
_whether_. The privacy cost is real and smaller than stated.

#### What this does to the erasure tension

An audit row's value is that nobody can edit it; a right-to-erasure request is a demand to delete.
That conflict does not vanish, but it **shrinks from "forever" to "at most the retention window"**,
which is a defensible position rather than an unanswerable one — and the record that **survives**
names nothing, so no privacy argument reaches it. `EntryPriceHistory`'s own comment makes the same
move: _"It names nobody, so no privacy argument reaches it."_

**What remains:** a request arriving _inside_ the window still needs an answer. Bounded, and stated.

#### The declared set — three surfaces, and no more

**Owner's decision, 2026-09-05.** Read rows are written for:

1. **Anything `personal-data.ts` classifies as personal**
2. **Case documents** (`cases`) — identity papers and uploads
3. **Order history carrying addresses**

**Every other `GET` is out.** "Log every GET" is the drift that turns the audit log into a second copy
of the customer database.

> **The set is defined by _classification_, not by _feature_, and that is what makes it grow by
> itself.** The owner raised the second client's immigration files and user requests as a future case —
> both are already covered: `CaseDocument` is `holds: "personal"` and so is `FormSubmission`. A new
> vertical that declares a model personal is covered **the day it declares it**, with no edit to this
> set.

### D64.4 — The country half of #173 is **declined**, not deferred, and the pattern half is the feature

F1. The doc says declined so that the next reader does not re-plan it. If #172 is ever reopened,
country becomes one more signal in the set T64.4 builds — which is the right shape for it anyway.

### D64.5 — ✅ Two response levels, and the whole feature is a **per-context setting**

**Answered by the owner, 2026-09-05**, and it also answers what was posed separately as Q64.4.

#### The response depends on how strong the signal is

The two responses are not competing options; they are **severity levels for different signals**:

| signal                                                   | what it means                                                         | response                                                                                                            |
| -------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **weak** — first sign-in from this IP or this user agent | happens to ordinary people constantly: a new phone, a café, a holiday | **notify.** The sign-in proceeds; the account holder is told, with a one-click "that was not me, end every session" |
| **strong** — a run of failures then a success            | _somebody was guessing this password and got it_                      | **challenge.** A second factor is required, with an emailed code as the fallback for an account that has none       |

The weak level **never locks anybody out**, which is what keeps the feature enabled. The strong level
is rare and genuinely means something bad is happening, so briefly inconveniencing a real user is a
price worth paying **there and not elsewhere**.

#### 🔒 The email fallback, and the one account it cannot serve

An account with no second factor gets a one-time code by email. If an attacker holds the mailbox the
factor is worthless — **but they could already reset the password**, so it makes nothing worse.

**Except for an account that signs in with email OTP in the first place.** There the "second" factor
_is_ the first factor, and there is no second door to open. For those accounts a strong signal
**degrades to notify** — pretending a second factor exists is worse than admitting there is none.

#### The whole thing is a setting, per context

**The owner's requirement.** One project wants none of this; a financial one wants all of it; a third
wants it for operators only.

```
inventory of levels (closed set):   OFF · NOTIFY · CHALLENGE
dimension:                          per `LoginAttempt.context` — `admin` | `customer`
storage:                            instance `Setting` + `OrganizationSetting` override — the D67.1 shape
```

`LoginAttempt` already records `context`, so this needs **no new dimension** — the discrimination the
owner asked for is a column that exists.

- `OFF` — signals are not evaluated and nothing is recorded.
- `NOTIFY` — every firing signal notifies; **nothing is ever blocked**.
- `CHALLENGE` — the two-level behaviour above.

The set is closed for `RELATION_TYPES`' reason: an operator selects a level, they do not invent one,
because each level is code that must enforce it.

### 🔴 D64.5a — The default is asymmetric, and the reason is notification volume

**Recommended defaults: `admin` → `CHALLENGE`, `customer` → `OFF`.**

`admin` is few accounts, high value, low volume, and operators can reasonably be expected to hold a
second factor. Challenging them by default costs little and protects the accounts worth attacking.

`customer` defaults **off**, and the reason is not timidity — it is that **a weak signal fires for
almost every user at least once.** First sign-in from a device is what happens the first time anybody
logs in at all, and again on every new phone. Turned on blind, a busy shop sends "was this you?" to a
large fraction of its customers in week one, they learn to ignore it, **and then the notification is
worth nothing while still costing money** — the metered-provider policy applies to every one of them.

This is the same rule T59.3 AC 4 and T63.3 state in their own domains: **an alert that arrives too
often is turned off, and after that it is worse than never having existed.** The shop's own numbers
are the only way to know its threshold, and nobody can supply them in advance.

So: shipped off for customers, turned on deliberately by an owner who has looked at their own login
patterns.

### D64.5b — Changing the level is an audited act, and an impersonated session may not do it

Lowering the setting is a security change. It is recorded in the audit log with who and when, and it
is refused inside an impersonation — an operator acting as somebody must not be able to weaken that
person's protection while wearing their identity.

---

## Entry criteria

- [ ] Worktree provisioned; databases and Redis allocated; harness green and naming this lane's database.
- [ ] Rebased onto `origin/main`; **`npm ci`, `prisma generate` and `node scripts/vendor/renderer.mjs`
      all re-run.**
- [x] **D64.3 answered, 2026-09-05** — both records, two lifetimes, three declared surfaces.
- [x] **D64.5 answered, 2026-09-05** — two levels, per-context setting, emailed fallback.
- [ ] Owner approval of **D64.4** (that #173 ships without the country signal) and of **D64.5a**'s
      asymmetric defaults.

---

## Exit criteria (the milestone DoD)

1. Every task's ACs covered by tests; every new guard verified against deliberately broken code, the
   break recorded in `docs/mr/<branch>.md`.
2. The ten-command gate green locally — each command unpiped, its own exit code read, and nothing else
   running on the box.
3. 🔴 **A read-only visit cannot write, by construction rather than by enumeration.** A route added
   next year is covered before it is written — the property the existing denylist header demands.
4. 🔴 **No security decision in this milestone fails open.** Where something cannot be evaluated, it
   refuses or challenges; any deliberate fail-open carries its reason in the code, as
   `content-gate.ts`'s does.
5. 🔒 **Nothing added here puts personal data anywhere its audience is wider than the record's.**
   `TimelineNode` is not used for session recording (F4).
6. 🔴 **D64.3 is answered in writing**, whichever way. An undecided question resolves to "no" without
   anybody choosing it.
7. A challenge can always be satisfied by somebody who is who they say they are (D64.5).
8. No AI trace.

---

## Task dependency order

```
T64.1  Read-only impersonation (#170)          ── independent
T64.2  What support DID — the view (#171a)     ── independent; over data that exists
T64.3  What support SAW — decide, then act (#171b) ── deps T64.2 for its shape
T64.4  Suspicious sign-in: the signals (#173a) ── independent
   └── T64.5  The challenge (#173b)            ── deps T64.4
```

**Effort roll-up:** M×3 · L×2 → **L**.

---

### T64.1 — A support visit that cannot write `effort:M` · deps: none

**Goal / why:** first-line support usually needs to see, not to change. A visit granted with no write
power has a blast radius of zero, and the existing denylist's own header is the argument for it.

**Personas:** 🔒 security · 🎛️ admin

**Current state:** `plugins/impersonation-denylist.ts` — `DENIED_PREFIXES = ["/me/security"]` for all
mutating methods, plus `DENIED_ROUTES` outside it, each with its reason.
`auth.plugin.ts` carries `impersonatorId` on the request and checks `isImpersonationLive`.

**Acceptance Criteria:**

1. **Given** a read-only visit, **when** any `POST`, `PATCH`, `PUT` or `DELETE` is attempted on any
   route, **then** it is refused — **at the plugin boundary, by method** (D64.1). Asserted against a
   route that no denylist mentions, because that is the case the enumeration approach fails.
2. **Given** a read-only visit, **then** `GET` requests behave exactly as an ordinary visit's.
3. 🔴 **Given** a read-only visit, **then** it **cannot be widened from inside** — no header, body,
   parameter or subsequent call promotes it (D64.2). Asserted directly.
4. **Given** the visit's start, **then** read-only is recorded on the visit and appears in the audit
   row for starting it: a reviewer must be able to tell which kind of visit happened.
5. **Given** an ordinary visit, **then** nothing changes — the denylist still applies exactly as
   before, asserted by the existing tests passing untouched.
6. **Given** `POST /auth/impersonate/stop`, **then** it still works inside a read-only visit. It is a
   mutation and it is the way out; a read-only visit that cannot be stopped is a trap. **This is the
   one exemption, and it is named with its reason** rather than discovered.
7. 🔒 **Given** the refusal, **then** it does not disclose whether the route or record exists.
8. **Given** an operator holding only `impersonation_readonly:manage`, **when** they start a visit,
   **then** it is read-only and a writing visit is **refused at the gate** (D64.2a) — the answer is a
   capability, not a convention.
   8a. **Given** an operator holding `impersonation:manage`, **then** they may start **either** kind. A
   writing grant that cannot start the safe visit inverts the feature.

**Definition of Done:**

- [ ] All ACs verified; AC 1 against a route with no denylist entry; AC 3 by direct attempts.
- [ ] Sabotage: allow one mutating method through and watch AC 1 fail.
- [ ] The doc comment states why this is a method rule and not a route list, in the denylist's own terms.
- [ ] No AI trace.

**Risks:** AC 6 is the exemption that makes the feature usable and the exemption that could be widened
later. It is one route, named, with its reason — and any second exemption is a design change, not a fix.

---

### T64.2 — What support did, assembled into one view `effort:M` · deps: none

**Goal / why:** F3 — the data is already there and indexed. What is missing is the question being
askable.

**Acceptance Criteria:**

1. **Given** a completed visit, **then** one read returns every audited action taken during it, in
   order, with actor, target and time.
2. **Given** the query, **then** it uses `AuditLog.impersonatorId` and its index — not a scan, and not
   a new table.
3. 🔴 **Given** a visit in which support changed **nothing**, **then** the view says so explicitly —
   _no actions recorded_ — and does **not** say "nothing happened". Those are different claims, and
   until T64.3 is answered the system cannot make the second one. **This AC is what stops the view
   being read as more than it is.**
4. **Given** two visits by the same operator to the same customer, **then** their actions are not
   merged: a visit is the unit, and it needs a boundary the audit rows can be grouped by.
5. 🔒 **Given** the view, **then** it requires `audit:read` — reviewing an operator is a power over
   colleagues, and `supervision:read` exists on exactly that reasoning. Which of the two gates this is
   an explicit decision.
6. **Given** an action taken _outside_ any visit by the same operator, **then** it does not appear.
7. **Given** a visit still running, **then** the view works and says so.

**Risks:** AC 4 needs a visit identifier. If audit rows carry only `impersonatorId` and a timestamp,
two visits an hour apart are separable by time and two visits five minutes apart are not — and the fix
is a visit id on the row, which is a schema change this task must not discover late.

---

### T64.3 — What support saw: counters that stay, read rows that expire `effort:L` · deps: T64.2

**Goal / why:** the half that was open (F5), now decided. Two records with two lifetimes — the
permanent measurement and the short-lived evidence — on the pattern `EntryVisit` and
`EntryVisitDaily` already declare for exactly this trade.

**Acceptance Criteria:**

1. **Given** a visit, **then** volume counters are recorded on it — records touched, distinct
   customers reached, duration — and they are **permanent** and name nothing.
2. 🔴 **Given** the counters, **then** they are what a supervision view sorts by. The question this
   feature exists for is _"did this visit look like support or like browsing"_, and it is answered by
   a number, not by a list.
3. **Given** the declared set — personal-classified reads, case documents, order history with
   addresses — **then** a read row is written for those and for **nothing else**. A structural test
   asserts the set is closed, because "log every GET" is one convenience away.
4. 🔒 **Given** a read row, **then** what is stored is the **fact of the read and its target**, never
   the payload. A log that copies the data it protects is a second breach surface.
5. 🔴 **Given** `retention/policy.ts`, **then** read rows are declared **purgeable** with a
   `settingKey` and a floor, and the counters **retained** — the `EntryVisit` / `EntryVisitDaily`
   asymmetry, cited by name so the next reader meets the reasoning.
6. 🔒 **Given** `personal-data.ts`, **then** read rows are classified: a record of _whose data was
   viewed_ is personal data about that customer.
7. 🔴 **Given** a right-to-erasure request arriving inside the retention window, **then** the answer is
   **written down** — the conflict is bounded to the window rather than unanswerable, and the
   surviving counters name nobody.
8. **Given** the write, **then** it is off the request's critical path and a failure to record does not
   fail the read — with the corollary stated: a recording that can silently fail is one a reviewer
   must not treat as complete.
9. **Given** a new model declared `holds: "personal"` by a later milestone, **then** it is covered by
   the set **without editing the set** — the set names a classification, not a feature.

**Risks:** this task can quietly become "log every GET" because that is the easy implementation. It is
also the one that turns the audit log into a copy of the customer database. AC 3's structural test is
what stands between the two.

---

### T64.4 — Suspicious sign-in: the signals `effort:L` · deps: none

**Goal / why:** D64.4 — the pattern half, which is most of the signal and needs no geolocation.

**Current state:** `LoginAttempt` with `email`, `userId`, `success`, `failureReason`, `method`,
`context`, `ipAddress`, `userAgent`, `createdAt`, and indexes on `[email, createdAt]`,
`[userId, createdAt]`, `[success, createdAt]`.

**Acceptance Criteria:**

1. **Given** the signal set, **then** it is **declared in one place** with what each means and why it
   is suspicious — not scattered through a scoring function. A signal nobody can name is one nobody
   can tune.
2. **Given** a first successful sign-in from an IP this account has never used, **then** the signal
   fires.
3. **Given** a first sign-in from a user agent this account has never used, **then** the signal fires.
4. **Given** a run of failures followed by a success, **then** the signal fires, with the run length
   declared.
5. 🔴 **Given** a brand-new account with no history, **then** **nothing fires.** Every signal here is
   "unlike this account's past", and an account with no past is not suspicious — it is new. Without
   this AC the feature challenges every first-ever sign-in, which is every user once.
6. **Given** the country signal, **then** it is **absent and documented as declined** (D64.4, F1), so
   it is not re-planned.
7. **Given** evaluation, **then** it is bounded — a fixed lookback, indexed, and it does not scan an
   account's entire history on every sign-in.
8. 🔒 **Given** the signals, **then** they are computed from `LoginAttempt` and add no new record of
   where a person is.
9. **Given** a signal firing, **then** it is recorded with the attempt, so the decision is reviewable
   afterwards — including when the challenge was wrong.

**Risks:** AC 5. The obvious implementation of "unlike this account's past" fires hardest on accounts
with no past, which is exactly backwards.

---

### T64.5 — The challenge, the notification, and the door that must stay open `effort:M` · deps: T64.4

**Acceptance Criteria:**

1. **Given** the level is `OFF` for a context, **then** no signal is evaluated and nothing is recorded
   for sign-ins in it. Asserted, because "evaluated but not acted on" is a cost paid for nothing.
2. **Given** the level is `NOTIFY` and any signal fires, **then** the sign-in **proceeds** and the
   account holder is notified, with a one-click path to end every session. **Nothing is ever blocked
   at this level** — that is what it means.
3. **Given** the level is `CHALLENGE` and a **weak** signal fires, **then** the behaviour is `NOTIFY`'s
   (D64.5). Weak signals never block, at any level.
4. 🔴 **Given** the level is `CHALLENGE` and a **strong** signal fires — a run of failures then a
   success — **then** a second factor is required even where policy makes it optional.
5. 🔴 **Given** a challenged user with **no second factor enrolled**, **then** a one-time code is sent
   to their registered email and satisfies the challenge. **Without this the feature locks legitimate
   users out of their own accounts on a new phone**, and a security feature that does that gets turned
   off, after which the account is less safe than before it existed.
6. 🔒 **Given** an account whose ordinary sign-in **is** an email OTP, **then** a strong signal
   degrades to `NOTIFY` (D64.5). There is no second door, and pretending otherwise is worse than
   admitting it.
7. **Given** the challenge, **then** it uses the existing step-up primitive (`step-up-guard.ts`,
   `verifyStepUpToken`) rather than a second mechanism.
8. 🔒 **Given** a failed challenge, **then** the account is **not** locked. A challenge is not a rate
   limiter, and conflating them hands an attacker a denial-of-service against any account whose email
   they know.
9. **Given** a passed challenge, **then** the signal does not fire again for that combination — the
   user is not challenged on every request from their new laptop.
10. 🔒 **Given** the refusal, the challenge or the notification, **then** none reveals whether the
    account exists.
11. **Given** the level per context, **then** it resolves through the instance `Setting` with its
    `OrganizationSetting` override, and `admin` and `customer` resolve **independently** — asserted
    with one context on and the other off.
12. 🔴 **Given** the shipped defaults, **then** they are `admin: CHALLENGE` and `customer: OFF`
    (D64.5a), and the doc comment carries the volume reasoning — a weak signal fires for nearly every
    user at least once, and a notification everybody ignores costs money and buys nothing.
13. **Given** a level change, **then** it is audited, and **refused inside an impersonation**
    (D64.5b).
14. **Given** any challenge or notification, **then** it is recorded on the attempt with the signals
    that caused it — reviewable, and the only way to tune the thresholds later.

**Definition of Done:**

- [ ] All ACs verified; ACs 5, 6 and 8 by integration tests — they are the three that decide whether
      this can be enabled, and none is visible in a happy-path test.
- [ ] Sabotage: remove the email fallback and watch AC 5 fail; lock on a failed challenge and watch
      AC 8 fail.
- [ ] No AI trace.

**Risks:** AC 8 turns a security feature into an attack tool if it is missed, and AC 12's default is
the one that will be argued up to "on for everyone" by somebody who has not counted the emails.

---

## Candidate ideas (pending owner approval — NOT in scope)

- **IDEA-64.1: Notify the customer that a support visit happened.** M64 makes the visit reviewable by
  operators. Whether the account holder is told is a different and arguably more important question. · effort:S
- **IDEA-64.2: Trusted devices as an explicit list.** T64.4 infers "seen before" from `LoginAttempt`;
  an explicit device list would make it a fact rather than an inference, and `/me/security` already has
  the surface. · effort:M
- **IDEA-64.3: A visit that expires on inactivity** rather than only on a fixed TTL. · effort:S

---

## Risks & open questions

**Q64.1 — ✅ ANSWERED by the owner, 2026-09-05: yes — a second, narrower capability.**
`impersonation.readonly` with `impersonation_readonly:manage` beside `impersonation:manage`, which
expands to both. Additive, no migration, and the split `orders.reopen` and the desk's money powers
already established. See D64.2a, which also records the fail-safe inversion that was refused.

**Q64.2 — ✅ ANSWERED by the owner, 2026-09-05: both, with two lifetimes.** Permanent volume counters
that name nothing, plus purgeable read rows for three declared surfaces — personal-classified reads,
case documents, and order history with addresses. See D64.3; the asymmetry is `EntryVisit` /
`EntryVisitDaily`'s, cited by name.

**Q64.3 — ✅ ANSWERED by the owner, 2026-09-05:** an emailed one-time code, as part of a two-level
response — weak signals notify, strong signals challenge. See D64.5.

**Q64.4 — ✅ ANSWERED, and better than posed:** not a hard-coded difference but a **per-context
setting**, on a dimension `LoginAttempt.context` already carries. Defaults `admin: CHALLENGE`,
`customer: OFF` — see D64.5a for why the customer default is off, which is about notification volume
rather than timidity.

**R64.1 — T64.2 AC 4 may need a schema change nobody costed.** Grouping audit rows into _visits_
requires a visit identifier on the row. `impersonatorId` plus a timestamp separates visits an hour
apart and not visits five minutes apart. Finding this in the middle of the task is the expensive way to
find it.

**R64.2 — T64.3 can become "log every GET" by drift.** It is the easy implementation, and it turns the
audit log into a second copy of the customer database, held longer and read by a wider group.

**R64.3 — #173's country half will be re-proposed.** It is in the issue title's spirit and it is the
first thing anybody thinks of. D64.4 records it as **declined**, tied to #172's closure, so the next
reader meets a decision rather than a gap.
